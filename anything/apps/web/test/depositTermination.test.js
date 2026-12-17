import { describe, it, expect, vi } from "vitest";

// The deposit helpers import the DB client; keep it inert.
vi.mock("@/app/api/utils/sql", () => ({ default: (text, values) => ({ text, values }) }));

import {
  proposeDepositApplications,
  checkDepositApplications,
  sortInvoicesOldestFirst,
} from "@/utils/depositAllocation";
import {
  isPanelRefundReference,
  panelRefundReferenceSql,
} from "@/app/api/utils/leases/deposit";
import {
  DEPOSIT_GUARD_TAG,
  depositApplicationStatement,
  guardSql,
  isDepositGuardError,
} from "@/app/api/utils/leases/depositApplication";
import {
  isDepositLocked,
  REOPEN_DEPOSIT_NOTE,
} from "@/utils/tenantConstants";

const inv = (id, year, month, outstanding) => ({
  id,
  invoice_year: year,
  invoice_month: month,
  outstanding,
});

describe("proposeDepositApplications", () => {
  it("applies oldest first, capped per invoice and overall", () => {
    const invoices = [
      inv(30, 2026, 11, 400000),
      inv(10, 2026, 9, 250000),
      inv(20, 2026, 10, 400000),
    ];
    expect(proposeDepositApplications(800000, invoices)).toEqual([
      { invoice_id: 10, amount: 250000 },
      { invoice_id: 20, amount: 400000 },
      { invoice_id: 30, amount: 150000 },
    ]);
  });

  it("stops at the outstanding when the deposit is larger", () => {
    const out = proposeDepositApplications(2000000, [
      inv(1, 2026, 1, 300000),
      inv(2, 2026, 2, 100000),
    ]);
    expect(out).toEqual([
      { invoice_id: 1, amount: 300000 },
      { invoice_id: 2, amount: 100000 },
    ]);
  });

  it("proposes nothing with no deposit, and skips zero outstanding", () => {
    expect(proposeDepositApplications(0, [inv(1, 2026, 1, 5)])).toEqual([]);
    expect(
      proposeDepositApplications(100, [inv(1, 2026, 1, 0), inv(2, 2026, 2, 40)]),
    ).toEqual([{ invoice_id: 2, amount: 40 }]);
  });

  it("proposes whole amounts only", () => {
    expect(proposeDepositApplications(100.7, [inv(1, 2026, 1, 50.5)])).toEqual([
      { invoice_id: 1, amount: 50 },
    ]);
  });

  it("orders by year, month, then id", () => {
    const sorted = sortInvoicesOldestFirst([
      inv(5, 2026, 1, 1),
      inv(3, 2025, 12, 1),
      inv(4, 2026, 1, 1),
    ]).map((i) => i.id);
    expect(sorted).toEqual([3, 4, 5]);
  });
});

describe("checkDepositApplications", () => {
  const eligible = new Map([
    [10, 250000],
    [20, 400000],
  ]);

  it("accepts amounts within outstanding and the deposit", () => {
    const r = checkDepositApplications({
      requested: [
        { invoice_id: 10, amount: 250000 },
        { invoice_id: 20, amount: "100,000" },
      ],
      eligible,
      held: 500000,
      deduction: 150000,
    });
    expect(r).toEqual({
      ok: true,
      total: 350000,
      applications: [
        { invoice_id: 10, amount: 250000 },
        { invoice_id: 20, amount: 100000 },
      ],
    });
  });

  it("drops zero amounts (unticked)", () => {
    const r = checkDepositApplications({
      requested: [{ invoice_id: 10, amount: 0 }],
      eligible,
      held: 500000,
    });
    expect(r).toEqual({ ok: true, total: 0, applications: [] });
  });

  it("rejects more than the invoice outstanding", () => {
    const r = checkDepositApplications({
      requested: [{ invoice_id: 10, amount: 250001 }],
      eligible,
      held: 900000,
    });
    expect(r.ok).toBe(false);
  });

  it("rejects an invoice that is not eligible (other lease, void, later)", () => {
    const r = checkDepositApplications({
      requested: [{ invoice_id: 99, amount: 1 }],
      eligible,
      held: 900000,
    });
    expect(r.ok).toBe(false);
  });

  it("rejects more than the deposit held", () => {
    const r = checkDepositApplications({
      requested: [
        { invoice_id: 10, amount: 250000 },
        { invoice_id: 20, amount: 400000 },
      ],
      eligible,
      held: 600000,
    });
    expect(r.ok).toBe(false);
  });

  it("rejects rent + deduction above the deposit held", () => {
    const r = checkDepositApplications({
      requested: [{ invoice_id: 10, amount: 250000 }],
      eligible,
      held: 300000,
      deduction: 50001,
    });
    expect(r.ok).toBe(false);
    expect(
      checkDepositApplications({
        requested: [{ invoice_id: 10, amount: 250000 }],
        eligible,
        held: 300000,
        deduction: 50000,
      }).ok,
    ).toBe(true);
  });

  it("rejects duplicates, fractions, negatives and a non-list", () => {
    for (const requested of [
      [
        { invoice_id: 10, amount: 1 },
        { invoice_id: 10, amount: 1 },
      ],
      [{ invoice_id: 10, amount: 1.5 }],
      [{ invoice_id: 10, amount: -1 }],
      [{ invoice_id: "x", amount: 1 }],
      "nope",
    ]) {
      expect(
        checkDepositApplications({ requested, eligible, held: 900000 }).ok,
      ).toBe(false);
    }
  });
});

