import sql from "@/app/api/utils/sql";
import { requireAdmin, writeAuditLog } from "@/app/api/utils/staff";
import {
  getAccountIdByCode,
  getLeaseDepositBalance,
} from "@/app/api/utils/accounting";
import { resolveAccountIntent } from "@/app/api/utils/cil/bindings";
import { getInvoiceLiveApplied } from "@/app/api/utils/payments/liveAllocations";
import {
  DEPOSIT_PAYMENT_METHOD,
  depositBalanceSql,
  loadLeaseForDeposit,
  parseActionDate,
  parseAmount,
  toNumber,
} from "@/app/api/utils/leases/deposit";

/**
 * POST /api/leases/[id]/deposit/apply
 * Pay (part of) one of this lease's invoices from its security deposit.
 *
 * Writes, in one statement:
 *   - payments row (payment_method 'security_deposit', approved)
 *   - payment_invoice_allocations row; invoices.paid_amount/status, the same
 *     way POST /api/payments (pay a specific invoice) does
 *   - GL: Dr 2200 Tenant Deposits Payable / Cr 1210 Tenant Receivable,
 *     source_type 'payment', source_id = payment id. Never Dr 1130, so it is
 *     never on the Undeposited Funds / Deposit Funds worklist.
 *   - leases.deposit_amount reduced by the amount.
 *
 * Reversing the payment (DELETE /api/payments/[id]) undoes all of it and adds
 * the amount back to leases.deposit_amount. No arrears-recovery fee is
 * created: deposits only pay invoices of this lease (lease_id set), and that
 * fee applies only to arrears invoices (lease_id IS NULL).
 *
 * Body: { invoice_id, amount, date? }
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

    const invoiceId = toNumber(body?.invoice_id);
    if (!invoiceId) {
      return Response.json({ error: "Choose an invoice" }, { status: 400 });
    }

    const amount = parseAmount(body?.amount);
    if (!amount) {
      return Response.json(
        { error: "Amount must be a positive whole number" },
        { status: 400 },
      );
    }

    const dateCheck = parseActionDate(body?.date);
    if (!dateCheck.ok) {
      return Response.json({ error: dateCheck.error }, { status: 400 });
    }
    const paymentDate = dateCheck.date;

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

    const invoiceRows = await sql`
      SELECT
        i.id, i.lease_id, i.tenant_id, i.property_id, i.amount, i.paid_amount,
        i.status, i.is_deleted, i.approval_status, i.currency, i.description,
        p.landlord_id
      FROM invoices i
      LEFT JOIN properties p ON p.id = i.property_id
      WHERE i.id = ${invoiceId}
      LIMIT 1
    `;
    const invoice = invoiceRows?.[0] || null;
    if (!invoice) {
      return Response.json({ error: "Invoice not found" }, { status: 404 });
    }
    if (Number(invoice.lease_id) !== leaseId) {
      return Response.json(
        { error: "A deposit can only pay an invoice of the same lease" },
        { status: 400 },
      );
    }
    if (invoice.is_deleted === true || invoice.status === "void") {
      return Response.json(
        { error: "This invoice is void or deleted" },
        { status: 409 },
      );
    }
    if ((invoice.approval_status || "approved") !== "approved") {
      return Response.json(
        { error: "This invoice is not approved yet" },
        { status: 409 },
      );
    }

    // Outstanding uses the larger of paid_amount and live allocations, so
    // drift in paid_amount can never let the invoice be over-paid.
    const liveApplied = await getInvoiceLiveApplied(invoiceId);
    const paid = Math.max(Number(invoice.paid_amount || 0), liveApplied);
    const outstanding = Number(invoice.amount || 0) - paid;
    if (invoice.status === "paid" || outstanding <= 0) {
      return Response.json(
        { error: "This invoice is already fully paid" },
        { status: 409 },
      );
    }
    if (amount > outstanding) {
      return Response.json(
        {
          error: `Amount (${amount.toLocaleString()}) exceeds the invoice outstanding (${outstanding.toLocaleString()})`,
          outstanding,
        },
        { status: 400 },
      );
    }

    const held = await getLeaseDepositBalance(leaseId);
    if (amount > held) {
      return Response.json(
        {
          error: `Amount (${amount.toLocaleString()}) exceeds the deposit held for this lease (${held.toLocaleString()})`,
          held,
        },
        { status: 400 },
      );
    }

    const depositAcctId = await getAccountIdByCode("2200");
    const recvRes = await resolveAccountIntent("tenant_receivable");
    const receivableAcctId = recvRes.ok ? Number(recvRes.accountId) : null;
    if (!depositAcctId || !receivableAcctId) {
      return Response.json(
        {
          error:
            "Accounting accounts not set up (2200 Tenant Deposits Payable / 1210 Tenant Receivable)",
        },
        { status: 500 },
      );
    }

    const propertyId =
      toNumber(invoice.property_id) || toNumber(lease.property_id);
    const landlordId = toNumber(invoice.landlord_id);
    const reference = `SD-APPLY-${leaseId}-${invoiceId}`;
    const tenantName = lease.tenant_name || "Tenant";
    const paymentDescription = invoice.description || "Paid from security deposit";
    const glDescription = `Security deposit applied - ${tenantName} - ${invoice.description || `Invoice #${invoiceId}`}`;

    // Live allocations on the invoice (same definition as
    // getInvoiceLiveApplied), re-read inside the statement.
    const liveSql = `COALESCE((
      SELECT SUM(pia.amount_applied)
      FROM payment_invoice_allocations pia
      JOIN payments lp ON lp.id = pia.payment_id
      WHERE pia.invoice_id = i.id
        AND lp.is_reversed = false
        AND COALESCE(lp.approval_status, 'approved') = 'approved'
    ), 0)`;

    // Statements 1-2 lock the lease and invoice; statement 3 re-checks every
    // guard on a snapshot taken after the locks and writes all rows or none.
    const [, , rows] = await sql.transaction([
      sql(`SELECT id FROM leases WHERE id = $1 FOR UPDATE`, [leaseId]),
      sql(`SELECT id FROM invoices WHERE id = $1 FOR UPDATE`, [invoiceId]),
      sql(
        `WITH ok AS (
           SELECT 1
           FROM leases l
           JOIN invoices i ON i.id = $2::int
           WHERE l.id = $1::int
             AND l.status = 'active'
             AND i.lease_id = $1::int
             AND COALESCE(i.is_deleted, false) = false
             AND COALESCE(i.status, '') NOT IN ('void', 'paid')
             AND COALESCE(i.approval_status, 'approved') = 'approved'
             AND i.amount - GREATEST(COALESCE(i.paid_amount, 0), ${liveSql}) >= $3::numeric
             AND ${depositBalanceSql("$4::int", "$1::int")} >= $3::numeric
         ),
         new_payment AS (
           INSERT INTO payments (
             lease_id, tenant_id, property_id,
             payment_date, amount, currency, payment_method,
             reference_number,
             recorded_by, notes,
             period_month, period_year,
             description,
             approval_status, approved_by, approved_at
           )
           SELECT
             $1::int, i.tenant_id, $5::int,
             $6::date, $3::numeric, COALESCE(i.currency, 'UGX'), '${DEPOSIT_PAYMENT_METHOD}',
             $7::text,
             $8::int, 'Paid from security deposit',
             NULL, NULL,
             $9::text,
             'approved', $8::int, now()
           FROM invoices i
           WHERE i.id = $2::int
             AND EXISTS (SELECT 1 FROM ok)
           RETURNING *
         ),
         new_allocation AS (
           INSERT INTO payment_invoice_allocations (payment_id, invoice_id, amount_applied)
           SELECT id, $2::int, $3::numeric FROM new_payment
           RETURNING id
         ),
         updated_invoice AS (
           UPDATE invoices
           SET paid_amount = paid_amount + $3::numeric,
               status = CASE
                 WHEN (paid_amount + $3::numeric) >= amount THEN 'paid'
                 ELSE 'open'
               END
           WHERE id = $2::int
             AND EXISTS (SELECT 1 FROM new_payment)
           RETURNING id, amount, paid_amount, status
         ),
         gl AS (
           INSERT INTO transactions (
             transaction_date, description, reference_number,
             debit_account_id, credit_account_id,
             amount, currency, created_by,
             landlord_id, property_id,
             source_type, source_id,
             approval_status, approved_by, approved_at
           )
           SELECT
             $6::date, $10::text, $7::text,
             $4::int, $11::int,
             $3::numeric, np.currency, $8::int,
             $12::int, $5::int,
             'payment', np.id,
             'approved', $8::int, now()
           FROM new_payment np
           RETURNING id
         ),
         upd_lease AS (
           UPDATE leases
           SET deposit_amount = GREATEST(0, COALESCE(deposit_amount, 0) - $3::numeric)
           WHERE id = $1::int
             AND EXISTS (SELECT 1 FROM new_payment)
           RETURNING deposit_amount
         )
         SELECT
           (SELECT row_to_json(p) FROM new_payment p) AS payment,
           (SELECT row_to_json(u) FROM updated_invoice u) AS invoice,
           (SELECT id FROM new_allocation) AS allocation_id,
           (SELECT id FROM gl) AS transaction_id,
           (SELECT deposit_amount FROM upd_lease) AS deposit_amount`,
        [
          leaseId,
          invoiceId,
          amount,
          depositAcctId,
          propertyId,
          paymentDate,
          reference,
          perm.staff.id,
          paymentDescription,
          glDescription,
          receivableAcctId,
          landlordId,
        ],
      ),
    ]);

    const result = rows?.[0] || {};
    if (!result.payment || !result.transaction_id) {
      return Response.json(
        {
          error:
            "The lease, invoice or deposit changed while you were working. Reload and try again.",
        },
        { status: 409 },
      );
    }

    const heldAfter = await getLeaseDepositBalance(leaseId);

    await writeAuditLog({
      staffId: perm.staff.id,
      action: "lease.deposit.apply",
      entityType: "lease",
      entityId: leaseId,
      oldValues: {
        deposit_amount: Number(lease.deposit_amount || 0),
        deposit_held: held,
        invoice: {
          id: invoiceId,
          amount: Number(invoice.amount || 0),
          paid_amount: Number(invoice.paid_amount || 0),
          status: invoice.status,
        },
      },
      newValues: {
        amount,
        date: paymentDate,
        invoice_id: invoiceId,
        payment_id: Number(result.payment.id),
        allocation_id: Number(result.allocation_id),
        transaction_id: Number(result.transaction_id),
        debit_account_id: depositAcctId,
        credit_account_id: receivableAcctId,
        reference_number: reference,
        invoice: result.invoice,
        deposit_amount: Number(result.deposit_amount || 0),
        deposit_held: heldAfter,
      },
      ipAddress: perm.ipAddress,
    });

    return Response.json({
      ok: true,
      payment: result.payment,
      invoice: result.invoice,
      transaction_id: Number(result.transaction_id),
      deposit_amount: Number(result.deposit_amount || 0),
      deposit_held: heldAfter,
    });
  } catch (error) {
    console.error("POST /api/leases/[id]/deposit/apply error", error);
    return Response.json(
      { error: "Failed to apply deposit to invoice" },
      { status: 500 },
    );
  }
}
