import sql from "@/app/api/utils/sql";
import { requireAdmin, writeAuditLog } from "@/app/api/utils/staff";
import {
  ensureCanCreditAccount,
  ensureNotManuallyLocked,
  getAccountIdByCode,
  getLeaseDepositBalance,
  getPropertyPrepaymentBalance,
} from "@/app/api/utils/accounting";
import { ensureInvoiceAccrualLedgerEntries } from "@/app/api/utils/invoices/invoiceAccrualLedger";
import { resolveAccountIntent } from "@/app/api/utils/cil/bindings";
import { depositBalanceSql } from "@/app/api/utils/leases/depositBalanceSql";
import {
  depositApplicationStatement,
  depositGuardLabel,
  guardSql,
  isDepositGuardError,
  loadDepositEligibleInvoices,
} from "@/app/api/utils/leases/depositApplication";
import {
  laterPaidWhere,
  loadLaterPaidInvoices,
  loadPreTerminationUnpaidInvoices,
  preTerminationUnpaidWhere,
  propertyCreditSql,
} from "@/app/api/utils/leases/terminationSettlement";
import {
  laterPaidMessage,
  laterPaidSummaryText,
} from "@/utils/terminationLaterPaid";
import { checkDepositApplications } from "@/utils/depositAllocation";
import {
  checkTerminationSettlement,
  parseInvoiceDecisions,
  SETTLE_TOLERANCE,
  splitCredit,
} from "@/utils/terminationSettlement";