describe("refund undo eligibility", () => {
  it("only panel refunds (dated reference) can be undone", () => {
    expect(isPanelRefundReference("SD-REFUND-429-20261217", 429)).toBe(true);
    expect(isPanelRefundReference("SD-REFUND-429-20261217-2", 429)).toBe(true);
    // termination refund
    expect(isPanelRefundReference("SD-REFUND-429", 429)).toBe(false);
    // another lease
    expect(isPanelRefundReference("SD-REFUND-4290-20261217", 429)).toBe(false);
    expect(isPanelRefundReference(null, 429)).toBe(false);
  });
  it("SQL twin uses the same pattern", () => {
    expect(panelRefundReferenceSql("t.reference_number", "$1::int")).toContain(
      "'-[0-9]{8}(-[0-9]+)?$'",
    );
  });
});

describe("in-transaction guards", () => {
  it("raises a tagged error when the condition fails", () => {
    const text = guardSql("1 = 1", "end_lease_deposit", "$1::int");
    expect(text).toContain(`'${DEPOSIT_GUARD_TAG}:end_lease_deposit:'`);
    expect(text).toContain("::int");
    expect(
      isDepositGuardError(
        new Error(`invalid input syntax for type integer: "${DEPOSIT_GUARD_TAG}:apply:1"`),
      ),
    ).toBe(true);
    expect(isDepositGuardError(new Error("other"))).toBe(false);
  });

  it("the shared apply statement is strict only when asked", () => {
    const base = {
      leaseId: 7,
      invoiceId: 9,
      amount: 100,
      depositAcctId: 1,
      receivableAcctId: 2,
      propertyId: 3,
      landlordId: 4,
      date: "2026-12-17",
      staffId: 5,
      paymentDescription: "Rent",
      glDescription: "Security deposit applied",
    };
    const loose = depositApplicationStatement(base);
    const strict = depositApplicationStatement({ ...base, strict: true });
    expect(loose.text).not.toContain(DEPOSIT_GUARD_TAG);
    expect(strict.text).toContain(`${DEPOSIT_GUARD_TAG}:apply:`);
    // Dr 2200 / Cr 1210, source 'payment', reference in descriptions
    expect(strict.text).toContain("'payment', np.id");
    expect(strict.text).toContain("' (' || np.reference_number || ')'");
    expect(strict.values[6]).toBe("SD-APPLY-7-9");
  });
});

describe("lease form after termination", () => {
  it("locks the deposit on a saved lease that is not active", () => {
    expect(isDepositLocked({ lease_id: "5", lease_status: "ended" })).toBe(true);
    expect(isDepositLocked({ lease_id: "5", lease_status: "active" })).toBe(false);
    expect(isDepositLocked({ lease_id: "", lease_status: null })).toBe(false);
  });
  it("reopen note", () => {
    expect(REOPEN_DEPOSIT_NOTE).toBe(
      "Deposit starts at 0 — enter it on the lease if collected.",
    );
  });
});
