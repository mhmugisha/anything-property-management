import sql from "@/app/api/utils/sql";
import { getStaffContext, hasPermission } from "@/app/api/utils/staff";
import {
  getAccountIdByCode,
  getLeaseDepositBalance,
} from "@/app/api/utils/accounting";
import {
  DEPOSIT_RECEIPT_SOURCE_TYPES,
  isPanelRefundReference,
  toNumber,
} from "@/app/api/utils/leases/deposit";

/**
 * GET /api/leases/[id]/deposit
 * Security deposit panel data. Everyone with the tenants permission gets the
 * held figure (GL, getLeaseDepositBalance). Admins also get what the three
 * actions need: receipt rows (for Reverse), open invoices of this lease (for
 * Apply), cash/bank accounts (for Refund) and refunds (for Undo; only a
 * refund made from the panel can be undone, never the termination refund).
 */
export async function GET(request, { params: { id } }) {
  const { session, staff, permissions } = await getStaffContext(request);
  if (!session) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const isAdmin = !!staff && staff.is_active !== false && staff.role_name === "Admin";
  const canView =
    isAdmin ||
    (!!staff && staff.is_active !== false && hasPermission(permissions, "tenants"));
  if (!canView) {
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    const leaseId = toNumber(id);
    if (!leaseId) {
      return Response.json({ error: "Invalid lease id" }, { status: 400 });
    }

    const leaseRows = await sql`
      SELECT id, status, currency, deposit_amount
      FROM leases
      WHERE id = ${leaseId}
      LIMIT 1
    `;
    const lease = leaseRows?.[0];
    if (!lease) {
      return Response.json({ error: "Lease not found" }, { status: 404 });
    }

    const held = await getLeaseDepositBalance(leaseId);

    const payload = {
      lease_id: leaseId,
      status: lease.status,
      currency: lease.currency || "UGX",
      deposit_amount: Number(lease.deposit_amount || 0),
      held,
      is_admin: isAdmin,
    };

    if (!isAdmin) return Response.json(payload);

    const depositAcctId = await getAccountIdByCode("2200");

    const [receiptRows, invoiceRows, accountRows, refundRows] = await Promise.all([
      depositAcctId
        ? sql(
            `SELECT id, transaction_date, amount, reference_number, description,
                    source_type,
                    (deposited_by_transaction_id IS NOT NULL) AS banked
             FROM transactions
             WHERE source_id = $1::int
               AND source_type = ANY($2::text[])
               AND credit_account_id = $3::int
               AND COALESCE(is_deleted, false) = false
             ORDER BY transaction_date ASC, id ASC`,
            [leaseId, DEPOSIT_RECEIPT_SOURCE_TYPES, depositAcctId],
          )
        : Promise.resolve([]),
      sql(
        `SELECT i.id, i.invoice_month, i.invoice_year, i.invoice_date,
                i.description, i.amount,
                GREATEST(COALESCE(i.paid_amount, 0), COALESCE(la.live, 0)) AS paid
         FROM invoices i
         LEFT JOIN LATERAL (
           SELECT SUM(pia.amount_applied) AS live
           FROM payment_invoice_allocations pia
           JOIN payments p ON p.id = pia.payment_id
           WHERE pia.invoice_id = i.id
             AND p.is_reversed = false
             AND COALESCE(p.approval_status, 'approved') = 'approved'
         ) la ON true
         WHERE i.lease_id = $1::int
           AND COALESCE(i.is_deleted, false) = false
           AND COALESCE(i.status, '') NOT IN ('void', 'paid')
           AND COALESCE(i.approval_status, 'approved') = 'approved'
           AND i.amount - GREATEST(COALESCE(i.paid_amount, 0), COALESCE(la.live, 0)) > 0
         ORDER BY i.invoice_year ASC, i.invoice_month ASC, i.id ASC`,
        [leaseId],
      ),
      sql`
        SELECT id, account_code, account_name
        FROM chart_of_accounts
        WHERE account_type = 'Asset'
          AND is_cash_bank = true
          AND COALESCE(is_active, true) = true
          AND COALESCE(manual_posting_locked, false) = false
        ORDER BY account_code ASC
      `,
      depositAcctId
        ? sql(
            `SELECT id, transaction_date, amount, reference_number, description
             FROM transactions
             WHERE source_id = $1::int
               AND source_type = 'security_deposit_refund'
               AND debit_account_id = $2::int
               AND COALESCE(is_deleted, false) = false
             ORDER BY transaction_date ASC, id ASC`,
            [leaseId, depositAcctId],
          )
        : Promise.resolve([]),
    ]);

    payload.receipts = (receiptRows || []).map((r) => ({
      id: Number(r.id),
      transaction_date: r.transaction_date,
      amount: Number(r.amount || 0),
      reference_number: r.reference_number || null,
      description: r.description || null,
      source_type: r.source_type,
      banked: r.banked === true,
    }));

    payload.open_invoices = (invoiceRows || []).map((r) => {
      const amount = Number(r.amount || 0);
      const paid = Number(r.paid || 0);
      return {
        id: Number(r.id),
        invoice_month: Number(r.invoice_month),
        invoice_year: Number(r.invoice_year),
        invoice_date: r.invoice_date,
        description: r.description || null,
        amount,
        outstanding: amount - paid,
      };
    });

    payload.refunds = (refundRows || []).map((r) => ({
      id: Number(r.id),
      transaction_date: r.transaction_date,
      amount: Number(r.amount || 0),
      reference_number: r.reference_number || null,
      description: r.description || null,
      can_undo:
        lease.status === "active" &&
        isPanelRefundReference(r.reference_number, leaseId),
    }));

    payload.cash_accounts = (accountRows || []).map((a) => ({
      id: Number(a.id),
      account_code: a.account_code,
      account_name: a.account_name,
    }));

    return Response.json(payload);
  } catch (error) {
    console.error("GET /api/leases/[id]/deposit error", error);
    return Response.json(
      { error: "Failed to load deposit" },
      { status: 500 },
    );
  }
}
