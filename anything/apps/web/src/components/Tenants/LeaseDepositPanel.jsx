"use client";

import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Shield, X, RotateCcw, Receipt, Undo2 } from "lucide-react";
import { fetchJson, postJson } from "@/utils/api";
import { formatCurrencyUGX } from "@/utils/formatCurrencyUGX";
import { formatDate } from "@/utils/formatDate";
import { MoneyInput } from "@/components/MoneyInput";
import SearchSelect from "@/components/SearchSelect";
import DatePopoverInput from "@/components/DatePopoverInput";

/**
 * Security deposit panel for one lease.
 *
 * Everyone who can see the tenant sees the deposit held (GL balance from
 * GET /api/leases/[id]/deposit). Admins on an active lease also get
 * Refund / Apply to invoice / Reverse entry.
 */

const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

function kampalaToday() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Kampala",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export function leaseDepositQueryKey(leaseId) {
  return ["leases", Number(leaseId), "deposit"];
}

// GL deposit held (and, for admins, the action data) for one lease. Shared
// with the tenant details page, which shows the same "Deposit held" figure.
export function useLeaseDeposit(leaseId) {
  return useQuery({
    queryKey: leaseDepositQueryKey(leaseId),
    queryFn: () => fetchJson(`/api/leases/${leaseId}/deposit`),
    enabled: !!leaseId,
  });
}

// Everything a deposit action can change: the lease and tenant, invoices,
// payments, reports, dashboard and ledger views.
function invalidateAfterDepositAction(queryClient, leaseId) {
  const keys = [
    leaseDepositQueryKey(leaseId),
    ["leases"],
    ["tenants"],
    ["invoices"],
    ["tenant-invoices"],
    ["payments"],
    ["reports"],
    ["rentRoll"],
    ["dashboard"],
    ["accounting"],
    ["property"],
    ["properties"],
  ];
  for (const queryKey of keys) queryClient.invalidateQueries({ queryKey });
}

function useDepositAction(leaseId, action) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body) => postJson(`/api/leases/${leaseId}/deposit/${action}`, body),
    onSuccess: () => invalidateAfterDepositAction(queryClient, leaseId),
  });
}

