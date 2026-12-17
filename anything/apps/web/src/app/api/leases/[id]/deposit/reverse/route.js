import sql from "@/app/api/utils/sql";
import { requireAdmin, writeAuditLog } from "@/app/api/utils/staff";
import {
  getAccountIdByCode,
  getLeaseDepositBalance,
} from "@/app/api/utils/accounting";
import {
  DEPOSIT_RECEIPT_SOURCE_TYPES,
  depositBalanceSql,
  loadLeaseForDeposit,
  toNumber,
} from "@/app/api/utils/leases/deposit";

/**
 * POST /api/leases/[id]/deposit/reverse
 * Remove one deposit receipt row (security_deposit or
 * security_deposit_adjustment, Dr 1130 / Cr 2200) recorded in error.
 *
 * The row is soft-deleted (is_deleted/deleted_at/deleted_by, the convention
 * payment reversal uses) and leases.deposit_amount is reduced by its amount.
 * No contra row. Refused when the receipt was already banked (its 1130 debit
 * swept into a bank deposit) or when removing it would take the held balance
 * below zero (part of it was already refunded or applied).
 *
 * Body: { transaction_id }
 */
export async function POST(request, { params: { id } }) {
  const perm = await requireAdmin(request);
  if (!perm.ok) return Response.json(perm.body, { status: perm.status });

  try {
    const leaseId = toNumber(id);
    if (!leaseId) {
      return Response.json({ error: "Invalid lease id" }, { status: 400 });
    }

    const body = await request.json().catch(() => ({}));
    const txnId = toNumber(body?.transaction_id);
    if (!txnId) {
      return Response.json(
        { error: "Choose the deposit entry to reverse" },
        { status: 400 },
      );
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
             deposited_by_transaction_id, is_deleted
      FROM transactions
      WHERE id = ${txnId}
      LIMIT 1
    `;
    const txn = txnRows?.[0] || null;
    if (
      !txn ||
      txn.is_deleted === true ||
      Number(txn.source_id) !== leaseId ||
      !DEPOSIT_RECEIPT_SOURCE_TYPES.includes(txn.source_type) ||
      Number(txn.credit_account_id) !== Number(depositAcctId)
    ) {
      return Response.json(
        { error: "That deposit entry was not found on this lease" },
        { status: 404 },
      );
    }

    if (txn.deposited_by_transaction_id !== null) {
      return Response.json(
        {
          error:
            "This deposit has been banked. Reverse the bank deposit first.",
        },
        { status: 409 },
      );
    }

    const amount = Number(txn.amount || 0);
    const held = await getLeaseDepositBalance(leaseId);
    if (held - amount < 0) {
      return Response.json(
        {
          error:
            "Part of this deposit has already been refunded or applied.",
          held,
        },
        { status: 409 },
      );
    }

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
             AND t.source_type IN ('security_deposit', 'security_deposit_adjustment')
             AND t.credit_account_id = $4::int
             AND COALESCE(t.is_deleted, false) = false
             AND t.deposited_by_transaction_id IS NULL
             AND l.status = 'active'
             AND ${depositBalanceSql("$4::int", "$1::int")} - t.amount >= 0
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
           SET deposit_amount = GREATEST(0, COALESCE(deposit_amount, 0) - (SELECT amount FROM del))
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
      // Re-read to give the precise reason.
      const again = await sql`
        SELECT deposited_by_transaction_id, is_deleted
        FROM transactions WHERE id = ${txnId} LIMIT 1
      `;
      const row = again?.[0];
      const error =
        row && row.deposited_by_transaction_id !== null
          ? "This deposit has been banked. Reverse the bank deposit first."
          : row && row.is_deleted !== true
            ? "Part of this deposit has already been refunded or applied."
            : "The lease or this deposit entry changed while you were working. Reload and try again.";
      return Response.json({ error }, { status: 409 });
    }

    const heldAfter = await getLeaseDepositBalance(leaseId);

    await writeAuditLog({
      staffId: perm.staff.id,
      action: "lease.deposit.reverse",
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
    console.error("POST /api/leases/[id]/deposit/reverse error", error);
    return Response.json(
      { error: "Failed to reverse deposit entry" },
      { status: 500 },
    );
  }
}
