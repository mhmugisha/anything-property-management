import { useCallback } from "react";
import { Save } from "lucide-react";
import { Field } from "./Field";
import SearchSelect from "@/components/SearchSelect";
import { useTenantPicker } from "@/hooks/useTenantPicker";
import DatePopoverInput from "@/components/DatePopoverInput";
import { MoneyInput } from "@/components/MoneyInput";

export function PostArrearsForm({
  propertyId,
  tenantId,
  date,
  description,
  amount,
  properties,
  tenants,
  onPropertyChange,
  onTenantChange,
  onDateChange,
  onDescriptionChange,
  onAmountChange,
  onSubmit,
  isPending,
}) {
  const canSubmit =
    !!tenantId &&
    !!date &&
    String(amount || "").length > 0 &&
    Number(amount) > 0;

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

  return (
    <div className="bg-gray-50 rounded-xl p-5">
      <h3 className="text-lg font-semibold text-slate-800 mb-6 text-center">
        Post Arrears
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
          <Field label="Amount">
            <MoneyInput
              value={amount}
              onChange={(val) => onAmountChange(val)}
              placeholder="e.g. 500000"
            />
          </Field>

          <Field label="Arrears Date">
            <DatePopoverInput
              value={date}
              onChange={onDateChange}
              placeholder="DD-MM-YYYY"
              className="bg-white"
            />
          </Field>
        </div>

        {/* Row 3: Description full width */}
        <Field label="Description (Optional)">
          <input
            value={description}
            onChange={(e) => onDescriptionChange(e.target.value)}
            className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white outline-none"
            placeholder="e.g. Outstanding balance"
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
          {isPending ? "Saving..." : "Post Arrears"}
        </button>
      </div>

      <div className="mt-4 text-xs text-slate-500 text-center">
        Create arrears invoices for tenants (included in rent totals for
        management fee calculation)
      </div>
    </div>
  );
}
