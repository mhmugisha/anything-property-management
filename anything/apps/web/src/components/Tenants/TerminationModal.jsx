"use client";

import { useState, useEffect, useMemo } from "react";
import {
  X,
  ChevronRight,
  ChevronLeft,
  AlertTriangle,
  CheckCircle2,
  XCircle,
} from "lucide-react";
import { useTerminationSummary, useEndTenantLease } from "@/hooks/useTenants";
import { MoneyInput } from "@/components/MoneyInput";
import { sortInvoicesOldestFirst } from "@/utils/depositAllocation";
import {
  checkTerminationSettlement,
  splitCredit,
} from "@/utils/terminationSettlement";
import {
  laterPaidMessage,
  laterPaidPaymentLine,
} from "@/utils/terminationLaterPaid";

function fmt(n) {
  return new Intl.NumberFormat("en-UG", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(Number(n || 0));
}

function fmtDate(d) {
  if (!d) return "—";
  const s = String(d).slice(0, 10);
  const [y, m, dd] = s.split("-");
  const months = [
    "Jan","Feb","Mar","Apr","May","Jun",
    "Jul","Aug","Sep","Oct","Nov","Dec",
  ];
  return `${dd} ${months[Number(m) - 1]} ${y}`;
}

function StepIndicator({ current, total }) {
  return (
    <div className="flex items-center gap-1.5 mb-6">
      {Array.from({ length: total }).map((_, i) => (
        <div
          key={i}
          className={`h-1.5 rounded-full flex-1 transition-colors ${
            i < current
              ? "bg-[#0B1F3A]"
              : i === current
                ? "bg-[#0B1F3A] opacity-60"
                : "bg-gray-200"
          }`}
        />
      ))}
    </div>
  );
}

function SectionLabel({ children }) {
  return (
    <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-3">
      {children}
    </p>
  );
}

// Starts undecided: the user must pick one for every invoice.
function InvoiceRow({ invoice, action, onChange }) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 sm:gap-3 py-2.5 border-b border-gray-100 last:border-0">
      <div className="min-w-0">
        <div className="text-sm text-slate-800 font-medium truncate">
          {invoice.description ||
            `Rent – ${invoice.invoice_month}/${invoice.invoice_year}`}
        </div>
        <div className="text-xs text-slate-500">
          Outstanding: UGX {fmt(invoice.outstanding)}
          {action === "keep" ? (
            <span className="ml-2 text-amber-700 font-medium">Kept open</span>
          ) : action === "void" ? (
            <span className="ml-2 text-rose-700 font-medium">Voided</span>
          ) : (
            <span className="ml-2 text-slate-500 italic">Choose one</span>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 sm:flex-shrink-0">
        <button
          type="button"
          onClick={() => onChange(invoice.id, "keep")}
          aria-pressed={action === "keep"}
          className={`flex-1 sm:flex-none px-2.5 py-1.5 rounded-md border text-xs font-medium transition-colors ${
            action === "keep"
              ? "bg-amber-500 border-amber-500 text-white"
              : "bg-white border-amber-300 text-amber-800 hover:bg-amber-50"
          }`}
        >
          Keep open (tenant still owes)
        </button>
        <button
          type="button"
          onClick={() => onChange(invoice.id, "void")}
          aria-pressed={action === "void"}
          className={`flex-1 sm:flex-none px-2.5 py-1.5 rounded-md border text-xs font-medium transition-colors ${
            action === "void"
              ? "bg-rose-600 border-rose-600 text-white"
              : "bg-white border-rose-300 text-rose-700 hover:bg-rose-50"
          }`}
        >
          Void
        </button>
      </div>
    </div>
  );
}

function SettlementLine({ ok, label, text, problem }) {
  return (
    <div className="flex items-start gap-2.5 px-4 py-3">
      {ok ? (
        <CheckCircle2 className="w-4 h-4 text-emerald-600 flex-shrink-0 mt-0.5" />
      ) : (
        <XCircle className="w-4 h-4 text-rose-500 flex-shrink-0 mt-0.5" />
      )}
      <div className="min-w-0">
        <div className="text-slate-800">
          <span className="font-medium">{label}:</span> {text}
        </div>
        {!ok && problem ? (
          <div className="text-xs text-rose-600 mt-0.5">{problem}</div>
        ) : null}
      </div>
    </div>
  );
}

export default function TerminationModal({ tenantId, leaseId, tenantName, onClose, onSuccess }) {
  const today = new Date().toISOString().slice(0, 10);

  const [step, setStep] = useState(0);
  const [terminationDate, setTerminationDate] = useState(today);
  const [invoiceActions, setInvoiceActions] = useState({});
  const [depositForm, setDepositForm] = useState({
    deduction_amount: "",
    deduction_description: "",
    deduction_income_account_id: "",
    refund_account_id: "",
    settlement_date: today,
  });
  const [prepaymentForm, setPrepaymentForm] = useState({
    action: "refund",
    refund_account_id: "",
    // Split: amount refunded; the rest is written off.
    refund_amount: "",
    // Income account the write-off (or the write-off part of a split) goes to.
    writeoff_account_id: "",
    transaction_date: today,
  });
  const [submitError, setSubmitError] = useState(null);
  // Deposit pays unpaid rent first (default on). applyAmounts: invoice id ->
  // amount typed (string); applyChecked: invoice id -> ticked.
  const [applyDeposit, setApplyDeposit] = useState(true);
  const [applyAmounts, setApplyAmounts] = useState({});
  const [applyChecked, setApplyChecked] = useState({});

  const summaryQuery = useTerminationSummary(leaseId, terminationDate, true);
  const summary = summaryQuery.data;

  const endLeaseMutation = useEndTenantLease();

  const hasDeposit = summary?.deposit?.has_deposit === true;
  const hasPositivePrepayment = (summary?.prepayment?.balance || 0) > 0;
  const depositBalance = summary?.deposit?.balance || 0;
  const depositInvoices = useMemo(
    () => sortInvoicesOldestFirst(summary?.deposit?.open_invoices || []),
    [summary?.deposit?.open_invoices],
  );

  // Proposal from the server (oldest first, capped); re-applied whenever the
  // summary changes (e.g. a new termination date).
  useEffect(() => {
    const proposal = summary?.deposit?.proposed_applications || [];
    const amounts = {};
    const checked = {};
    for (const inv of summary?.deposit?.open_invoices || []) {
      const p = proposal.find((a) => Number(a.invoice_id) === Number(inv.id));
      amounts[inv.id] = p ? String(p.amount) : "";
      checked[inv.id] = !!p;
    }
    setApplyAmounts(amounts);
    setApplyChecked(checked);
  }, [summary?.deposit?.proposed_applications, summary?.deposit?.open_invoices]);

  // What the user has chosen to apply: invoice id -> amount.
  const appliedById = useMemo(() => {
    const out = {};
    if (!applyDeposit) return out;
    for (const inv of depositInvoices) {
      if (!applyChecked[inv.id]) continue;
      const n = Number(String(applyAmounts[inv.id] || "").replace(/,/g, ""));
      if (Number.isFinite(n) && n > 0) out[inv.id] = n;
    }
    return out;
  }, [applyDeposit, applyChecked, applyAmounts, depositInvoices]);
  const appliedTotal = Object.values(appliedById).reduce((s, n) => s + n, 0);
  const remainingDeposit = Math.max(0, depositBalance - appliedTotal);

  const applyErrors = useMemo(() => {
    const errs = {};
    for (const inv of depositInvoices) {
      const n = appliedById[inv.id];
      if (n === undefined) continue;
      if (!Number.isInteger(n)) errs[inv.id] = "Whole amounts only";
      else if (n > inv.outstanding) errs[inv.id] = "More than outstanding";
    }
    return errs;
  }, [appliedById, depositInvoices]);

  // Outstanding after the deposit is applied, for the keep/void step.
  const remainingAfterDeposit = (inv) =>
    Math.max(0, Number(inv.outstanding || 0) - (appliedById[inv.id] || 0));
  const unpaidAfterDeposit = (summary?.pre_term_invoices || []).filter(
    (inv) => remainingAfterDeposit(inv) > 0,
  );
  const hasPreTermInvoices = unpaidAfterDeposit.length > 0;

  // Compute step indices dynamically based on what's applicable. The deposit
  // comes before keep/void: it pays unpaid rent first, and keep/void then
  // covers only what is still unpaid.
  const steps = [
    "termination_date",
    hasDeposit ? "deposit" : null,
    hasPreTermInvoices ? "pre_term_invoices" : null,
    hasPositivePrepayment ? "prepayment" : null,
    "settlement",
  ].filter(Boolean);

  const currentStepName = steps[step] || "settlement";

  function nextStep() {
    if (step < steps.length - 1) setStep((s) => s + 1);
  }

  function prevStep() {
    if (step > 0) setStep((s) => s - 1);
  }

  // Sync settlement date to termination date on first load
  useEffect(() => {
    setDepositForm((f) => ({ ...f, settlement_date: terminationDate }));
    setPrepaymentForm((f) => ({ ...f, transaction_date: terminationDate }));
  }, [terminationDate]);

  const deductionAmount = Number(depositForm.deduction_amount) || 0;
  const netRefund = Math.max(0, remainingDeposit - deductionAmount);

  const depositAmountError =
    Object.keys(applyErrors).length > 0
      ? "Fix the amounts applied to rent."
      : appliedTotal > depositBalance
        ? "More applied to rent than the deposit held."
        : deductionAmount > remainingDeposit
          ? "The deduction is more than the deposit left after rent."
          : null;

  // Credit: refund all, write off all, or split (refund part, write off the rest).
  const prepaymentBalance = Number(summary?.prepayment?.balance || 0);
  const creditSplit = splitCredit(prepaymentBalance, {
    action: prepaymentForm.action,
    refund_amount: prepaymentForm.refund_amount,
  });
  const creditRefund = creditSplit.ok ? creditSplit.refund : 0;
  const creditWriteoff = creditSplit.ok ? creditSplit.writeoff : 0;

  // "4xxx – Name" of the chosen write-off income account, for the summary.
  const writeoffAccount =
    creditWriteoff > 0 && prepaymentForm.writeoff_account_id
      ? (summary?.income_accounts || []).find(
          (a) => String(a.id) === String(prepaymentForm.writeoff_account_id),
        )
      : null;
  const writeoffAccountLabel = writeoffAccount
    ? `${writeoffAccount.account_code} – ${writeoffAccount.account_name}`
    : null;

  // Mark's rule: deposit to 0, credit to 0, a decision on every invoice.
  // Same check the server runs before it ends the lease.
  const settlement = checkTerminationSettlement({
    deposit: {
      held: depositBalance,
      applied: appliedTotal,
      deduction: deductionAmount,
      refund: netRefund,
      hasRefundAccount: !!depositForm.refund_account_id,
      hasDeductionAccount: !!depositForm.deduction_income_account_id,
    },
    credit: {
      balance: hasPositivePrepayment ? prepaymentBalance : 0,
      refunded: creditRefund,
      writtenOff: creditWriteoff,
      hasRefundAccount: !!prepaymentForm.refund_account_id,
      hasWriteoffAccount: !!prepaymentForm.writeoff_account_id,
    },
    invoices: {
      unpaid: unpaidAfterDeposit.map((inv) => ({
        id: inv.id,
        description: inv.description,
        invoice_month: inv.invoice_month,
        invoice_year: inv.invoice_year,
        outstanding: remainingAfterDeposit(inv),
      })),
      decisions: invoiceActions,
    },
  });

  const depositStepError =
    depositAmountError || settlement.deposit.problems[0] || null;
  const creditStepError = !creditSplit.ok
    ? creditSplit.error
    : settlement.credit.problems[0] || null;
  const invoiceStepError = settlement.invoices.problems[0] || null;

  // Later months with money on them block ending from this date.
  const laterPaidInvoices = summary?.later_paid_invoices || [];
  const laterPaidBlocked = laterPaidInvoices.length > 0;

  // What is still missing on the current step (blocks Next / Finish).
  const stepError =
    currentStepName === "termination_date" && laterPaidBlocked
      ? "Reverse the payments on the later months first, or choose a later termination date."
      : currentStepName === "deposit"
      ? depositStepError
      : currentStepName === "pre_term_invoices"
        ? invoiceStepError
        : currentStepName === "prepayment"
          ? creditStepError
          : currentStepName === "settlement"
            ? depositAmountError || settlement.problems[0] || null
            : null;

  function buildPayload() {
    // Keep/void only for what is still unpaid after the deposit. Every one
    // has a decision by now (Finish is disabled otherwise).
    const stillUnpaid = new Set(unpaidAfterDeposit.map((inv) => String(inv.id)));
    const invoiceHandling = Object.entries(invoiceActions)
      .filter(
        ([invoice_id, action]) =>
          stillUnpaid.has(String(invoice_id)) &&
          (action === "keep" || action === "void"),
      )
      .map(([invoice_id, action]) => ({ invoice_id: Number(invoice_id), action }));

    const depositApplications = Object.entries(appliedById).map(
      ([invoice_id, amount]) => ({ invoice_id: Number(invoice_id), amount }),
    );

    let depositSettlement = null;
    if (hasDeposit) {
      const deductionIncomeAccountId = depositForm.deduction_income_account_id
        ? Number(depositForm.deduction_income_account_id)
        : null;
      const refundAccountId = depositForm.refund_account_id
        ? Number(depositForm.refund_account_id)
        : null;

      if (refundAccountId || deductionAmount > 0 || netRefund > 0) {
        depositSettlement = {
          net_refund: netRefund,
          refund_account_id: refundAccountId,
          deduction_amount: deductionAmount,
          deduction_description: depositForm.deduction_description || null,
          deduction_income_account_id: deductionAmount > 0 ? deductionIncomeAccountId : null,
          transaction_date: depositForm.settlement_date || terminationDate,
        };
      }
    }

    let prepaymentHandling = null;
    if (hasPositivePrepayment && prepaymentForm.action) {
      prepaymentHandling = {
        action: prepaymentForm.action,
        refund_account_id:
          creditRefund > 0 && prepaymentForm.refund_account_id
            ? Number(prepaymentForm.refund_account_id)
            : null,
        writeoff_account_id:
          creditWriteoff > 0 && prepaymentForm.writeoff_account_id
            ? Number(prepaymentForm.writeoff_account_id)
            : null,
        ...(prepaymentForm.action === "split"
          ? { refund_amount: creditRefund }
          : {}),
        transaction_date: prepaymentForm.transaction_date || terminationDate,
      };
    }

    return {
      lease_id: leaseId,
      termination_date: terminationDate,
      invoice_handling: invoiceHandling,
      deposit_applications: depositApplications,
      deposit_settlement: depositSettlement,
      prepayment_handling: prepaymentHandling,
    };
  }

  function handleSubmit() {
    setSubmitError(null);
    endLeaseMutation.mutate(
      { tenantId, payload: buildPayload() },
      {
        onSuccess: () => {
          onSuccess?.();
          onClose();
        },
        onError: (e) => {
          setSubmitError(e?.message || "Could not end lease. Please try again.");
        },
      },
    );
  }

  const isLoading = summaryQuery.isLoading;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative w-full max-w-lg bg-white rounded-2xl shadow-xl border border-gray-100 flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-5 pt-5 pb-4 border-b border-gray-100">
          <div>
            <h2 className="text-base font-semibold text-slate-800">
              End Lease
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">{tenantName}</p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-gray-100 text-slate-400"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4">
          <StepIndicator current={step} total={steps.length} />

          {isLoading && (
            <div className="text-center py-8 text-slate-500 text-sm">
              Loading termination summary…
            </div>
          )}

          {summaryQuery.isError && (
            <div className="rounded-lg bg-rose-50 border border-rose-200 p-3 text-sm text-rose-700">
              Could not load termination summary. Please try again.
            </div>
          )}

          {!isLoading && !summaryQuery.isError && (
            <>
              {/* STEP: Termination date */}
              {currentStepName === "termination_date" && (
                <div className="space-y-4">
                  <div>
                    <SectionLabel>Step 1 — Select termination date</SectionLabel>
                    <label className="block text-sm text-slate-700 mb-1.5">
                      Termination date
                    </label>
                    <input
                      type="date"
                      value={terminationDate}
                      onChange={(e) => setTerminationDate(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-slate-300"
                    />
                  </div>

                  {laterPaidBlocked && (
                    <div className="rounded-xl bg-rose-50 border border-rose-300 p-4 text-sm text-rose-800 space-y-3">
                      <div className="flex items-start gap-1.5 font-medium">
                        <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                        <span>{laterPaidMessage(terminationDate)}</span>
                      </div>
                      <ul className="space-y-2">
                        {laterPaidInvoices.map((inv) => (
                          <li
                            key={inv.id}
                            className="rounded-lg bg-white/70 border border-rose-200 px-3 py-2"
                          >
                            <div className="font-medium text-rose-900">
                              {inv.label}
                            </div>
                            <div className="text-xs text-rose-700">
                              Amount UGX {fmt(inv.amount)} · applied UGX{" "}
                              {fmt(inv.applied)}
                            </div>
                            {(inv.payments || []).length > 0 ? (
                              <ul className="mt-1 space-y-0.5 text-xs text-rose-800">
                                {inv.payments.map((p) => (
                                  <li key={p.allocation_id} className="break-words">
                                    {laterPaidPaymentLine(p)}
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              <div className="mt-1 text-xs text-rose-700">
                                Marked paid with no live payment listed — check
                                this invoice in Payments.
                              </div>
                            )}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {summary && (
                    <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-2 text-sm">
                      {summary.auto_void_count > 0 ? (
                        <div className="text-slate-700">
                          <span className="font-medium">
                            {summary.auto_void_count} invoice
                            {summary.auto_void_count !== 1 ? "s" : ""}
                          </span>{" "}
                          after {fmtDate(terminationDate)} will be auto-voided
                          {summary.auto_void_total > 0 && (
                            <span className="text-slate-500">
                              {" "}(UGX {fmt(summary.auto_void_total)} cleared)
                            </span>
                          )}
                        </div>
                      ) : (
                        <div className="text-slate-500">
                          No future invoices to void for this termination date.
                        </div>
                      )}

                      {summary.pre_term_count > 0 && (
                        <div className="text-amber-700 flex items-start gap-1.5">
                          <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                          <span>
                            {summary.pre_term_count} unpaid invoice
                            {summary.pre_term_count !== 1 ? "s" : ""} before
                            termination date — UGX{" "}
                            {fmt(summary.pre_term_outstanding)} outstanding.
                            You&apos;ll review these next.
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* STEP: Pre-termination invoices */}
              {currentStepName === "pre_term_invoices" && (
                <div>
                  <SectionLabel>
                    {`Step ${steps.indexOf("pre_term_invoices") + 1} — Review unpaid invoices before termination`}
                  </SectionLabel>
                  <p className="text-sm text-slate-600 mb-4">
                    These invoices are dated on or before the termination date
                    and still have an outstanding balance
                    {appliedTotal > 0 ? " after the deposit is applied" : ""}.
                    Choose Keep open (the tenant still owes it after the
                    lease ends) or Void for each one.
                  </p>
                  <div>
                    {unpaidAfterDeposit.map((inv) => (
                      <InvoiceRow
                        key={inv.id}
                        invoice={{ ...inv, outstanding: remainingAfterDeposit(inv) }}
                        action={invoiceActions[inv.id] || null}
                        onChange={(invoiceId, action) =>
                          setInvoiceActions((prev) => ({
                            ...prev,
                            [invoiceId]: action,
                          }))
                        }
                      />
                    ))}
                  </div>
                  {(() => {
                    const keptTotal = unpaidAfterDeposit
                      .filter((inv) => invoiceActions[inv.id] === "keep")
                      .reduce((s, inv) => s + remainingAfterDeposit(inv), 0);
                    return keptTotal > 0 ? (
                      <div className="mt-3 text-sm text-amber-700 font-medium">
                        UGX {fmt(keptTotal)} will remain open.
                      </div>
                    ) : null;
                  })()}
                </div>
              )}

              {/* STEP: Deposit settlement */}
              {currentStepName === "deposit" && (
                <div className="space-y-4">
                  <SectionLabel>
                    {`Step ${steps.indexOf("deposit") + 1} — Security deposit settlement`}
                  </SectionLabel>

                  <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 text-sm">
                    <span className="text-slate-600">Deposit held:</span>{" "}
                    <span className="font-semibold text-slate-800">
                      UGX {fmt(depositBalance)}
                    </span>
                  </div>

                  {depositInvoices.length > 0 ? (
                    <div className="rounded-xl border border-gray-200 p-3 space-y-3">
                      <label className="flex items-start gap-2 text-sm text-slate-800 cursor-pointer">
                        <input
                          type="checkbox"
                          className="mt-0.5"
                          checked={applyDeposit}
                          onChange={(e) => setApplyDeposit(e.target.checked)}
                        />
                        <span>
                          <span className="font-medium">
                            Apply deposit to unpaid invoices on this lease
                          </span>
                          <span className="block text-xs text-slate-500">
                            Unpaid rent is paid from the deposit first, oldest
                            invoice first.
                          </span>
                        </span>
                      </label>

                      {applyDeposit ? (
                        <div className="divide-y divide-gray-100">
                          {depositInvoices.map((inv) => {
                            const ticked = !!applyChecked[inv.id];
                            const err = applyErrors[inv.id];
                            return (
                              <div
                                key={inv.id}
                                className="py-2 flex flex-col sm:flex-row sm:items-center gap-2"
                              >
                                <label className="flex items-start gap-2 min-w-0 flex-1 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    className="mt-0.5"
                                    checked={ticked}
                                    onChange={(e) =>
                                      setApplyChecked((prev) => ({
                                        ...prev,
                                        [inv.id]: e.target.checked,
                                      }))
                                    }
                                  />
                                  <span className="min-w-0">
                                    <span className="block text-sm text-slate-800 truncate">
                                      {inv.description ||
                                        `Rent – ${inv.invoice_month}/${inv.invoice_year}`}
                                    </span>
                                    <span className="block text-xs text-slate-500">
                                      Outstanding: UGX {fmt(inv.outstanding)}
                                    </span>
                                  </span>
                                </label>
                                <div className="sm:w-36">
                                  <label
                                    htmlFor={`deposit-apply-${inv.id}`}
                                    className="sr-only"
                                  >
                                    Amount applied from deposit
                                  </label>
                                  <MoneyInput
                                    id={`deposit-apply-${inv.id}`}
                                    disabled={!ticked}
                                    value={applyAmounts[inv.id] ?? ""}
                                    onChange={(val) =>
                                      setApplyAmounts((prev) => ({
                                        ...prev,
                                        [inv.id]: val,
                                      }))
                                    }
                                    className={`w-full px-3 py-1.5 rounded-lg border text-sm text-right focus:outline-none focus:ring-2 focus:ring-slate-300 disabled:bg-gray-50 disabled:text-slate-400 ${
                                      err ? "border-rose-300" : "border-gray-200"
                                    }`}
                                    placeholder="0"
                                  />
                                  {err ? (
                                    <div className="text-[11px] text-rose-600 mt-0.5 text-right">
                                      {err}
                                    </div>
                                  ) : null}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ) : null}

                      <div className="flex justify-between text-sm">
                        <span className="text-slate-600">Applied to rent</span>
                        <span className="font-semibold text-slate-800">
                          UGX {fmt(appliedTotal)}
                        </span>
                      </div>
                    </div>
                  ) : null}

                  <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 text-sm">
                    <span className="text-slate-600">Remaining deposit:</span>{" "}
                    <span className="font-semibold text-slate-800">
                      UGX {fmt(remainingDeposit)}
                    </span>
                  </div>

                  <div>
                    <label className="block text-xs text-slate-600 mb-1">
                      Deduction (damage, cleaning, etc.) — 0 = refund the rest
                    </label>
                    <MoneyInput
                      value={depositForm.deduction_amount}
                      onChange={(val) =>
                        setDepositForm((f) => ({
                          ...f,
                          deduction_amount: val,
                        }))
                      }
                      className="w-full px-3 py-2 rounded-lg border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-slate-300"
                      placeholder="0"
                    />
                  </div>

                  {deductionAmount > 0 && (
                    <>
                      <div>
                        <label className="block text-xs text-slate-600 mb-1">
                          Deduction description{" "}
                          <span className="text-rose-500">*</span>
                        </label>
                        <input
                          type="text"
                          value={depositForm.deduction_description}
                          onChange={(e) =>
                            setDepositForm((f) => ({
                              ...f,
                              deduction_description: e.target.value,
                            }))
                          }
                          className="w-full px-3 py-2 rounded-lg border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-slate-300"
                          placeholder="e.g. Broken window repair"
                        />
                      </div>

                      <div>
                        <label className="block text-xs text-slate-600 mb-1">
                          Deduction income account{" "}
                          <span className="text-rose-500">*</span>
                        </label>
                        <select
                          value={depositForm.deduction_income_account_id}
                          onChange={(e) =>
                            setDepositForm((f) => ({
                              ...f,
                              deduction_income_account_id: e.target.value,
                            }))
                          }
                          className="w-full px-3 py-2 rounded-lg border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-slate-300 bg-white"
                        >
                          <option value="">— Select account —</option>
                          {(summary?.income_accounts || []).map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.account_code} – {a.account_name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </>
                  )}

                  <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 text-sm">
                    <span className="text-slate-600">Net refund to tenant:</span>{" "}
                    <span
                      className={`font-semibold ${netRefund > 0 ? "text-emerald-700" : "text-slate-800"}`}
                    >
                      UGX {fmt(netRefund)}
                    </span>
                    {netRefund === 0 && deductionAmount > 0 && deductionAmount >= remainingDeposit && (
                      <span className="ml-2 text-slate-500 text-xs">
                        (Full forfeit — no cash out)
                      </span>
                    )}
                  </div>

                  {netRefund > 0 && (
                    <div>
                      <label className="block text-xs text-slate-600 mb-1">
                        Refund to account{" "}
                        <span className="text-rose-500">*</span>
                      </label>
                      <select
                        value={depositForm.refund_account_id}
                        onChange={(e) =>
                          setDepositForm((f) => ({
                            ...f,
                            refund_account_id: e.target.value,
                          }))
                        }
                        className="w-full px-3 py-2 rounded-lg border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-slate-300 bg-white"
                      >
                        <option value="">— Select account —</option>
                        {(summary?.asset_accounts || []).map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.account_code} – {a.account_name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div>
                    <label className="block text-xs text-slate-600 mb-1">
                      Settlement date
                    </label>
                    <input
                      type="date"
                      value={depositForm.settlement_date}
                      onChange={(e) =>
                        setDepositForm((f) => ({
                          ...f,
                          settlement_date: e.target.value,
                        }))
                      }
                      className="w-full px-3 py-2 rounded-lg border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-slate-300"
                    />
                  </div>

                  {depositAmountError ? (
                    <div className="rounded-lg bg-rose-50 border border-rose-200 p-3 text-sm text-rose-700">
                      {depositAmountError}
                    </div>
                  ) : null}
                </div>
              )}

              {/* STEP: Prepayment */}
              {currentStepName === "prepayment" && (
                <div className="space-y-4">
                  <SectionLabel>
                    {`Step ${steps.indexOf("prepayment") + 1} — Prepayment balance`}
                  </SectionLabel>

                  <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 text-sm">
                    <span className="text-slate-600">Credit balance at this property:</span>{" "}
                    <span className="font-semibold text-slate-800">
                      UGX {fmt(summary?.prepayment?.balance)}
                    </span>
                  </div>

                  <div>
                    <label className="block text-xs text-slate-600 mb-2">
                      What to do with this balance?
                    </label>
                    <div className="space-y-2">
                      <label className="flex items-start gap-3 cursor-pointer">
                        <input
                          type="radio"
                          name="prepayment_action"
                          value="refund"
                          checked={prepaymentForm.action === "refund"}
                          onChange={() =>
                            setPrepaymentForm((f) => ({
                              ...f,
                              action: "refund",
                            }))
                          }
                          className="mt-0.5"
                        />
                        <div>
                          <div className="text-sm font-medium text-slate-800">
                            Refund to tenant
                          </div>
                          <div className="text-xs text-slate-500">
                            DR Tenant Prepayments / CR cash account
                          </div>
                        </div>
                      </label>
                      <label className="flex items-start gap-3 cursor-pointer">
                        <input
                          type="radio"
                          name="prepayment_action"
                          value="writeoff"
                          checked={prepaymentForm.action === "writeoff"}
                          onChange={() =>
                            setPrepaymentForm((f) => ({
                              ...f,
                              action: "writeoff",
                            }))
                          }
                          className="mt-0.5"
                        />
                        <div>
                          <div className="text-sm font-medium text-slate-800">
                            Write off
                          </div>
                          <div className="text-xs text-slate-500">
                            DR Tenant Prepayments / CR the income account you choose
                          </div>
                        </div>
                      </label>
                      <label className="flex items-start gap-3 cursor-pointer">
                        <input
                          type="radio"
                          name="prepayment_action"
                          value="split"
                          checked={prepaymentForm.action === "split"}
                          onChange={() =>
                            setPrepaymentForm((f) => ({
                              ...f,
                              action: "split",
                            }))
                          }
                          className="mt-0.5"
                        />
                        <div>
                          <div className="text-sm font-medium text-slate-800">
                            Split: refund part, write off the rest
                          </div>
                          <div className="text-xs text-slate-500">
                            Both entries above, adding up to the full credit
                          </div>
                        </div>
                      </label>
                    </div>
                  </div>

                  {prepaymentForm.action === "split" && (
                    <div className="space-y-1">
                      <label className="block text-xs text-slate-600 mb-1">
                        Amount to refund{" "}
                        <span className="text-rose-500">*</span>
                      </label>
                      <MoneyInput
                        value={prepaymentForm.refund_amount}
                        onChange={(val) =>
                          setPrepaymentForm((f) => ({
                            ...f,
                            refund_amount: val,
                          }))
                        }
                        className="w-full px-3 py-2 rounded-lg border border-gray-200 text-sm text-right focus:outline-none focus:ring-2 focus:ring-slate-300"
                        placeholder="0"
                      />
                      {creditSplit.ok ? (
                        <div className="text-xs text-slate-500">
                          Refund UGX {fmt(creditRefund)} · write off UGX{" "}
                          {fmt(creditWriteoff)}
                        </div>
                      ) : null}
                    </div>
                  )}

                  {creditRefund > 0 && (
                    <div>
                      <label className="block text-xs text-slate-600 mb-1">
                        Refund to account{" "}
                        <span className="text-rose-500">*</span>
                      </label>
                      <select
                        value={prepaymentForm.refund_account_id}
                        onChange={(e) =>
                          setPrepaymentForm((f) => ({
                            ...f,
                            refund_account_id: e.target.value,
                          }))
                        }
                        className="w-full px-3 py-2 rounded-lg border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-slate-300 bg-white"
                      >
                        <option value="">— Select account —</option>
                        {(summary?.asset_accounts || []).map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.account_code} – {a.account_name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {creditWriteoff > 0 && (
                    <div>
                      <label className="block text-xs text-slate-600 mb-1">
                        Write off to (income account){" "}
                        <span className="text-rose-500">*</span>
                      </label>
                      <select
                        value={prepaymentForm.writeoff_account_id}
                        onChange={(e) =>
                          setPrepaymentForm((f) => ({
                            ...f,
                            writeoff_account_id: e.target.value,
                          }))
                        }
                        className="w-full px-3 py-2 rounded-lg border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-slate-300 bg-white"
                      >
                        <option value="">— Select account —</option>
                        {(summary?.income_accounts || []).map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.account_code} – {a.account_name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div>
                    <label className="block text-xs text-slate-600 mb-1">
                      Transaction date
                    </label>
                    <input
                      type="date"
                      value={prepaymentForm.transaction_date}
                      onChange={(e) =>
                        setPrepaymentForm((f) => ({
                          ...f,
                          transaction_date: e.target.value,
                        }))
                      }
                      className="w-full px-3 py-2 rounded-lg border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-slate-300"
                    />
                  </div>
                </div>
              )}

              {/* STEP: Settlement (final) */}
              {currentStepName === "settlement" && (
                <div className="space-y-3">
                  <SectionLabel>
                    Step {steps.length} — Settlement
                  </SectionLabel>

                  <div className="rounded-xl border border-gray-200 divide-y divide-gray-100 text-sm">
                    <SettlementLine
                      ok={settlement.deposit.settled && !depositAmountError}
                      label="Deposit"
                      text={
                        depositBalance === 0 && appliedTotal === 0
                          ? "None held → 0"
                          : `Held ${fmt(depositBalance)} → applied ${fmt(appliedTotal)}, deduction ${fmt(deductionAmount)}, refund ${depositForm.refund_account_id ? fmt(netRefund) : 0} → ${fmt(settlement.deposit.settled ? 0 : depositBalance - appliedTotal - deductionAmount - (depositForm.refund_account_id ? netRefund : 0))}`
                      }
                      problem={depositAmountError || settlement.deposit.problems[0]}
                    />
                    <SettlementLine
                      ok={settlement.credit.settled && creditSplit.ok}
                      label="Credit"
                      text={
                        !hasPositivePrepayment
                          ? "None → 0"
                          : `${fmt(prepaymentBalance)} → refunded ${fmt(prepaymentForm.refund_account_id ? creditRefund : 0)}, written off ${fmt(prepaymentForm.writeoff_account_id ? creditWriteoff : 0)}${writeoffAccountLabel ? ` to ${writeoffAccountLabel}` : ""} → ${fmt(settlement.credit.settled ? 0 : prepaymentBalance - (prepaymentForm.refund_account_id ? creditRefund : 0) - (prepaymentForm.writeoff_account_id ? creditWriteoff : 0))}`
                      }
                      problem={
                        !creditSplit.ok
                          ? creditSplit.error
                          : settlement.credit.problems[0]
                      }
                    />
                    <SettlementLine
                      ok={settlement.invoices.settled}
                      label="Invoices"
                      text={
                        unpaidAfterDeposit.length === 0
                          ? "None unpaid up to the termination date"
                          : `${settlement.invoices.kept} kept open (total UGX ${fmt(settlement.invoices.keptTotal)}), ${settlement.invoices.voided} voided`
                      }
                      problem={settlement.invoices.problems[0]}
                    />
                  </div>

                  <div className="rounded-xl border border-gray-200 divide-y divide-gray-100 text-sm">
                    <div className="flex justify-between px-4 py-3">
                      <span className="text-slate-500">Termination date</span>
                      <span className="font-medium text-slate-800">
                        {fmtDate(terminationDate)}
                      </span>
                    </div>

                    {summary?.auto_void_count > 0 && (
                      <div className="flex justify-between px-4 py-3">
                        <span className="text-slate-500">Auto-voided invoices</span>
                        <span className="font-medium text-slate-800">
                          {summary.auto_void_count} invoice
                          {summary.auto_void_count !== 1 ? "s" : ""}
                        </span>
                      </div>
                    )}

                    {hasDeposit && appliedTotal > 0 && (
                      <div className="flex justify-between px-4 py-3">
                        <span className="text-slate-500">Deposit applied to rent</span>
                        <span className="font-medium text-slate-800">
                          UGX {fmt(appliedTotal)}
                          <span className="text-slate-500 font-normal ml-1">
                            ({Object.keys(appliedById).length} invoice
                            {Object.keys(appliedById).length !== 1 ? "s" : ""})
                          </span>
                        </span>
                      </div>
                    )}

                    {hasDeposit && (
                      <div className="flex justify-between px-4 py-3">
                        <span className="text-slate-500">Deposit</span>
                        <span className="font-medium text-slate-800">
                          {netRefund > 0
                            ? `Refund UGX ${fmt(netRefund)}`
                            : remainingDeposit === 0 && appliedTotal > 0
                              ? "All applied to rent"
                              : deductionAmount > 0 && deductionAmount >= remainingDeposit
                              ? "Rest forfeited"
                              : `Refund UGX ${fmt(netRefund)}`}
                          {deductionAmount > 0 && (
                            <span className="text-slate-500 font-normal ml-1">
                              + UGX {fmt(deductionAmount)} deduction
                            </span>
                          )}
                        </span>
                      </div>
                    )}

                    {hasPositivePrepayment && prepaymentForm.action && (
                      <div className="flex justify-between px-4 py-3">
                        <span className="text-slate-500">Credit</span>
                        <span className="font-medium text-slate-800">
                          {[
                            creditRefund > 0 ? `Refund UGX ${fmt(creditRefund)}` : null,
                            creditWriteoff > 0
                              ? `Write off UGX ${fmt(creditWriteoff)}${writeoffAccountLabel ? ` to ${writeoffAccountLabel}` : ""}`
                              : null,
                          ]
                            .filter(Boolean)
                            .join(" + ") || "—"}
                        </span>
                      </div>
                    )}

                    <div className="flex justify-between px-4 py-3">
                      <span className="text-slate-500">Unit status</span>
                      <span className="font-medium text-slate-800">
                        Marked vacant
                      </span>
                    </div>
                  </div>

                  {submitError && (
                    <div className="rounded-lg bg-rose-50 border border-rose-200 p-3 text-sm text-rose-700">
                      {submitError}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        {!isLoading && !summaryQuery.isError && stepError ? (
          <div className="px-5 pt-3 text-xs text-amber-800 flex items-start gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" />
            <span>{stepError}</span>
          </div>
        ) : null}
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-t border-gray-100">
          <button
            type="button"
            onClick={step === 0 ? onClose : prevStep}
            disabled={endLeaseMutation.isPending}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-gray-200 hover:bg-gray-50 text-sm text-slate-700 disabled:opacity-50"
          >
            {step === 0 ? (
              "Cancel"
            ) : (
              <>
                <ChevronLeft className="w-4 h-4" />
                Back
              </>
            )}
          </button>

          {currentStepName !== "settlement" ? (
            <button
              type="button"
              onClick={nextStep}
              disabled={
                isLoading ||
                summaryQuery.isError ||
                !!stepError
              }
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0B1F3A] text-white hover:bg-[#08172c] text-sm disabled:opacity-50"
            >
              Next
              <ChevronRight className="w-4 h-4" />
            </button>
          ) : (
            <button
              type="button"
              onClick={handleSubmit}
              disabled={
                endLeaseMutation.isPending ||
                laterPaidBlocked ||
                isLoading ||
                summaryQuery.isError ||
                !settlement.ok ||
                !!depositAmountError ||
                !creditSplit.ok
              }
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-rose-600 text-white hover:bg-rose-700 text-sm font-medium disabled:opacity-50"
            >
              {endLeaseMutation.isPending
                ? "Terminating…"
                : "Finish — end lease"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
