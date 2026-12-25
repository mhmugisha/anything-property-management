import { describe, expect, it } from "vitest";
import { param, readUrlState, writeUrlState } from "@/utils/urlState";

const schema = {
  tenant: param.int(null, { min: 1 }),
  landlord: param.int(null, { min: 1, allow: ["all"] }),
  from: param.date(() => "2026-12-01"),
  archived: param.bool(false),
  open: param.bool(true),
  q: param.string(""),
};
const read = (search) => readUrlState(schema, search);
const write = (search, patch) => writeUrlState(schema, search, patch);

describe("readUrlState", () => {
  it("uses defaults for missing params", () => {
    expect(read("").state).toEqual({
      tenant: null,
      landlord: null,
      from: "2026-12-01",
      archived: false,
      open: true,
      q: "",
    });
  });

  it("parses each type; ids are numbers", () => {
    expect(
      read("?tenant=425&landlord=all&from=2026-02-28&archived=1&open=0&q=a%20b")
        .state,
    ).toEqual({
      tenant: 425,
      landlord: "all",
      from: "2026-02-28",
      archived: true,
      open: false,
      q: "a b",
    });
  });

  it("treats empty as cleared, not as the default", () => {
    const { state, invalid } = read("from=&tenant=&open=");
    expect(state.from).toBe("");
    expect(state.tenant).toBe(null);
    expect(state.open).toBe(false);
    expect(invalid).toEqual([]);
  });

  it.each([
    ["tenant=abc", "tenant"],
    ["tenant=0", "tenant"],
    ["tenant=-4", "tenant"],
    ["tenant=1.5", "tenant"],
    ["tenant=99999999999", "tenant"],
    ["tenant=all", "tenant"],
    ["from=2026-02-30", "from"],
    ["from=01-12-2026", "from"],
    ["archived=maybe", "archived"],
  ])("falls back to the default for %s", (search, key) => {
    const { state, invalid } = read(search);
    expect(state[key]).toEqual(read("").state[key]);
    expect(invalid).toEqual([key]);
  });
});

describe("writeUrlState", () => {
  it("changes several keys and keeps params it does not own", () => {
    expect(write("report=counts", { tenant: 425, archived: true })).toBe(
      "report=counts&tenant=425&archived=1",
    );
  });

  it("removes values equal to the default, and undefined", () => {
    expect(
      write("tenant=4&from=2026-01-01&archived=1&open=0&q=x&z=1", {
        tenant: undefined,
        from: "2026-12-01",
        archived: false,
        open: true,
        q: "",
      }),
    ).toBe("z=1");
  });

  it("writes a cleared date as empty", () => {
    expect(write("", { from: "" })).toBe("from=");
    expect(write("", { from: null })).toBe("from=");
  });

  it("round-trips", () => {
    const patch = { tenant: 9, landlord: "all", from: "", open: false, q: "a&b=c" };
    expect(read(write("", patch)).state).toMatchObject(patch);
  });

  it("rejects keys that are not in the schema", () => {
    expect(() => write("", { typo: 1 })).toThrow(/typo/);
  });
});
