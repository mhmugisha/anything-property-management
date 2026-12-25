/**
 * Sidebar changes needed so a tenant opened straight from a link (or from
 * the global search) appears in the sidebar list. Returns only the keys that
 * must change:
 * - landlord / property: from the tenant's active lease, else the latest
 *   one, and only when neither is chosen yet.
 * - archived: on when the tenant is archived or has no active lease, since
 *   the normal list only shows tenants with an active lease.
 */
export function tenantSidebarPatch({
  tenant,
  leases,
  landlord,
  property,
  archived,
}) {
  const patch = {};
  const list = leases || [];
  const activeLease = list.find((l) => l.status === "active") || null;

  if (!landlord && !property) {
    const lease = activeLease || list[0] || null;
    if (lease?.landlord_id && lease?.property_id) {
      patch.landlord = Number(lease.landlord_id);
      patch.property = Number(lease.property_id);
    }
  }

  const hiddenByDefault = tenant?.status === "archived" || !activeLease;
  if (hiddenByDefault && !archived) patch.archived = true;

  return patch;
}
