import { describe, expect, it } from "vitest";
import {
  checkCreditSettled,
  checkDepositSettled,
  checkInvoicesSettled,
  checkTerminationSettlement,
  parseInvoiceDecisions,
  splitCredit,
} from "@/utils/terminationSettlement";
import { depositGuardLabel } from "@/app/api/utils/leases/depositApplication";
import {
  preTerminationUnpaidWhere,
  propertyCreditSql,
} from "@/app/api/utils/leases/terminationSettlement";

const settledAll = {
  deposit: { held: 0 },
  credit: { balance: 0 },
  invoices: { unpaid: [], decisions: {} },
};

describe("checkDepositSettled", () => {
  it("zero deposit is settled with nothing chosen", () => {
    const r = checkDepositSettled({ held: 0 });
    expect(r.settled).toBe(true);
    expect(r.remainder).toBe(0);
  });

  it("all applied to rent is settled with no refund account", () => {
    const r = checkDepositSettled({ held: 500000, applied: 500000 });
    expect(r.settled).toBe(true);
  });

  it("applied + deduction + refund = held is settled", () => {
    const r = checkDepositSettled({
      held: 500000,
      applied: 200000,
      deduction: 100000,
      refund: 200000,
      hasRefundAccount: true,
      hasDeductionAccount: true,
    });
    expect(r.settled).toBe(true);
  });

  it("a refund with no cash/bank account is not settled", () => {
    const r = checkDepositSettled({ held: 50000, refund: 50000 });
    expect(r.settled).toBe(false);
    expect(r.problems[0]).toContain("Deposit left: UGX 50,000");
    expect(r.problems[0]).toContain("add it to the deduction");
  });

  it("a deduction with no income account is not settled", () => {
    const r = checkDepositSettled({ held: 50000, deduction: 50000 });
    expect(r.settled).toBe(false);
    expect(r.problems[0]).toContain("needs an income account");
  });

  it("an unallocated remainder is not settled", () => {
    const r = checkDepositSettled({
      held: 100000,
      applied: 30000,
      hasRefundAccount: true,
    });
    expect(r.settled).toBe(false);
    expect(r.remainder).toBe(70000);
    expect(r.problems.join(" ")).toContain("Deposit left: UGX 70,000");
  });

  it("over-settling is not settled", () => {
    const r = checkDepositSettled({
      held: 100000,
      applied: 80000,
      deduction: 40000,
      hasDeductionAccount: true,
    });
    expect(r.settled).toBe(false);
    expect(r.problems.join(" ")).toContain("over-settled");
  });

  it("a negative deposit balance blocks ending", () => {
    const r = checkDepositSettled({ held: -10000 });
    expect(r.settled).toBe(false);
    expect(r.problems[0]).toContain("negative");
  });
});