function toNumber(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function parseDate(v) {
  if (!v) return null;
  const s = String(v).trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

// Refunds go out of the same cash/bank accounts the termination preview offers.
const REFUND_ACCOUNT_CODES = ["1110", "1120"];

// What to tell the user when an in-transaction guard rolls everything back.
const GUARD_MESSAGES = {
  end_lease_later_paid:
    "A month after the termination date now has money on it (a payment was applied while you were working). Reverse the payment(s) (Payments → reverse), then record the money again with Pay on Account — it will go to the months the tenant actually lived there, and anything left over becomes credit that this screen will let you refund or write off. Then terminate again.",
  end_lease_deposit:
    "The deposit changed while you were working. Reload and try again.",
  apply:
    "The deposit or this lease's invoices changed while you were working. Reload and try again.",
  end_lease_credit:
    "The tenant's credit at this property changed while you were working. Reload and try again.",
  end_lease_invoices:
    "An unpaid invoice up to the termination date has no Keep open / Void decision (it may have been added while you were working). Reload and decide every invoice.",
  end_lease_deposit_zero:
    "The deposit would not end at 0. Nothing was saved. Reload and settle the whole deposit (applied, deduction, refund).",
  end_lease_credit_zero:
    "The tenant's credit would not end at 0. Nothing was saved. Reload and refund or write off all of it.",
};

// Every guarded statement below only takes effect while the lease is still
// active. The lease row is locked first and flipped to 'ended' last, so a
// second concurrent submit waits, then sees 'ended' and writes nothing.
const LEASE_ACTIVE = (n) =>
  `EXISTS (SELECT 1 FROM leases WHERE id = $${n}::int AND status = 'active')`;

/**
 * Validates a user-chosen account for this settlement: it must exist, be
 * active, have the expected type (and code, for refunds), and not be locked
 * to manual posting. Returns null when fine, or { status, body } to send.
 */
async function checkChosenAccount(accountId, { type, codes, label }) {
  const rows = await sql`
    SELECT id, account_code, account_type, is_active
    FROM chart_of_accounts
    WHERE id = ${accountId}
    LIMIT 1
  `;
  const acct = rows?.[0];
  if (
    !acct ||
    acct.is_active === false ||
    (acct.account_type || "").trim() !== type ||
    (codes && !codes.includes(String(acct.account_code)))
  ) {
    return { status: 400, body: { error: `Invalid ${label}` } };
  }

  const lock = await ensureNotManuallyLocked({ creditAccountId: accountId });
  if (!lock.ok) return { status: lock.status, body: lock.body };

  return null;
}

export async function POST(request, { params: { id } }) {
  const perm = await requireAdmin(request);
  if (!perm.ok) return Response.json(perm.body, { status: perm.status });

  try {
    const tenantId = Number(id);
    if (!tenantId) {
      return Response.json({ error: "Invalid tenant id" }, { status: 400 });
    }

    const body = await request.json().catch(() => ({}));

    const today = new Date().toISOString().slice(0, 10);
    const terminationDate = parseDate(body?.termination_date) || today;
    const [termYear, termMonth] = terminationDate.split("-").map(Number);
    const termYM = termYear * 100 + termMonth;

    // Every unpaid invoice up to the termination month needs an explicit
    // "keep" or "void"; a missing one is never treated as keep.
    const parsedDecisions = parseInvoiceDecisions(body?.invoice_handling);
    if (!parsedDecisions.ok) {
      return Response.json({ error: parsedDecisions.error }, { status: 400 });
    }
    const invoiceDecisions = parsedDecisions.decisions;
    const depositSettlement = body?.deposit_settlement || null;
    const prepaymentHandling = body?.prepayment_handling || null;

    const explicitVoidIds = [...invoiceDecisions]
      .filter(([, action]) => action === "void")
      .map(([invoiceId]) => invoiceId);

    const explicitKeepIds = [...invoiceDecisions]
      .filter(([, action]) => action === "keep")
      .map(([invoiceId]) => invoiceId);

    const decidedIds = [...invoiceDecisions.keys()];

    // ── Which lease ─────────────────────────────────────────────────────────
    // End the lease the user clicked. Without lease_id, fall back to the
    // tenant's active lease only when there is exactly one.
    const requestedLeaseId = toNumber(body?.lease_id);
    let lease = null;
    if (requestedLeaseId) {
      const rows = await sql`
        SELECT * FROM leases
        WHERE id = ${requestedLeaseId}
          AND tenant_id = ${tenantId}
          AND status = 'active'
        LIMIT 1
      `;
      lease = rows?.[0] || null;
      if (!lease) {
        return Response.json(
          {
            error:
              "This lease is not active for this tenant (it may already have ended)",
          },
          { status: 409 },
        );
      }
    } else {
      const rows = await sql`
        SELECT * FROM leases
        WHERE tenant_id = ${tenantId} AND status = 'active'
        ORDER BY start_date DESC
      `;
      if (!rows?.length) {
        return Response.json(
          { error: "No active lease found for this tenant" },
          { status: 400 },
        );
      }
      if (rows.length > 1) {
        return Response.json(
          {
            error:
              "This tenant has more than one active lease — specify lease_id",
          },
          { status: 400 },
        );
      }
      lease = rows[0];
    }

    const leaseId = Number(lease.id);

    // A backdated termination must not leave money on a later month: block
    // and point to the payments to reverse (unpaid later months are still
    // auto-voided below).
    const laterPaidInvoices = await loadLaterPaidInvoices(leaseId, termYM);
    if (laterPaidInvoices.length > 0) {
      return Response.json(
        {
          error: `${laterPaidMessage(terminationDate)} ${laterPaidSummaryText(laterPaidInvoices)}`,
          code: "termination_later_paid",
          later_paid_invoices: laterPaidInvoices,
        },
        { status: 409 },
      );
    }

    // Credit is scoped to the property of the lease being ended.
    const leasePropertyRows = lease.unit_id
      ? await sql`SELECT property_id FROM units WHERE id = ${Number(lease.unit_id)} LIMIT 1`
      : [];
    const leasePropertyId = toNumber(leasePropertyRows?.[0]?.property_id);

    const [prepaymentAcctId, depositPayableAcctId] = await Promise.all([
      getAccountIdByCode("2150"),
      getAccountIdByCode("2200"),
    ]);

    const tenantRow = await sql`
      SELECT full_name FROM tenants WHERE id = ${tenantId} LIMIT 1
    `;
    const tenantName = tenantRow?.[0]?.full_name || "Tenant";

    // ── Credit / prepayment (server-computed, same helper as the preview) ─
    // Only the credit held at this lease's property; refunds/write-offs already
    // posted for the tenant's leases there are deducted, so nothing is
    // refunded twice. Always computed: the credit must end at exactly 0.
    // (Termination does not apply credit to unpaid invoices; credit is only
    // refunded and/or written off here.)
    const prepaymentBalance = leasePropertyId
      ? await getPropertyPrepaymentBalance({
          tenantId,
          propertyId: leasePropertyId,
        })
      : 0;
    const creditSplit = splitCredit(prepaymentBalance, prepaymentHandling);
    if (!creditSplit.ok) {
      return Response.json({ error: creditSplit.error }, { status: 400 });
    }
    const prepayRefundAmount = creditSplit.refund;
    const prepayWriteoffAmount = creditSplit.writeoff;
    const prepaymentTxnDate =
      parseDate(prepaymentHandling?.transaction_date) || terminationDate;
    const prepayRefundAccountId =
      prepayRefundAmount > 0
        ? toNumber(prepaymentHandling?.refund_account_id)
        : null;
    if (prepaymentBalance > 0 && !prepaymentAcctId) {
      return Response.json(
        { error: "Tenant Prepayments (2150) account is not set up" },
        { status: 500 },
      );
    }
    // The write-off goes to an income account the user chooses (like the
    // deposit deduction), not to Retained Earnings.
    const prepayWriteoffAccountId =
      prepayWriteoffAmount > 0
        ? toNumber(prepaymentHandling?.writeoff_account_id)
        : null;
    const postPrepayRefund = prepayRefundAmount > 0 && !!prepayRefundAccountId;
    const postPrepayWriteoff =
      prepayWriteoffAmount > 0 && !!prepayWriteoffAccountId;

    // ── Deposit (server-computed, same helper as the preview) ──────────────
    // Order (Mark's ruling): the deposit pays this lease's unpaid rent first,
    // so the landlord's share stays owed to him; the deduction (damage,
    // cleaning, …) and the refund come out of what is left.
    const rawApplications = body?.deposit_applications;
    const hasApplicationRequest =
      Array.isArray(rawApplications) && rawApplications.length > 0;
    // Always computed: the deposit must end at exactly 0.
    const depositBalance = depositPayableAcctId
      ? await getLeaseDepositBalance(leaseId)
      : 0;

    const rawDeduction = toNumber(depositSettlement?.deduction_amount);
    if (rawDeduction !== null && rawDeduction < 0) {
      return Response.json(
        { error: "Deposit deduction cannot be negative" },
        { status: 400 },
      );
    }
    const deductionAmount = rawDeduction || 0;

    // Applications to unpaid rent: re-validated against this lease's
    // invoices up to the termination month (never trust client amounts).
    let eligibleInvoices = [];
    if (hasApplicationRequest) {
      if (!depositPayableAcctId) {
        return Response.json(
          { error: "Tenant Deposits Payable (2200) account is not set up" },
          { status: 500 },
        );
      }
      eligibleInvoices = await loadDepositEligibleInvoices(leaseId, termYM);
    }
    const eligibleById = new Map(eligibleInvoices.map((i) => [i.id, i]));
    const appCheck = checkDepositApplications({
      requested: hasApplicationRequest ? rawApplications : [],
      eligible: new Map(eligibleInvoices.map((i) => [i.id, i.outstanding])),
      held: depositBalance,
      deduction: deductionAmount,
    });
    if (!appCheck.ok) {
      return Response.json({ error: appCheck.error }, { status: 400 });
    }
    const depositApplications = appCheck.applications;
    const appliedTotal = appCheck.total;

    let receivableAcctId = null;
    if (depositApplications.length > 0) {
      const recvRes = await resolveAccountIntent("tenant_receivable");
      receivableAcctId = recvRes.ok ? Number(recvRes.accountId) : null;
      if (!receivableAcctId) {
        return Response.json(
          { error: "Tenant Receivable (1210) account is not set up" },
          { status: 500 },
        );
      }
    }

    // The refund is whatever rent and the deduction leave — derived here, not
    // taken from the client. It must go somewhere: with no refund account the
    // settlement check below rejects the request.
    const netRefund = Math.max(
      0,
      Math.round((depositBalance - appliedTotal - deductionAmount) * 100) / 100,
    );
    const clientNetRefund = toNumber(depositSettlement?.net_refund);
    if (
      clientNetRefund !== null &&
      Math.abs(clientNetRefund - netRefund) > 0.005
    ) {
      console.warn("end-lease: client net_refund differs from server value", {
        leaseId,
        clientNetRefund,
        serverNetRefund: netRefund,
      });
    }

    const depositTxnDate =
      parseDate(depositSettlement?.transaction_date) || terminationDate;
    const refundAccountId = toNumber(depositSettlement?.refund_account_id);
    const deductionIncomeAccountId = toNumber(
      depositSettlement?.deduction_income_account_id,
    );
    const deductionDescription = String(
      depositSettlement?.deduction_description || "Tenant deposit deduction",
    ).trim();
    const postDepositRefund =
      depositPayableAcctId && netRefund > 0 && !!refundAccountId;
    const postDepositForfeit =
      depositPayableAcctId && deductionAmount > 0 && !!deductionIncomeAccountId;

    // ── Everything must be decided (Mark's rule) ───────────────────────────
    // Deposit to 0, credit to 0, and a keep/void on every invoice up to the
    // termination month that the deposit does not fully pay. Checked here
    // with a clear list, and again inside the transaction.
    const appliedByInvoice = new Map(
      depositApplications.map((a) => [a.invoice_id, a.amount]),
    );
    const preTermInvoices = await loadPreTerminationUnpaidInvoices(
      leaseId,
      termYM,
    );
    const unpaidAfterDeposit = preTermInvoices
      .map((inv) => ({
        ...inv,
        outstanding:
          Math.round(
            (inv.outstanding - (appliedByInvoice.get(inv.id) || 0)) * 100,
          ) / 100,
      }))
      .filter((inv) => inv.outstanding > SETTLE_TOLERANCE);

    const settlement = checkTerminationSettlement({
      deposit: {
        held: depositBalance,
        applied: appliedTotal,
        deduction: deductionAmount,
        refund: netRefund,
        hasRefundAccount: !!refundAccountId,
        hasDeductionAccount: !!deductionIncomeAccountId,
      },
      credit: {
        balance: prepaymentBalance,
        refunded: prepayRefundAmount,
        writtenOff: prepayWriteoffAmount,
        hasWriteoffAccount: !!prepayWriteoffAccountId,
        hasRefundAccount: !!prepayRefundAccountId,
      },
      invoices: { unpaid: unpaidAfterDeposit, decisions: invoiceDecisions },
    });
    if (!settlement.ok) {
      return Response.json(
        {
          error: `This lease can't be ended until everything is settled. ${settlement.problems.join(" ")}`,
          code: "termination_unsettled",
          unsettled: settlement.problems,
        },
        { status: 409 },
      );
    }

    // ── User-chosen accounts: type, lock and available-funds checks ────────
    // Only the accounts the user picks are checked. The fixed system accounts
    // (2200, 2150) are not.
    const refundTotals = new Map();
    if (postDepositRefund) {
      const err = await checkChosenAccount(refundAccountId, {
        type: "Asset",
        codes: REFUND_ACCOUNT_CODES,
        label: "deposit refund account",
      });
      if (err) return Response.json(err.body, { status: err.status });
      refundTotals.set(refundAccountId, netRefund);
    }
    if (postPrepayRefund) {
      const err = await checkChosenAccount(prepayRefundAccountId, {
        type: "Asset",
        codes: REFUND_ACCOUNT_CODES,
        label: "prepayment refund account",
      });
      if (err) return Response.json(err.body, { status: err.status });
      refundTotals.set(
        prepayRefundAccountId,
        (refundTotals.get(prepayRefundAccountId) || 0) + prepayRefundAmount,
      );
    }
    if (postDepositForfeit) {
      const err = await checkChosenAccount(deductionIncomeAccountId, {
        type: "Income",
        label: "deposit deduction income account",
      });
      if (err) return Response.json(err.body, { status: err.status });
    }
    if (postPrepayWriteoff) {
      const err = await checkChosenAccount(prepayWriteoffAccountId, {
        type: "Income",
        label: "credit write-off income account",
      });
      if (err) return Response.json(err.body, { status: err.status });
    }
    for (const [creditAccountId, amount] of refundTotals) {
      const guard = await ensureCanCreditAccount({ creditAccountId, amount });
      if (!guard.ok) {
        return Response.json(guard.body, { status: guard.status });
      }
    }

    // ── One atomic transaction: lock, guarded writes, flip lease last ──────
    const applyInvoiceIds = depositApplications.map((a) => a.invoice_id);
    const ops = [
      // Lock the lease so concurrent submits and deposit actions serialise.
      sql(`SELECT id FROM leases WHERE id = $1 FOR UPDATE`, [leaseId]),
    ];

    if (applyInvoiceIds.length > 0) {
      ops.push(
        sql(`SELECT id FROM invoices WHERE id = ANY($1::int[]) FOR UPDATE`, [
          applyInvoiceIds,
        ]),
      );
    }

    // No invoice after the termination month may have money on it (one paid
    // in the meantime still blocks).
    ops.push(
      sql(
        guardSql(
          `NOT EXISTS (SELECT 1 FROM invoices i WHERE ${laterPaidWhere("$1::int", "$2::int")})`,
          "end_lease_later_paid",
          "$1::int",
        ),
        [leaseId, termYM],
      ),
    );

    // Re-check the deposit inside the transaction, after the lock: the lease
    // is still active and the deposit held is exactly what every amount
    // below was computed from. Otherwise this raises and nothing is written.
    if (depositPayableAcctId) {
      ops.push(
        sql(
          guardSql(
            `EXISTS (SELECT 1 FROM leases WHERE id = $1::int AND status = 'active')
             AND ${depositBalanceSql("$2::int", "$1::int")} = $3::numeric`,
            "end_lease_deposit",
            "$1::int",
          ),
          [leaseId, depositPayableAcctId, depositBalance],
        ),
      );
    }

    // Same for the credit at this property: still exactly what the refund
    // and write-off below were computed from.
    if (leasePropertyId) {
      ops.push(
        sql(
          guardSql(
            `ABS(${propertyCreditSql("$2::int", "$3::int")} - $4::numeric) < ${SETTLE_TOLERANCE}`,
            "end_lease_credit",
            "$1::int",
          ),
          [leaseId, tenantId, leasePropertyId, prepaymentBalance],
        ),
      );
    }

    // 1: deposit pays unpaid rent first. Same statement as
    // /deposit/apply (payment + allocation + paid_amount/status + GL
    // Dr 2200 / Cr 1210), strict: any failed guard aborts the transaction.
    // No arrears-recovery fee.
    for (const app of depositApplications) {
      const inv = eligibleById.get(app.invoice_id);
      ops.push(
        depositApplicationStatement({
          leaseId,
          invoiceId: app.invoice_id,
          amount: app.amount,
          depositAcctId: depositPayableAcctId,
          receivableAcctId,
          propertyId: inv?.property_id || leasePropertyId,
          landlordId: inv?.landlord_id ?? null,
          date: depositTxnDate,
          staffId: perm.staff.id,
          paymentDescription: inv?.description || "Paid from security deposit",
          glDescription: `Security deposit applied at termination - ${tenantName} - ${inv?.description || `Invoice #${app.invoice_id}`}`,
          strict: true,
        }),
      );
    }
    const applicationResultIndex = ops.length - depositApplications.length;

    // After the deposit has paid rent: every invoice up to the termination
    // month that still has money owing must carry a keep/void decision.
    ops.push(
      sql(
        guardSql(
          `NOT EXISTS (
             SELECT 1 FROM invoices
             WHERE ${preTerminationUnpaidWhere("$1::int", "$2::int")}
               AND NOT (id = ANY($3::int[]))
           )`,
          "end_lease_invoices",
          "$1::int",
        ),
        [leaseId, termYM, decidedIds],
      ),
    );

    // 2-3: unit, invoice void/write-off of whatever is still unpaid, flags.
    ops.push(
      // Mark unit vacant
      lease.unit_id
        ? sql(
            `UPDATE units SET status = 'vacant'
             WHERE id = $1 AND ${LEASE_ACTIVE(2)}`,
            [Number(lease.unit_id), leaseId],
          )
        : sql`SELECT 1`,

      // 2a: void fully unpaid invoices after termination month + explicit voids (skip explicit keeps)
      sql(
        `UPDATE invoices
         SET status = 'void', is_deleted = true, voided_at_termination = true
         WHERE lease_id = $1
           AND paid_amount = 0
           AND status <> 'paid'
           AND (invoice_year * 100 + invoice_month > $2 OR id = ANY($3::int[]))
           AND NOT id = ANY($4::int[])
           AND ${LEASE_ACTIVE(1)}`,
        [leaseId, termYM, explicitVoidIds, explicitKeepIds],
      ),

      // 2b: write off partially paid invoices that were explicitly voided.
      // Preserve the paid portion and write off only the outstanding balance
      // by setting amount = paid_amount, so the invoice shows fully paid with
      // zero outstanding (rather than deleting it entirely).
      // Edit floor: use GREATEST(paid_amount, live_applied) so the write
      // never lands below the true allocated amount even if paid_amount
      // has drifted low.
      sql(
        `UPDATE invoices i
         SET amount = GREATEST(i.paid_amount, COALESCE((
               SELECT SUM(pia.amount_applied)
               FROM payment_invoice_allocations pia
               JOIN payments p ON p.id = pia.payment_id
               WHERE pia.invoice_id = i.id
                 AND p.is_reversed = false
                 AND COALESCE(p.approval_status, 'approved') = 'approved'
             ), 0)),
             status = 'paid'
         WHERE i.lease_id = $1
           AND i.paid_amount > 0
           AND i.status <> 'paid'
           AND i.id = ANY($2::int[])
           AND NOT i.id = ANY($3::int[])
           AND ${LEASE_ACTIVE(1)}`,
        [leaseId, explicitVoidIds, explicitKeepIds],
      ),

      // 3: resolve open review flags
      sql(
        `UPDATE lease_review_flags
         SET resolved_at = NOW(),
             resolved_by = $1,
             resolution_note = 'Lease manually ended'
         WHERE lease_id = $2 AND resolved_at IS NULL
           AND ${LEASE_ACTIVE(2)}`,
        [perm.staff.id, leaseId],
      ),
    );

    // 4: deposit refund GL entry (what is left after rent and the deduction)
    if (postDepositRefund) {
      ops.push(
        sql(
          `INSERT INTO transactions (
             transaction_date, description, reference_number,
             debit_account_id, credit_account_id,
             amount, currency, created_by,
             property_id,
             source_type, source_id, approval_status
           )
           SELECT $1::date, $2, $3, $4, $5, $6, 'UGX', $7, $9::int, 'security_deposit_refund', $8, 'approved'
           WHERE ${LEASE_ACTIVE(8)}`,
          [
            depositTxnDate,
            `Security deposit refund - ${tenantName} (SD-REFUND-${leaseId})`,
            `SD-REFUND-${leaseId}`,
            depositPayableAcctId,
            refundAccountId,
            netRefund,
            perm.staff.id,
            leaseId,
            leasePropertyId,
          ],
        ),
      );
    }

    // 5: deposit forfeiture GL entry
    if (postDepositForfeit) {
      ops.push(
        sql(
          `INSERT INTO transactions (
             transaction_date, description, reference_number,
             debit_account_id, credit_account_id,
             amount, currency, created_by,
             property_id,
             source_type, source_id, approval_status
           )
           SELECT $1::date, $2, $3, $4, $5, $6, 'UGX', $7, $9::int, 'security_deposit_forfeiture', $8, 'approved'
           WHERE ${LEASE_ACTIVE(8)}`,
          [
            depositTxnDate,
            `${deductionDescription} - ${tenantName} (SD-FORFEIT-${leaseId})`,
            `SD-FORFEIT-${leaseId}`,
            depositPayableAcctId,
            deductionIncomeAccountId,
            deductionAmount,
            perm.staff.id,
            leaseId,
            leasePropertyId,
          ],
        ),
      );
    }

    // 6: credit (prepayment) — refunded and/or written off, so it ends at 0
    if (postPrepayRefund) {
      ops.push(
        sql(
          `INSERT INTO transactions (
             transaction_date, description, reference_number,
             debit_account_id, credit_account_id,
             amount, currency, created_by,
             source_type, source_id, approval_status
           )
           SELECT $1::date, $2, $3, $4, $5, $6, 'UGX', $7, 'prepayment_refund', $8, 'approved'
           WHERE ${LEASE_ACTIVE(8)}`,
          [
            prepaymentTxnDate,
            `Prepayment refund - ${tenantName} (PREPAY-REFUND-${leaseId})`,
            `PREPAY-REFUND-${leaseId}`,
            prepaymentAcctId,
            prepayRefundAccountId,
            prepayRefundAmount,
            perm.staff.id,
            leaseId,
          ],
        ),
      );
    }
    if (postPrepayWriteoff) {
      ops.push(
        sql(
          `INSERT INTO transactions (
             transaction_date, description, reference_number,
             debit_account_id, credit_account_id,
             amount, currency, created_by,
             source_type, source_id, approval_status
           )
           SELECT $1::date, $2, $3, $4, $5, $6, 'UGX', $7, 'prepayment_writeoff', $8, 'approved'
           WHERE ${LEASE_ACTIVE(8)}`,
          [
            prepaymentTxnDate,
            `Prepayment write-off - ${tenantName} (PREPAY-WRITEOFF-${leaseId})`,
            `PREPAY-WRITEOFF-${leaseId}`,
            prepaymentAcctId,
            prepayWriteoffAccountId,
            prepayWriteoffAmount,
            perm.staff.id,
            leaseId,
          ],
        ),
      );
    }

    // 7: nothing left undecided — the deposit and the credit are both 0 after
    // the postings above. Otherwise this raises and nothing is written.
    if (depositPayableAcctId) {
      ops.push(
        sql(
          guardSql(
            `ABS(${depositBalanceSql("$2::int", "$1::int")}) < ${SETTLE_TOLERANCE}`,
            "end_lease_deposit_zero",
            "$1::int",
          ),
          [leaseId, depositPayableAcctId],
        ),
      );
    }
    if (leasePropertyId) {
      ops.push(
        sql(
          guardSql(
            `${propertyCreditSql("$2::int", "$3::int")} < ${SETTLE_TOLERANCE}`,
            "end_lease_credit_zero",
            "$1::int",
          ),
          [leaseId, tenantId, leasePropertyId],
        ),
      );
    }

    // Last: end the lease. If it was already ended, every guarded statement
    // above was a no-op and this returns no row.
    ops.push(
      sql(
        `UPDATE leases
         SET status = 'ended',
             auto_renew = false,
             -- The real termination date, even when the lease ran past expiry,
             -- so period reports show it up to the day it actually ended.
             end_date = $1::date
         WHERE id = $2 AND status = 'active'
         RETURNING id`,
        [terminationDate, leaseId],
      ),
    );

    let results;
    try {
      results = await sql.transaction(ops);
    } catch (txError) {
      if (!isDepositGuardError(txError)) throw txError;
      // A guard raised, so the whole transaction rolled back.
      const statusRows = await sql`SELECT status FROM leases WHERE id = ${leaseId} LIMIT 1`;
      if (statusRows?.[0]?.status !== "active") {
        return Response.json({ error: "Lease already ended" }, { status: 409 });
      }
      if (depositGuardLabel(txError) === "end_lease_later_paid") {
        const nowLaterPaid = await loadLaterPaidInvoices(leaseId, termYM);
        return Response.json(
          {
            error: nowLaterPaid.length
              ? `${laterPaidMessage(terminationDate)} ${laterPaidSummaryText(nowLaterPaid)}`
              : laterPaidMessage(terminationDate),
            code: "termination_later_paid",
            later_paid_invoices: nowLaterPaid,
          },
          { status: 409 },
        );
      }
      const label = depositGuardLabel(txError);
      const message =
        GUARD_MESSAGES[label] ||
        "The deposit or this lease's invoices changed while you were working. Reload and try again.";
      return Response.json(
        {
          error: message,
          code: "termination_unsettled",
          unsettled: [message],
        },
        { status: 409 },
      );
    }
    const endedRows = results[results.length - 1];
    const appliedRows = depositApplications.map((app, i) => {
      const row = results[applicationResultIndex + i]?.[0] || {};
      return {
        invoice_id: app.invoice_id,
        amount: app.amount,
        payment_id: row.payment ? Number(row.payment.id) : null,
        transaction_id: row.transaction_id ? Number(row.transaction_id) : null,
        reference_number: row.payment?.reference_number || null,
      };
    });
    if (!endedRows?.length) {
      return Response.json({ error: "Lease already ended" }, { status: 409 });
    }

    // Voided / written-off rent leaves 2100 and 1210 through the accrual sync:
    // it recomputes each property-month from live invoices, moving both legs
    // once. Run it now, outside the transaction, so the ledger is current. The
    // lease is already ended, so a failure is reported, not raised.
    let accrualResyncWarning = null;
    try {
      const resync = await ensureInvoiceAccrualLedgerEntries({
        force: true,
        leaseId,
      });
      // The wrapper returns only counts. CIL switched off, unresolved
      // accounts and a failed sync all come back as zeros without throwing.
      // A forced lease-scoped run upserts every live month on the lease's
      // properties, so all zeros means nothing was posted.
      const posted =
        Number(resync?.insertedCount || 0) +
        Number(resync?.updatedCount || 0) +
        Number(resync?.voidedCount || 0);
      if (posted === 0) {
        console.error(
          "end-lease: accrual resync posted nothing after ending lease",
          { leaseId, resync },
        );
        accrualResyncWarning =
          "Lease ended, but the rent accrual resync posted nothing (accrual engine off, accounts unresolved, or sync failed) — Due to Landlords and tenant receivables may be out of date until the next sync.";
      }
    } catch (resyncError) {
      console.error("end-lease: accrual resync failed after ending lease", {
        leaseId,
        error: resyncError,
      });
      accrualResyncWarning =
        "Lease ended, but the rent accrual resync failed — Due to Landlords and tenant receivables may be briefly out of date until the next sync.";
    }

    const settlementRecord = {
      deposit: {
        held: depositBalance,
        applied_to_rent: appliedTotal,
        applications: appliedRows,
        deduction: deductionAmount,
        deduction_income_account_id: postDepositForfeit
          ? deductionIncomeAccountId
          : null,
        refund: postDepositRefund ? netRefund : 0,
        refund_account_id: postDepositRefund ? refundAccountId : null,
        left: 0,
      },
      credit: {
        property_id: leasePropertyId,
        balance: prepaymentBalance,
        refunded: postPrepayRefund ? prepayRefundAmount : 0,
        refund_account_id: postPrepayRefund ? prepayRefundAccountId : null,
        written_off: postPrepayWriteoff ? prepayWriteoffAmount : 0,
        writeoff_account_id: postPrepayWriteoff ? prepayWriteoffAccountId : null,
        left: 0,
      },
      invoices: {
        kept_open: unpaidAfterDeposit
          .filter((inv) => invoiceDecisions.get(inv.id) === "keep")
          .map((inv) => ({ invoice_id: inv.id, outstanding: inv.outstanding })),
        voided: unpaidAfterDeposit
          .filter((inv) => invoiceDecisions.get(inv.id) === "void")
          .map((inv) => ({ invoice_id: inv.id, outstanding: inv.outstanding })),
        kept_open_total: settlement.invoices.keptTotal,
        voided_total: settlement.invoices.voidedTotal,
      },
    };

    await writeAuditLog({
      staffId: perm.staff.id,
      action: "lease.end",
      entityType: "lease",
      entityId: leaseId,
      oldValues: lease,
      newValues: {
        status: "ended",
        end_date: terminationDate,
        deposit_held: depositBalance,
        deposit_applications: appliedRows,
        deposit_applied_total: appliedTotal,
        deposit_deduction: deductionAmount,
        deposit_refund: netRefund,
        // The three-part settlement: each part ends at 0 / fully decided.
        settlement: settlementRecord,
      },
      ipAddress: perm.ipAddress,
    });

    const depositSettled = Boolean(
      depositPayableAcctId &&
      (appliedTotal > 0 ||
        (depositSettlement && (netRefund > 0 || deductionAmount > 0))),
    );
    const prepaymentHandled = Boolean(postPrepayRefund || postPrepayWriteoff);

    return Response.json({
      success: true,
      lease_id: leaseId,
      termination_date: terminationDate,
      invoices_voided: explicitVoidIds,
      invoices_kept: explicitKeepIds,
      deposit_settled: depositSettled,
      deposit_refund_amount: netRefund,
      deposit_applied_total: appliedTotal,
      deposit_applications: appliedRows,
      prepayment_handled: prepaymentHandled,
      prepayment_action: prepaymentHandling?.action || null,
      settlement: settlementRecord,
      ...(accrualResyncWarning
        ? { accrual_resync_warning: accrualResyncWarning }
        : {}),
    });
  } catch (error) {
    console.error("POST /api/tenants/[id]/end-lease error", error);
    return Response.json({ error: "Failed to end lease" }, { status: 500 });
  }
}
