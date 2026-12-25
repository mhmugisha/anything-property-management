import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createBrowserRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { kampalaMonthRange, kampalaToday } from "@/utils/kampalaDates";

vi.mock("@/utils/useUser", () => ({
  default: () => ({ data: { id: 1 }, loading: false }),
}));
vi.mock("@/hooks/useStaffProfile", () => ({
  useStaffProfile: () => ({
    data: { role_name: "Admin", permissions: { tenants: true, reports: true } },
    isLoading: false,
    isSuccess: true,
  }),
}));
vi.mock("@/components/Shell/AppHeader", () => ({ default: () => null }));
vi.mock("@/components/Shell/MobileMenu", () => ({ default: () => null }));
vi.mock("@/components/Shell/Sidebar", () => ({
  default: ({ children }) => <div>{children}</div>,
}));

import TenantsPage from "@/app/tenants/page";

const TENANTS = {
  425: { id: 425, full_name: "Active Amos", phone: "0701", status: "active" },
  426: { id: 426, full_name: "Second Sarah", phone: "0702", status: "active" },
  500: { id: 500, full_name: "Archived Alice", phone: "0703", status: "archived" },
};
const LEASES = {
  425: [{ id: 1, status: "active", start_date: "2025-01-01", landlord_id: 7, property_id: 70, unit_id: 1 }],
  426: [{ id: 2, status: "active", start_date: "2025-01-01", landlord_id: 7, property_id: 70, unit_id: 2 }],
  500: [{ id: 3, status: "ended", start_date: "2024-03-01", landlord_id: 7, property_id: 71, unit_id: 3 }],
};

let requests;
function api(url) {
  const u = new URL(url, "http://x");
  const p = u.pathname;
  let m;
  if (p === "/api/lookups/landlords")
    return { landlords: [{ id: 7, full_name: "Landlord Lule" }, { id: 8, full_name: "Landlord Other" }] };
  if ((m = /^\/api\/tenants\/landlord-properties\/(\d+)$/.exec(p)))
    return { properties: m[1] === "7"
      ? [{ id: 70, property_name: "Block A" }, { id: 71, property_name: "Block B" }]
      : [{ id: 80, property_name: "Other Block" }] };
  if (p === "/api/tenants/properties") return { properties: [] };
  if (p === "/api/tenants") {
    const archived = u.searchParams.get("includeArchived") === "1";
    return { tenants: Object.values(TENANTS).filter((t) => archived || t.status === "active") };
  }
  if ((m = /^\/api\/tenants\/(\d+)\/leases$/.exec(p))) return { leases: LEASES[m[1]] || [] };
  if ((m = /^\/api\/tenants\/(\d+)$/.exec(p))) return { tenant: TENANTS[m[1]] || null };
  if (p === "/api/reports/tenant-statement") {
    const id = u.searchParams.get("tenantId");
    return { tenant: TENANTS[id], leases: LEASES[id], invoices: [], payments: [], deductions: [], voidedInvoices: [], openingBalance: 0 };
  }
  if (p === "/api/units/vacant") return { units: [] };
  if (p === "/api/leases/flags") return { flags: [] };
  return {};
}

// Small DOM helpers (@testing-library/dom is not installed).
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root;
let container;
function render(ui) {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  act(() => root.render(ui));
}
function cleanup() {
  act(() => root?.unmount());
  container?.remove();
  root = null;
}
const settle = (ms = 50) => act(() => new Promise((r) => setTimeout(r, ms)));
async function waitFor(check, timeout = 1000) {
  const end = Date.now() + timeout;
  for (;;) {
    try {
      return check();
    } catch (e) {
      if (Date.now() > end) throw e;
      await settle(10);
    }
  }
}
const find = (selector, text) =>
  waitFor(() => {
    const el = [...document.querySelectorAll(selector)].find((e) =>
      e.textContent.includes(text),
    );
    if (!el) throw new Error(`No ${selector} with "${text}"`);
    return el;
  });
const click = (el) => act(() => el.click());
const type = (el, value) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
const searchBox = () => document.querySelector('[placeholder="Search tenants..."]');

let router;
function open(url) {
  window.history.pushState({}, "", url);
  return mount();
}
function mount() {
  router = createBrowserRouter([{ path: "/tenants", element: <TenantsPage /> }]);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}
/** Same URL, everything in memory gone. */
function refresh() {
  cleanup();
  router.dispose();
  requests = [];
  return mount();
}

const params = () => Object.fromEntries(new URLSearchParams(window.location.search));
const statements = () =>
  requests
    .filter((r) => r.startsWith("/api/reports/tenant-statement"))
    .map((r) => Object.fromEntries(new URL(r, "http://x").searchParams));
const heading = (name) => find("h1, h2, h3", name);
const row = (name) => find("button", name);

beforeEach(() => {
  requests = [];
  vi.stubGlobal("fetch", vi.fn(async (url) => {
    requests.push(String(url));
    return { ok: true, status: 200, json: async () => api(String(url)) };
  }));
});
afterEach(() => {
  cleanup();
  router?.dispose();
  vi.unstubAllGlobals();
});

