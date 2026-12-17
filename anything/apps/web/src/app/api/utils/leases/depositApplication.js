import sql from "@/app/api/utils/sql";
import {
  DEPOSIT_PAYMENT_METHOD,
  depositBalanceSql,
} from "@/app/api/utils/leases/depositBalanceSql";

/**
 * Shared by POST /api/leases/[id]/deposit/apply and end-lease (termination
 * applies the deposit to unpaid rent first).
 */

// Text the guard statements put in the error they raise. Callers match it.
export const DEPOSIT_GUARD_TAG = "DEPOSIT_GUARD_FAILED";

export function isDepositGuardError(error) {
  return String(error?.message || "").includes(DEPOSIT_GUARD_TAG);
}

// The label a guard was built with (guardSql's second argument), or null.
export function depositGuardLabel(error) {
  const m = String(error?.message || "").match(
    new RegExp(`${DEPOSIT_GUARD_TAG}:([A-Za-z0-9_]+):`),
  );
  return m ? m[1] : null;
}

/**
 * SQL that raises an error (and so rolls back the whole sql.transaction)
 * unless `condition` is true. The neon transaction is non-interactive, so a
 * guard that only "writes nothing" cannot stop the later statements; this one
 * aborts them. The failing branch casts a data-dependent string to int, so the
 * planner cannot fold it and it only runs when the condition is false.
 *
 * `leaseParam` is a placeholder such as "$1::int" naming the lease.
 */
export function guardSql(condition, label, leaseParam) {
  return `SELECT CASE WHEN (${condition}) THEN 1 ELSE (
    SELECT ('${DEPOSIT_GUARD_TAG}:${label}:' || COUNT(*)::text)::int
    FROM leases WHERE id = ${leaseParam}
  ) END AS guard`;
}

/**
 * Reference unique among GL rows: base, else base-2, base-3, …
 * `baseParam` is a text placeholder such as "$7::text".
 */
export function uniqueReferenceSql(baseParam) {
  return `SELECT CASE
    WHEN NOT EXISTS (SELECT 1 FROM transactions WHERE reference_number = ${baseParam})
      THEN ${baseParam}
    ELSE ${baseParam} || '-' || (
      SELECT COUNT(*) + 1 FROM transactions
      WHERE reference_number = ${baseParam}
         OR reference_number LIKE ${baseParam} || '-%'
    )::text
  END AS r`;
}

// Live allocations on invoice `i` (same definition as getInvoiceLiveApplied).
export const INVOICE_LIVE_APPLIED_SQL = `COALESCE((
  SELECT SUM(pia.amount_applied)
  FROM payment_invoice_allocations pia
  JOIN payments lp ON lp.id = pia.payment_id
  WHERE pia.invoice_id = i.id
    AND lp.is_reversed = false
    AND COALESCE(lp.approval_status, 'approved') = 'approved'
), 0)`;

/**
 * One statement that pays (part of) one invoice of the lease from its
 * security deposit:
 *   - payments row (payment_method 'security_deposit', approved), reference
 *     SD-APPLY-{lease}-{invoice}[-n], unique among GL rows
 *   - payment_invoice_allocations row; invoices.paid_amount/status
 *   - GL: Dr 2200 / Cr 1210 (tenant receivable), source_type 'payment',
 *     source_id = payment id, landlord_id and property_id set
 *   - leases.deposit_amount reduced by the amount
 * Every guard (lease active, invoice of this lease, open and approved,
 * outstanding and deposit held both >= amount) is re-checked on a snapshot
 * taken after the caller's locks. When a guard fails nothing is written and
 * the row comes back with payment = null, unless `strict`, in which case the
 * statement raises (isDepositGuardError) and the transaction rolls back.
 *
 * Descriptions get " (reference)" appended in SQL, since the reference is
 * only known there.
 */