function ModalShell({ title, subtitle, onClose, children, footer }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative w-full sm:max-w-lg bg-white rounded-t-2xl sm:rounded-2xl shadow-xl border border-gray-100 flex flex-col max-h-[92vh]">
        <div className="flex items-center justify-between px-5 pt-5 pb-4 border-b border-gray-100">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-slate-800">{title}</h2>
            {subtitle ? (
              <p className="text-xs text-slate-500 mt-0.5 truncate">{subtitle}</p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-gray-100 text-slate-400"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">{children}</div>
        <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2 px-5 py-4 border-t border-gray-100">
          {footer}
        </div>
      </div>
    </div>
  );
}

function FieldLabel({ children, htmlFor }) {
  return (
    <label htmlFor={htmlFor} className="block text-xs font-medium text-slate-600 mb-1">
      {children}
    </label>
  );
}

function ErrorBox({ message }) {
  if (!message) return null;
  return (
    <div className="rounded-lg bg-rose-50 border border-rose-200 p-3 text-sm text-rose-700">
      {message}
    </div>
  );
}

const cancelBtn =
  "w-full sm:w-auto px-4 py-2 rounded-lg border border-gray-200 hover:bg-gray-50 text-sm text-slate-700 disabled:opacity-50";
const primaryBtn =
  "w-full sm:w-auto px-4 py-2 rounded-lg bg-[#0B1F3A] text-white hover:bg-[#08172c] text-sm disabled:opacity-50";
const dangerBtn =
  "w-full sm:w-auto px-4 py-2 rounded-lg bg-rose-600 text-white hover:bg-rose-700 text-sm disabled:opacity-50";
const inputCls =
  "w-full px-3 py-2 rounded-lg border border-gray-200 bg-white outline-none text-sm";

/* ------------------------------- Refund -------------------------------- */

function RefundModal({ leaseId, held, accounts, subtitle, onClose, onDone }) {
  const [amount, setAmount] = useState(String(held || ""));
  const [accountId, setAccountId] = useState(
    accounts.length === 1 ? String(accounts[0].id) : "",
  );
  const [date, setDate] = useState(kampalaToday());
  const [note, setNote] = useState("");
  const [error, setError] = useState(null);
  const mutation = useDepositAction(leaseId, "refund");

  const amt = Number(amount || 0);
  const accountItems = accounts.map((a) => ({
    id: String(a.id),
    label: `${a.account_code} – ${a.account_name}`,
  }));

  const submit = () => {
    setError(null);
    if (!amt || amt <= 0) return setError("Enter an amount.");
    if (amt > held) return setError(`The most you can refund is ${formatCurrencyUGX(held)}.`);
    if (!accountId) return setError("Choose the account the refund is paid from.");
    if (!date) return setError("Choose a date.");
    if (date > kampalaToday()) return setError("Date cannot be in the future.");
    mutation.mutate(
      { amount: amt, account_id: Number(accountId), date, note: note.trim() || null },
      {
        onSuccess: () => onDone(`Refunded ${formatCurrencyUGX(amt)} from the deposit.`),
        onError: (e) => setError(e?.message || "Could not refund the deposit."),
      },
    );
  };

  return (
    <ModalShell
      title="Refund deposit"
      subtitle={subtitle}
      onClose={mutation.isPending ? () => {} : onClose}
      footer={
        <>
          <button type="button" onClick={onClose} disabled={mutation.isPending} className={cancelBtn}>
            Cancel
          </button>
          <button type="button" onClick={submit} disabled={mutation.isPending} className={primaryBtn}>
            {mutation.isPending ? "Refunding…" : `Refund ${formatCurrencyUGX(amt || 0)}`}
          </button>
        </>
      }
    >
      <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 text-sm">
        <span className="text-slate-600">Deposit held:</span>{" "}
        <span className="font-semibold text-slate-800">{formatCurrencyUGX(held)}</span>
      </div>
      <div>
        <FieldLabel htmlFor="deposit-refund-amount">Amount (UGX)</FieldLabel>
        <MoneyInput id="deposit-refund-amount" value={amount} onChange={setAmount} />
      </div>
      <div>
        <FieldLabel htmlFor="deposit-refund-account">Paid from</FieldLabel>
        {accountItems.length === 0 ? (
          <p className="text-sm text-rose-700">
            No active cash or bank account is available.
          </p>
        ) : (
          <SearchSelect
            id="deposit-refund-account"
            items={accountItems}
            value={accountId}
            onChange={setAccountId}
            placeholder="Choose cash or bank account…"
            className="bg-white"
          />
        )}
      </div>
      <div>
        <FieldLabel>Date</FieldLabel>
        <DatePopoverInput value={date} onChange={setDate} className="bg-white" />
      </div>
      <div>
        <FieldLabel htmlFor="deposit-refund-note">Note (optional)</FieldLabel>
        <input
          id="deposit-refund-note"
          type="text"
          value={note}
          maxLength={300}
          onChange={(e) => setNote(e.target.value)}
          className={inputCls}
          placeholder="e.g. Partial refund agreed with tenant"
        />
      </div>
      <ErrorBox message={error} />
    </ModalShell>
  );
}

/* ------------------------------- Apply --------------------------------- */

function invoicePeriod(inv) {
  const m = MONTHS[(Number(inv.invoice_month) || 1) - 1] || "";
  return `${m} ${inv.invoice_year || ""}`.trim();
}

function ApplyModal({ leaseId, held, invoices, subtitle, onClose, onDone }) {
  const [invoiceId, setInvoiceId] = useState("");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(kampalaToday());
  const [error, setError] = useState(null);
  const mutation = useDepositAction(leaseId, "apply");

  const items = useMemo(
    () =>
      invoices.map((inv) => ({
        id: String(inv.id),
        label: `${invoicePeriod(inv)} — ${inv.description || `Invoice #${inv.id}`}`,
        sublabel: `Amount ${formatCurrencyUGX(inv.amount)} · Outstanding ${formatCurrencyUGX(inv.outstanding)}`,
      })),
    [invoices],
  );
  const invoice = invoices.find((i) => String(i.id) === String(invoiceId)) || null;
  const max = invoice ? Math.min(invoice.outstanding, held) : held;
  const amt = Number(amount || 0);

  const onPick = (id) => {
    setInvoiceId(id);
    const inv = invoices.find((i) => String(i.id) === String(id));
    if (inv) setAmount(String(Math.max(0, Math.min(inv.outstanding, held))));
  };

  const submit = () => {
    setError(null);
    if (!invoice) return setError("Choose an invoice.");
    if (!amt || amt <= 0) return setError("Enter an amount.");
    if (amt > max) return setError(`The most you can apply is ${formatCurrencyUGX(max)}.`);
    if (!date) return setError("Choose a date.");
    if (date > kampalaToday()) return setError("Date cannot be in the future.");
    mutation.mutate(
      { invoice_id: invoice.id, amount: amt, date },
      {
        onSuccess: () =>
          onDone(`Applied ${formatCurrencyUGX(amt)} of the deposit to ${invoicePeriod(invoice)}.`),
        onError: (e) => setError(e?.message || "Could not apply the deposit."),
      },
    );
  };

  return (
    <ModalShell
      title="Apply deposit to invoice"
      subtitle={subtitle}
      onClose={mutation.isPending ? () => {} : onClose}
      footer={
        <>
          <button type="button" onClick={onClose} disabled={mutation.isPending} className={cancelBtn}>
            Cancel
          </button>
          <button type="button" onClick={submit} disabled={mutation.isPending || !invoice} className={primaryBtn}>
            {mutation.isPending ? "Applying…" : `Apply ${formatCurrencyUGX(amt || 0)}`}
          </button>
        </>
      }
    >
      <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 text-sm">
        <span className="text-slate-600">Deposit held:</span>{" "}
        <span className="font-semibold text-slate-800">{formatCurrencyUGX(held)}</span>
      </div>
      <div>
        <FieldLabel htmlFor="deposit-apply-invoice">Invoice</FieldLabel>
        {items.length === 0 ? (
          <p className="text-sm text-slate-500">This lease has no open invoices.</p>
        ) : (
          <SearchSelect
            id="deposit-apply-invoice"
            items={items}
            value={invoiceId}
            onChange={onPick}
            placeholder="Search open invoices…"
            className="bg-white"
          />
        )}
      </div>
      {invoice ? (
        <div className="grid grid-cols-2 gap-2 text-xs text-slate-600">
          <div className="rounded-lg bg-gray-50 border border-gray-100 p-2">
            Invoice amount
            <div className="text-sm font-medium text-slate-800">{formatCurrencyUGX(invoice.amount)}</div>
          </div>
          <div className="rounded-lg bg-gray-50 border border-gray-100 p-2">
            Outstanding
            <div className="text-sm font-medium text-slate-800">{formatCurrencyUGX(invoice.outstanding)}</div>
          </div>
        </div>
      ) : null}
      <div>
        <FieldLabel htmlFor="deposit-apply-amount">Amount (UGX)</FieldLabel>
        <MoneyInput id="deposit-apply-amount" value={amount} onChange={setAmount} disabled={!invoice} />
      </div>
      <div>
        <FieldLabel>Date</FieldLabel>
        <DatePopoverInput value={date} onChange={setDate} className="bg-white" />
      </div>
      <p className="text-xs text-slate-500">
        Recorded as a payment with method “Security deposit”. To undo it, reverse
        that payment; it cannot be edited.
      </p>
      <ErrorBox message={error} />
    </ModalShell>
  );
}

/* ------------------------------- Reverse ------------------------------- */

// One refund made from the panel. Undo puts the amount back on the deposit.
function RefundUndoRow({ leaseId, refund, onDone, onError, busy, setBusy }) {
  const [confirming, setConfirming] = useState(false);
  const mutation = useDepositAction(leaseId, `refund/${refund.id}/undo`);

  const undo = () => {
    onError(null);
    setBusy(true);
    mutation.mutate(
      {},
      {
        onSuccess: () =>
          onDone(`Undid the refund of ${formatCurrencyUGX(refund.amount)}. It is back on the deposit.`),
        onError: (e) => onError(e?.message || "Could not undo the refund."),
        onSettled: () => setBusy(false),
      },
    );
  };

  return (
    <div className="rounded-xl border border-gray-200 p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <span className="font-medium text-slate-800">{formatCurrencyUGX(refund.amount)}</span>
        <span className="text-xs text-slate-500">{formatDate(refund.transaction_date)}</span>
      </div>
      <div className="text-xs text-slate-500 truncate">{refund.reference_number || "—"}</div>
      {refund.can_undo ? (
        confirming ? (
          <div className="mt-2 flex flex-col sm:flex-row gap-2">
            <button
              type="button"
              className={dangerBtn}
              disabled={busy}
              onClick={undo}
            >
              {mutation.isPending ? "Undoing…" : `Confirm undo ${formatCurrencyUGX(refund.amount)}`}
            </button>
            <button
              type="button"
              className={cancelBtn}
              disabled={busy}
              onClick={() => setConfirming(false)}
            >
              Keep refund
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="mt-2 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-gray-200 hover:bg-gray-50 text-xs text-slate-700 disabled:opacity-50"
            disabled={busy}
            onClick={() => setConfirming(true)}
          >
            <Undo2 className="w-3.5 h-3.5" />
            Undo
          </button>
        )
      ) : (
        <span className="inline-block mt-1 text-[11px] px-2 py-0.5 rounded-full bg-gray-100 text-slate-500">
          termination refund — can&apos;t be undone here
        </span>
      )}
    </div>
  );
}

function ReverseModal({ leaseId, held, receipts, refunds = [], subtitle, onClose, onDone }) {
  const [undoBusy, setUndoBusy] = useState(false);
  const [selectedId, setSelectedId] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState(null);
  const mutation = useDepositAction(leaseId, "reverse");

  const selected = receipts.find((r) => String(r.id) === String(selectedId)) || null;

  const submit = () => {
    setError(null);
    if (!selected) return setError("Choose the entry to reverse.");
    if (!confirmed) return setError("Tick the box to confirm.");
    mutation.mutate(
      { transaction_id: selected.id },
      {
        onSuccess: () =>
          onDone(`Reversed the deposit entry of ${formatCurrencyUGX(selected.amount)}.`),
        onError: (e) => setError(e?.message || "Could not reverse the entry."),
      },
    );
  };

  return (
    <ModalShell
      title="Reverse deposit entry"
      subtitle={subtitle}
      onClose={mutation.isPending || undoBusy ? () => {} : onClose}
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            disabled={mutation.isPending || undoBusy}
            className={cancelBtn}
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={mutation.isPending || undoBusy || !selected || !confirmed}
            className={dangerBtn}
          >
            {mutation.isPending
              ? "Reversing…"
              : selected
                ? `Reverse ${formatCurrencyUGX(selected.amount)}`
                : "Reverse"}
          </button>
        </>
      }
    >
      <p className="text-sm text-slate-600">
        Use this only for a deposit recorded in error. The entry is removed from
        the ledger and the lease deposit goes down by its amount.
      </p>
      <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide">
        Deposits received
      </p>
      {receipts.length === 0 ? (
        <p className="text-sm text-slate-500">No deposit entries on this lease.</p>
      ) : (
        <div className="space-y-2" role="radiogroup" aria-label="Deposit entries">
          {receipts.map((r) => {
            const tooBig = r.amount > held;
            const disabled = r.banked || tooBig;
            const isSel = String(r.id) === String(selectedId);
            return (
              <label
                key={r.id}
                className={`flex items-start gap-3 rounded-xl border p-3 text-sm ${
                  disabled
                    ? "border-gray-100 bg-gray-50 text-slate-400 cursor-not-allowed"
                    : isSel
                      ? "border-[#0B1F3A] bg-slate-50 cursor-pointer"
                      : "border-gray-200 hover:bg-gray-50 cursor-pointer"
                }`}
              >
                <input
                  type="radio"
                  name="deposit-receipt"
                  className="mt-1"
                  disabled={disabled}
                  checked={isSel}
                  onChange={() => {
                    setSelectedId(String(r.id));
                    setConfirmed(false);
                  }}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center justify-between gap-x-3">
                    <span className={`font-medium ${disabled ? "" : "text-slate-800"}`}>
                      {formatCurrencyUGX(r.amount)}
                    </span>
                    <span className="text-xs">{formatDate(r.transaction_date)}</span>
                  </div>
                  <div className="text-xs truncate">
                    {r.reference_number || "—"}
                    {r.source_type === "security_deposit_adjustment" ? " · adjustment" : ""}
                  </div>
                  {r.banked ? (
                    <span className="inline-block mt-1 text-[11px] px-2 py-0.5 rounded-full bg-amber-100 text-amber-700">
                      banked
                    </span>
                  ) : tooBig ? (
                    <span className="inline-block mt-1 text-[11px] px-2 py-0.5 rounded-full bg-amber-100 text-amber-700">
                      partly refunded or applied
                    </span>
                  ) : null}
                </div>
              </label>
            );
          })}
        </div>
      )}
      {selected ? (
        <label className="flex items-start gap-2 rounded-lg bg-rose-50 border border-rose-200 p-3 text-sm text-rose-800">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
          />
          <span>
            I confirm this deposit of {formatCurrencyUGX(selected.amount)} was
            recorded in error. This cannot be undone.
          </span>
        </label>
      ) : null}
      {refunds.length > 0 ? (
        <div className="space-y-2 pt-2">
          <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide">
            Refunds
          </p>
          <p className="text-xs text-slate-500">
            Undo a refund recorded by mistake: the entry is removed from the
            ledger and its amount goes back on the deposit.
          </p>
          {refunds.map((r) => (
            <RefundUndoRow
              key={r.id}
              leaseId={leaseId}
              refund={r}
              onDone={onDone}
              onError={setError}
              busy={undoBusy || mutation.isPending}
              setBusy={setUndoBusy}
            />
          ))}
        </div>
      ) : null}
      <ErrorBox message={error} />
    </ModalShell>
  );
}

