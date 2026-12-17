// No imports: accounting.js (getLeaseDepositBalance) and the deposit action
// routes both use this, and it must not create an import cycle.

export const DEPOSIT_PAYMENT_METHOD = "security_deposit";

// Receipt rows: Dr 1130 / Cr 2200. The only rows "Reverse entry" may remove.
export const DEPOSIT_RECEIPT_SOURCE_TYPES = [
  "security_deposit",
  "security_deposit_adjustment",
];

export const DEPOSIT_LEASE_SOURCE_TYPES = [
  ...DEPOSIT_RECEIPT_SOURCE_TYPES,
  "security_deposit_refund",
  "security_deposit_forfeiture",
];

const LEASE_TYPES_SQL = DEPOSIT_LEASE_SOURCE_TYPES.map((t) => `'${t}'`).join(
  ", ",
);

/**
 * SQL scalar expression: the deposit held for a lease on account 2200.
 * `acct` and `lease` are SQL expressions (usually "$1::int" placeholders).
 * Used both by getLeaseDepositBalance and inside the guarded statements of
 * the deposit actions, so the cap is re-checked inside the transaction.
 */
export function depositBalanceSql(acct, lease) {
  return `(
    SELECT
      COALESCE(SUM(CASE WHEN dt.credit_account_id = ${acct} THEN dt.amount ELSE 0 END), 0)
      - COALESCE(SUM(CASE WHEN dt.debit_account_id = ${acct} THEN dt.amount ELSE 0 END), 0)
    FROM transactions dt
    WHERE (dt.debit_account_id = ${acct} OR dt.credit_account_id = ${acct})
      AND COALESCE(dt.is_deleted, false) = false
      AND (
        (dt.source_id = ${lease} AND dt.source_type IN (${LEASE_TYPES_SQL}))
        OR (
          dt.source_type = 'payment'
          AND dt.source_id IN (SELECT dp.id FROM payments dp WHERE dp.lease_id = ${lease})
        )
      )
  )`;
}
