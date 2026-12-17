// Pure "is everything settled?" checks for ending a lease (Mark's rule: a
// lease may not end while anything is undecided). No imports: used by the
// end-lease route (the real gate) and by the TerminationModal.
//
// Three things must each be settled:
//   1. Security deposit: held = applied to rent + deduction + refund, so it
//      ends at exactly 0. A refund needs a cash/bank account, a deduction an
//      income account.
//   2. Tenant credit at the lease's property: balance = refunded + written
//      off, so it ends at exactly 0. A refund needs a cash/bank account.
//   3. Unpaid invoices up to the termination month (after the deposit is
//      applied): each one carries an explicit "keep" or "void".

export const SETTLE_TOLERANCE = 0.005;

export const INVOICE_DECISIONS = ["keep", "void"];

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

const round2 = (n) => Math.round(num(n) * 100) / 100;

export function formatUGX(n) {
  return `UGX ${new Intl.NumberFormat("en-US", {
    maximumFractionDigits: 2,
  }).format(round2(n))}`;
}

const plural = (n, one, many) => (n === 1 ? one : many);

/**
 * Deposit: held must equal applied + deduction + refund.
 * `refund` is the amount that will actually be refunded (the remainder when
 * computed by the caller); it only counts if a refund account is chosen.
 */
export function checkDepositSettled({
  held = 0,
  applied = 0,
  deduction = 0,
  refund = 0,
  hasRefundAccount = false,
  hasDeductionAccount = false,
} = {}) {
  const h = round2(held);
  const a = round2(applied);
  const d = round2(deduction);
  const r = round2(refund);
  const problems = [];

  if (h < -SETTLE_TOLERANCE) {
    problems.push(
      `Deposit balance is negative (${formatUGX(h)}) — correct the deposit ledger before ending this lease.`,
    );
  }
  if (a < 0 || d < 0 || r < 0) {
    problems.push("Deposit amounts cannot be negative.");
  }
  if (d > SETTLE_TOLERANCE && !hasDeductionAccount) {
    problems.push(
      `Deduction of ${formatUGX(d)} needs an income account.`,
    );
  }
  if (r > SETTLE_TOLERANCE && !hasRefundAccount) {
    problems.push(
      `Deposit left: ${formatUGX(r)} — choose a cash/bank account to refund it, or add it to the deduction.`,
    );
  }

  const remainder = round2(h - a - d - r);
  if (remainder > SETTLE_TOLERANCE) {
    problems.push(
      `Deposit left: ${formatUGX(remainder)} — refund it or add it to the deduction.`,
    );
  } else if (remainder < -SETTLE_TOLERANCE && h >= -SETTLE_TOLERANCE) {
    problems.push(
      `Deposit over-settled by ${formatUGX(-remainder)} — applied, deduction and refund add up to more than the deposit held.`,
    );
  }

  return {
    settled: problems.length === 0,
    held: h,
    applied: a,
    deduction: d,
    refund: r,
    remainder,
    problems,
  };
}

/**
 * Credit: balance must equal refunded + written off. A refund needs a
 * cash/bank account, a write-off an income account.
 */
export function checkCreditSettled({
  balance = 0,
  refunded = 0,
  writtenOff = 0,
  hasRefundAccount = false,
  hasWriteoffAccount = false,
} = {}) {
  const b = round2(balance);
  const r = round2(refunded);
  const w = round2(writtenOff);
  const problems = [];

  if (r < 0 || w < 0) {
    problems.push("Credit amounts cannot be negative.");
  }
  if (r > SETTLE_TOLERANCE && !hasRefundAccount) {
    problems.push(
      `Credit refund of ${formatUGX(r)} needs a cash/bank account.`,
    );
  }
  if (w > SETTLE_TOLERANCE && !hasWriteoffAccount) {
    problems.push(`Credit write-off of ${formatUGX(w)} needs an income account.`);
  }

  const remainder = round2(b - r - w);
  if (remainder > SETTLE_TOLERANCE) {
    problems.push(
      `Credit left: ${formatUGX(remainder)} — refund it or write it off.`,
    );
  } else if (remainder < -SETTLE_TOLERANCE) {
    problems.push(
      `Credit over-settled by ${formatUGX(-remainder)} — refund and write-off add up to more than the credit.`,
    );
  }

  return {
    settled: problems.length === 0,
    balance: b,
    refunded: r,
    writtenOff: w,
    remainder,
    problems,
  };
}

/**
 * How an invoice is named to the user: its description, else
 * "Invoice for MM/YYYY", else "Invoice #id".
 */
export function invoiceLabel(inv) {
  const desc = String(inv?.description || "").trim();
  if (desc) return desc;
  const m = Number(inv?.invoice_month);
  const y = Number(inv?.invoice_year);
  if (m >= 1 && m <= 12 && y > 0) {
    return `Invoice for ${String(m).padStart(2, "0")}/${y}`;
  }
  return `Invoice #${inv?.id}`;
}