export function depositApplicationStatement({
  leaseId,
  invoiceId,
  amount,
  depositAcctId,
  receivableAcctId,
  propertyId,
  landlordId,
  date,
  staffId,
  paymentDescription,
  glDescription,
  strict = false,
}) {
  const baseRef = `SD-APPLY-${leaseId}-${invoiceId}`;
  const text = `WITH ok AS (
       SELECT 1
       FROM leases l
       JOIN invoices i ON i.id = $2::int
       WHERE l.id = $1::int
         AND l.status = 'active'
         AND i.lease_id = $1::int
         AND COALESCE(i.is_deleted, false) = false
         AND COALESCE(i.status, '') NOT IN ('void', 'paid')
         AND COALESCE(i.approval_status, 'approved') = 'approved'
         AND i.amount - GREATEST(COALESCE(i.paid_amount, 0), ${INVOICE_LIVE_APPLIED_SQL}) >= $3::numeric
         AND ${depositBalanceSql("$4::int", "$1::int")} >= $3::numeric
     ),
     ref AS (${uniqueReferenceSql("$7::text")}),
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
         ref.r,
         $8::int, 'Paid from security deposit (' || ref.r || ')',
         NULL, NULL,
         $9::text || ' (' || ref.r || ')',
         'approved', $8::int, now()
       FROM invoices i CROSS JOIN ref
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
         $6::date, $10::text || ' (' || np.reference_number || ')', np.reference_number,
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
       (SELECT deposit_amount FROM upd_lease) AS deposit_amount${
         strict
           ? `,
       (CASE WHEN EXISTS (SELECT 1 FROM ok) THEN 1 ELSE (
         SELECT ('${DEPOSIT_GUARD_TAG}:apply:' || COUNT(*)::text)::int
         FROM leases WHERE id = $1::int
       ) END) AS guard`
           : ""
       }`;

  return sql(text, [
    leaseId,
    invoiceId,
    amount,
    depositAcctId,
    propertyId,
    date,
    baseRef,
    staffId,
    paymentDescription,
    glDescription,
    receivableAcctId,
    landlordId,
  ]);
}

/**
 * This lease's invoices the deposit may pay at termination: not void, not
 * deleted, approved, dated up to the termination month (later ones are voided
 * by end-lease), outstanding > 0 using max(paid_amount, live allocations).
 * Oldest first. Used by termination-summary (proposal) and end-lease
 * (re-validation), so both see the same set.
 */
export async function loadDepositEligibleInvoices(leaseId, termYM) {
  const rows = await sql(
    `SELECT i.id, i.invoice_month, i.invoice_year, i.invoice_date,
            i.description, i.amount, i.property_id,
            p.landlord_id,
            i.amount - GREATEST(COALESCE(i.paid_amount, 0), ${INVOICE_LIVE_APPLIED_SQL}) AS outstanding
     FROM invoices i
     LEFT JOIN properties p ON p.id = i.property_id
     WHERE i.lease_id = $1::int
       AND COALESCE(i.is_deleted, false) = false
       AND COALESCE(i.status, '') NOT IN ('void', 'paid')
       AND COALESCE(i.approval_status, 'approved') = 'approved'
       AND i.invoice_year * 100 + i.invoice_month <= $2::int
       AND i.amount - GREATEST(COALESCE(i.paid_amount, 0), ${INVOICE_LIVE_APPLIED_SQL}) > 0
     ORDER BY i.invoice_year ASC, i.invoice_month ASC, i.id ASC`,
    [leaseId, termYM],
  );
  return (rows || []).map((r) => ({
    id: Number(r.id),
    invoice_month: Number(r.invoice_month),
    invoice_year: Number(r.invoice_year),
    invoice_date: r.invoice_date,
    description: r.description || null,
    amount: Number(r.amount || 0),
    outstanding: Number(r.outstanding || 0),
    property_id: r.property_id === null ? null : Number(r.property_id),
    landlord_id: r.landlord_id === null ? null : Number(r.landlord_id),
  }));
}
