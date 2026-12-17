import sql from "@/app/api/utils/sql";
import { requireAdmin, writeAuditLog } from "@/app/api/utils/staff";
import {
  ensureCanCreditAccount,
  getAccountIdByCode,
  getLeaseDepositBalance,
} from "@/app/api/utils/accounting";
import {
  checkCashBankAccount,
  depositBalanceSql,
  loadLeaseForDeposit,
  parseActionDate,
  parseAmount,
  toNumber,
} from "@/app/api/utils/leases/deposit";

/**
 * POST /api/leases/[id]/deposit/refund
 * Refund part or all of the security deposit while the lease stays active.
 *
 * GL: Dr 2200 Tenant Deposits Payable / Cr chosen cash-bank account,
 *     source_type 'security_deposit_refund', source_id = lease id.
 * leases.deposit_amount is reduced by the same amount in the same statement.
 *
 * Body: { amount, account_id, date?, note? }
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

    const amount = parseAmount(body?.amount);
    if (!amount) {
      return Response.json(
        { error: "Amount must be a positive whole number" },
        { status: 400 },
      );
    }

    const accountId = toNumber(body?.account_id);
    if (!accountId) {
      return Response.json(
        { error: "Choose the cash or bank account the refund is paid from" },
        { status: 400 },
      );
    }

    const dateCheck = parseActionDate(body?.date);
    if (!dateCheck.ok) {
      return Response.json({ error: dateCheck.error }, { status: 400 });
    }
    const txnDate = dateCheck.date;

    const note = String(body?.note || "").trim().slice(0, 300);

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
    const propertyId = toNumber(lease.property_id);
    if (!propertyId) {
      return Response.json(
        { error: "This lease has no unit/property; cannot post the refund" },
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

    const acctErr = await checkCashBankAccount(accountId);
    if (acctErr) return Response.json(acctErr.body, { status: acctErr.status });

    const held = await getLeaseDepositBalance(leaseId);
    if (amount > held) {
      return Response.json(
        {
          error: `Refund (${amount.toLocaleString()}) exceeds the deposit held for this lease (${held.toLocaleString()})`,
          held,
        },
        { status: 400 },
      );
    }

    const fundsGuard = await ensureCanCreditAccount({
      creditAccountId: accountId,
      amount,
    });
    if (!fundsGuard.ok) {
      return Response.json(fundsGuard.body, { status: fundsGuard.status });
    }

    const tenantName = lease.tenant_name || "Tenant";
    const description = note
      ? `Security deposit refund - ${tenantName} - ${note}`
      : `Security deposit refund - ${tenantName}`;
    const baseRef = `SD-REFUND-${leaseId}-${txnDate.replace(/-/g, "")}`;
    const currency = lease.currency || "UGX";

    // Statement 1 locks the lease so concurrent deposit actions (and
    // end-lease) serialise. Statement 2 takes its snapshot after the lock, so
    // the balance it re-checks includes anything committed meanwhile.
    const [, rows] = await sql.transaction([
      sql(`SELECT id FROM leases WHERE id = $1 FOR UPDATE`, [leaseId]),
      sql(
        `WITH ok AS (
           SELECT 1
           FROM leases
           WHERE id = $1::int
             AND status = 'active'
             AND ${depositBalanceSql("$2::int", "$1::int")} >= $3::numeric
         ),
         ref AS (
           SELECT CASE
             WHEN NOT EXISTS (SELECT 1 FROM transactions WHERE reference_number = $4::text)
               THEN $4::text
             ELSE $4::text || '-' || (
               SELECT COUNT(*) + 1 FROM transactions
               WHERE reference_number = $4::text
                  OR reference_number LIKE $4::text || '-%'
             )::text
           END AS r
         ),
         ins AS (
           INSERT INTO transactions (
             transaction_date, description, reference_number,
             debit_account_id, credit_account_id,
             amount, currency, created_by,
             property_id,
             source_type, source_id,
             approval_status, approved_by, approved_at
           )
           SELECT
             $5::date, $6::text, ref.r,
             $2::int, $7::int,
             $3::numeric, $8::text, $9::int,
             $10::int,
             'security_deposit_refund', $1::int,
             'approved', $9::int, now()
           FROM ref
           WHERE EXISTS (SELECT 1 FROM ok)
           RETURNING id, reference_number
         ),
         upd AS (
           UPDATE leases
           SET deposit_amount = GREATEST(0, COALESCE(deposit_amount, 0) - $3::numeric)
           WHERE id = $1::int
             AND EXISTS (SELECT 1 FROM ins)
           RETURNING deposit_amount
         )
         SELECT
           (SELECT id FROM ins) AS transaction_id,
           (SELECT reference_number FROM ins) AS reference_number,
           (SELECT deposit_amount FROM upd) AS deposit_amount`,
        [
          leaseId,
          depositAcctId,
          amount,
          baseRef,
          txnDate,
          description,
          accountId,
          currency,
          perm.staff.id,
          propertyId,
        ],
      ),
    ]);

    const result = rows?.[0] || {};
    if (!result.transaction_id) {
      return Response.json(
        {
          error:
            "The lease or its deposit changed while you were working. Reload and try again.",
        },
        { status: 409 },
      );
    }

    const heldAfter = await getLeaseDepositBalance(leaseId);

    await writeAuditLog({
      staffId: perm.staff.id,
      action: "lease.deposit.refund",
      entityType: "lease",
      entityId: leaseId,
      oldValues: {
        deposit_amount: Number(lease.deposit_amount || 0),
        deposit_held: held,
      },
      newValues: {
        amount,
        date: txnDate,
        note: note || null,
        debit_account_id: depositAcctId,
        credit_account_id: accountId,
        transaction_id: Number(result.transaction_id),
        reference_number: result.reference_number,
        deposit_amount: Number(result.deposit_amount || 0),
        deposit_held: heldAfter,
      },
      ipAddress: perm.ipAddress,
    });

    return Response.json({
      ok: true,
      transaction_id: Number(result.transaction_id),
      reference_number: result.reference_number,
      deposit_amount: Number(result.deposit_amount || 0),
      deposit_held: heldAfter,
    });
  } catch (error) {
    console.error("POST /api/leases/[id]/deposit/refund error", error);
    return Response.json(
      { error: "Failed to refund deposit" },
      { status: 500 },
    );
  }
}