describe("/tenants URL state", () => {
  it("opens an Open Balances link and fills in the sidebar", async () => {
    open("/tenants?tenant=425");
    await heading("Active Amos");
    await waitFor(() =>
      expect(params()).toEqual({ tenant: "425", landlord: "7", property: "70" }),
    );
    expect(await row("Block A")).toBeTruthy();
    // Default dates: this Kampala month, and not in the URL.
    expect(statements()[0]).toMatchObject(kampalaMonthRange());
  });

  it("comes back the same after a refresh", async () => {
    open("/tenants?landlord=7&property=70&tenant=425&q=amos&from=2026-03-01&to=2026-04-30");
    await heading("Active Amos");
    const before = window.location.search;
    refresh();
    await heading("Active Amos");
    await settle();
    expect(window.location.search).toBe(before);
    expect(searchBox().value).toBe("amos");
    for (const s of statements())
      expect(s).toMatchObject({ from: "2026-03-01", to: "2026-04-30" });
  });

  it("pushes on tenant change: Back returns to the previous tenant and dates", async () => {
    open("/tenants?landlord=7&property=70&tenant=425&from=2026-03-01");
    await heading("Active Amos");
    click(await row("Second Sarah"));
    await heading("Second Sarah");
    expect(params()).toEqual({ landlord: "7", property: "70", tenant: "426" });
    act(() => window.history.back());
    await heading("Active Amos");
    expect(params()).toEqual({ landlord: "7", property: "70", tenant: "425", from: "2026-03-01" });
  });

  it("changes made after Back start from the restored URL", async () => {
    open("/tenants?landlord=7&property=70&tenant=425&flagged=1");
    await heading("Active Amos");
    click(await row("Second Sarah"));
    await heading("Second Sarah");
    act(() => window.history.back());
    await heading("Active Amos");
    click((await find("label", "Show archived / ended")).querySelector("input"));
    await waitFor(() =>
      expect(params()).toEqual({
        landlord: "7", property: "70", tenant: "425", flagged: "1", archived: "1",
      }),
    );
  });

  it("closes the edit form when Back changes the tenant", async () => {
    open("/tenants?landlord=7&property=70&tenant=425");
    await heading("Active Amos");
    click(await row("Second Sarah"));
    await heading("Second Sarah");
    click(await row("Edit"));
    await heading("Edit tenant");
    act(() => window.history.back());
    await heading("Active Amos");
    expect(document.body.textContent).not.toContain("Edit tenant");
  });

  it("clears tenant, search, archived and dates when the property changes", async () => {
    open("/tenants?landlord=7&property=70&tenant=425&q=a&archived=1&flagged=1&from=2026-03-01");
    await heading("Active Amos");
    click(await row("Block B"));
    await waitFor(() =>
      expect(params()).toEqual({ landlord: "7", property: "71", flagged: "1" }),
    );
  });

  it("clears everything below it when the landlord changes", async () => {
    open("/tenants?landlord=7&property=70&tenant=425&q=a&archived=1&flagged=1&from=2026-03-01");
    await heading("Active Amos");
    const box = document.querySelector('input[aria-label="Landlord"]');
    act(() => box.focus());
    click(box);
    type(box, "Other");
    const option = await find('[role="option"]', "Landlord Other");
    act(() => {
      option.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
      option.click();
    });
    await waitFor(() => expect(params()).toEqual({ landlord: "8" }));
    await settle(400);
    expect(params()).toEqual({ landlord: "8" });
  });

  it("writes the search once typing stops, and drops it if the property changes first", async () => {
    open("/tenants?landlord=7&property=70");
    await row("Active Amos");
    const box = searchBox();
    type(box, "sar");
    expect(params().q).toBeUndefined();
    await waitFor(() => expect(params().q).toBe("sar"));
    type(box, "sarah");
    click(await row("Block B"));
    await settle(400);
    expect(params()).toEqual({ landlord: "7", property: "71" });
  });

  it("shows an archived tenant, and lets the box be unticked", async () => {
    open("/tenants?tenant=500");
    await heading("Archived Alice");
    await waitFor(() =>
      expect(params()).toEqual({ tenant: "500", landlord: "7", property: "71", archived: "1" }),
    );
    // No picked dates: the statement widens to the full lease, URL untouched.
    await waitFor(() =>
      expect(statements().at(-1)).toMatchObject({ from: "2024-03-01", to: kampalaToday() }),
    );
    click((await find("label", "Show archived / ended")).querySelector("input"));
    await settle();
    expect(params().archived).toBeUndefined();
  });

  it("does not widen the dates of an ended lease when they are in the URL", async () => {
    open("/tenants?tenant=500&from=2024-05-01&to=2024-05-31");
    await heading("Archived Alice");
    await settle(100);
    expect(statements().length).toBeGreaterThan(0);
    for (const s of statements())
      expect(s).toMatchObject({ from: "2024-05-01", to: "2024-05-31" });
  });

  it.each(["abc", "0", "999999", "99999999999"])(
    "drops a bad tenant id (%s) and shows the empty state",
    async (id) => {
      open(`/tenants?landlord=7&property=70&tenant=${id}`);
      await waitFor(() => expect(params()).toEqual({ landlord: "7", property: "70" }));
      await find("div", "Select a tenant from the sidebar");
    },
  );

  it("keeps the tenant in the URL when the request merely fails", async () => {
    fetch.mockImplementation(async (url) =>
      /\/api\/tenants\/425$/.test(url)
        ? { ok: false, status: 500, statusText: "x", json: async () => ({}) }
        : { ok: true, status: 200, json: async () => api(String(url)) },
    );
    open("/tenants?tenant=425");
    await settle(150);
    expect(params().tenant).toBe("425");
  });

  it("?new=1 still opens the New Tenant form", async () => {
    open("/tenants?new=1");
    await heading("New Tenant");
  });
});
