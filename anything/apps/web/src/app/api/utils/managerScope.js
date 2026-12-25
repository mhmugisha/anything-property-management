import sql from "@/app/api/utils/sql";

export function isManagerScoped(staff) {
  return staff?.role_name === "Portfolio Manager";
}

export async function getManagerScope(perm) {
  if (!isManagerScoped(perm?.staff)) {
    return { scoped: false };
  }

  const staffId = Number(perm.staff.id);
  const rows = await sql(
    `SELECT id FROM properties WHERE assigned_officer_id = $1`,
    [staffId],
  );

  return {
    scoped: true,
    staffId,
    propertyIds: rows.map((r) => Number(r.id)),
  };
}

/**
 * Tenant scoping for Portfolio Managers.
 *
 * A tenant is in scope when they have a live lease (status = 'active', the
 * rule Manager Arrears uses for its today view) on a unit at a property
 * assigned to the manager. Any one such lease is enough.
 *
 * Returns the ids the caller may touch, in their original order. Callers who
 * are not Portfolio Managers get the list back unchanged, with no query.
 */
export async function filterTenantIdsToManagerScope(perm, tenantIds) {
  const scope = await getManagerScope(perm);
  if (!scope.scoped) return tenantIds;
  if (scope.propertyIds.length === 0 || tenantIds.length === 0) return [];

  const rows = await sql(
    `SELECT DISTINCT l.tenant_id
     FROM leases l
     JOIN units u ON u.id = l.unit_id
     WHERE l.status = 'active'
       AND l.tenant_id = ANY($1::int[])
       AND u.property_id = ANY($2::int[])`,
    [tenantIds, scope.propertyIds],
  );

  const inScope = new Set(rows.map((r) => Number(r.tenant_id)));
  return tenantIds.filter((id) => inScope.has(Number(id)));
}

/** Same rule for a single tenant. Always true for non-managers. */
export async function isTenantInManagerScope(perm, tenantId) {
  const allowed = await filterTenantIdsToManagerScope(perm, [tenantId]);
  return allowed.length > 0;
}
