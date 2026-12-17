import sql from "@/app/api/utils/sql";
import { requireAdmin, writeAuditLog } from "@/app/api/utils/staff";
import {
  getAccountIdByCode,
  getLeaseDepositBalance,
} from "@/app/api/utils/accounting";
import {
  isPanelRefundReference,
  loadLeaseForDeposit,
  panelRefundReferenceSql,
  toNumber,
} from "@/app/api/utils/leases/deposit";

/**
 * POST /api/leases/[id]/deposit/refund/[transactionId]/undo
 * Undo a deposit refund recorded by mistake.
 *
 * Only a refund made from the deposit panel while the lease was active
 * (source_type 'security_deposit_refund', Dr 2200, reference
 * SD-REFUND-{lease}-{yyyymmdd}[-n]); never the termination refund. Active
 * lease only.
 *
 * The GL row is soft-deleted (is_deleted/deleted_at/deleted_by) and its
 * amount is added back to leases.deposit_amount in the same statement, so
 * deposit_amount keeps matching the deposit held on 2200.
 */
export async function POST(request, { params }) {
  const perm = await requireAdmin(request);
  if (!perm.ok) return Response.json(perm.body, { status: perm.status });

  try {
    const leaseId = toNumber(params?.id);
    const txnId = toNumber(params?.transactionId);
    if (!leaseId || !txnId) {
      return Response.json({ error: "Invalid lease or refund id" }, { status: 400 });
    }

    const lease = await loadLeaseForDeposit(leaseId);
    if (!lease) {
      return Response.json({ error: "Lease not found" }, { status: 404 });
    }
    if (lease.status !== "active") {
      return Response.json(
        { error: "Deposit actions are only available on an active lease" },
        { status: 409 },
      );
    }

    const depositAcctId = await getAccountIdByCode("2200");
    if (!depositAcctId) {
      return Response.json(
        { error: "Tenant Deposits Payable (2200) account is not set up" },
        { status: 500 },
      );
    }

    const txnRows = await sql`
      SELECT id, transaction_date, amount, reference_number, description,
             source_type, source_id, debit_account_id, credit_account_id,
             is_deleted
      FROM transactions
      WHERE id = ${txnId}
      LIMIT 1
    `;
    const txn = txnRows?.[0] || null;
    if (
      !txn ||
      txn.is_deleted === true ||
      Number(txn.source_id) !== leaseId ||
      txn.source_type !== "security_deposit_refund" ||
      Number(txn.debit_account_id) !== Number(depositAcctId)
    ) {
      return Response.json(
        { error: "That refund was not found on this lease" },
        { status: 404 },
      );
    }
    if (!isPanelRefundReference(txn.reference_number, leaseId)) {
      return Response.json(
        { error: "Only a refund made while the lease was active can be undone" },
        { status: 409 },
      );
    }

    const amount = Number(txn.amount || 0);
    const held = await getLeaseDepositBalance(leaseId);

    const [, , rows] = await sql.transaction([
      sql(`SELECT id FROM leases WHERE id = $1 FOR UPDATE`, [leaseId]),
      sql(`SELECT id FROM transactions WHERE id = $1 FOR UPDATE`, [txnId]),
      sql(
        `WITH ok AS (
           SELECT t.id, t.amount
           FROM transactions t
           JOIN leases l ON l.id = $1::int
           WHERE t.id = $2::int
             AND t.source_id = $1::int
             AND t.source_type = 'security_deposit_refund'
             AND t.debit_account_id = $4::int
             AND COALESCE(t.is_deleted, false) = false
             AND ${panelRefundReferenceSql("t.reference_number", "$1::int")}
             AND l.status = 'active'
         ),
         del AS (
           UPDATE transactions
           SET is_deleted = true,
               deleted_at = now(),
               deleted_by = $3::int
           WHERE id IN (SELECT id FROM ok)
           RETURNING id, amount
         ),
         upd AS (
           UPDATE leases
           SET deposit_amount = COALESCE(deposit_amount, 0) + (SELECT amount FROM del)
           WHERE id = $1::int
             AND EXISTS (SELECT 1 FROM del)
           RETURNING deposit_amount
         )
         SELECT
           (SELECT id FROM del) AS transaction_id,
           (SELECT amount FROM del) AS amount,
           (SELECT deposit_amount FROM upd) AS deposit_amount`,
        [leaseId, txnId, perm.staff.id, depositAcctId],
      ),
    ]);

    const result = rows?.[0] || {};
    if (!result.transaction_id) {
      return Response.json(
        {
          error:
            "The lease or this refund changed while you were working. Reload and try again.",
        },
        { status: 409 },
      );
    }

    const heldAfter = await getLeaseDepositBalance(leaseId);

    await writeAuditLog({
      staffId: perm.staff.id,
      action: "lease.deposit.refund_undo",
      entityType: "lease",
      entityId: leaseId,
      oldValues: {
        deposit_amount: Number(lease.deposit_amount || 0),
        deposit_held: held,
        transaction: txn,
      },
      newValues: {
        amount,
        deleted_transaction_id: txnId,
        reference_number: txn.reference_number,
        debit_account_id: Number(txn.debit_account_id),
        credit_account_id: Number(txn.credit_account_id),
        deposit_amount: Number(result.deposit_amount || 0),
        deposit_held: heldAfter,
      },
      ipAddress: perm.ipAddress,
    });

    return Response.json({
      ok: true,
      deleted_transaction_id: txnId,
      amount,
      deposit_amount: Number(result.deposit_amount || 0),
      deposit_held: heldAfter,
    });
  } catch (error) {
    console.error(
      "POST /api/leases/[id]/deposit/refund/[transactionId]/undo error",
      error,
    );
    return Response.json({ error: "Failed to undo refund" }, { status: 500 });
  }
}
