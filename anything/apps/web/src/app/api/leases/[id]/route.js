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

    const updatedRows = await sql`
      UPDATE leases
      SET unit_id = ${unitId},
          start_date = ${startDate}::date,
          end_date = ${endDate}::date,
          monthly_rent = ${monthlyRent},
          currency = ${currency},
          -- Relative, and only when raised: a deposit action committed since
          -- oldLease was read is never overwritten.
          deposit_amount = CASE
            WHEN ${Number(depositAmount || 0) - Number(oldLease.deposit_amount || 0)}::numeric > 0
              THEN COALESCE(deposit_amount, 0) + ${Number(depositAmount || 0) - Number(oldLease.deposit_amount || 0)}::numeric
            ELSE deposit_amount
          END
      WHERE id = ${leaseId}
      RETURNING *
    `;

    const lease = updatedRows?.[0] || null;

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

    // NEW: Post security deposit difference accounting transaction if deposit_amount changed
    const oldDeposit = Number(oldLease.deposit_amount || 0);
    const newDeposit = Number(depositAmount || 0);
    const depositDiff = newDeposit - oldDeposit;

    if (depositDiff > 0) {
      try {
        const undepositedFundsId = await getAccountIdByCode("1130");
        const tenantDepositsPayableId = await getAccountIdByCode("2200");

        if (undepositedFundsId && tenantDepositsPayableId) {
          // Get tenant name
          const tenantRows = await sql`
            SELECT full_name FROM tenants WHERE id = ${oldLease.tenant_id} LIMIT 1
          `;
          const tenantName = tenantRows?.[0]?.full_name || "Tenant";
          const depositDescription = `Security deposit adjustment - ${tenantName}`;
          const todayYmd = new Date().toISOString().slice(0, 10);

          await sql`
            INSERT INTO transactions (
              transaction_date, description, reference_number,
              debit_account_id, credit_account_id,
              amount, currency,
              created_by,
              source_type, source_id
            )
            VALUES (
              ${todayYmd}::date, ${depositDescription}, ${`SD-ADJ-${leaseId}`},
              ${undepositedFundsId}, ${tenantDepositsPayableId},
              ${depositDiff}, ${currency},
              ${perm.staff.id},
              'security_deposit_adjustment', ${leaseId}
            )
          `;
        }
      } catch (depositError) {
        console.error(
          "Failed to post security deposit adjustment transaction; continuing",
          depositError,
        );
      }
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
