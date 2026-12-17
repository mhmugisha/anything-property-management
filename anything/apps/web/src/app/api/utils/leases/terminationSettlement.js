import sql from "@/app/api/utils/sql";
import { getInvoiceLiveAppliedPayments } from "@/app/api/utils/payments/liveAllocations";
import { invoiceLabel } from "@/utils/terminationSettlement";
import { invoiceAppliedAmount } from "@/utils/terminationLaterPaid";

/**
 * Server side of the "settle everything at termination" rule. Shared by
 * termination-summary (what the modal shows) and end-lease (the gate), so
 * both see the same invoice set and the same credit figure.
 */

// This lease's invoices up to the termination month that still have money
// owing. `lease` / `termYM` are SQL expressions. Used for the list and, in
// end-lease, for the in-transaction "every invoice decided" guard.
export function preTerminationUnpaidWhere(lease, termYM) {
  return `lease_id = ${lease}
    AND invoice_year * 100 + invoice_month <= ${termYM}
    AND (amount - paid_amount) > 0
    AND status NOT IN ('void', 'paid')
    AND COALESCE(is_deleted, false) = false`;
}

export async function loadPreTerminationUnpaidInvoices(leaseId, termYM) {
  const rows = await sql(
    `SELECT id, invoice_date, invoice_month, invoice_year, amount, paid_amount,
            (amount - paid_amount) AS outstanding, description, status
     FROM invoices
     WHERE ${preTerminationUnpaidWhere("$1::int", "$2::int")}
     ORDER BY invoice_year ASC, invoice_month ASC, id ASC`,
    [leaseId, termYM],
  );
  return (rows || []).map((r) => ({
    id: Number(r.id),
    invoice_date: r.invoice_date,
    invoice_month: Number(r.invoice_month),
    invoice_year: Number(r.invoice_year),
    amount: Number(r.amount || 0),
    paid_amount: Number(r.paid_amount || 0),
    outstanding: Number(r.outstanding || 0),
    description: r.description,
    status: r.status,
  }));
}

/**
 * SQL scalar: the tenant's credit at one property, the same figure as
 * getPropertyPrepaymentBalance (utils/payments/tenantCredit.js):
 *   max(0, Σ unapplied of approved, non-reversed payments at the property
 *          − Σ prepayment_refund / prepayment_writeoff rows for the
 *            tenant's leases there)
 * Keep the two in step. `tenant` / `property` are SQL expressions.
 */
export function propertyCreditSql(tenant, property) {
  return `GREATEST(0, ROUND(
    COALESCE((
      SELECT SUM(x.unapplied) FROM (
        SELECT p.amount - COALESCE(SUM(pia.amount_applied), 0) AS unapplied
        FROM payments p
        LEFT JOIN payment_invoice_allocations pia ON pia.payment_id = p.id
        WHERE COALESCE(p.is_reversed, false) = false
          AND COALESCE(p.approval_status, 'approved') = 'approved'
          AND p.tenant_id = ${tenant}
          AND p.property_id = ${property}
        GROUP BY p.id
        HAVING (p.amount - COALESCE(SUM(pia.amount_applied), 0)) > 0
      ) x
    ), 0)
    - COALESCE((
      SELECT SUM(ct.amount)
      FROM transactions ct
      JOIN leases cl ON cl.id = ct.source_id
      JOIN units cu ON cu.id = cl.unit_id
      WHERE ct.source_type IN ('prepayment_refund', 'prepayment_writeoff')
        AND COALESCE(ct.is_deleted, false) = false
        AND cl.tenant_id = ${tenant}
        AND cu.property_id = ${property}
    ), 0)
  , 2))`;
}

// This lease's invoices dated AFTER the termination month that have money on
// them (paid_amount or live allocations, same live definition as
// getInvoiceLiveApplied). A backdated termination is blocked while any exist.
// `lease` / `termYM` are SQL expressions; the invoice alias is `i`.
export function laterPaidWhere(lease, termYM) {
  return `i.lease_id = ${lease}
    AND i.invoice_year * 100 + i.invoice_month > ${termYM}
    AND COALESCE(i.status, '') <> 'void'
    AND COALESCE(i.is_deleted, false) = false
    AND COALESCE(i.approval_status, 'approved') = 'approved'
    AND GREATEST(COALESCE(i.paid_amount, 0), ${LATER_LIVE_APPLIED_SQL}) > 0`;
}

const LATER_LIVE_APPLIED_SQL = `COALESCE((
  SELECT SUM(pia.amount_applied)
  FROM payment_invoice_allocations pia
  JOIN payments lp ON lp.id = pia.payment_id
  WHERE pia.invoice_id = i.id
    AND lp.is_reversed = false
    AND COALESCE(lp.approval_status, 'approved') = 'approved'
), 0)`;

/**
 * The blocking later invoices, each with the live payments applied to it
 * (the same listing the invoice void guard returns in its 409).
 */
export async function loadLaterPaidInvoices(leaseId, termYM) {
  const rows = await sql(
    `SELECT i.id, i.description, i.invoice_month, i.invoice_year,
            i.amount, i.paid_amount, ${LATER_LIVE_APPLIED_SQL} AS live_applied
     FROM invoices i
     WHERE ${laterPaidWhere("$1::int", "$2::int")}
     ORDER BY i.invoice_year ASC, i.invoice_month ASC, i.id ASC`,
    [leaseId, termYM],
  );
  return Promise.all(
    (rows || []).map(async (r) => {
      const inv = {
        id: Number(r.id),
        description: r.description || null,
        invoice_month: Number(r.invoice_month),
        invoice_year: Number(r.invoice_year),
        amount: Number(r.amount || 0),
        paid_amount: Number(r.paid_amount || 0),
        live_applied: Number(r.live_applied || 0),
      };
      return {
        ...inv,
        label: invoiceLabel(inv),
        applied: invoiceAppliedAmount(inv),
        payments: await getInvoiceLiveAppliedPayments(inv.id),
      };
    }),
  );
}