/* -------------------------------- Panel -------------------------------- */

export default function LeaseDepositPanel({ leaseId, label = null }) {
  const query = useLeaseDeposit(leaseId);
  const [open, setOpen] = useState(null); // "refund" | "apply" | "reverse"
  const [notice, setNotice] = useState(null);

  const data = query.data || null;
  const held = Number(data?.held || 0);
  const canAct = data?.is_admin === true && data?.status === "active";
  const receipts = data?.receipts || [];
  const refunds = data?.refunds || [];
  const invoices = data?.open_invoices || [];
  const accounts = data?.cash_accounts || [];
  const subtitle = label || `Lease #${leaseId}`;

  const onDone = (message) => {
    setOpen(null);
    setNotice(message);
  };

  const actionBtn =
    "inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-sm text-slate-700 disabled:opacity-50 disabled:cursor-not-allowed w-full sm:w-auto";

  return (
    <div className="bg-white rounded-2xl p-5 shadow-sm border border-gray-100">
      <div className="flex items-start justify-between gap-3 mb-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-slate-800 flex items-center gap-1.5">
            <Shield className="w-4 h-4 text-slate-500" />
            Security deposit
          </h3>
          {label ? <p className="text-xs text-slate-500 mt-0.5 truncate">{label}</p> : null}
        </div>
      </div>

      {query.isLoading ? (
        <div className="text-sm text-slate-500">Loading deposit…</div>
      ) : query.isError ? (
        <div className="text-sm text-rose-700">Could not load the deposit.</div>
      ) : (
        <>
          <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 flex flex-wrap items-baseline justify-between gap-2">
            <span className="text-xs text-slate-600">Deposit held</span>
            <span className="text-lg font-semibold text-slate-900">
              {formatCurrencyUGX(held)}
            </span>
          </div>

          {canAct ? (
            <div className="mt-3 grid grid-cols-1 sm:flex sm:flex-wrap gap-2">
              <button
                type="button"
                className={actionBtn}
                disabled={held <= 0}
                onClick={() => {
                  setNotice(null);
                  setOpen("refund");
                }}
              >
                <RotateCcw className="w-4 h-4" />
                Refund
              </button>
              <button
                type="button"
                className={actionBtn}
                disabled={held <= 0 || invoices.length === 0}
                title={invoices.length === 0 ? "No open invoices on this lease" : undefined}
                onClick={() => {
                  setNotice(null);
                  setOpen("apply");
                }}
              >
                <Receipt className="w-4 h-4" />
                Apply to invoice
              </button>
              <button
                type="button"
                className={actionBtn}
                disabled={receipts.length === 0 && refunds.length === 0}
                onClick={() => {
                  setNotice(null);
                  setOpen("reverse");
                }}
              >
                <Undo2 className="w-4 h-4" />
                Reverse entry
              </button>
            </div>
          ) : null}

          {notice ? (
            <div className="mt-3 rounded-lg bg-emerald-50 border border-emerald-200 p-3 text-sm text-emerald-800">
              {notice}
            </div>
          ) : null}
        </>
      )}

      {open === "refund" ? (
        <RefundModal
          leaseId={leaseId}
          held={held}
          accounts={accounts}
          subtitle={subtitle}
          onClose={() => setOpen(null)}
          onDone={onDone}
        />
      ) : null}
      {open === "apply" ? (
        <ApplyModal
          leaseId={leaseId}
          held={held}
          invoices={invoices}
          subtitle={subtitle}
          onClose={() => setOpen(null)}
          onDone={onDone}
        />
      ) : null}
      {open === "reverse" ? (
        <ReverseModal
          leaseId={leaseId}
          held={held}
          receipts={receipts}
          refunds={refunds}
          subtitle={subtitle}
          onClose={() => setOpen(null)}
          onDone={onDone}
        />
      ) : null}
    </div>
  );
}

