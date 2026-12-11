import { useState, useMemo, useCallback } from "react";
import { Save } from "lucide-react";
import { Field } from "./Field";
import SearchSelect from "@/components/SearchSelect";
import DatePopoverInput from "@/components/DatePopoverInput";
import { MoneyInput } from "@/components/MoneyInput";

export function LandlordDeductionForm({
  landlordId,
  propertyId,
  date,
  description,
  amount,
  paymentAccountId,
  creditMode = "cash_bank",
  incomeAccountId,
  landlords,
  properties,
  paymentAccounts,
  incomeAccounts,
  onLandlordChange,
  onPropertyChange,
  onDateChange,
  onDescriptionChange,
  onAmountChange,
  onPaymentAccountChange,
  onCreditModeChange,
  onIncomeAccountChange,
  onReferenceChange,
  reference,
  onSubmit,
  isPending,
}) {
  const [propertyDisplay, setPropertyDisplay] = useState("");
  const [refWarning, setRefWarning] = useState(false);

  const handleSubmit = () => {
    // Soft warning: warn when the reference is blank, but still allow submission.
    setRefWarning(!reference || !reference.trim());
    onSubmit();
  };

  const canPost =
    !!landlordId &&
    !!propertyId &&
    !!date &&
    !!description &&
    !!amount &&
    (creditMode === "income" ? !!incomeAccountId : !!paymentAccountId);

  const isIncome = creditMode === "income";

  // Landlord list: phone and property names underneath, as the old
  // picker showed property names.
  const landlordItems = useMemo(
    () =>
      (landlords || []).map((l) => {
        const propNames = (properties || [])
          .filter((p) => String(p.landlord_id) === String(l.id))
          .map((p) => p.property_name)
          .join(", ");
        return {
          id: String(l.id),
          label: `${l.title ? `${l.title} ` : ""}${l.full_name}`,
          sublabel: [l.phone, propNames].filter(Boolean).join(" • "),
        };
      }),
    [landlords, properties],
  );

  const filteredProperties = useMemo(() => {
    if (!landlordId) return [];
    return (properties || []).filter(
      (p) => String(p.landlord_id) === String(landlordId),
    );
  }, [properties, landlordId]);

  // Same as the old picker's selection: set the landlord, then auto-select
  // the property when the landlord has exactly one, otherwise clear it.
  const onSelectLandlord = useCallback(
    (id) => {
      const landlord = (landlords || []).find(
        (l) => String(l.id) === String(id),
      );
      if (!landlord) return;
      onLandlordChange(String(landlord.id));
      const landlordProps = (properties || []).filter(
        (p) => String(p.landlord_id) === String(landlord.id),
      );
      if (landlordProps.length === 1) {
        onPropertyChange(String(landlordProps[0].id));
        setPropertyDisplay(landlordProps[0].property_name || "");
      } else {
        onPropertyChange("");
        setPropertyDisplay("");
      }
    },
    [landlords, onLandlordChange, onPropertyChange, properties],
  );

  const paymentAccountOptions = (paymentAccounts || []).map((acc) => ({
    value: String(acc.id),
    label: `${acc.account_code} • ${acc.account_name}`,
  }));

  const incomeAccountOptions = (incomeAccounts || []).map((acc) => ({
    value: String(acc.id),
    label: `${acc.account_code} • ${acc.account_name}`,
  }));

  return (
    <div className="bg-gray-50 rounded-xl p-5">
      <h3 className="text-lg font-semibold text-slate-800 mb-6 text-center">
        New Landlord Deduction
      </h3>

      <div className="space-y-3">
        {/* Row 1: Landlord search | Property */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <Field label="Landlord">
            <SearchSelect
              ariaLabel="Landlord"
              required
              items={landlordItems}
              value={landlordId ? String(landlordId) : ""}
              onChange={onSelectLandlord}
              placeholder="Search landlord by name…"
              className="bg-white"
            />
          </Field>

          <Field label="Property">
            {landlordId && filteredProperties.length === 1 ? (
              <input
                type="text"
                value={propertyDisplay}
                readOnly
                className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-gray-100 text-slate-600 text-sm outline-none cursor-default"
              />
            ) : (
              <select
                value={propertyId}
                onChange={(e) => {
                  onPropertyChange(e.target.value);
                  const found = filteredProperties.find(
                    (p) => String(p.id) === e.target.value,
                  );
                  setPropertyDisplay(found ? found.property_name : "");
                }}
                disabled={!landlordId || filteredProperties.length === 0}
                className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white outline-none disabled:bg-gray-100 disabled:text-slate-500"
              >
                {!landlordId ? (
                  <option value="">Select landlord first…</option>
                ) : (
                  <option value="">Select property…</option>
                )}
                {filteredProperties.map((p) => (
                  <option key={p.id} value={String(p.id)}>
                    {p.property_name}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </div>

        {/* Row 2: Amount | Date */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <Field label="Amount (UGX)">
            <MoneyInput
              value={amount}
              onChange={(val) => onAmountChange(val)}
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

        {/* Row 3: Description | Deduction type */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <Field label="Description">
            <input
              value={description}
              onChange={(e) => onDescriptionChange(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white outline-none"
              placeholder="e.g. Plumbing repair"
            />
          </Field>

          <Field label="Deduction type">
            <div className="flex flex-wrap gap-x-4 gap-y-1 py-2 text-sm text-slate-700">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="landlord-deduction-credit-mode"
                  value="cash_bank"
                  checked={!isIncome}
                  onChange={() => onCreditModeChange?.("cash_bank")}
                />
                Paid from (cash/bank)
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="landlord-deduction-credit-mode"
                  value="income"
                  checked={isIncome}
                  onChange={() => onCreditModeChange?.("income")}
                />
                Recognise as income
              </label>
            </div>
          </Field>
        </div>

        {/* Row 4: Credit account (cash/bank or income) */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {isIncome ? (
            <Field label="Income account (no cash paid out)">
              <select
                value={incomeAccountId || ""}
                onChange={(e) => onIncomeAccountChange?.(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white outline-none"
              >
                <option value="">Select income account…</option>
                {incomeAccountOptions.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </Field>
          ) : (
            <Field label="Paid from Account (cash/bank)">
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
          )}

          {/* Reference (optional) */}
          <Field label="Reference (Optional)">
            <input
              value={reference || ""}
              onChange={(e) => {
                onReferenceChange(e.target.value);
                if (refWarning) setRefWarning(false);
              }}
              className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white outline-none"
              placeholder="e.g. MV-2026-001"
            />
            {refWarning && (!reference || !reference.trim()) ? (
              <div className="mt-1 text-[11px] text-amber-600">
                No reference number — are you sure?
              </div>
            ) : null}
          </Field>
        </div>
      </div>

      <div className="mt-4 flex items-center justify-end gap-2">
        <button
          onClick={handleSubmit}
          disabled={isPending || !canPost}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
        >
          <Save className="w-4 h-4" />
          {isPending ? "Saving..." : "Record Deduction"}
        </button>
      </div>

      <div className="mt-4 text-xs text-slate-500 text-center">
        {isIncome
          ? "Charge the landlord a fee or commission: reduces what is due to the landlord and records company income. No cash or bank is touched."
          : "Deduct expenses paid on behalf of the landlord"}
      </div>
    </div>
  );
}
