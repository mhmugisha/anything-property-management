/**
 * SearchSelect items for chart-of-accounts pickers: label "CODE – Name"
 * (typing the code or the name finds it), account type underneath.
 *
 * Accepts raw accounts ({ id, account_code, account_name, account_type })
 * or the existing option objects ({ id, label: "CODE • Name", type }).
 */
export function accountItem(a) {
  const label =
    a.account_code != null && a.account_name != null
      ? `${a.account_code} – ${a.account_name}`
      : String(a.label ?? "").replace(" • ", " – ");
  return {
    id: String(a.id ?? a.value),
    label,
    sublabel: a.account_type || a.type || "",
  };
}

export function accountItems(list) {
  return (list || []).map(accountItem);
}
