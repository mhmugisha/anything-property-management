import sql from "@/app/api/utils/sql";
import { requireAdmin, writeAuditLog } from "@/app/api/utils/staff";
import { ensureInvoicesForLease } from "@/app/api/utils/invoices";
import { ensureInvoiceAccrualLedgerEntries } from "@/app/api/utils/invoices/invoiceAccrualLedger";
import { getAccountIdByCode } from "@/app/api/utils/accounting";
import { notifyAllAdminsAsync } from "@/app/api/utils/notifications";

const OPEN_ENDED_END_DATE = "2099-12-31";

function toNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return n;
}

export async function PUT(request, { params: { id } }) {
  const perm = await requireAdmin(request);
  if (!perm.ok) return Response.json(perm.body, { status: perm.status });

  try {
    const leaseId = toNumber(id);
    if (!leaseId) {
      return Response.json({ error: "Invalid lease id" }, { status: 400 });
    }

    const oldRows = await sql`
      SELECT *
      FROM leases
      WHERE id = ${leaseId}
      LIMIT 1
    `;

    const oldLease = oldRows?.[0] || null;
    if (!oldLease) {
      return Response.json({ error: "Lease not found" }, { status: 404 });
    }

    const body = await request.json();

    const unitId = toNumber(body?.unit_id);
    const startDate =
      typeof body?.start_date === "string" ? body.start_date.trim() : null;
    const rawEndDate =
      typeof body?.end_date === "string" ? body.end_date.trim() : "";
    const endDate = rawEndDate || OPEN_ENDED_END_DATE;
    const monthlyRent = toNumber(body?.monthly_rent);
    const currency =
      typeof body?.currency === "string" ? body.currency.trim() : null;
    // deposit_amount left out of the body = unchanged (it used to be nulled).
    const depositAmount =
      body?.deposit_amount === undefined
        ? oldLease.deposit_amount === null
          ? null
          : Number(oldLease.deposit_amount)
        : body?.deposit_amount === ""
          ? null
          : toNumber(body?.deposit_amount);

    // An ended lease's deposit was settled at termination (applied, refunded,
    // forfeited); changing the figure now would post GL against a closed
    // lease. Other fields on an ended lease save as before.
    if (
      oldLease.status !== "active" &&
      Number(depositAmount || 0) !== Number(oldLease.deposit_amount || 0)
    ) {
      return Response.json(
        {
          error: "This lease has ended; its deposit is settled.",
          code: "deposit_lease_ended",
        },
        { status: 409 },
      );
    }

    // Lowering the deposit here would change leases.deposit_amount with no GL
    // entry, so deposit_amount would stop matching the deposit held on 2200.
    // Reductions go through the deposit panel (refund / apply / reverse),
    // which post to the GL and reduce deposit_amount together.
    if (Number(depositAmount || 0) < Number(oldLease.deposit_amount || 0)) {
      return Response.json(
        {
          error:
            "To reduce a deposit, use Refund, Apply to invoice or Reverse on the deposit panel.",
          code: "deposit_reduction_blocked",
        },
        { status: 400 },
      );
    }

    if (!unitId || !startDate || !monthlyRent || !currency) {
      return Response.json(
        {
          error: "unit_id, start_date, monthly_rent, currency are required",
        },
        { status: 400 },
      );
    }

    // Validate unit exists
    const unitRows = await sql`
      SELECT u.id, u.status, u.property_id,
             p.management_fee_type, p.management_fee_percent, p.management_fee_fixed_amount,
             COALESCE(p.is_deleted, false) AS property_archived
      FROM units u
      LEFT JOIN properties p ON p.id = u.property_id
      WHERE u.id = ${unitId}
      LIMIT 1
    `;

    const unit = unitRows?.[0] || null;
    if (!unit || !unit.property_id) {
      return Response.json({ error: "Unit not found" }, { status: 404 });
    }

    // If changing unit, require the new unit to be vacant
    if (Number(unitId) !== Number(oldLease.unit_id)) {
      if (unit.property_archived) {
        return Response.json(
          {
            error: "This unit's property is archived and can't take new leases",
          },
          { status: 409 },
        );
      }

      if (unit.status !== "vacant") {
        return Response.json({ error: "Unit is not vacant" }, { status: 409 });
      }

      // Prevent overlap on new unit
      const overlap = await sql`
        SELECT id FROM leases
        WHERE unit_id = ${unitId}
          AND status = 'active'
          AND id <> ${leaseId}
          AND start_date <= ${endDate}::date
          AND end_date >= ${startDate}::date
        LIMIT 1
      `;

      if (overlap.length > 0) {
        return Response.json(
          {
            error:
              "This unit already has an active lease in the selected date range",
          },
          { status: 409 },
        );
      }
    }

    const oldDeposit = Number(oldLease.deposit_amount || 0);
    const newDeposit = Number(depositAmount || 0);
    const depositDiff = newDeposit - oldDeposit;

    // A raise posts Dr 1130 / Cr 2200 for the difference in the same
    // transaction as the lease update: if the GL row can't be written, the
    // whole save fails (no deposit_amount without its GL credit).
    let undepositedFundsId = null;
    let tenantDepositsPayableId = null;
    let tenantName = "Tenant";
    if (depositDiff > 0) {
      [undepositedFundsId, tenantDepositsPayableId] = await Promise.all([
        getAccountIdByCode("1130"),
        getAccountIdByCode("2200"),
      ]);
      if (!undepositedFundsId || !tenantDepositsPayableId) {
        return Response.json(
          {
            error:
              "Can't record the deposit increase: accounts 1130 Undeposited Funds / 2200 Tenant Deposits Payable are not set up. The lease was not saved.",
          },
          { status: 500 },
        );
      }
      const tenantRows = await sql`
        SELECT full_name FROM tenants WHERE id = ${oldLease.tenant_id} LIMIT 1
      `;
      tenantName = tenantRows?.[0]?.full_name || "Tenant";
    }
    const todayYmd = new Date().toISOString().slice(0, 10);

    let updatedRows;
    try {
      const [, rows] = await sql.transaction([
        sql(`SELECT id FROM leases WHERE id = $1 FOR UPDATE`, [leaseId]),
        sql(
          `WITH upd AS (
             UPDATE leases
             SET unit_id = $2,
                 start_date = $3::date,
                 end_date = $4::date,
                 monthly_rent = $5,
                 currency = $6::text,
                 -- Relative, and only when raised: a deposit action committed
                 -- since oldLease was read is never overwritten.
                 deposit_amount = CASE
                   WHEN $7::numeric > 0 THEN COALESCE(deposit_amount, 0) + $7::numeric
                   ELSE deposit_amount
                 END
             WHERE id = $1
               -- A raise only on a lease that is still active.
               AND ($7::numeric <= 0 OR status = 'active')
             RETURNING *
           ),
           deposit AS (
             INSERT INTO transactions (
               transaction_date, description, reference_number,
               debit_account_id, credit_account_id,
               amount, currency,
               created_by,
               property_id,
               source_type, source_id
             )
             SELECT
               $8::date, $9::text, 'SD-ADJ-' || u.id,
               $10::int, $11::int,
               $7::numeric, $6::text,
               $12::int,
               $13::int,
               'security_deposit_adjustment', u.id
             FROM upd u
             WHERE $7::numeric > 0
             RETURNING id
           )
           SELECT u.*, (SELECT COUNT(*) FROM deposit)::int AS deposits_posted
           FROM upd u`,
          [
            leaseId,
            unitId,
            startDate,
            endDate,
            monthlyRent,
            currency,
            depositDiff,
            todayYmd,
            `Security deposit adjustment - ${tenantName}`,
            undepositedFundsId,
            tenantDepositsPayableId,
            perm.staff.id,
            Number(unit.property_id),
          ],
        ),
      ]);
      updatedRows = rows;
    } catch (txError) {
      console.error("PUT /api/leases/[id]: lease + deposit transaction failed", txError);
      return Response.json(
        {
          error:
            depositDiff > 0
              ? "Could not save the lease and its deposit increase. Nothing was saved."
              : "Could not save the lease. Nothing was saved.",
        },
        { status: 500 },
      );
    }

    if (!updatedRows?.length) {
      // Only possible on a raise: the lease ended after it was read.
      return Response.json(
        {
          error: "This lease has ended; its deposit is settled.",
          code: "deposit_lease_ended",
        },
        { status: 409 },
      );
    }
    const { deposits_posted: _posted, ...lease } = updatedRows[0];

    // Sync rent back to unit
    await sql`
      UPDATE units
      SET monthly_rent_ugx = ${monthlyRent}
      WHERE id = ${unitId}
    `;

    // If unit changed, free old unit and occupy new unit
    if (Number(unitId) !== Number(oldLease.unit_id)) {
      await sql`UPDATE units SET status = 'vacant' WHERE id = ${oldLease.unit_id}`;
      await sql`UPDATE units SET status = 'occupied' WHERE id = ${unitId}`;
    }

    // Keep current and future rent invoices in sync (unit/property, amount).
    // Only updates from the current month onwards and only automatic rent invoices.
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth() + 1;

    await sql`
      UPDATE invoices
      SET unit_id = ${unitId},
          property_id = ${unit.property_id},
          currency = ${currency},
          commission_rate = 0,
          commission_amount = 0
      WHERE lease_id = ${leaseId}
        AND (
          invoice_year > ${currentYear}
          OR (invoice_year = ${currentYear} AND invoice_month >= ${currentMonth})
        )
        AND description LIKE 'Rent for:%'
    `;

    // Apply the new rent to current-month and future rent invoices that are
    // not fully paid (Option 2 scope). paid_amount is left untouched, so a
    // partially paid invoice keeps a balance of (new rent - paid).
    // Edit floor: skip any invoice whose live_applied (sum of allocations
    // against non-reversed, approved payments) exceeds the new rent. This
    // preserves the existing "skip, don't error" semantics of the bulk
    // path, and uses live_applied rather than paid_amount so drift in
    // paid_amount can't cause a legitimate reduction to be skipped.
    if (Number(monthlyRent) !== Number(oldLease.monthly_rent)) {
      await sql(
        `UPDATE invoices i
         SET amount = $1
         WHERE i.lease_id = $2
           AND COALESCE(i.is_deleted, false) = false
           AND i.status <> 'void'
           AND i.status <> 'paid'
           AND (i.invoice_year * 100 + i.invoice_month) >= $3
           AND i.description LIKE 'Rent for:%'
           AND $1 >= COALESCE((
             SELECT SUM(pia.amount_applied)
             FROM payment_invoice_allocations pia
             JOIN payments p ON p.id = pia.payment_id
             WHERE pia.invoice_id = i.id
               AND p.is_reversed = false
               AND COALESCE(p.approval_status, 'approved') = 'approved'
           ), 0)
           AND $1 >= i.paid_amount`,
        [monthlyRent, leaseId, currentYear * 100 + currentMonth],
      );
    }

    // Ensure invoices exist (handles newly extended date range up to current month)
    await ensureInvoicesForLease(leaseId);

    // Re-sync the landlord GL accrual (rent accrual + management fee) from
    // current invoice sums, same lifecycle as the reverse-invoice route.
    try {
      await ensureInvoiceAccrualLedgerEntries({ force: true, leaseId });
    } catch (syncErr) {
      console.error("Accrual sync after rent change failed:", syncErr);
      // Non-fatal — lease and invoice updates already succeeded
    }

    await writeAuditLog({
      staffId: perm.staff.id,
      action: "lease.update",
      entityType: "lease",
      entityId: leaseId,
      oldValues: oldLease,
      newValues: lease,
      ipAddress: perm.ipAddress,
    });

    // 🔔 Notify admins about lease update
    // Get tenant, unit, and property details for notification
    if (lease?.id) {
      const detailsRows = await sql`
        SELECT 
          t.full_name AS tenant_name,
          u.unit_number,
          p.property_name
        FROM leases l
        JOIN tenants t ON t.id = l.tenant_id
        JOIN units u ON u.id = l.unit_id
        JOIN properties p ON p.id = u.property_id
        WHERE l.id = ${leaseId}
        LIMIT 1
      `;

      const details = detailsRows?.[0];
      if (details) {
        // Determine what changed for a more specific message
        const changes = [];
        if (Number(unitId) !== Number(oldLease.unit_id)) {
          changes.push("unit changed");
        }
        if (Number(monthlyRent) !== Number(oldLease.monthly_rent)) {
          changes.push(
            `rent updated to ${currency} ${Number(monthlyRent).toLocaleString()}`,
          );
        }
        if (
          Number(depositAmount || 0) !== Number(oldLease.deposit_amount || 0)
        ) {
          changes.push("deposit adjusted");
        }

        const changeMsg = changes.length > 0 ? ` (${changes.join(", ")})` : "";

        notifyAllAdminsAsync({
          title: "Lease Updated",
          message: `Lease updated for ${details.tenant_name} in Unit ${details.unit_number} at ${details.property_name}${changeMsg}. Updated by ${perm.staff.full_name || "Staff"}`,
          type: "lease",
          reference_id: leaseId,
          reference_type: "lease",
        });
      }
    }

    return Response.json({ lease });
  } catch (error) {
    console.error("PUT /api/leases/[id] error", error);
    return Response.json({ error: "Failed to update lease" }, { status: 500 });
  }
}
