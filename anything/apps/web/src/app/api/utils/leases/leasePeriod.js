/**
 * Lease "live in period" rule for PERIOD reports (a month, a date range, an
 * "as of" date).
 *
 * A lease counts for a period [from, to] if it was live at any time in it:
 * it started on or before `to`, and it had not ended before `from`.
 *
 * An 'active' lease counts as open-ended: its end_date is only the contract
 * expiry, and a lease that runs past expiry (or auto-renews) is still live
 * until someone terminates it. Ended leases use end_date, which termination
 * sets to the real termination date.
 *
 * An ended lease whose end_date is before its start_date (e.g. cancelled
 * before move-in) was never live and never counts.
 *
 * TODAY views (dashboard, Arrears Aging, Counts, lookups, forms, guards) keep
 * filtering on status = 'active' and do not use this.
 */

/** Earliest/latest dates used when one side of a range is not given. */
export const OPEN_FROM = "0001-01-01";
export const OPEN_TO = "9999-12-31";

/**
 * SQL fragment: lease `alias` was live at some time in [from, to].
 * `fromPlaceholder` / `toPlaceholder` are bound parameters such as "$2".
 * Never pass user input here, only placeholders.
 */
export function leaseLiveSql(alias, fromPlaceholder, toPlaceholder) {
  return `(${alias}.start_date <= ${toPlaceholder}::date AND (${alias}.status = 'active' OR (${alias}.end_date >= ${fromPlaceholder}::date AND ${alias}.end_date >= ${alias}.start_date)))`;
}

/** First and last day of a calendar month (month is 1-12), as YYYY-MM-DD. */
export function monthBounds(year, month) {
  const y = Number(year);
  const m = Number(month);
  const pad = (n) => String(n).padStart(2, "0");
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return {
    from: `${y}-${pad(m)}-01`,
    to: `${y}-${pad(m)}-${pad(lastDay)}`,
  };
}
