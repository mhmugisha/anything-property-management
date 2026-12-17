export const INITIAL_TENANT = {
  title: "",
  full_name: "",
  phone: "",
  email: "",
  national_id: "",
  emergency_contact: "",
  emergency_phone: "",
  status: "active",
};

export const INITIAL_LEASE = {
  lease_id: "",
  landlord_id: "",
  property_id: "",
  unit_id: "",
  start_date: "",
  end_date: "",
  monthly_rent: "",
  currency: "UGX",
  deposit_amount: "",
  // Deposit on the saved lease when editing it (null for a new lease). The
  // form may raise the deposit but not lower it: see isDepositReduction.
  original_deposit_amount: null,
  billing_day: 1,
  auto_renew: false,
};

export const DEPOSIT_REDUCTION_MESSAGE =
  "To reduce a deposit, use Refund, Apply to invoice or Reverse on the deposit panel.";

// True when the lease form would lower the deposit of an existing lease.
// PUT /api/leases/[id] refuses that (no GL entry would be posted).
export function isDepositReduction(leaseForm) {
  if (!leaseForm?.lease_id) return false;
  const original = leaseForm.original_deposit_amount;
  if (original === null || original === undefined) return false;
  const next =
    leaseForm.deposit_amount === "" || leaseForm.deposit_amount == null
      ? 0
      : Number(leaseForm.deposit_amount);
  return Number.isFinite(next) && next < Number(original);
}
