import { describe, expect, it } from "vitest";
import {
  classifyLaterInvoices,
  invoiceAppliedAmount,
  laterPaidMessage,
  laterPaidPaymentLine,
  laterPaidSummaryText,
  paymentMethodLabel,
} from "@/utils/terminationLaterPaid";
import { laterPaidWhere } from "@/app/api/utils/leases/terminationSettlement";

// Termination in October 2026.
const TERM_YM = 202610;
const inv = (id, month, extra = {}) => ({
  id,
  invoice_year: 2026,
  invoice_month: month,
  amount: 500000,
  paid_amount: 0,
  live_applied: 0,
  status: "open",
  ...extra,
});

describe("classifyLaterInvoices", () => {
  it("applied exactly 0 after the month is auto-voided, not blocked", () => {
    const r = classifyLaterInvoices([inv(1, 11)], TERM_YM);
    expect(r.autoVoid.map((i) => i.id)).toEqual([1]);
    expect(r.blocked).toEqual([]);
  });

  it("partly paid after the month blocks", () => {
    const r = classifyLaterInvoices([inv(2, 11, { paid_amount: 100000 })], TERM_YM);
    expect(r.blocked.map((i) => i.id)).toEqual([2]);
    expect(r.autoVoid).toEqual([]);
  });

  it("fully paid after the month blocks", () => {
    const r = classifyLaterInvoices(
      [inv(3, 12, { paid_amount: 500000, status: "paid" })],
      TERM_YM,
    );
    expect(r.blocked.map((i) => i.id)).toEqual([3]);
  });

  it("live allocations count even when paid_amount is 0 (credit auto-applied)", () => {
    const r = classifyLaterInvoices([inv(4, 11, { live_applied: 250000 })], TERM_YM);
    expect(r.blocked.map((i) => i.id)).toEqual([4]);
  });

  it("an invoice in the termination month itself is in neither list", () => {
    const r = classifyLaterInvoices(
      [inv(5, 10, { paid_amount: 500000 }), inv(6, 10)],
      TERM_YM,
    );
    expect(r.blocked).toEqual([]);
    expect(r.autoVoid).toEqual([]);
  });

  it("earlier months, void and deleted invoices are ignored", () => {
    const r = classifyLaterInvoices(
      [
        inv(7, 9, { paid_amount: 1 }),
        inv(8, 11, { paid_amount: 1, status: "void" }),
        inv(9, 11, { paid_amount: 1, is_deleted: true }),
      ],
      TERM_YM,
    );
    expect(r.blocked).toEqual([]);
    expect(r.autoVoid).toEqual([]);
  });

  it("a later year counts as later", () => {
    const r = classifyLaterInvoices(
      [inv(10, 1, { invoice_year: 2027, paid_amount: 10 })],
      TERM_YM,
    );
    expect(r.blocked.map((i) => i.id)).toEqual([10]);
  });

  it("applied amount is the larger of paid_amount and live applied", () => {
    expect(invoiceAppliedAmount({ paid_amount: 100, live_applied: 300 })).toBe(300);
    expect(invoiceAppliedAmount({ paid_amount: 400, live_applied: 300 })).toBe(400);
    expect(invoiceAppliedAmount({})).toBe(0);
  });
});

describe("messages", () => {
  it("names the termination date", () => {
    expect(laterPaidMessage("2026-10-17")).toBe(
      "Can't end the lease from 17 Oct 2026: these later months already have money on them. Reverse the payment(s) below (Payments → reverse), then record the money again with Pay on Account — it will go to the months the tenant actually lived there, and anything left over becomes credit that this screen will let you refund or write off. Then terminate again.",
    );
  });

  it("formats a payment as date · amount · method · ref", () => {
    expect(
      laterPaidPaymentLine({
        payment_date: "2026-11-03",
        amount_applied: 500000,
        payment_method: "mobile_money",
        reference_number: "MM-123",
      }),
    ).toBe("03 Nov 2026 · UGX 500,000 · Mobile money · MM-123");
  });

  it("labels methods, falling back to the raw value", () => {
    expect(paymentMethodLabel("bank_transfer")).toBe("Bank transfer");
    expect(paymentMethodLabel("airtel_pay")).toBe("Airtel pay");
    expect(paymentMethodLabel(null)).toBe("—");
  });

  it("summarises invoices with their payments", () => {
    const text = laterPaidSummaryText([
      {
        id: 1,
        description: "Rent for: November 2026",
        applied: 500000,
        payments: [
          {
            payment_date: "2026-11-03",
            amount_applied: 500000,
            payment_method: "cash",
            reference_number: null,
          },
        ],
      },
      { id: 2, invoice_month: 12, invoice_year: 2026, applied: 10, payments: [] },
    ]);
    expect(text).toBe(
      "Rent for: November 2026 (UGX 500,000 applied): 03 Nov 2026 · UGX 500,000 · Cash · no ref | Invoice for 12/2026 (UGX 10 applied)",
    );
  });
});

describe("laterPaidWhere", () => {
  it("selects later months with money on them", () => {
    const where = laterPaidWhere("$1::int", "$2::int");
    expect(where).toContain("i.invoice_year * 100 + i.invoice_month > $2::int");
    expect(where).toContain("GREATEST(COALESCE(i.paid_amount, 0)");
    expect(where).toContain("COALESCE(i.approval_status, 'approved') = 'approved'");
  });
});
