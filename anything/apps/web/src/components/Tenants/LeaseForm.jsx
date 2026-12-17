import { useState, useMemo, useCallback } from "react";
import { Field } from "./Field";
import DatePopoverInput from "@/components/DatePopoverInput";
import { MoneyInput } from "@/components/MoneyInput";
import SearchSelect from "@/components/SearchSelect";
import {
  formatNumberWithCommas,
  normalizeNumberInput,
} from "@/utils/formatNumberInput";
import {
  DEPOSIT_ENDED_MESSAGE,
  DEPOSIT_REDUCTION_MESSAGE,
  isDepositLocked,
  isDepositReduction,
} from "@/utils/tenantConstants";

export function LeaseForm({
  leaseForm,
  onChange,
  landlordOptions,
  propertyOptions,
  unitOptions,
  onLandlordChange,
  onPropertyChange,
  onUnitChange,
}) {
  const [rentFocused, setRentFocused] = useState(false);

  const normalizeDateValue = (value) => {
    if (!value) return "";
    if (value instanceof Date) return value.toISOString().slice(0, 10);
    if (typeof value === "string") {
      if (value.length >= 10) return value.slice(0, 10);
      return "";
    }
    return "";
  };

  const startValue = normalizeDateValue(leaseForm.start_date);
  const endValue = normalizeDateValue(leaseForm.end_date);

  const monthlyRentRaw = normalizeNumberInput(leaseForm.monthly_rent, {
    allowDecimal: false,
  });

  const monthlyRentDisplay = rentFocused
    ? monthlyRentRaw
    : formatNumberWithCommas(monthlyRentRaw, { allowDecimal: false });

  const landlordItems = useMemo(
    () =>
      (landlordOptions || []).map((l) => ({
        id: String(l.id),
        label: l.label || "",
        sublabel: l.phone || "",
      })),
    [landlordOptions],
  );

  const propertyItems = useMemo(
    () =>
      (propertyOptions || []).map((p) => ({
        id: String(p.id),
        label: p.name || "",
        sublabel: p.address || "",
      })),
    [propertyOptions],
  );

  // Same as the old pickers' selection: report the id (string) upward. The
  // parent's handlers reset property + unit (landlord) or unit (property).
  const onSelectLandlord = useCallback(
    (id) => onLandlordChange(String(id)),
    [onLandlordChange],
  );

  const onSelectProperty = useCallback(
    (id) => onPropertyChange(String(id)),
    [onPropertyChange],
  );

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
      <Field label="Landlord">
        <SearchSelect
          ariaLabel="Landlord"
          required
          items={landlordItems}
          value={leaseForm.landlord_id ? String(leaseForm.landlord_id) : ""}
          onChange={onSelectLandlord}
          placeholder="Search landlord…"
          className="bg-white"
        />
      </Field>

      <Field label="Property">
        <SearchSelect
          ariaLabel="Property"
          required
          items={propertyItems}
          value={leaseForm.property_id ? String(leaseForm.property_id) : ""}
          onChange={onSelectProperty}
          placeholder="Search property…"
          disabled={!leaseForm.landlord_id}
          disabledPlaceholder="Select landlord first…"
          className="bg-white"
        />
      </Field>

      <Field label="Vacant unit">
        <SearchSelect
          ariaLabel="Vacant unit"
          required
          items={(unitOptions || []).map((o) => {
            const ugx = Number(o.unit?.monthly_rent_ugx || 0);
            const usd = Number(o.unit?.monthly_rent_usd || 0);
            return {
              id: String(o.id),
              label: o.label || "",
              sublabel: ugx
                ? `UGX ${ugx.toLocaleString("en-US")} / month`
                : usd
                  ? `USD ${usd.toLocaleString("en-US")} / month`
                  : "",
            };
          })}
          value={leaseForm.unit_id ? String(leaseForm.unit_id) : ""}
          onChange={onUnitChange}
          disabled={!leaseForm.property_id}
          placeholder="Select unit…"
          disabledPlaceholder="Select property first…"
          className="bg-white"
        />
      </Field>

      <Field label="Start date">
        <DatePopoverInput
          value={startValue}
          onChange={(val) => onChange({ ...leaseForm, start_date: val })}
          placeholder="DD-MM-YYYY"
        />
      </Field>

      <Field label="End Lease Date (Optional)">
        <DatePopoverInput
          value={endValue}
          onChange={(val) => onChange({ ...leaseForm, end_date: val })}
          placeholder="DD-MM-YYYY"
        />
      </Field>

      <Field label="Monthly rent (UGX)">
        <input
          type="text"
          inputMode="numeric"
          value={monthlyRentDisplay}
          onFocus={() => setRentFocused(true)}
          onBlur={() => setRentFocused(false)}
          onChange={(e) =>
            onChange({
              ...leaseForm,
              monthly_rent: normalizeNumberInput(e.target.value, {
                allowDecimal: false,
              }),
            })
          }
          className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white outline-none"
        />
      </Field>

      <Field label="Security Deposit (Optional)">
        <MoneyInput
          value={leaseForm.deposit_amount}
          onChange={(val) => onChange({ ...leaseForm, deposit_amount: val })}
          disabled={isDepositLocked(leaseForm)}
          className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white outline-none disabled:bg-gray-50 disabled:text-slate-500"
        />
        {isDepositLocked(leaseForm) ? (
          <p className="text-xs text-slate-500">{DEPOSIT_ENDED_MESSAGE}</p>
        ) : isDepositReduction(leaseForm) ? (
          <p className="text-xs text-rose-600" role="alert">
            {DEPOSIT_REDUCTION_MESSAGE}
          </p>
        ) : null}
      </Field>
    </div>
  );
}
