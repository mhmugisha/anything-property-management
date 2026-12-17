import sql from "@/app/api/utils/sql";
import { requirePermission } from "@/app/api/utils/staff";
import { leaseLiveSql, monthBounds } from "@/app/api/utils/leases/leasePeriod";

/**
 * Monthly Payment Status Report
 *
 * READ-ONLY: This endpoint only reads from invoices, payments,
 * tenant_deductions, and related lookup tables. It does NOT create,
 * update, or delete any data anywhere.
 *
 * Rows
 *   One row per lease live at any time in the selected month (see
 *   leasePeriod.js), so a tenant who left mid-month, or later, still shows
 *   for the months they were there. Plus one Vacant row per unit with no
 *   live lease. Leases of archived tenants are left out.
 *
 * Money (statement-based), each amount lands on exactly ONE row:
 *   arrears            = SUM(invoices dated before the 1st)
 *                        - SUM(allocations from payments dated before the 1st)
 *                        + SUM(tenant deductions dated before the 1st)
 *   current_month_rent = SUM(invoices for the selected invoice_month/year)
 *   total              = arrears + current_month_rent
 *   paid               = SUM(raw payment amounts dated in the month)
 *   balance            = total - paid  (may be negative)
 *
 *   Arrears subtract allocated money only, while Paid counts raw payment
 *   amounts (unallocated advances included). Kept as before.
 *
 * Routing of each amount to a row (routeRow below):
 *   1. its lease_id (an invoice's own lease; an allocation follows the
 *      invoice it pays; a payment's lease_id), if that lease has a row;
 *   2. otherwise the tenant's ANCHOR row at the amount's property: the
 *      tenant's row there with the latest start_date (then highest lease id);
 *   3. amounts with no property_id go to the tenant's latest-starting row in
 *      the report. Amounts for a property with no row here are not shown.
 *
 * Rent
 *   lease.monthly_rent, counted once per unit: when a unit has several
 *   lease rows in the month, only the lease live at month end (else the
 *   last to start) carries Rent; the others return rent = null ("—").
 *   Vacant rows show the unit's rent.
 *
 * Query-string parameters
 *   month  (required) – 1-12
 *   year   (required) – e.g. 2025
 *   landlordId  (optional) – filter by landlord
 *   propertyId  (optional) – filter by property
 *   officerId   (optional) – filter by portfolio manager id, or the
 *                            literal "unassigned" for properties with
 *                            no assigned officer
 */

const SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

// "2025-11-30" -> "30 Nov"
function dayMonth(ymd) {
  const [, m, d] = String(ymd).split("-").map(Number);
  return `${d} ${SHORT_MONTHS[m - 1] || ""}`;
}

