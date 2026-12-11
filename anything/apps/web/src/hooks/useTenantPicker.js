import { useCallback, useMemo, useRef } from "react";
import { fetchJson } from "@/utils/api";

/**
 * Tenant picker data for SearchSelect on the payment forms.
 *
 * - items:     the already-loaded tenant list (/api/lookups/tenants, max 500)
 * - onSearch:  server search via /api/lookups/tenants?search= (name, phone,
 *              email), merged with loaded tenants whose current property
 *              name matches, which the old in-browser filter also searched.
 * - getTenant: the full tenant record for a chosen id (from the loaded list
 *              or any search result), so the forms keep using the same
 *              fields as before (active_properties, current_property_*).
 */
export function tenantOption(t) {
  const where = t.current_property_name
    ? `${t.current_property_name}${
        t.current_unit_number ? ` - Unit ${t.current_unit_number}` : ""
      }`
    : "No active lease";
  return {
    id: String(t.id),
    label: t.full_name || "—",
    sublabel: [t.phone, where].filter(Boolean).join(" • "),
  };
}

export function useTenantPicker(tenants) {
  const list = tenants || [];
  const recordsRef = useRef(new Map());
  for (const t of list) recordsRef.current.set(String(t.id), t);

  const tenantsRef = useRef(list);
  tenantsRef.current = list;

  const items = useMemo(() => list.map(tenantOption), [list]);

  const onSearch = useCallback(async (text) => {
    const q = String(text || "").trim();
    const data = await fetchJson(
      `/api/lookups/tenants?search=${encodeURIComponent(q)}`,
    );
    const found = data?.tenants || [];
    const seen = new Set();
    const merged = [];
    for (const t of found) {
      recordsRef.current.set(String(t.id), t);
      seen.add(String(t.id));
      merged.push(t);
    }
    const lower = q.toLowerCase();
    for (const t of tenantsRef.current) {
      if (seen.has(String(t.id))) continue;
      if ((t.current_property_name || "").toLowerCase().includes(lower)) {
        merged.push(t);
      }
    }
    return merged.map(tenantOption);
  }, []);

  const getTenant = useCallback(
    (id) => recordsRef.current.get(String(id)) || null,
    [],
  );

  return { items, onSearch, getTenant };
}