/* ------------------------------- Dialog -------------------------------- */

/**
 * "Security deposit…" from the tenant's More menu: one panel per active
 * lease, labelled by property/unit when there is more than one. A bottom
 * sheet on phones, like the deposit action modals. Deposit actions post
 * immediately, so this is kept apart from the lease form's Save.
 */
export function LeaseDepositDialog({ leases = [], tenantName = null, onClose }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Security deposit"
        className="relative w-full sm:max-w-lg bg-white rounded-t-2xl sm:rounded-2xl shadow-xl border border-gray-100 flex flex-col max-h-[92vh]"
      >
        <div className="flex items-center justify-between px-5 pt-5 pb-4 border-b border-gray-100">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-slate-800">Security deposit</h2>
            {tenantName ? (
              <p className="text-xs text-slate-500 mt-0.5 truncate">{tenantName}</p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-gray-100 text-slate-400"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-3 bg-gray-50">
          {leases.length === 0 ? (
            <p className="text-sm text-slate-500">This tenant has no active lease.</p>
          ) : (
            leases.map((l) => (
              <LeaseDepositPanel
                key={l.id}
                leaseId={l.id}
                label={
                  leases.length > 1
                    ? `${l.property_name || "Property"} • Unit ${l.unit_number || "?"}`
                    : null
                }
              />
            ))
          )}
        </div>
        <div className="flex justify-end px-5 py-4 border-t border-gray-100">
          <button type="button" onClick={onClose} className={cancelBtn}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