function toId(v) {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export async function GET(request) {
  const perm = await requirePermission(request, "reports");
  if (!perm.ok) return Response.json(perm.body, { status: perm.status });

  try {
    const { searchParams } = new URL(request.url);

    const month = Number(searchParams.get("month"));
    const year = Number(searchParams.get("year"));

    if (
      !Number.isFinite(month) ||
      !Number.isFinite(year) ||
      month < 1 ||
      month > 12 ||
      year < 2000
    ) {
      return Response.json(
        { error: "Valid month (1-12) and year are required." },
        { status: 400 },
      );
    }

    const landlordIdRaw = (searchParams.get("landlordId") || "").trim();
    const propertyIdRaw = (searchParams.get("propertyId") || "").trim();
    const officerIdRaw = (searchParams.get("officerId") || "").trim();

    const landlordId = landlordIdRaw ? Number(landlordIdRaw) : null;
    const propertyId = propertyIdRaw ? Number(propertyIdRaw) : null;
    const officerId =
      officerIdRaw === "unassigned"
        ? "unassigned"
        : officerIdRaw
          ? Number(officerIdRaw)
          : null;

    const { from: firstDay, to: lastDay } = monthBounds(year, month);
    const nextFirstDay =
      month === 12
        ? monthBounds(year + 1, 1).from
        : monthBounds(year, month + 1).from;

    // ----------------------------------------------------------------
    // 1. Rows: every unit in scope, joined to each lease live in the month.
    //    A unit with no live lease comes back once with lease_id NULL.
    //    Filters stay on the property.
    // ----------------------------------------------------------------
    const values = [firstDay, lastDay];
    const conditions = [];

    if (landlordId) {
      values.push(landlordId);
      conditions.push(`p.landlord_id = $${values.length}`);
    }
    if (propertyId) {
      values.push(propertyId);
      conditions.push(`p.id = $${values.length}`);
    }
    if (officerId === "unassigned") {
      conditions.push(`p.assigned_officer_id IS NULL`);
    } else if (officerId) {
      values.push(officerId);
      conditions.push(`p.assigned_officer_id = $${values.length}`);
    }

    const whereClause = conditions.length
      ? "WHERE " + conditions.join(" AND ")
      : "";

    const unitRows = await sql(
      `SELECT
         u.id        AS unit_id,
         u.unit_number,
         u.property_id,
         p.property_name,
         p.landlord_id,
         la.full_name AS landlord_name,
         COALESCE(u.monthly_rent_ugx, 0) AS unit_monthly_rent,
         l.id        AS lease_id,
         l.tenant_id,
         l.status    AS lease_status,
         to_char(l.start_date, 'YYYY-MM-DD') AS lease_start,
         to_char(l.end_date, 'YYYY-MM-DD')   AS lease_end,
         l.monthly_rent AS lease_monthly_rent,
         t.full_name AS tenant_name,
         t.phone     AS tenant_phone
       FROM units u
       JOIN properties p ON p.id = u.property_id
       LEFT JOIN landlords la ON la.id = p.landlord_id
       LEFT JOIN (
         leases l
         LEFT JOIN tenants t ON t.id = l.tenant_id
       ) ON l.unit_id = u.id
         AND ${leaseLiveSql("l", "$1", "$2")}
         AND COALESCE(t.status, 'active') <> 'archived'
       ${whereClause}
       ORDER BY
         p.property_name,
         (CASE WHEN u.unit_number ~ '^\\d+$' THEN u.unit_number::integer ELSE 999999 END),
         u.unit_number,
         l.start_date,
         l.id`,
      values,
    );

    if (unitRows.length === 0) {
      return Response.json({ rows: [], month, year });
    }

    // ----------------------------------------------------------------
    // 2. Build display rows, Rent carrier per unit, and routing indexes.
    // ----------------------------------------------------------------
    const rows = unitRows.map((u) => {
      const leaseId = toId(u.lease_id);
      return {
        lease_id: leaseId,
        tenant_id: toId(u.tenant_id),
        tenant_name: leaseId ? u.tenant_name || "—" : "—",
        tenant_phone: leaseId ? u.tenant_phone || "—" : "—",
        unit_id: toId(u.unit_id),
        unit_number: u.unit_number,
        property_id: toId(u.property_id),
        property_name: u.property_name,
        landlord_id: toId(u.landlord_id),
        landlord_name: u.landlord_name,
        lease_start: u.lease_start || null,
        lease_end: u.lease_end || null,
        status: "Vacant",
        rent: leaseId ? null : Number(u.unit_monthly_rent || 0),
        arrears: 0,
        current_month_rent: 0,
        total: 0,
        paid: 0,
        paid_from_deposit: 0,
        balance: 0,
        // internal
        _leaseStatus: u.lease_status,
        _leaseRent: Number(u.lease_monthly_rent || 0),
      };
    });

    // Status labels.
    for (const r of rows) {
      if (!r.lease_id) continue;
      const parts = [];
      if (r.lease_start && r.lease_start >= firstDay) {
        parts.push(`From ${dayMonth(r.lease_start)}`);
      }
      if (
        r._leaseStatus !== "active" &&
        r.lease_end &&
        r.lease_end >= firstDay &&
        r.lease_end <= lastDay
      ) {
        parts.push(`Left ${dayMonth(r.lease_end)}`);
      }
      r.status = parts.length ? parts.join(" · ") : "Occupied";
    }

    // Order for "latest start wins": start_date, then lease id.
    const later = (a, b) =>
      a.lease_start !== b.lease_start
        ? a.lease_start > b.lease_start
        : a.lease_id > b.lease_id;

    // Rent: one carrier per unit — the lease live at month end, else the
    // last to start.
    const liveAtEnd = (r) => r._leaseStatus === "active" || r.lease_end >= lastDay;
    const carrierByUnit = new Map();
    for (const r of rows) {
      if (!r.lease_id) continue;
      const cur = carrierByUnit.get(r.unit_id);
      if (
        !cur ||
        (liveAtEnd(r) && !liveAtEnd(cur)) ||
        (liveAtEnd(r) === liveAtEnd(cur) && later(r, cur))
      ) {
        carrierByUnit.set(r.unit_id, r);
      }
    }
    for (const r of carrierByUnit.values()) r.rent = r._leaseRent;

    // Routing indexes.
    const rowByLease = new Map();
    const anchorByTenantProperty = new Map();
    const anchorByTenant = new Map();
    for (const r of rows) {
      if (!r.lease_id) continue;
      rowByLease.set(r.lease_id, r);
      if (r.tenant_id === null) continue;
      const tpKey = `${r.tenant_id}:${r.property_id}`;
      const tp = anchorByTenantProperty.get(tpKey);
      if (!tp || later(r, tp)) anchorByTenantProperty.set(tpKey, r);
      const t = anchorByTenant.get(r.tenant_id);
      if (!t || later(r, t)) anchorByTenant.set(r.tenant_id, r);
    }

    // Each amount goes to exactly one row (or none, if outside the report).
    const routeRow = (leaseIdRaw, tenantIdRaw, propertyIdRaw) => {
      const lid = toId(leaseIdRaw);
      if (lid !== null && rowByLease.has(lid)) return rowByLease.get(lid);
      const tid = toId(tenantIdRaw);
      if (tid === null) return null;
      const pid = toId(propertyIdRaw);
      if (pid !== null) return anchorByTenantProperty.get(`${tid}:${pid}`) || null;
      return anchorByTenant.get(tid) || null;
    };

    const tenantIds = [...anchorByTenant.keys()];

    // ----------------------------------------------------------------
    // 3. Money, grouped by (lease_id, tenant_id, property_id) so each group
    //    is routed once.
    // ----------------------------------------------------------------
    if (tenantIds.length > 0) {
      const [obInvoices, obAllocations, obDeductions, monthInvoices, monthPayments] =
        await Promise.all([
          // Invoices before the month (arrears +)
          sql(
            `SELECT lease_id, tenant_id, property_id,
                    COALESCE(SUM(amount), 0) AS total
             FROM invoices
             WHERE tenant_id = ANY($1)
               AND COALESCE(is_deleted, false) = false
               AND COALESCE(approval_status, 'approved') = 'approved'
               AND COALESCE(status, '') <> 'void'
               AND invoice_date < $2::date
             GROUP BY lease_id, tenant_id, property_id`,
            [tenantIds, firstDay],
          ),
          // Allocations from payments before the month (arrears -),
          // keyed by the invoice they pay.
          sql(
            `SELECT i.lease_id, i.tenant_id, i.property_id,
                    COALESCE(SUM(pia.amount_applied), 0) AS total
             FROM payments p
             JOIN payment_invoice_allocations pia ON pia.payment_id = p.id
             JOIN invoices i ON i.id = pia.invoice_id
             WHERE i.tenant_id = ANY($1)
               AND p.is_reversed = false
               AND COALESCE(p.approval_status, 'approved') = 'approved'
               AND p.payment_date < $2::date
             GROUP BY i.lease_id, i.tenant_id, i.property_id`,
            [tenantIds, firstDay],
          ),
          // Tenant deductions before the month (arrears +)
          sql(
            `SELECT tenant_id, property_id,
                    COALESCE(SUM(amount), 0) AS total
             FROM tenant_deductions
             WHERE tenant_id = ANY($1)
               AND COALESCE(is_deleted, false) = false
               AND COALESCE(approval_status, 'approved') = 'approved'
               AND deduction_date < $2::date
             GROUP BY tenant_id, property_id`,
            [tenantIds, firstDay],
          ),
          // The month's invoices (no join: each invoice counted once)
          sql(
            `SELECT lease_id, tenant_id, property_id,
                    COALESCE(SUM(amount), 0) AS total
             FROM invoices
             WHERE tenant_id = ANY($1)
               AND invoice_month = $2
               AND invoice_year = $3
               AND COALESCE(is_deleted, false) = false
               AND COALESCE(approval_status, 'approved') = 'approved'
               AND COALESCE(status, '') <> 'void'
             GROUP BY lease_id, tenant_id, property_id`,
            [tenantIds, month, year],
          ),
          // Payments received in the month (raw amounts). Invoices paid from
          // the security deposit count as Paid; their share is also reported
          // as paid_from_deposit so the row can say so.
          sql(
            `SELECT lease_id, tenant_id, property_id,
                    COALESCE(SUM(amount), 0) AS total,
                    COALESCE(SUM(amount) FILTER (
                      WHERE payment_method = 'security_deposit'
                    ), 0) AS from_deposit
             FROM payments
             WHERE tenant_id = ANY($1)
               AND is_reversed = false
               AND COALESCE(approval_status, 'approved') = 'approved'
               AND payment_date >= $2::date
               AND payment_date <  $3::date
             GROUP BY lease_id, tenant_id, property_id`,
            [tenantIds, firstDay, nextFirstDay],
          ),
        ]);

      const apply = (groups, field, sign, hasLease = true) => {
        for (const g of groups) {
          const row = routeRow(
            hasLease ? g.lease_id : null,
            g.tenant_id,
            g.property_id,
          );
          if (row) row[field] += sign * Number(g.total || 0);
        }
      };

      apply(obInvoices, "arrears", 1);
      apply(obAllocations, "arrears", -1);
      apply(obDeductions, "arrears", 1, false);
      apply(monthInvoices, "current_month_rent", 1);
      apply(monthPayments, "paid", 1);
      apply(
        monthPayments.map((g) => ({ ...g, total: g.from_deposit })),
        "paid_from_deposit",
        1,
      );
    }

    // ----------------------------------------------------------------
    // 4. Totals per row; drop internal fields.
    // ----------------------------------------------------------------
    const out = rows.map((r) => {
      const { _leaseStatus, _leaseRent, ...rest } = r;
      rest.total = rest.arrears + rest.current_month_rent;
      rest.balance = rest.total - rest.paid;
      return rest;
    });

    return Response.json({ rows: out, month, year });
  } catch (error) {
    console.error("GET /api/reports/payment-status error:", error);
    return Response.json(
      { error: "Failed to load payment status report." },
      { status: 500 },
    );
  }
}
