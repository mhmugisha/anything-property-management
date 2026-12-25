import { beforeEach, describe, expect, it, vi } from "vitest";

// In-memory stand-in for the few queries these routes make.
const { db, sql, session } = vi.hoisted(() => {
  const db = {};
  const session = {};
  const sql = vi.fn(async (query, params = []) => {
    if (/FROM properties WHERE assigned_officer_id/.test(query))
      return db.properties.filter((p) => p.officer === params[0]);
    if (/FROM leases l/.test(query))
      return db.leases
        .filter(
          (l) =>
            l.status === "active" &&
            params[0].includes(l.tenant_id) &&
            params[1].includes(l.property_id),
        )
        .map((l) => ({ tenant_id: l.tenant_id }));
    if (/^\s*SELECT tenant_id FROM payment_promises/.test(query))
      return db.promises.filter((p) => p.id === params[0]);
    if (/DISTINCT ON \(pp.tenant_id\)/.test(query))
      return db.promises.filter((p) => params[0].includes(p.tenant_id));
    if (/WHERE pp.tenant_id = \$1/.test(query))
      return db.promises.filter((p) => p.tenant_id === params[0]);
    if (/INSERT INTO payment_promises/.test(query))
      return [{ id: 99, tenant_id: params[0] }];
    if (/UPDATE payment_promises/.test(query))
      return db.promises.filter((p) => p.id === params.at(-1));
    if (/DELETE FROM payment_promises/.test(query))
      return db.promises.filter((p) => p.id === params[0]);
    throw new Error(`Unexpected query: ${query}`);
  });
  return { db, sql, session };
});
vi.mock("@/app/api/utils/sql", () => ({ default: sql }));
vi.mock("@/app/api/utils/staff", () => {
  const ok = async () => ({ ok: true, staff: session.staff });
  return { requirePermission: ok, requirePermissionOrManager: ok };
});

import { GET, POST } from "@/app/api/payment-promises/route";
import { DELETE, PUT } from "@/app/api/payment-promises/[id]/route";
import { GET as LATEST } from "@/app/api/payment-promises/latest/route";

const MINE = 1; // live lease at the manager's property
const OTHERS = 2; // live lease at another manager's property
const ENDED = 3; // lease at the manager's property, but ended
const BOTH = 4; // live leases at both

const req = (path = "", body) => ({
  url: `http://x/api/payment-promises${path}`,
  json: async () => body,
});
const create = (tenant_id) =>
  POST(req("", { tenant_id, promise_date: "2026-12-31", comment: "Will pay" }));
const update = (id) =>
  PUT(req(`/${id}`, { comment: "Later" }), { params: { id: String(id) } });
const resolve = (id) => DELETE(req(`/${id}`), { params: { id: String(id) } });
const list = (id) => GET(req(`?tenant_id=${id}`));
const latestIds = async (ids) => {
  const res = await LATEST(req(`/latest?tenant_ids=${ids.join(",")}`));
  expect(res.status).toBe(200);
  return Object.keys((await res.json()).latest_by_tenant).map(Number);
};
const wrote = () =>
  sql.mock.calls.some(([q]) => /INSERT|UPDATE|DELETE/.test(q));

beforeEach(() => {
  sql.mockClear();
  db.properties = [
    { id: 70, officer: 10 },
    { id: 80, officer: 11 },
  ];
  db.leases = [
    { tenant_id: MINE, property_id: 70, status: "active" },
    { tenant_id: OTHERS, property_id: 80, status: "active" },
    { tenant_id: ENDED, property_id: 70, status: "ended" },
    { tenant_id: BOTH, property_id: 70, status: "active" },
    { tenant_id: BOTH, property_id: 80, status: "active" },
  ];
  // Promise ids match tenant ids.
  db.promises = [MINE, OTHERS, ENDED, BOTH].map((id) => ({ id, tenant_id: id }));
});

describe("Portfolio Manager", () => {
  beforeEach(() => {
    session.staff = { id: 10, role_name: "Portfolio Manager" };
  });

  it("latest: drops tenants out of scope", async () => {
    expect(await latestIds([MINE, OTHERS, ENDED, BOTH])).toEqual([MINE, BOTH]);
    expect(await latestIds([OTHERS])).toEqual([]);
  });

  it.each([MINE, BOTH])("tenant %i: every action allowed", async (id) => {
    expect((await list(id)).status).toBe(200);
    expect((await create(id)).status).toBe(201);
    expect((await update(id)).status).toBe(200);
    expect((await resolve(id)).status).toBe(200);
  });

  it.each([OTHERS, ENDED])("tenant %i: 403 and nothing written", async (id) => {
    expect((await list(id)).status).toBe(403);
    expect((await create(id)).status).toBe(403);
    expect((await update(id)).status).toBe(403);
    expect((await resolve(id)).status).toBe(403);
    expect(wrote()).toBe(false);
  });

  it("unknown promise is still 404", async () => {
    expect((await update(555)).status).toBe(404);
    expect((await resolve(555)).status).toBe(404);
  });

  it("with no properties, sees and changes nothing", async () => {
    session.staff = { id: 12, role_name: "Portfolio Manager" };
    expect(await latestIds([MINE, OTHERS])).toEqual([]);
    expect((await create(MINE)).status).toBe(403);
    expect(wrote()).toBe(false);
  });
});

describe.each(["Admin", "Accountant"])("%s is unaffected", (role_name) => {
  it("reaches every tenant, with no scope queries", async () => {
    session.staff = { id: 1, role_name };
    expect(await latestIds([MINE, OTHERS, ENDED])).toEqual([MINE, OTHERS, ENDED]);
    for (const id of [OTHERS, ENDED]) {
      expect((await list(id)).status).toBe(200);
      expect((await create(id)).status).toBe(201);
      expect((await update(id)).status).toBe(200);
      expect((await resolve(id)).status).toBe(200);
    }
    // One query per call: 1 latest + 2 tenants x 4 actions.
    expect(sql).toHaveBeenCalledTimes(9);
  });
});
