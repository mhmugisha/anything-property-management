import { describe, it, expect, vi, afterEach } from "vitest";

// deposit.js imports the DB client; keep it inert.
vi.mock("@/app/api/utils/sql", () => ({ default: () => [] }));

import {
  parseAmount,
  parseActionDate,
  kampalaToday,
} from "@/app/api/utils/leases/deposit";
import {
  depositBalanceSql,
  DEPOSIT_RECEIPT_SOURCE_TYPES,
} from "@/app/api/utils/leases/depositBalanceSql";
import { isDepositReduction } from "@/utils/tenantConstants";
import {
  formatPaymentMethod,
  isDepositApplication,
} from "@/utils/paymentMethod";

describe("parseAmount", () => {
  it("accepts positive whole UGX", () => {
    expect(parseAmount(450000)).toBe(450000);
    expect(parseAmount("450000")).toBe(450000);
    expect(parseAmount("450,000")).toBe(450000);
  });
  it("rejects zero, negatives, fractions and junk", () => {
    for (const v of [0, -5, 1.5, "abc", "", null, undefined]) {
      expect(parseAmount(v)).toBeNull();
    }
  });
});

describe("parseActionDate", () => {
  afterEach(() => vi.useRealTimers());

  it("defaults to today in Kampala", () => {
    // 22:30 UTC on 31 Jan is already 1 Feb in Kampala (UTC+3).
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-31T22:30:00Z"));
    expect(kampalaToday()).toBe("2026-02-01");
    expect(parseActionDate("")).toEqual({ ok: true, date: "2026-02-01" });
  });
  it("rejects future and invalid dates", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-10T08:00:00Z"));
    expect(parseActionDate("2026-03-11").ok).toBe(false);
    expect(parseActionDate("2026-02-30").ok).toBe(false);
    expect(parseActionDate("10-03-2026").ok).toBe(false);
    expect(parseActionDate("2026-03-10")).toEqual({ ok: true, date: "2026-03-10" });
  });
});

describe("depositBalanceSql", () => {
  const q = depositBalanceSql("$1::int", "$2::int");
  it("counts the lease's security_deposit* rows and its deposit payments", () => {
    for (const t of [
      "security_deposit",
      "security_deposit_adjustment",
      "security_deposit_refund",
      "security_deposit_forfeiture",
    ]) {
      expect(q).toContain(`'${t}'`);
    }
    expect(q).toContain("dt.source_type = 'payment'");
    expect(q).toContain("dp.lease_id = $2::int");
    expect(q).toContain("COALESCE(dt.is_deleted, false) = false");
  });
  it("only receipts are reversible", () => {
    expect(DEPOSIT_RECEIPT_SOURCE_TYPES).toEqual([
      "security_deposit",
      "security_deposit_adjustment",
    ]);
  });
});

describe("isDepositReduction", () => {
  const base = { lease_id: "7", original_deposit_amount: 500000 };
  it("flags a lower or blank deposit on an existing lease", () => {
    expect(isDepositReduction({ ...base, deposit_amount: "400000" })).toBe(true);
    expect(isDepositReduction({ ...base, deposit_amount: "" })).toBe(true);
  });
  it("allows equal or higher, and new leases", () => {
    expect(isDepositReduction({ ...base, deposit_amount: "500000" })).toBe(false);
    expect(isDepositReduction({ ...base, deposit_amount: "600000" })).toBe(false);
    expect(
      isDepositReduction({ lease_id: "", original_deposit_amount: null, deposit_amount: "" }),
    ).toBe(false);
  });
});

describe("payment method label", () => {
  it("labels deposit applications", () => {
    expect(formatPaymentMethod("security_deposit")).toBe("Security deposit");
    expect(formatPaymentMethod("Cash")).toBe("Cash");
    expect(isDepositApplication({ payment_method: "security_deposit" })).toBe(true);
    expect(isDepositApplication({ payment_method: "Cash" })).toBe(false);
  });
});
