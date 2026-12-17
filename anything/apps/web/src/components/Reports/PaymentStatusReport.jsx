import { Fragment, useState, useMemo, useCallback, useRef } from "react";
import { Download, FileSpreadsheet, Printer, Eye } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { fetchJson } from "@/utils/api";
import { formatCurrencyUGX } from "@/utils/formatCurrencyUGX";
import { downloadCsv } from "@/utils/downloadCsv";
import { usePaymentStatusReport } from "@/hooks/useReports";
import SearchSelect from "@/components/SearchSelect";
import { generatePrintHtml, openPrintWindow } from "@/utils/printUtils";

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function getDefaultMonth() {
  const now = new Date();
  return now.getMonth() + 1;
}

function getDefaultYear() {
  return new Date().getFullYear();
}

function buildYearOptions() {
  const current = new Date().getFullYear();
  const years = [];
  for (let y = current + 1; y >= 2020; y--) {
    years.push(y);
  }
  return years;
}

function escapeHtml(text) {
  return String(text || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

// Whole-UGX value exactly as formatCurrencyUGX shows it (Intl rounds half
// away from zero), so subtotals add up visibly, negatives included.
function displayAmount(value) {
  const n = Number(value || 0);
  if (!Number.isFinite(n)) return 0;
  const rounded = Math.sign(n) * Math.round(Math.abs(n));
  return rounded === 0 ? 0 : rounded;
}

function emptyTotals() {
  return {
    rent: 0,
    arrears: 0,
    currentMonth: 0,
    total: 0,
    paid: 0,
    paidFromDeposit: 0,
    balance: 0,
  };
}

function addToTotals(acc, r) {
  acc.rent += displayAmount(r.rent);
  acc.arrears += displayAmount(r.arrears);
  acc.currentMonth += displayAmount(r.current_month_rent);
  acc.total += displayAmount(r.total);
  acc.paid += displayAmount(r.paid);
  acc.paidFromDeposit += displayAmount(r.paid_from_deposit);
  acc.balance += displayAmount(r.balance);
}

// Rent is null on a lease row that doesn't carry the unit's rent this month
// (the departed tenant when a unit changed hands). Shown as "—", adds 0.
const rentCell = (rent) =>
  rent === null || rent === undefined ? "—" : formatCurrencyUGX(rent);

// One unit can have two lease rows in a month, so the key is the lease.
const rowKey = (r) => r.lease_id ?? `u${r.unit_id}`;

const naturalCompare = (a, b) =>
  String(a ?? "").localeCompare(String(b ?? ""), undefined, {
    numeric: true,
    sensitivity: "base",
  });

// Same approach as Open Balances: group by property_id, properties sorted
// by name, units in natural order (1, 2, 10). A unit can have several lease
// rows in a month (one tenant left, another moved in): those follow lease
// start date.
function groupRowsByProperty(rows) {
  const byProperty = new Map();
  for (const r of rows) {
    const key = r.property_id ?? "none";
    let g = byProperty.get(key);
    if (!g) {
      g = {
        propertyId: key,
        propertyName: r.property_name || "Unknown Property",
        rows: [],
        totals: emptyTotals(),
      };
      byProperty.set(key, g);
    }
    g.rows.push(r);
    addToTotals(g.totals, r);
  }

  const groups = [...byProperty.values()];
  for (const g of groups) {
    g.rows.sort(
      (a, b) =>
        naturalCompare(a.unit_number, b.unit_number) ||
        String(a.lease_start ?? "").localeCompare(String(b.lease_start ?? "")) ||
        (a.lease_id ?? 0) - (b.lease_id ?? 0),
    );
  }
  groups.sort(
    (a, b) =>
      naturalCompare(a.propertyName, b.propertyName) ||
      naturalCompare(a.propertyId, b.propertyId),
  );

  const grandTotals = emptyTotals();
  for (const g of groups) {
    for (const k of Object.keys(grandTotals)) grandTotals[k] += g.totals[k];
  }
  return { groups, grandTotals };
}

export function PaymentStatusReport({ userLoading, user, canViewReports }) {
  const printRef = useRef(null);

  // Filters
  const [selectedMonth, setSelectedMonth] = useState(getDefaultMonth);
  const [selectedYear, setSelectedYear] = useState(getDefaultYear);
  const [selectedLandlordId, setSelectedLandlordId] = useState("");
  const [selectedPropertyId, setSelectedPropertyId] = useState("");
  const [selectedOfficerId, setSelectedOfficerId] = useState("");

  // Lookups
  const landlordsQuery = useQuery({
    queryKey: ["lookups", "landlords"],
    queryFn: async () => {
      const data = await fetchJson("/api/lookups/landlords");
      return data.landlords || [];
    },
    enabled: !userLoading && !!user && canViewReports,
  });

  const propertiesQuery = useQuery({
    queryKey: ["lookups", "properties", selectedLandlordId],
    queryFn: async () => {
      const qs = selectedLandlordId ? `?landlordId=${selectedLandlordId}` : "";
      const data = await fetchJson(`/api/lookups/properties${qs}`);
      return data.properties || [];
    },
    enabled: !userLoading && !!user && canViewReports,
  });

  const officersQuery = useQuery({
    queryKey: ["lookups", "officers"],
    queryFn: async () => {
      const data = await fetchJson("/api/lookups/officers");
      return data.officers || [];
    },
    enabled: !userLoading && !!user && canViewReports,
  });

  const landlords = landlordsQuery.data || [];
  const properties = propertiesQuery.data || [];
  const officers = officersQuery.data || [];

  // Options for the searchable Landlord / Property filters.
  const landlordItems = useMemo(
    () =>
      landlords.map((l) => ({
        id: String(l.id),
        label: l.full_name || "",
        sublabel: l.phone || "",
      })),
    [landlords],
  );
  const propertyItems = useMemo(
    () =>
      properties.map((p) => ({
        id: String(p.id),
        label: p.property_name || "",
        sublabel: p.address || "",
      })),
    [properties],
  );

  // When landlord changes, reset property
  const onLandlordChange = useCallback((e) => {
    setSelectedLandlordId(e.target.value);
    setSelectedPropertyId("");
  }, []);

  // Data
  const reportQuery = usePaymentStatusReport(
    {
      month: selectedMonth,
      year: selectedYear,
      landlordId: selectedLandlordId,
      propertyId: selectedPropertyId,
      officerId: selectedOfficerId,
    },
    !userLoading && !!user && canViewReports,
  );

  const rows = reportQuery.data?.rows || [];

  const selectedMonthLabel = MONTH_NAMES[selectedMonth - 1] || "";
  const reportTitle = `Payment Status Report – ${selectedMonthLabel} ${selectedYear}`;

  // Determine the landlord / property labels for the header
  const landlordLabel = useMemo(() => {
    if (!selectedLandlordId) return "All Landlords";
    const found = landlords.find(
      (l) => String(l.id) === String(selectedLandlordId),
    );
    return found ? found.full_name : "—";
  }, [selectedLandlordId, landlords]);

  const propertyLabel = useMemo(() => {
    if (!selectedPropertyId) return "All Properties";
    const found = properties.find(
      (p) => String(p.id) === String(selectedPropertyId),
    );
    return found ? found.property_name : "—";
  }, [selectedPropertyId, properties]);

  const officerLabel = useMemo(() => {
    if (!selectedOfficerId) return "All Managers";
    if (selectedOfficerId === "unassigned") return "Unassigned";
    const found = officers.find(
      (o) => String(o.id) === String(selectedOfficerId),
    );
    return found ? found.full_name : "—";
  }, [selectedOfficerId, officers]);

  // Group rows by property (alphabetical), units in natural order, with
  // per-property subtotals and a grand total. Display only: per-row figures
  // come from the API unchanged; sums use the values as shown (whole UGX).
  const { groups, grandTotals } = useMemo(
    () => groupRowsByProperty(rows),
    [rows],
  );

  // ---- Export: CSV / Excel ----
  const onExportCsv = useCallback(() => {
    const monthKey = `${selectedMonthLabel} ${selectedYear}`;
    const blankRow = (label) => ({
      "Unit No.": label,
      Tenant: "",
      Phone: "",
      Rent: "",
      Status: "",
      Property: "",
      Arrears: "",
      [monthKey]: "",
      Total: "",
      Paid: "",
      "Paid from deposit": "",
      Balance: "",
    });
    const sumRow = (label, t) => ({
      ...blankRow(label),
      Rent: t.rent,
      Arrears: t.arrears,
      [monthKey]: t.currentMonth,
      Total: t.total,
      Paid: t.paid,
      "Paid from deposit": t.paidFromDeposit,
      Balance: t.balance,
    });

    const csvRows = [];
    for (const g of groups) {
      csvRows.push(blankRow(g.propertyName));
      for (const r of g.rows) {
        csvRows.push({
          "Unit No.": r.unit_number,
          Tenant: r.tenant_name,
          Phone: r.tenant_phone,
          Rent:
            r.rent === null || r.rent === undefined
              ? "—"
              : displayAmount(r.rent),
          Status: r.status,
          Property: r.property_name,
          Arrears: displayAmount(r.arrears),
          [monthKey]: displayAmount(r.current_month_rent),
          Total: displayAmount(r.total),
          Paid: displayAmount(r.paid),
          "Paid from deposit": displayAmount(r.paid_from_deposit),
          Balance: displayAmount(r.balance),
        });
      }
      csvRows.push(sumRow(`${g.propertyName} Subtotal`, g.totals));
    }
    csvRows.push(sumRow("Grand Total", grandTotals));

    const filename = `payment-status-${selectedYear}-${String(selectedMonth).padStart(2, "0")}.csv`;
    downloadCsv(filename, csvRows);
  }, [groups, grandTotals, selectedMonth, selectedYear, selectedMonthLabel]);

  // ---- Print / PDF (landscape) ----
  const openPrintView = useCallback(
    (autoPrint) => {
      if (typeof window === "undefined") return;

      const node = printRef?.current;
      if (!node) return;

      const clone = node.cloneNode(true);
      // Remove no-print elements (filters, buttons)
      const noPrintNodes = clone.querySelectorAll('[data-no-print="true"]');
      for (const el of noPrintNodes) el.remove();

      const now = new Date();
      const printDateTime = now.toLocaleString("en-US", {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: true,
      });

      const html = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>${escapeHtml(reportTitle)}</title>
    <style>
      @page { 
        size: landscape; 
        margin: 0.5in 0.5in 0.7in 0.5in;
      }
      body { 
        font-family: Inter, ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial; 
        margin: 0; 
        padding: 0;
        color: #0f172a; 
        font-size: 12px; 
        position: relative;
      }
      .print-header {
        text-align: right;
        font-size: 10px;
        color: #64748b;
        margin-bottom: 16px;
      }
      h1, h2, h3 { margin: 0 0 6px 0; }
      table { width: 100%; border-collapse: collapse; page-break-inside: auto; }
      thead { display: table-header-group; }
      thead tr { border-top: 2px solid #1e293b; border-bottom: 2px solid #1e293b; }
      tr { page-break-inside: avoid; page-break-after: auto; }
      th, td { padding: 6px 8px; vertical-align: top; }
      th { text-align: left; color: #475569; font-weight: 600; background: #f1f5f9; }
      .text-right { text-align: right; }
      .group-heading-row td { font-weight: 600; color: #334155; background: #f8fafc; border-top: 1px solid #cbd5e1; }
      .group-heading-row { page-break-after: avoid; }
      .subtotal-row td { font-weight: 600; color: #334155; background: #f8fafc; border-top: 1px solid #cbd5e1; }
      .totals-row td { font-weight: 700; border-top: 2px solid #1e293b; border-bottom: 2px solid #1e293b; background: #f8fafc; }
      .report-header { margin-bottom: 16px; text-align: center; }
      .report-header h1 { font-size: 18px; margin-bottom: 8px; }
      .report-header .meta { font-size: 12px; color: #475569; }
      @media print {
        body { margin: 0; }
        a { color: inherit; text-decoration: none; }
      }
    </style>
  </head>
  <body>
    <div class="print-header">Printed on: ${escapeHtml(printDateTime)}</div>
    ${clone.innerHTML}
  </body>
</html>`;

      const w = window.open("", "_blank");
      if (!w) return;
      w.document.open();
      w.document.write(html);
      w.document.close();

      if (autoPrint) {
        w.focus();
        setTimeout(() => {
          try {
            w.print();
          } catch (e) {
            console.error("Print failed", e);
          }
        }, 300);
      }
    },
    [reportTitle],
  );

  const yearOptions = useMemo(() => buildYearOptions(), []);

  return (
    <div ref={printRef}>
      {/* Printable report header (visible always, shown on print) */}
      <div className="report-header bg-white rounded-2xl p-5 shadow-sm border border-gray-100 mb-4 text-center">
        <h1 className="text-lg font-bold text-slate-900 uppercase tracking-wide">
          {reportTitle}
        </h1>
        <div className="mt-2 flex flex-col items-center gap-1 text-sm text-slate-600">
          <div>
            <span className="font-medium text-slate-700">Landlord:</span>{" "}
            {landlordLabel}
          </div>
          <div>
            <span className="font-medium text-slate-700">Property Name:</span>{" "}
            {propertyLabel}
          </div>
          <div>
            <span className="font-medium text-slate-700">
              Portfolio Manager:
            </span>{" "}
            {officerLabel}
          </div>
        </div>
      </div>

      {/* Filters */}
      <div
        className="bg-white rounded-2xl p-5 shadow-sm border border-gray-100 mb-4"
        data-no-print="true"
      >
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
          {/* Month */}
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              Month *
            </label>
            <select
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(Number(e.target.value))}
              className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-gray-50 outline-none text-sm"
            >
              {MONTH_NAMES.map((name, idx) => (
                <option key={idx} value={idx + 1}>
                  {name}
                </option>
              ))}
            </select>
          </div>

          {/* Year */}
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              Year *
            </label>
            <select
              value={selectedYear}
              onChange={(e) => setSelectedYear(Number(e.target.value))}
              className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-gray-50 outline-none text-sm"
            >
              {yearOptions.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </div>

          {/* Landlord */}
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              Landlord
            </label>
            <SearchSelect
              ariaLabel="Landlord"
              items={landlordItems}
              value={selectedLandlordId}
              onChange={(id) => onLandlordChange({ target: { value: id } })}
              allOption={{ value: "", label: "All Landlords" }}
              placeholder="All Landlords"
            />
          </div>

          {/* Property */}
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              Property
            </label>
            <SearchSelect
              ariaLabel="Property"
              items={propertyItems}
              value={selectedPropertyId}
              onChange={setSelectedPropertyId}
              allOption={{ value: "", label: "All Properties" }}
              placeholder="All Properties"
            />
          </div>

          {/* Portfolio Manager */}
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              Portfolio Manager
            </label>
            <SearchSelect
              ariaLabel="Portfolio Manager"
              items={officers.map((o) => ({
                id: String(o.id),
                label: o.full_name || "",
                sublabel: o.phone || o.email || "",
              }))}
              value={selectedOfficerId}
              onChange={setSelectedOfficerId}
              allOption={{ value: "", label: "All Managers" }}
              extraOptions={[{ value: "unassigned", label: "Unassigned" }]}
              placeholder="All Managers"
            />
          </div>
        </div>
      </div>

      {/* Toolbar */}
      <div
        className="flex flex-wrap gap-2 mb-4 justify-end"
        data-no-print="true"
      >
        <button
          type="button"
          onClick={onExportCsv}
          disabled={rows.length === 0}
          className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 disabled:opacity-50 text-sm"
        >
          <FileSpreadsheet className="w-4 h-4" />
          Export Excel / CSV
        </button>
        <button
          type="button"
          onClick={() => openPrintView(true)}
          disabled={rows.length === 0}
          className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-[#0B1F3A] text-white hover:bg-[#08172c] disabled:opacity-50 text-sm"
        >
          <Printer className="w-4 h-4" />
          Print / PDF
        </button>
      </div>

      {/* Report table */}
      <div className="bg-white rounded-2xl p-5 shadow-sm border border-gray-100">
        {reportQuery.isLoading ? (
          <p className="text-sm text-slate-500">Loading report…</p>
        ) : reportQuery.error ? (
          <p className="text-sm text-rose-600">
            {reportQuery.error.message || "Could not load report."}
          </p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-slate-500">
            No data for {selectedMonthLabel} {selectedYear}. Try a different
            month or adjust filters.
          </p>
        ) : (
          <ReportTable
            groups={groups}
            grandTotals={grandTotals}
            selectedMonthLabel={selectedMonthLabel}
            selectedYear={selectedYear}
          />
        )}
      </div>
    </div>
  );
}

function ReportTable({
  groups,
  grandTotals,
  selectedMonthLabel,
  selectedYear,
}) {
  return (
    <div className="overflow-auto">
      <table className="w-full text-sm" style={{ minWidth: 1000 }}>
        <thead>
          <tr
            className="text-left text-slate-500"
            style={{
              borderTop: "2px solid #1e293b",
              borderBottom: "2px solid #1e293b",
            }}
          >
            <th className="py-2 pr-3">Unit No.</th>
            <th className="py-2 pr-3">Status</th>
            <th className="py-2 pr-3">Tenant</th>
            <th className="py-2 pr-3">Phone</th>
            <th className="py-2 pr-3 text-right">Rent</th>
            <th className="py-2 pr-3 text-right">Arrears</th>
            <th className="py-2 pr-3 text-right">
              {selectedMonthLabel} {selectedYear}
            </th>
            <th className="py-2 pr-3 text-right">Total</th>
            <th className="py-2 pr-3 text-right">Paid</th>
            <th className="py-2 pr-3 text-right">Balance</th>
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => (
            <Fragment key={g.propertyId}>
              {/* Property heading row */}
              <tr className="group-heading-row bg-slate-50 border-t border-slate-300">
                <td
                  className="py-2 pr-3 font-semibold text-slate-700"
                  colSpan={10}
                >
                  {g.propertyName}
                </td>
              </tr>

              {g.rows.map((r) => (
                <tr key={rowKey(r)} className="border-b hover:bg-slate-50">
                  <td className="py-2 pr-3 font-medium text-slate-800">
                    {r.unit_number}
                  </td>
                  <td className="py-2 pr-3 text-slate-700">{r.status}</td>
                  <td className="py-2 pr-3 text-slate-700">{r.tenant_name}</td>
                  <td className="py-2 pr-3 text-slate-700">{r.tenant_phone}</td>
                  <td className="py-2 pr-3 text-right text-slate-700">
                    {rentCell(r.rent)}
                  </td>
                  <td className="py-2 pr-3 text-right text-slate-700">
                    {formatCurrencyUGX(r.arrears)}
                  </td>
                  <td className="py-2 pr-3 text-right text-slate-700">
                    {formatCurrencyUGX(r.current_month_rent)}
                  </td>
                  <td className="py-2 pr-3 text-right text-slate-800 font-medium">
                    {formatCurrencyUGX(r.total)}
                  </td>
                  <td className="py-2 pr-3 text-right text-emerald-700">
                    {formatCurrencyUGX(r.paid)}
                    <DepositNote amount={r.paid_from_deposit} />
                  </td>
                  <td className="py-2 pr-3 text-right font-semibold text-slate-900">
                    {formatCurrencyUGX(r.balance)}
                  </td>
                </tr>
              ))}

              {/* Property subtotal row */}
              <tr className="subtotal-row bg-slate-50 border-t border-slate-300">
                <td
                  className="py-2 pr-3 font-semibold text-slate-700"
                  colSpan={4}
                >
                  {g.propertyName} Subtotal
                </td>
                <AmountCells totals={g.totals} weight="font-semibold" />
              </tr>
            </Fragment>
          ))}

          {/* Grand total row */}
          <tr className="totals-row border-t-2 border-slate-700 bg-slate-50">
            <td className="py-2 pr-3 font-bold text-slate-900" colSpan={4}>
              Grand Total
            </td>
            <AmountCells totals={grandTotals} weight="font-bold" />
          </tr>
        </tbody>
      </table>
    </div>
  );
}

// Paid includes invoices settled from the security deposit (no new cash);
// say how much, under the figure.
function DepositNote({ amount }) {
  const n = displayAmount(amount);
  if (!n) return null;
  return (
    <div className="text-[11px] font-normal text-amber-700 whitespace-nowrap">
      incl. deposit {formatCurrencyUGX(n)}
    </div>
  );
}

function AmountCells({ totals, weight }) {
  return (
    <>
      <td className={`py-2 pr-3 text-right ${weight} text-slate-900`}>
        {formatCurrencyUGX(totals.rent)}
      </td>
      <td className={`py-2 pr-3 text-right ${weight} text-slate-900`}>
        {formatCurrencyUGX(totals.arrears)}
      </td>
      <td className={`py-2 pr-3 text-right ${weight} text-slate-900`}>
        {formatCurrencyUGX(totals.currentMonth)}
      </td>
      <td className={`py-2 pr-3 text-right ${weight} text-slate-900`}>
        {formatCurrencyUGX(totals.total)}
      </td>
      <td className={`py-2 pr-3 text-right ${weight} text-emerald-700`}>
        {formatCurrencyUGX(totals.paid)}
        <DepositNote amount={totals.paidFromDeposit} />
      </td>
      <td className={`py-2 pr-3 text-right ${weight} text-slate-900`}>
        {formatCurrencyUGX(totals.balance)}
      </td>
    </>
  );
}
