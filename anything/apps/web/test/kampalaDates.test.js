import { describe, expect, it } from "vitest";
import { kampalaMonthRange, kampalaToday } from "@/utils/kampalaDates";

const at = (iso) => new Date(iso);

describe("kampalaToday", () => {
  it("uses the Kampala date, not the UTC date", () => {
    // 00:30 on 1 Dec in Kampala is still 30 Nov in UTC.
    expect(kampalaToday(at("2026-11-30T21:30:00Z"))).toBe("2026-12-01");
    expect(kampalaToday(at("2026-11-30T20:59:59Z"))).toBe("2026-11-30");
  });
});

describe("kampalaMonthRange", () => {
  it.each([
    ["31-day month", "2026-12-25T09:00:00Z", "2026-12-01", "2026-12-31"],
    ["30-day month", "2026-11-10T09:00:00Z", "2026-11-01", "2026-11-30"],
    ["February", "2026-02-10T09:00:00Z", "2026-02-01", "2026-02-28"],
    ["leap February", "2028-02-10T09:00:00Z", "2028-02-01", "2028-02-29"],
    ["last minute of Dec", "2026-12-31T20:59:59Z", "2026-12-01", "2026-12-31"],
    ["first minute of Jan", "2026-12-31T21:00:00Z", "2027-01-01", "2027-01-31"],
  ])("%s", (_name, iso, from, to) => {
    expect(kampalaMonthRange(at(iso))).toEqual({ from, to });
  });
});