describe("checkCreditSettled", () => {
  it("zero credit is settled", () => {
    expect(checkCreditSettled({ balance: 0 }).settled).toBe(true);
  });

  it("full refund with an account is settled", () => {
    expect(
      checkCreditSettled({
        balance: 120000,
        refunded: 120000,
        hasRefundAccount: true,
      }).settled,
    ).toBe(true);
  });

  it("full write-off with an income account is settled", () => {
    expect(
      checkCreditSettled({
        balance: 120000,
        writtenOff: 120000,
        hasWriteoffAccount: true,
      }).settled,
    ).toBe(true);
  });

  it("a write-off with no income account is not settled", () => {
    const r = checkCreditSettled({ balance: 30000, writtenOff: 30000 });
    expect(r.settled).toBe(false);
    expect(r.problems).toEqual([
      "Credit write-off of UGX 30,000 needs an income account.",
    ]);
  });

  it("split adding up to the balance is settled", () => {
    expect(
      checkCreditSettled({
        balance: 120000.5,
        refunded: 100000,
        writtenOff: 20000.5,
        hasRefundAccount: true,
        hasWriteoffAccount: true,
      }).settled,
    ).toBe(true);
  });

  it("the write-off part of a split needs an income account", () => {
    const r = checkCreditSettled({
      balance: 120000,
      refunded: 90000,
      writtenOff: 30000,
      hasRefundAccount: true,
    });
    expect(r.settled).toBe(false);
    expect(r.problems).toEqual([
      "Credit write-off of UGX 30,000 needs an income account.",
    ]);
  });

  it("zero write-off needs no income account", () => {
    expect(
      checkCreditSettled({
        balance: 120000,
        refunded: 120000,
        writtenOff: 0,
        hasRefundAccount: true,
      }).settled,
    ).toBe(true);
  });

  it("credit left over is not settled", () => {
    const r = checkCreditSettled({ balance: 120000 });
    expect(r.settled).toBe(false);
    expect(r.problems[0]).toContain("Credit left: UGX 120,000");
  });

  it("a refund with no account is not settled", () => {
    const r = checkCreditSettled({ balance: 1000, refunded: 1000 });
    expect(r.settled).toBe(false);
    expect(r.problems[0]).toContain("needs a cash/bank account");
  });
});

describe("checkInvoicesSettled", () => {
  it("no invoices is settled", () => {
    const r = checkInvoicesSettled({ unpaid: [], decisions: {} });
    expect(r.settled).toBe(true);
    expect(r.kept).toBe(0);
    expect(r.voided).toBe(0);
  });

  it("a missing decision is undecided, never keep", () => {
    const r = checkInvoicesSettled({
      unpaid: [
        { id: 1, outstanding: 100 },
        { id: 2, outstanding: 200 },
      ],
      decisions: { 1: "keep" },
    });
    expect(r.settled).toBe(false);
    expect(r.undecided).toEqual([2]);
    expect(r.problems[0]).toContain("Invoice #2");
  });

  it("names undecided invoices by description, else month/year", () => {
    const r = checkInvoicesSettled({
      unpaid: [
        { id: 1, outstanding: 100, description: "Rent for: September 2026" },
        { id: 2, outstanding: 100, invoice_month: 10, invoice_year: 2026 },
      ],
      decisions: {},
    });
    expect(r.problems[0]).toBe(
      "2 unpaid invoices have no decision — choose Keep open or Void for: Rent for: September 2026, Invoice for 10/2026.",
    );
  });

  it("counts kept and voided with totals; works with a Map", () => {
    const r = checkInvoicesSettled({
      unpaid: [
        { id: 1, outstanding: 100 },
        { id: 2, outstanding: 200 },
        { id: 3, outstanding: 50 },
      ],
      decisions: new Map([
        [1, "keep"],
        [2, "void"],
        [3, "keep"],
      ]),
    });
    expect(r.settled).toBe(true);
    expect(r.kept).toBe(2);
    expect(r.keptTotal).toBe(150);
    expect(r.voided).toBe(1);
    expect(r.voidedTotal).toBe(200);
  });

  it("invoices fully paid by the deposit need no decision", () => {
    const r = checkInvoicesSettled({
      unpaid: [{ id: 1, outstanding: 0 }],
      decisions: {},
    });
    expect(r.settled).toBe(true);
  });

  it("rejects an unknown action as undecided", () => {
    const r = checkInvoicesSettled({
      unpaid: [{ id: 1, outstanding: 10 }],
      decisions: { 1: "maybe" },
    });
    expect(r.settled).toBe(false);
  });
});

