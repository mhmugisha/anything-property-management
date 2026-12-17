// Pure helpers for invoices dated AFTER the termination month (backdated
// termination). No server imports: used by termination-summary, end-lease
// and the TerminationModal.
//
// Mark's rule ("block and point"): an unpaid later invoice is auto-voided by
// end-lease, as before. A later invoice with money on it (paid directly or by
// automatic credit application) blocks the termination until that money is
// reversed, so nothing is left undecided.

import { invoiceLabel } from "@/utils/terminationSettlement";

const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

export function formatDay(d) {
  if (!d) return "—";
  const s = String(d instanceof Date ? d.toISOString() : d).slice(0, 10);
  const [y, m, dd] = s.split("-");
  if (!y || !m || !dd) return s;
  return `${dd} ${MONTHS[Number(m) - 1] || m} ${y}`;
}

function formatAmount(n) {
  return `UGX ${new Intl.NumberFormat("en-US", {
    maximumFractionDigits: 2,
  }).format(num(n))}`;
}

const METHOD_LABELS = {
  cash: "Cash",
  bank: "Bank",
  bank_transfer: "Bank transfer",
  cheque: "Cheque",
  check: "Cheque",
  mobile_money: "Mobile money",
  security_deposit: "Security deposit",
};

export function paymentMethodLabel(method) {
  if (!method) return "—";
  const key = String(method).trim().toLowerCase();
  if (METHOD_LABELS[key]) return METHOD_LABELS[key];
  const words = key.replace(/[_-]+/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : "—";
}

/** Money on an invoice: the larger of paid_amount and live allocations. */
export function invoiceAppliedAmount(inv) {
  return Math.max(num(inv?.paid_amount), num(inv?.live_applied));
}

const ymOf = (inv) => num(inv?.invoice_year) * 100 + num(inv?.invoice_month);

/**
 * Sorts this lease's live invoices dated after the termination month:
 *   autoVoid — no money on them (end-lease voids them, unchanged)
 *   blocked  — money on them (the lease cannot end from this date)
 * Invoices in or before the termination month, void or deleted ones, are in
 * neither list.
 * invoices: [{ id, invoice_year, invoice_month, paid_amount, live_applied,
 *              status, is_deleted }]
 */
export function classifyLaterInvoices(invoices, termYM) {
  const autoVoid = [];
  const blocked = [];
  for (const inv of invoices || []) {
    if (inv?.is_deleted) continue;
    if (String(inv?.status || "") === "void") continue;
    if (ymOf(inv) <= num(termYM)) continue;
    if (invoiceAppliedAmount(inv) > 0) blocked.push(inv);
    else autoVoid.push(inv);
  }
  return { autoVoid, blocked };
}

export function laterPaidMessage(terminationDate) {
  return `Can't end the lease from ${formatDay(terminationDate)}: these later months already have money on them. Reverse the payment(s) below (Payments → reverse), then record the money again with Pay on Account — it will go to the months the tenant actually lived there, and anything left over becomes credit that this screen will let you refund or write off. Then terminate again.`;
}

/** "03 Nov 2026 · UGX 500,000 · Mobile money · REF-1" */
export function laterPaidPaymentLine(p) {
  return [
    formatDay(p?.payment_date),
    formatAmount(p?.amount_applied),
    paymentMethodLabel(p?.payment_method),
    p?.reference_number || "no ref",
  ].join(" · ");
}

/** One line per invoice, with its payments, for the 409 text. */
export function laterPaidSummaryText(invoices) {
  return (invoices || [])
    .map((inv) => {
      const label = inv?.label || invoiceLabel(inv);
      const payments = (inv?.payments || []).map(laterPaidPaymentLine);
      return `${label} (${formatAmount(inv?.applied)} applied)${
        payments.length ? `: ${payments.join("; ")}` : ""
      }`;
    })
    .join(" | ");
}
