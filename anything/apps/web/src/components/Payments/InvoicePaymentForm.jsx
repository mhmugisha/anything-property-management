import { Save } from "lucide-react";
import { useEffect, useState } from "react";
import DatePopoverInput from "@/components/DatePopoverInput";
import { MoneyInput } from "@/components/MoneyInput";
import { Field } from "./Field";
import SearchSelect from "@/components/SearchSelect";
import { useTenantPicker } from "@/hooks/useTenantPicker";
import { formatCurrencyUGX } from "@/utils/formatCurrencyUGX";

export function InvoicePaymentForm({
  form,
  tenants,
  dueInvoices,
  tenantsLoading,
  invoicesLoading,
  onSubmit,
  onCancel,
  isSaving,
  error,
  onClearError,
}) {
  // Auto-dismiss error after 5 seconds
  useEffect(() => {
    if (error) {
      const timer = setTimeout(() => {
        if (onClearError) {
          onClearError();
        }
      }, 5000);
      return () => clearTimeout(timer);
    }
  }, [error, onClearError]);

  const tenantPicker = useTenantPicker(tenants);

  // Same as the old picker's selection: set the tenant id (number, as
  // before). The form hook's effect then loads the property and resets
  // the dependent fields exactly as it did.
  const handleTenantSelect = (id) => {
    const tenant = tenantPicker.getTenant(id);
    if (!tenant) return;
    form.setTenantRecord(tenant);
    form.setTenantId(tenant.id);
  };

  const [refError, setRefError] = useState("");

  const handleSubmit = () => {
    if (!form.receiptNumber || !form.receiptNumber.trim()) {
      setRefError("Reference number is required");
      return;
    }
    setRefError("");
    onSubmit();
  };

  const invoiceOutstandingText = form.selectedInvoice
    ? formatCurrencyUGX(form.selectedInvoice.outstanding)
    : "—";

  const invoiceLabel = form.selectedInvoice
    ? `${form.selectedInvoice.description} • ${form.selectedInvoice.property_name} • Unit ${form.selectedInvoice.unit_number}`
    : "";

  return (
    <div className="bg-gray-50 rounded-xl p-5">
      <h2 className="text-lg font-semibold text-slate-800 mb-6 text-center">
        Payment on Invoices
      </h2>

      <div className="space-y-3">
        {/* Row 1 - Tenant with search */}
        <Field label="Select Tenant">
          <SearchSelect
            ariaLabel="Select Tenant"
            required
            items={tenantPicker.items}
            onSearch={tenantPicker.onSearch}
            value={form.tenantId ? String(form.tenantId) : ""}
            selectedLabel={form.tenantRecord?.full_name}
            onChange={handleTenantSelect}
            placeholder="Type to search tenants..."
            disabled={tenantsLoading}
            disabledPlaceholder="Loading tenants…"
            className="bg-white"
          />
        </Field>

        {/* Row 2 - Auto-populated Property (read-only) */}
        <Field label="Property (Auto-filled)">
          <input
            type="text"
            value={
              form.propertyName || (form.tenantId ? "No active lease" : "")
            }
            readOnly
            placeholder={form.tenantId ? "" : "Select tenant first..."}
            className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-gray-100 outline-none text-sm text-slate-600"
          />
        </Field>

        {/* Row 3 */}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Invoice To Pay">
            <select
              value={form.invoiceId}
              onChange={(e) => {
                form.setInvoiceId(e.target.value);
                form.setAmount("");
              }}
              className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white outline-none"
              disabled={!form.tenantId || invoicesLoading}
            >
              <option value="">
                {form.tenantId
                  ? invoicesLoading
                    ? "Loading invoices…"
                    : "Select invoice…"
                  : "Select tenant first…"}
              </option>
              {dueInvoices.map((inv) => {
                const outstandingText = formatCurrencyUGX(inv.outstanding);
                const label = `${inv.description} • ${inv.property_name} • Unit ${inv.unit_number} • Due (UGX): ${outstandingText}`;
                return (
                  <option key={inv.id} value={inv.id}>
                    {label}
                  </option>
                );
              })}
            </select>
          </Field>

          <Field label="Invoice Outstanding (UGX)">
            <input
              value={invoiceOutstandingText}
              readOnly
              className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-gray-100 outline-none"
            />
            {form.selectedInvoice ? (
              <div className="mt-1 text-[11px] text-slate-500">
                {invoiceLabel}
              </div>
            ) : null}
          </Field>
        </div>

        {/* Row 4 */}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Amount Paid (UGX)">
            <MoneyInput
              value={form.amount}
              onChange={(val) => form.setAmount(val)}
              placeholder="e.g. 500000"
            />
            <div className="mt-1 text-[11px] text-slate-500">
              Partial payments are allowed.
            </div>
          </Field>

          <Field label="Payment Date">
            <DatePopoverInput
              value={form.paymentDate}
              onChange={form.setPaymentDate}
              placeholder="DD-MM-YYYY"
              className="bg-white"
            />
          </Field>
        </div>

        {/* Row 5 */}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Method">
            <select
              value={form.paymentMethod}
              onChange={(e) => form.setPaymentMethod(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white outline-none"
            >
              <option value="Cash">Cash</option>
              <option value="Bank Transfer">Bank Transfer</option>
              <option value="MTN MoMo">MTN MoMo</option>
              <option value="Airtel Money">Airtel Money</option>
            </select>
          </Field>

          <Field label="Reference number">
            <input
              value={form.receiptNumber}
              onChange={(e) => {
                form.setReceiptNumber(e.target.value);
                if (refError) setRefError("");
              }}
              className={`w-full px-3 py-2 rounded-lg border bg-white outline-none ${
                refError ? "border-rose-400" : "border-gray-200"
              }`}
              placeholder="e.g. RCT-001"
            />
            {refError ? (
              <div className="mt-1 text-[11px] text-rose-600">{refError}</div>
            ) : null}
          </Field>
        </div>

        {/* Row 6 - Notes */}
        <Field label="Notes (Optional)">
          <input
            value={form.notes}
            onChange={(e) => form.setNotes(e.target.value)}
            className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white outline-none"
          />
        </Field>
      </div>

      {error ? (
        <div className="mt-3 rounded-lg bg-rose-50 border border-rose-200 p-3 text-sm text-rose-700">
          {error?.message || "Could not record payment. Please check inputs."}
        </div>
      ) : null}

      <div className="mt-4 flex items-center justify-end gap-2">
        <button
          onClick={onCancel}
          className="px-3 py-2 rounded-lg border border-gray-200 hover:bg-gray-50"
        >
          Cancel
        </button>
        <button
          onClick={handleSubmit}
          disabled={isSaving || !form.isValid()}
          className="inline-flex items-center gap-2 px-5 py-3 rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
        >
          <Save className="w-4 h-4" />
          {isSaving ? "Saving..." : "Save Payment"}
        </button>
      </div>
    </div>
  );
}