describe("checkTerminationSettlement", () => {
  it("nothing to settle is ok", () => {
    const r = checkTerminationSettlement(settledAll);
    expect(r.ok).toBe(true);
    expect(r.problems).toEqual([]);
  });

  it("all applied to rent, no credit, no invoices left is ok", () => {
    const r = checkTerminationSettlement({
      deposit: { held: 300000, applied: 300000 },
      credit: { balance: 0 },
      invoices: { unpaid: [{ id: 5, outstanding: 0 }], decisions: {} },
    });
    expect(r.ok).toBe(true);
  });

  it("lists every unsettled part", () => {
    const r = checkTerminationSettlement({
      deposit: { held: 50000, refund: 50000 },
      credit: { balance: 1000 },
      invoices: { unpaid: [{ id: 9, outstanding: 10 }], decisions: {} },
    });
    expect(r.ok).toBe(false);
    expect(r.deposit.settled).toBe(false);
    expect(r.credit.settled).toBe(false);
    expect(r.invoices.settled).toBe(false);
    expect(r.problems).toHaveLength(3);
  });
});

describe("parseInvoiceDecisions", () => {
  it("accepts keep and void", () => {
    const r = parseInvoiceDecisions([
      { invoice_id: 1, action: "keep" },
      { invoice_id: "2", action: "void" },
    ]);
    expect(r.ok).toBe(true);
    expect(r.decisions.get(1)).toBe("keep");
    expect(r.decisions.get(2)).toBe("void");
  });

  it("treats a missing list as no decisions", () => {
    expect(parseInvoiceDecisions(undefined).decisions.size).toBe(0);
  });

  it("rejects unknown actions, bad ids and conflicting duplicates", () => {
    expect(parseInvoiceDecisions([{ invoice_id: 1, action: "x" }]).ok).toBe(false);
    expect(parseInvoiceDecisions([{ invoice_id: 0, action: "keep" }]).ok).toBe(false);
    expect(
      parseInvoiceDecisions([
        { invoice_id: 1, action: "keep" },
        { invoice_id: 1, action: "void" },
      ]).ok,
    ).toBe(false);
    expect(parseInvoiceDecisions("nope").ok).toBe(false);
  });
});

describe("splitCredit", () => {
  it("refund / writeoff take the whole balance", () => {
    expect(splitCredit(1000, { action: "refund" })).toEqual({
      ok: true,
      refund: 1000,
      writeoff: 0,
    });
    expect(splitCredit(1000, { action: "writeoff" })).toEqual({
      ok: true,
      refund: 0,
      writeoff: 1000,
    });
  });

  it("split writes off the rest", () => {
    expect(splitCredit(1000, { action: "split", refund_amount: 300 })).toEqual({
      ok: true,
      refund: 300,
      writeoff: 700,
    });
  });

  it("no handling settles nothing", () => {
    expect(splitCredit(1000, null)).toEqual({ ok: true, refund: 0, writeoff: 0 });
  });

  it("rejects a bad split", () => {
    expect(splitCredit(1000, { action: "split", refund_amount: 1500 }).ok).toBe(false);
    expect(splitCredit(1000, { action: "split", refund_amount: -1 }).ok).toBe(false);
    expect(splitCredit(1000, { action: "split", refund_amount: "" }).ok).toBe(false);
    expect(splitCredit(1000, { action: "other" }).ok).toBe(false);
  });
});

describe("server guard helpers", () => {
  it("depositGuardLabel reads the label from the cast error", () => {
    const err = new Error(
      'invalid input syntax for type integer: "DEPOSIT_GUARD_FAILED:end_lease_credit_zero:1"',
    );
    expect(depositGuardLabel(err)).toBe("end_lease_credit_zero");
    expect(depositGuardLabel(new Error("other"))).toBe(null);
  });

  it("SQL fragments name the parameters they are given", () => {
    expect(preTerminationUnpaidWhere("$1::int", "$2::int")).toContain(
      "invoice_year * 100 + invoice_month <= $2::int",
    );
    const credit = propertyCreditSql("$2::int", "$3::int");
    expect(credit).toContain("p.tenant_id = $2::int");
    expect(credit).toContain("cu.property_id = $3::int");
    expect(credit).toContain("'prepayment_refund', 'prepayment_writeoff'");
  });
});
