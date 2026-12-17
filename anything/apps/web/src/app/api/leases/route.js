import sql from "@/app/api/utils/sql";
import {
  requireAdmin,
  requirePermission,
  writeAuditLog,
} from "@/app/api/utils/staff";
import { ensureInvoicesForLease } from "@/app/api/utils/invoices";
import { getAccountIdByCode } from "@/app/api/utils/accounting";
import { notifyAllAdminsAsync } from "@/app/api/utils/notifications";

const OPEN_ENDED_END_DATE = "2099-12-31";

function toNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  if (Number.isNaN(n)) return null;
  return n;
}

export async function POST(request) {
  // Admin only: creating a live lease is never self-service for non-admins.
  const perm = await requireAdmin(request);
  if (!perm.ok) return Response.json(perm.body, { status: perm.status });

  try {
    const body = await request.json();

    const unitId = toNumber(body?.unit_id);
    const tenantId = toNumber(body?.tenant_id);
    const startDate = (body?.start_date || "").trim();
    const rawEndDate = (body?.end_date || "").trim();
    const endDate = rawEndDate || OPEN_ENDED_END_DATE;
    const monthlyRent = toNumber(body?.monthly_rent);
    const currency = "UGX"; // Hardcoded to UGX only
    const depositAmount = toNumber(body?.deposit_amount);
    const billingDay = toNumber(body?.billing_day) || 1;
    const autoRenew = body?.auto_renew === true;

    if (!unitId || !tenantId || !startDate || !monthlyRent) {
      return Response.json(
        {
          error: "unit_id, tenant_id, start_date, monthly_rent are required",
        },
        { status: 400 },
      );
    }

    // Archived (decommissioned) properties don't take new leases.
    const archivedRows = await sql`
      SELECT 1
      FROM units u
      JOIN properties p ON p.id = u.property_id
      WHERE u.id = ${unitId} AND COALESCE(p.is_deleted, false) = true
    `;
    if (archivedRows.length > 0) {
      return Response.json(
        { error: "This unit's property is archived and can't take new leases" },
        { status: 409 },
      );
    }

    // Prevent double assignment: overlapping active lease on same unit
    const overlap = await sql`
      SELECT id FROM leases
      WHERE unit_id = ${unitId}
        AND status = 'active'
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

    // The deposit GL row is written in the same transaction as the lease: if
    // it cannot be posted, nothing is saved (no lease whose deposit_amount
    // has no matching 2200 credit).
    const postDeposit = !!depositAmount && depositAmount > 0;
    let undepositedFundsId = null;
    let tenantDepositsPayableId = null;
    let tenantName = "Tenant";
    if (postDeposit) {
      [undepositedFundsId, tenantDepositsPayableId] = await Promise.all([
        getAccountIdByCode("1130"),
        getAccountIdByCode("2200"),
      ]);
      if (!undepositedFundsId || !tenantDepositsPayableId) {
        return Response.json(
          {
            error:
              "Can't record the security deposit: accounts 1130 Undeposited Funds / 2200 Tenant Deposits Payable are not set up. The lease was not saved.",
          },
          { status: 500 },
        );
      }
      const tenantRows = await sql`
        SELECT full_name FROM tenants WHERE id = ${tenantId} LIMIT 1
      `;
      tenantName = tenantRows?.[0]?.full_name || "Tenant";
    }
    const todayYmd = new Date().toISOString().slice(0, 10);

    let lease = null;
    try {
      const [created] = await sql.transaction([
        sql(
          `WITH new_lease AS (
             INSERT INTO leases (
               unit_id, tenant_id, start_date, end_date, monthly_rent, currency,
               deposit_amount, deposit_paid, billing_day, auto_renew, status, created_by
             )
             VALUES ($1, $2, $3::date, $4::date, $5, $6, $7, 0, $8, $9, 'active', $10)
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
               $11::date, $12::text, 'SD-' || l.id,
               $13::int, $14::int,
               l.deposit_amount, l.currency,
               $10::int,
               u.property_id,
               'security_deposit', l.id
             FROM new_lease l
             LEFT JOIN units u ON u.id = l.unit_id
             WHERE $15::boolean AND COALESCE(l.deposit_amount, 0) > 0
             RETURNING id
           )
           SELECT l.*, (SELECT COUNT(*) FROM deposit)::int AS deposits_posted
           FROM new_lease l`,
          [
            unitId,
            tenantId,
            startDate,
            endDate,
            monthlyRent,
            currency,
            depositAmount,
            billingDay,
            autoRenew,
            perm.staff.id,
            todayYmd,
            `Security deposit - ${tenantName}`,
            undepositedFundsId,
            tenantDepositsPayableId,
            postDeposit,
          ],
        ),
        sql(`UPDATE units SET status = 'occupied' WHERE id = $1`, [unitId]),
      ]);
      const row = created?.[0] || null;
      if (row) {
        const { deposits_posted: _posted, ...leaseRow } = row;
        lease = leaseRow;
      }
    } catch (txError) {
      console.error("POST /api/leases: lease + deposit transaction failed", txError);
      return Response.json(
        {
          error: postDeposit
            ? "Could not save the lease and its security deposit. Nothing was saved."
            : "Could not save the lease. Nothing was saved.",
        },
        { status: 500 },
      );
    }

    // Ensure invoices exist for this lease (creates current month invoice + any missing)
    if (lease?.id) {
      await ensureInvoicesForLease(lease.id);
    }

    await writeAuditLog({
      staffId: perm.staff.id,
      action: "lease.create",
      entityType: "lease",
      entityId: lease?.id || null,
      oldValues: null,
      newValues: lease,
      ipAddress: perm.ipAddress,
    });

    // 🔔 Notify admins about new lease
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
        WHERE l.id = ${lease.id}
        LIMIT 1
      `;

      const details = detailsRows?.[0];
      if (details) {
        notifyAllAdminsAsync({
          title: "New Lease Created",
          message: `New lease created for ${details.tenant_name} in Unit ${details.unit_number} at ${details.property_name} - ${currency} ${Number(monthlyRent).toLocaleString()}/month. Created by ${perm.staff.full_name || "Staff"}`,
          type: "lease",
          reference_id: lease.id,
          reference_type: "lease",
        });
      }
    }

    return Response.json({ lease });
  } catch (error) {
    console.error("POST /api/leases error", error);
    return Response.json({ error: "Failed to create lease" }, { status: 500 });
  }
}

export async function GET(request) {
  const perm = await requirePermission(request, "accounting");
  if (!perm.ok) return Response.json(perm.body, { status: perm.status });

  try {
    const leases = await sql`
      SELECT 
        l.id,
        l.tenant_id,
        l.monthly_rent,
        l.currency,
        l.status,
        t.full_name AS tenant_name,
        t.title AS tenant_title,
        p.id AS property_id,
        p.property_name,
        u.id AS unit_id,
        u.unit_number
      FROM leases l
      JOIN tenants t ON t.id = l.tenant_id
      JOIN units u ON u.id = l.unit_id
      JOIN properties p ON p.id = u.property_id
      WHERE l.status = 'active'
      ORDER BY p.property_name, u.unit_number, t.full_name
    `;

    return Response.json({ leases: leases || [] });
  } catch (error) {
    console.error("GET /api/leases error", error);
    return Response.json({ error: "Failed to fetch leases" }, { status: 500 });
  }
}
