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
  // Status of the saved lease being edited (null for a new lease). The
  // deposit can't be changed on a lease that is not active.
  lease_status: null,
  billing_day: 1,
  auto_renew: false,
};

export const DEPOSIT_REDUCTION_MESSAGE =
  "To reduce a deposit, use Refund, Apply to invoice or Reverse on the deposit panel.";

export const DEPOSIT_ENDED_MESSAGE =
  "This lease has ended; its deposit is settled.";

export const REOPEN_DEPOSIT_NOTE =
  "Deposit starts at 0 — enter it on the lease if collected.";

// True when the form edits a saved lease that is no longer active: its
// deposit field is read-only (PUT /api/leases/[id] refuses a change, 409).
export function isDepositLocked(leaseForm) {
  return (
    !!leaseForm?.lease_id &&
    !!leaseForm?.lease_status &&
    leaseForm.lease_status !== "active"
  );
}

// True when the form would lower the deposit of an existing lease.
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
