import { useState, useEffect, useMemo } from "react";

export function useInvoicePaymentForm(
  defaultDate,
  dueInvoices,
  allTenants = [],
) {
  const [propertyId, setPropertyId] = useState("");
  const [propertyName, setPropertyName] = useState(""); // Display name for auto-filled property
  const [tenantId, setTenantId] = useState("");
  // Full record of the chosen tenant (from the picker), used when the
  // tenant came from a server search and is not in allTenants.
  const [tenantRecord, setTenantRecord] = useState(null);
  const [invoiceId, setInvoiceId] = useState("");
  const [paymentDate, setPaymentDate] = useState(defaultDate);
  const [amount, setAmount] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("MTN MoMo");
  const [receiptNumber, setReceiptNumber] = useState("");
  const [notes, setNotes] = useState("");

  // When tenant is selected, auto-populate property from their current lease
  useEffect(() => {
    const fromRecord =
      tenantRecord && String(tenantRecord.id) === String(tenantId)
        ? tenantRecord
        : null;
    if (tenantId && (allTenants.length > 0 || fromRecord)) {
      const tenant =
        allTenants.find((t) => String(t.id) === String(tenantId)) || fromRecord;
      if (tenant && tenant.current_property_id) {
        setPropertyId(String(tenant.current_property_id));
        setPropertyName(tenant.current_property_name || "");
      } else {
        // Tenant has no active lease
        setPropertyId("");
        setPropertyName("");
      }
    } else {
      setPropertyId("");
      setPropertyName("");
    }
    setInvoiceId("");
    setAmount("");
  }, [tenantId, allTenants, tenantRecord]);

  useEffect(() => {
    setInvoiceId("");
    setAmount("");
  }, [propertyId]);

  const selectedInvoice = useMemo(() => {
    return dueInvoices.find((i) => String(i.id) === String(invoiceId)) || null;
  }, [dueInvoices, invoiceId]);

  useEffect(() => {
    if (!selectedInvoice) return;
    const out = Number(selectedInvoice.outstanding || 0);
    setAmount(String(out));
  }, [selectedInvoice]);

  const reset = () => {
    setPropertyId("");
    setPropertyName("");
    setTenantId("");
    setTenantRecord(null);
    setInvoiceId("");
    setAmount("");
    setReceiptNumber("");
    setNotes("");
  };

  const getPayload = () => ({
    invoice_id: Number(invoiceId),
    payment_date: paymentDate,
    amount: Number(amount),
    payment_method: paymentMethod,
    reference_number: receiptNumber || null,
    notes: notes || null,
  });

  const isValid = () => {
    return propertyId && tenantId && invoiceId && amount;
  };

  return {
    propertyId,
    setPropertyId,
    propertyName,
    setPropertyName,
    tenantId,
    setTenantId,
    tenantRecord,
    setTenantRecord,
    invoiceId,
    setInvoiceId,
    paymentDate,
    setPaymentDate,
    amount,
    setAmount,
    paymentMethod,
    setPaymentMethod,
    receiptNumber,
    setReceiptNumber,
    notes,
    setNotes,
    selectedInvoice,
    reset,
    getPayload,
    isValid,
  };
}
