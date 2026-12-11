import { useMemo, useCallback } from "react";
import { RotateCcw } from "lucide-react";
import { Field } from "./Field";
import SearchSelect from "@/components/SearchSelect";
import { useTenantPicker } from "@/hooks/useTenantPicker";
import DatePopoverInput from "@/components/DatePopoverInput";

export function ReverseInvoiceForm({
  propertyId,
  tenantId,
  invoiceId,
  date,
  description,
  amount,
  properties,
  tenants,
  invoices,
  onTenantChange,
  onInvoiceChange,
  onDateChange,
  onDescriptionChange,
  onAmountChange,
  onSubmit,
  isPending,
}) {
  const canSubmit =
    !!invoiceId &&
    !!tenantId &&
    !!date &&
    String(amount || "").length > 0 &&
    Number(amount) > 0;

  const filteredInvoices = useMemo(() => {
    if (!tenantId) return [];
    return invoices || [];
  }, [invoices, tenantId]);

  const selectedInvoice = useMemo(() => {
    if (!invoiceId) return null;
    return (invoices || []).find((inv) => inv.id === Number(invoiceId)) || null;
  }, [invoices, invoiceId]);

  const amountDisplay = useMemo(() => {
    if (!selectedInvoice) return "";
    const unpaidBal =
      (Number(selectedInvoice.amount) || 0) -
      (Number(selectedInvoice.paid_amount) || 0);
    return unpaidBal > 0
      ? `${unpaidBal.toLocaleString()} ${selectedInvoice.currency}`
      : "";
  }, [selectedInvoice]);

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

  const onSelectInvoice = useCallback(
    (invoiceIdStr) => {
      if (!invoiceIdStr) {
        onInvoiceChange("");
        onAmountChange("");
        return;
      }
      const invoice = (invoices || []).find(
        (inv) => String(inv.id) === invoiceIdStr,
      );
      if (!invoice) return;
      onInvoiceChange(invoiceIdStr);
      const unpaidBal =
        (Number(invoice.amount) || 0) - (Number(invoice.paid_amount) || 0);
      // Auto-populate amount with UNPAID BALANCE
      onAmountChange(String(unpaidBal));
    },
    [invoices, onInvoiceChange, onAmountChange],
  );

  return (
    <div className="bg-gray-50 rounded-xl p-5">
      <h3 className="text-lg font-semibold text-slate-800 mb-6 text-center">
        Reverse Rent Invoice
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

        {/* Row 2: Invoice to Reverse dropdown | Amount read-only */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <Field label="Invoice to Reverse">
            <select
              value={invoiceId}
              onChange={(e) => onSelectInvoice(e.target.value)}
              disabled={!tenantId}
              className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white outline-none disabled:bg-gray-100 disabled:text-gray-400"
            >
              {!tenantId ? (
                <option value="">Select tenant first</option>
              ) : (
                <option value="">Select invoice…</option>
              )}
              {filteredInvoices.map((inv) => {
                const invoiceAmt = Number(inv.amount) || 0;
                const paidAmt = Number(inv.paid_amount) || 0;
                const unpaidBal = invoiceAmt - paidAmt;
                return (
                  <option key={inv.id} value={String(inv.id)}>
                    {inv.description} — Balance: {unpaidBal.toLocaleString()}{" "}
                    {inv.currency}
                  </option>
                );
              })}
            </select>
          </Field>

          <Field label="Amount">
            <input
              type="text"
              value={amountDisplay}
              readOnly
              placeholder="Auto-filled after invoice selection"
              className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-gray-100 text-slate-600 text-sm outline-none cursor-default"
            />
          </Field>
        </div>

        {/* Row 3: Reversal Date | Description */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <Field label="Reversal Date">
            <DatePopoverInput
              value={date}
              onChange={onDateChange}
              placeholder="DD-MM-YYYY"
              className="bg-white"
            />
          </Field>

          <Field label="Description (Optional)">
            <input
              value={description}
              onChange={(e) => onDescriptionChange(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white outline-none"
              placeholder="e.g. Invoice reversal"
            />
          </Field>
        </div>
      </div>

      <div className="mt-4 flex items-center justify-end gap-2">
        <button
          onClick={onSubmit}
          disabled={isPending || !canSubmit}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
        >
          <RotateCcw className="w-4 h-4" />
          {isPending ? "Reversing..." : "Reverse Invoice"}
        </button>
      </div>

      <div className="mt-4 text-xs text-slate-500 text-center">
        Reverses the unpaid balance of a rent invoice. Creates accounting entry:
        Debit Due to Landlords, Credit Rent Receivable. Note: Management fees
        are NOT reversed.
      </div>
    </div>
  );
}
