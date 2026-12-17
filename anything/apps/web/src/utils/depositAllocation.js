// Pure helpers for applying a security deposit to a lease's unpaid invoices at
// termination. No imports: used by the termination-summary and end-lease
// routes and by the TerminationModal.

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/** Oldest first: invoice year, then month, then id. */
export function sortInvoicesOldestFirst(invoices) {
  return [...(invoices || [])].sort(
    (a, b) =>
      num(a.invoice_year) - num(b.invoice_year) ||
      num(a.invoice_month) - num(b.invoice_month) ||
      num(a.id) - num(b.id),
  );
}

/**
 * Proposed allocation of the deposit held: oldest invoice first, each capped
 * at its outstanding, the total capped at the deposit held. Amounts are whole
 * UGX. Invoices that get nothing are left out.
 *
 * invoices: [{ id, invoice_year, invoice_month, outstanding }]
 * returns:  [{ invoice_id, amount }]
 */
export function proposeDepositApplications(held, invoices) {
  let remaining = Math.max(0, Math.floor(num(held)));
  const out = [];
  for (const inv of sortInvoicesOldestFirst(invoices)) {
    if (remaining <= 0) break;
    const outstanding = Math.max(0, Math.floor(num(inv.outstanding)));
    const amount = Math.min(outstanding, remaining);
    if (amount > 0) {
      out.push({ invoice_id: Number(inv.id), amount });
      remaining -= amount;
    }
  }
  return out;
}

/**
 * Server-side check of the applications a client sent (never trusted).
 *
 * requested: [{ invoice_id, amount }] from the client. An amount of 0 means
 *            "not applied" and is dropped.
 * eligible:  Map(invoice_id -> outstanding) of this lease's invoices the
 *            deposit may pay.
 * held:      deposit held (GL).
 * deduction: the damage/cleaning deduction taken from what is left.
 *
 * returns { ok: true, applications, total } or { ok: false, error }.
 */
export function checkDepositApplications({ requested, eligible, held, deduction = 0 }) {
  if (requested !== undefined && requested !== null && !Array.isArray(requested)) {
    return { ok: false, error: "deposit_applications must be a list" };
  }
  const seen = new Set();
  const applications = [];
  let total = 0;

  for (const item of requested || []) {
    const invoiceId = Number(item?.invoice_id);
    if (!Number.isInteger(invoiceId) || invoiceId <= 0) {
      return { ok: false, error: "Invalid invoice in deposit applications" };
    }
    const raw = typeof item?.amount === "string" ? item.amount.replace(/,/g, "") : item?.amount;
    const amount = Number(raw);
    if (!Number.isInteger(amount) || amount < 0) {
      return {
        ok: false,
        error: "Deposit applied to an invoice must be a whole, non-negative amount",
      };
    }
    if (seen.has(invoiceId)) {
      return { ok: false, error: `Invoice #${invoiceId} is listed twice` };
    }
    seen.add(invoiceId);
    if (amount === 0) continue;

    if (!eligible.has(invoiceId)) {
      return {
        ok: false,
        error: `Invoice #${invoiceId} is not an unpaid invoice of this lease up to the termination date`,
      };
    }
    const outstanding = num(eligible.get(invoiceId));
    if (amount > outstanding) {
      return {
        ok: false,
        error: `Deposit applied to invoice #${invoiceId} (${amount.toLocaleString()}) exceeds its outstanding (${outstanding.toLocaleString()})`,
      };
    }
    applications.push({ invoice_id: invoiceId, amount });
    total += amount;
  }

  const heldN = num(held);
  if (total > heldN) {
    return {
      ok: false,
      error: `Deposit applied to rent (${total.toLocaleString()}) exceeds the deposit held (${heldN.toLocaleString()})`,
    };
  }
  const ded = num(deduction);
  if (ded < 0) {
    return { ok: false, error: "Deposit deduction cannot be negative" };
  }
  if (total + ded > heldN) {
    return {
      ok: false,
      error: `Deduction (${ded.toLocaleString()}) exceeds the deposit left after rent (${(heldN - total).toLocaleString()})`,
    };
  }

  return { ok: true, applications, total };
}
