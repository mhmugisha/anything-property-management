import sql from "@/app/api/utils/sql";
import { ensureNotManuallyLocked } from "@/app/api/utils/accounting";

/**
 * Security deposit helpers shared by the lease deposit actions
 * (refund / apply to invoice / reverse) and getLeaseDepositBalance.
 *
 * A lease's deposit lives on 2200 (Tenant Deposits Payable). Rows that belong
 * to a lease:
 *   - source_type in DEPOSIT_LEASE_SOURCE_TYPES with source_id = lease id
 *   - source_type 'payment' whose source_id is a payment on this lease. Only a
 *     deposit application (payment_method 'security_deposit') posts a payment
 *     row to 2200 (Dr 2200 / Cr 1210).
 */

export {
  DEPOSIT_PAYMENT_METHOD,
  DEPOSIT_RECEIPT_SOURCE_TYPES,
  DEPOSIT_LEASE_SOURCE_TYPES,
  depositBalanceSql,
} from "@/app/api/utils/leases/depositBalanceSql";

export function toNumber(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Positive whole UGX amount, or null. */
export function parseAmount(v) {
  const n = toNumber(typeof v === "string" ? v.replace(/,/g, "") : v);
  if (n === null || !Number.isInteger(n) || n <= 0) return null;
  return n;
}

/** Today's date (YYYY-MM-DD) in Africa/Kampala. */
export function kampalaToday() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Kampala",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/**
 * User-chosen action date: defaults to today (Kampala), must be a real
 * YYYY-MM-DD date and not in the future.
 */
export function parseActionDate(raw) {
  const today = kampalaToday();
  if (raw === null || raw === undefined || String(raw).trim() === "") {
    return { ok: true, date: today };
  }
  const s = String(raw).trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return { ok: false, error: "Date must be YYYY-MM-DD" };
  }
  const d = new Date(`${s}T00:00:00Z`);
  if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== s) {
    return { ok: false, error: "Invalid date" };
  }
  if (s > today) {
    return { ok: false, error: "Date cannot be in the future" };
  }
  return { ok: true, date: s };
}

/**
 * The lease with what the deposit actions need: property (via unit), tenant
 * name, currency. Returns null when the lease does not exist.
 */
export async function loadLeaseForDeposit(leaseId) {
  const rows = await sql`
    SELECT
      l.id, l.tenant_id, l.unit_id, l.status, l.currency, l.deposit_amount,
      u.property_id,
      t.full_name AS tenant_name
    FROM leases l
    LEFT JOIN units u ON u.id = l.unit_id
    LEFT JOIN tenants t ON t.id = l.tenant_id
    WHERE l.id = ${leaseId}
    LIMIT 1
  `;
  return rows?.[0] || null;
}

/**
 * The account a refund is paid from: must exist, be active, be an Asset
 * flagged is_cash_bank, and not be locked to manual posting.
 * Returns null when fine, or { status, body } to send.
 */
export async function checkCashBankAccount(accountId) {
  const rows = await sql`
    SELECT id, account_code, account_name, account_type, is_active, is_cash_bank
    FROM chart_of_accounts
    WHERE id = ${accountId}
    LIMIT 1
  `;
  const acct = rows?.[0];
  if (
    !acct ||
    acct.is_active === false ||
    (acct.account_type || "").trim() !== "Asset" ||
    acct.is_cash_bank !== true
  ) {
    return {
      status: 400,
      body: { error: "Choose an active cash or bank account to pay from" },
    };
  }

  const lock = await ensureNotManuallyLocked({ creditAccountId: accountId });
  if (!lock.ok) return { status: lock.status, body: lock.body };

  return null;
}

/**
 * A refund made from the deposit panel while the lease was active has the
 * reference SD-REFUND-{lease}-{yyyymmdd}[-n]. The termination refund is
 * SD-REFUND-{lease} (no date) and is never undone from the panel.
 */
export function isPanelRefundReference(reference, leaseId) {
  return new RegExp(`^SD-REFUND-${Number(leaseId)}-\\d{8}(-\\d+)?$`).test(
    String(reference || ""),
  );
}

/** SQL twin of isPanelRefundReference. `col` and `lease` are SQL expressions. */
export function panelRefundReferenceSql(col, lease) {
  return `${col} ~ ('^SD-REFUND-' || (${lease})::text || '-[0-9]{8}(-[0-9]+)?$')`;
}
