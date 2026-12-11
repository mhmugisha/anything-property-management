import { useMemo, useCallback } from "react";
import { Save } from "lucide-react";
import { Field } from "./Field";
import SearchSelect from "@/components/SearchSelect";
import DatePopoverInput from "@/components/DatePopoverInput";
import { MoneyInput } from "@/components/MoneyInput";

export function PostManualInvoiceForm({
  leaseId,
  date,
  description,
  amount,
  currency,
  leases,
  onLeaseChange,
  onDateChange,
  onDescriptionChange,
  onAmountChange,
  onSubmit,
  isPending,
}) {
  const canSubmit =
    !!leaseId &&
    !!date &&
    !!description.trim() &&
    String(amount || "").length > 0 &&
    Number(amount) > 0;

  // One entry per active lease (a tenant with two leases appears twice,
  // told apart by property and unit), as in the old picker.
  const leaseItems = useMemo(
    () =>
      (leases || []).map((l) => {
        const tenantTitle = l.tenant_title ? `${l.tenant_title} ` : "";
        return {
          id: String(l.id),
          label: `${tenantTitle}${l.tenant_name}`,
          sublabel: `${l.property_name} - Unit ${l.unit_number} • ${
            l.currency || "UGX"
          } ${Number(l.monthly_rent || 0).toLocaleString()} / month`,
        };
      }),
    [leases],
  );

  const selectedLease = useMemo(
    () =>
      leaseId
        ? (leases || []).find((l) => String(l.id) === String(leaseId)) || null
        : null,
    [leases, leaseId],
  );

  const propertyDisplay = selectedLease
    ? `${selectedLease.property_name} - Unit ${selectedLease.unit_number}`
    : "";

  // Same as the old picker's selection: report the lease id (string) upward.
  const onSelectLease = useCallback(
    (id) => {
      onLeaseChange(String(id));
    },
    [onLeaseChange],
  );

  return (
    <div className="bg-gray-50 rounded-xl p-5">
      <h3 className="text-lg font-semibold text-slate-800 mb-6 text-center">
        Post Manual Invoice
      </h3>

      <div className="space-y-3">
        {/* Row 1: Tenant search | Property read-only */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <Field label="Tenant">
            <SearchSelect
              ariaLabel="Tenant"
              required
              items={leaseItems}
              value={leaseId ? String(leaseId) : ""}
              onChange={onSelectLease}
              placeholder="Search tenant by name…"
              className="bg-white"
            />
          </Field>

          <Field label="Property">
            <input
              type="text"
              value={propertyDisplay}
              readOnly
              placeholder="Auto-filled after tenant selection"
              className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-gray-100 text-slate-600 text-sm outline-none cursor-default"
            />
          </Field>
        </div>

        {/* Row 2: Amount | Date */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <Field label="Amount">
            <MoneyInput
              value={amount}
              onChange={(val) => onAmountChange(val)}
              placeholder="e.g. 100000"
            />
          </Field>

          <Field label="Invoice Date">
            <DatePopoverInput
              value={date}
              onChange={onDateChange}
              placeholder="DD-MM-YYYY"
              className="bg-white"
            />
          </Field>
        </div>

        {/* Row 3: Description full width */}
        <Field label="Description">
          <input
            value={description}
            onChange={(e) => onDescriptionChange(e.target.value)}
            className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white outline-none"
            placeholder="e.g. Water charges - March 2026, Electricity - March 2026"
          />
        </Field>
      </div>

      <div className="mt-4 flex items-center justify-end gap-2">
        <button
          onClick={onSubmit}
          disabled={isPending || !canSubmit}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
        >
          <Save className="w-4 h-4" />
          {isPending ? "Saving..." : "Post Invoice"}
        </button>
      </div>

      <div className="mt-4 text-xs text-slate-500 text-center">
        Description is required and will appear on tenant statements and
        landlord payment notes
      </div>
    </div>
  );
}
