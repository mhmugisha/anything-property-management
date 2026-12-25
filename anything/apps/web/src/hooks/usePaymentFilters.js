import { useState, useEffect, useMemo } from "react";
import { kampalaMonthRange, kampalaToday } from "@/utils/kampalaDates";

export function usePaymentFilters() {
  const [search, setSearch] = useState("");

  const now = useMemo(() => new Date(), []);
  const defaultFrom = useMemo(() => kampalaMonthRange(now).from, [now]);
  // Today, not month end: the payment forms use this as the payment date.
  const defaultTo = useMemo(() => kampalaToday(now), [now]);

  const [from, setFrom] = useState(defaultFrom);
  const [to, setTo] = useState(defaultTo);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const sp = new URLSearchParams(window.location.search);
    const qFrom = sp.get("from");
    const qTo = sp.get("to");
    if (qFrom) setFrom(qFrom);
    if (qTo) setTo(qTo);
  }, []);

  return {
    search,
    setSearch,
    from,
    setFrom,
    to,
    setTo,
    defaultFrom,
    defaultTo,
  };
}
