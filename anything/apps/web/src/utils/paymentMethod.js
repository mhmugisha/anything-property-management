// Payment method helpers shared by payment lists, statements and receipts.

// A payment funded from the lease's security deposit (POST
// /api/leases/[id]/deposit/apply). Not cash: GL is Dr 2200 / Cr 1210.
export const DEPOSIT_PAYMENT_METHOD = "security_deposit";

export const DEPOSIT_EDIT_BLOCKED_MESSAGE =
  "Deposit applications can't be edited — reverse it and apply again";

export function isDepositApplication(payment) {
  return payment?.payment_method === DEPOSIT_PAYMENT_METHOD;
}

/** Display label for a stored payment_method value. */
export function formatPaymentMethod(method) {
  if (method === DEPOSIT_PAYMENT_METHOD) return "Security deposit";
  return method || "";
}
