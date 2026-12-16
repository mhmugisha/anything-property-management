import sql from "@/app/api/utils/sql";
import { requirePermission } from "@/app/api/utils/staff";
import {
  leaseLiveSql,
  OPEN_FROM,
  OPEN_TO,
} from "@/app/api/utils/leases/leasePeriod";

export async function GET(request) {
  const perm = await requirePermission(request, "reports");
  if (!perm.ok) return Response.json(perm.body, { status: perm.status });

  try {
    const { searchParams } = new URL(request.url);
    const landlordId = searchParams.get("landlordId");
    const propertyId = searchParams.get("propertyId");
    const fromDate = searchParams.get("fromDate");
    const toDate = searchParams.get("toDate");

    const params = [];
    let paramIndex = 1;

    // With a date range: tenants whose lease was live at any time in it,
    // including leases terminated since. Without one: today's listing,
    // tenants with their active lease (if any). Archived tenants are
    // excluded either way (t.status = 'active').
    const hasRange = Boolean(fromDate || toDate);
    let leaseJoin = "LEFT JOIN leases l ON l.tenant_id = t.id AND l.status = 'active'";
    if (hasRange) {
      params.push(fromDate || OPEN_FROM, toDate || OPEN_TO);
      leaseJoin = `JOIN leases l ON l.tenant_id = t.id AND ${leaseLiveSql("l", "$1", "$2")}`;
      paramIndex = 3;
    }

    let query = `
      SELECT 
        t.id as tenant_id,
        t.full_name as tenant_name,
        t.phone,
        u.unit_number,
        l.monthly_rent,
        p.property_name,
        p.id as property_id,
        ll.id as landlord_id,
        ll.full_name as landlord_name
      FROM tenants t
      ${leaseJoin}
      LEFT JOIN units u ON u.id = l.unit_id
      LEFT JOIN properties p ON p.id = u.property_id
      LEFT JOIN landlords ll ON ll.id = p.landlord_id
      WHERE t.status = 'active'
    `;

    if (landlordId) {
      query += ` AND ll.id = $${paramIndex}`;
      params.push(Number(landlordId));
      paramIndex++;
    }

    if (propertyId) {
      query += ` AND p.id = $${paramIndex}`;
      params.push(Number(propertyId));
      paramIndex++;
    }

    query += ` ORDER BY ll.full_name, p.property_name, u.unit_number`;

    const rows = await sql(query, params);

    return Response.json({ tenants: rows });
  } catch (error) {
    console.error("Error fetching all tenants report:", error);
    return Response.json(
      { error: "Failed to fetch all tenants report" },
      { status: 500 },
    );
  }
}
