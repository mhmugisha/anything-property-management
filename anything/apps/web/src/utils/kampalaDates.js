// Calendar dates in Kampala time (UTC+3, no daylight saving), as YYYY-MM-DD.
// Never use toISOString() on a local-midnight Date for this: it converts to
// UTC, so the 1st of a month in Kampala becomes the last day of the month
// before.

const kampalaFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: "Africa/Kampala",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function kampalaParts(date) {
  const parts = {};
  for (const p of kampalaFormatter.formatToParts(date)) {
    parts[p.type] = p.value;
  }
  return parts;
}

/** The date in Kampala at the given instant (default: now). */
export function kampalaToday(date = new Date()) {
  const { year, month, day } = kampalaParts(date);
  return `${year}-${month}-${day}`;
}

/** First and last day of the Kampala month containing the given instant. */
export function kampalaMonthRange(date = new Date()) {
  const { year, month } = kampalaParts(date);
  // Day 0 of the next month is the last day of this one.
  const lastDay = new Date(
    Date.UTC(Number(year), Number(month), 0),
  ).getUTCDate();
  return {
    from: `${year}-${month}-01`,
    to: `${year}-${month}-${String(lastDay).padStart(2, "0")}`,
  };
}
