import { useState, useCallback } from "react";
import { Save } from "lucide-react";
import { Field } from "./Field";
import SearchSelect from "@/components/SearchSelect";
import { useTenantPicker } from "@/hooks/useTenantPicker";
import DatePopoverInput from "@/components/DatePopoverInput";
import { MoneyInput } from "@/components/MoneyInput";

export function TenantDeductionForm({
  tenantId,
  date,
  description,
  amount,
  paymentAccountId,
  reference,
  tenants,
  paymentAccounts,
  onTenantChange,
  onDateChange,
  onDescriptionChange,
  onAmountChange,
  onPaymentAccountChange,
  onReferenceChange,
  onSubmit,
  isPending,
}) {
  const [refWarning, setRefWarning] = useState(false);

  const handleSubmit = () => {
    // Soft warning: warn when the reference is blank, but still allow submission.
    setRefWarning(!reference || !reference.trim());
    onSubmit();
  };

  const canSubmit =
    !!tenantId &&
    !!date &&
    !!description &&
    String(amount || "").length > 0 &&
    !!paymentAccountId;

  // Tenant picker (server search). The chosen tenant's record gives the
  // read-only Property display, as the old picker did on selection.
  const tenantPicker = useTenantPicker(tenants);
  const chosenTenant = tenantId ? tenantPicker.getTenant(tenantId) : null;
  const propertyDisplay = chosenTenant
    ? `${chosenTenant.current_property_name || ""}${
        chosenTenant.current_unit_number
          ? ` - Unit ${chosenTenant.current_unit_number}`
          : ""
      }`
    : "";

  // Same as the old picker's selection: report the id (string) upward.
  const onSelectTenant = useCallback(
    (id) => {
      const tenant = tenantPicker.getTenant(id);
      if (!tenant) return;
      onTenantChange(String(tenant.id));
    },
    [tenantPicker, onTenantChange],
  );

  const paymentAccountOptions = (paymentAccounts || []).map((acc) => ({
    value: String(acc.id),
    label: `${acc.account_code} • ${acc.account_name}`,
  }));

  return (
    <div className="bg-gray-50 rounded-xl p-5">
      <h3 className="text-lg font-semibold text-slate-800 mb-6 text-center">
        New Tenant Deduction
      </h3>

      <div className="space-y-3">
        {/* Row 1: Tenant search | Property read-only */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <Field label="Tenant">
            <SearchSelect
              ariaLabel="Tenant"
              required
              items={tenantPicker.items}
              onSearch={tenantPicker.onSearch}
              value={tenantId ? String(tenantId) : ""}
              selectedLabel={chosenTenant?.full_name}
              onChange={onSelectTenant}
              placeholder="Search tenant…"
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
          <Field label="Amount (UGX)">
            <MoneyInput
              value={amount}
              onChange={(val) => onAmountChange(val)}
              placeholder="e.g. 80000"
            />
          </Field>

          <Field label="Date">
            <DatePopoverInput
              value={date}
              onChange={onDateChange}
              placeholder="DD-MM-YYYY"
              className="bg-white"
            />
          </Field>
        </div>

        {/* Row 3: Description | Paid from Account */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <Field label="Description">
            <input
              value={description}
              onChange={(e) => onDescriptionChange(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white outline-none"
              placeholder="e.g. Utilities"
            />
          </Field>

          <Field label="Paid from Account">
            <select
              value={paymentAccountId}
              onChange={(e) => onPaymentAccountChange(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white outline-none"
            >
              <option value="">Select account…</option>
              {paymentAccountOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </Field>
        </div>

        {/* Row 4: Reference (optional) */}
        <Field label="Reference (Optional)">
          <input
            value={reference || ""}
            onChange={(e) => {
              onReferenceChange(e.target.value);
              if (refWarning) setRefWarning(false);
            }}
            className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white outline-none"
            placeholder="e.g. RCT-001"
          />
          {refWarning && (!reference || !reference.trim()) ? (
            <div className="mt-1 text-[11px] text-amber-600">
              No reference number — are you sure?
            </div>
          ) : null}
        </Field>
      </div>

      <div className="mt-4 flex items-center justify-end gap-2">
        <button
          onClick={handleSubmit}
          disabled={isPending || !canSubmit}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
        >
          <Save className="w-4 h-4" />
          {isPending ? "Saving..." : "Save Deduction"}
        </button>
      </div>

      <div className="mt-4 text-xs text-slate-500 text-center">
        Add charges to tenant statements (e.g., utilities)
      </div>
    </div>
  );
}