function decisionFor(decisions, id) {
  if (!decisions) return undefined;
  if (decisions instanceof Map) {
    return decisions.get(Number(id)) ?? decisions.get(String(id));
  }
  return decisions[id] ?? decisions[String(id)];
}

/**
 * Invoices: every unpaid invoice (outstanding after the deposit > 0) must be
 * "keep" or "void". A missing decision is never treated as keep.
 * unpaid: [{ id, outstanding, description?, invoice_month?, invoice_year? }];
 * decisions: Map or object id -> action. Undecided invoices are named by
 * invoiceLabel in the message.
 */
export function checkInvoicesSettled({ unpaid = [], decisions = {} } = {}) {
  let kept = 0;
  let keptTotal = 0;
  let voided = 0;
  let voidedTotal = 0;
  const undecided = [];
  const undecidedLabels = [];

  for (const inv of unpaid || []) {
    const outstanding = round2(inv.outstanding);
    if (outstanding <= SETTLE_TOLERANCE) continue;
    const action = decisionFor(decisions, inv.id);
    if (action === "keep") {
      kept += 1;
      keptTotal = round2(keptTotal + outstanding);
    } else if (action === "void") {
      voided += 1;
      voidedTotal = round2(voidedTotal + outstanding);
    } else {
      undecided.push(Number(inv.id));
      undecidedLabels.push(invoiceLabel(inv));
    }
  }

  const problems = [];
  if (undecided.length > 0) {
    const n = undecided.length;
    problems.push(
      `${n} unpaid ${plural(n, "invoice has", "invoices have")} no decision — choose Keep open or Void for: ${undecidedLabels.join(", ")}.`,
    );
  }

  return {
    settled: undecided.length === 0,
    kept,
    keptTotal,
    voided,
    voidedTotal,
    undecided,
    problems,
  };
}

/** All three together. `ok` only when each part is settled. */
export function checkTerminationSettlement({ deposit, credit, invoices } = {}) {
  const d = checkDepositSettled(deposit);
  const c = checkCreditSettled(credit);
  const i = checkInvoicesSettled(invoices);
  return {
    ok: d.settled && c.settled && i.settled,
    deposit: d,
    credit: c,
    invoices: i,
    problems: [...d.problems, ...c.problems, ...i.problems],
  };
}

/**
 * Parses the request's invoice_handling list into a Map id -> action.
 * Rejects unknown actions, bad ids and an invoice listed with two different
 * actions. Returns { ok, decisions } or { ok: false, error }.
 */
export function parseInvoiceDecisions(list) {
  if (list === undefined || list === null) {
    return { ok: true, decisions: new Map() };
  }
  if (!Array.isArray(list)) {
    return { ok: false, error: "invoice_handling must be a list" };
  }
  const decisions = new Map();
  for (const entry of list) {
    const id = Number(entry?.invoice_id);
    if (!Number.isInteger(id) || id <= 0) {
      return { ok: false, error: "Invalid invoice in invoice_handling" };
    }
    const action = entry?.action;
    if (!INVOICE_DECISIONS.includes(action)) {
      return {
        ok: false,
        error: `Invoice #${id}: action must be "keep" or "void"`,
      };
    }
    if (decisions.has(id) && decisions.get(id) !== action) {
      return {
        ok: false,
        error: `Invoice #${id} is listed as both keep and void`,
      };
    }
    decisions.set(id, action);
  }
  return { ok: true, decisions };
}

/**
 * Splits the credit between refund and write-off from the request's
 * prepayment_handling:
 *   { action: "refund" }    -> all refunded
 *   { action: "writeoff" }  -> all written off
 *   { action: "split", refund_amount } -> refund_amount refunded, rest written off
 *   missing                 -> nothing (the settlement check then rejects any credit)
 * Returns { ok, refund, writeoff } or { ok: false, error }.
 */
export function splitCredit(balance, handling) {
  const b = Math.max(0, round2(balance));
  if (!handling || !handling.action) return { ok: true, refund: 0, writeoff: 0 };
  const action = handling.action;
  if (action === "refund") return { ok: true, refund: b, writeoff: 0 };
  if (action === "writeoff") return { ok: true, refund: 0, writeoff: b };
  if (action === "split") {
    const raw = handling.refund_amount;
    const r = Number(raw);
    if (raw === "" || raw === null || raw === undefined || !Number.isFinite(r)) {
      return { ok: false, error: "Enter the amount of credit to refund" };
    }
    if (r < 0) return { ok: false, error: "Credit refund cannot be negative" };
    const refund = round2(r);
    if (refund > b + SETTLE_TOLERANCE) {
      return {
        ok: false,
        error: `Credit refund is more than the credit (${formatUGX(b)})`,
      };
    }
    return { ok: true, refund, writeoff: round2(b - refund) };
  }
  return { ok: false, error: "Unknown credit action" };
}
