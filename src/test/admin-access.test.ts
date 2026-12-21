import { describe, expect, it, vi } from "vitest";

import {
  ADMIN_SESSION_PATH,
  adminTabPermissions,
  canOpenTab,
  fetchAdminAccess,
  parseAdminSession,
  safeReturnPath,
  signInDestination,
  signInHref,
  type AdminAccess,
} from "@/lib/admin-access";
import { validApiOrigin } from "@/lib/clerk-config";

import { ownerPermissions, staffPermissions } from "./admin-fixtures";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("admin session from the API (F4.1)", () => {
  it("grants access only for a 200 with an owner or staff role", async () => {
    for (const [role, permissions] of [
      ["owner", ownerPermissions],
      ["staff", staffPermissions],
    ] as const) {
      const fetchImpl = vi.fn(async () => json(200, { data: { role, permissions } }));
      const access = await fetchAdminAccess({ apiOrigin: "", token: "tok", fetchImpl });
      expect(access).toEqual({ status: "granted", session: { role, permissions } });
    }
  });

  it("sends the Clerk token as a Bearer header to the session endpoint, without cookies or cache", async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      json(200, { data: { role: "owner", permissions: ownerPermissions } }),
    );
    await fetchAdminAccess({
      apiOrigin: "http://127.0.0.1:3101",
      token: "session-token",
      fetchImpl,
    });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe(`http://127.0.0.1:3101${ADMIN_SESSION_PATH}`);
    expect(init?.method).toBe("GET");
    expect((init?.headers as Record<string, string>)["authorization"]).toBe("Bearer session-token");
    expect(init?.credentials).toBe("omit");
    expect(init?.cache).toBe("no-store");
  });

  it("maps 401 (guest, expired) and 403 (customer, deactivated staff) without granting anything", async () => {
    const as = (status: number) =>
      fetchAdminAccess({
        apiOrigin: "",
        token: "tok",
        fetchImpl: async () => json(status, { error: { code: "X" } }),
      });
    expect(await as(401)).toEqual({ status: "unauthenticated" });
    expect(await as(403)).toEqual({ status: "forbidden" });
  });

  it("never calls the API without a token", async () => {
    const fetchImpl = vi.fn();
    expect(await fetchAdminAccess({ apiOrigin: "", token: null, fetchImpl })).toEqual({
      status: "unauthenticated",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("fails closed on server errors, network errors, timeouts and unexpected bodies", async () => {
    const cases: [string, typeof fetch][] = [
      ["http-500", async () => json(500, {})],
      ["http-502", async () => json(502, {})],
      ["http-302", async () => new Response(null, { status: 302 })],
      ["network", async () => Promise.reject(new TypeError("Failed to fetch"))],
      ["invalid-response", async () => new Response("<html>", { status: 200 })],
      ["invalid-response", async () => json(200, { data: { role: "admin", permissions: [] } })],
      ["invalid-response", async () => json(200, { data: { role: "owner" } })],
      ["invalid-response", async () => json(200, { role: "owner", permissions: [] })],
    ];
    for (const [reason, fetchImpl] of cases) {
      const access = await fetchAdminAccess({ apiOrigin: "", token: "tok", fetchImpl });
      expect(access, reason).toEqual({ status: "unavailable", reason });
    }
    const hanging: typeof fetch = (_url, init) =>
      new Promise((_resolve, reject) =>
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        ),
      );
    expect(
      await fetchAdminAccess({ apiOrigin: "", token: "tok", fetchImpl: hanging, timeoutMs: 5 }),
    ).toEqual({ status: "unavailable", reason: "timeout" });
  });

  it("accepts no role the API does not define (no 'admin' role, no client-chosen role)", () => {
    expect(
      parseAdminSession({ data: { role: "admin", permissions: ownerPermissions } }),
    ).toBeNull();
    expect(parseAdminSession({ data: { role: "customer", permissions: [] } })).toBeNull();
    expect(parseAdminSession({ data: { role: "owner", permissions: [1] } })).toBeNull();
    expect(parseAdminSession(null)).toBeNull();
  });
});

describe("return paths after sign-in: no open redirects, no loops", () => {
  it("keeps allowlisted internal paths with their query", () => {
    expect(safeReturnPath("/admin")).toBe("/admin");
    expect(safeReturnPath("/admin?tab=prijzen")).toBe("/admin?tab=prijzen");
    expect(safeReturnPath("/account?tab=profiel")).toBe("/account?tab=profiel");
    expect(safeReturnPath("/")).toBe("/");
    expect(safeReturnPath("/admin#x")).toBe("/admin");
  });

  it("rejects external, protocol-relative, encoded and non-allowlisted targets", () => {
    for (const value of [
      "https://evil.example/admin",
      "http://localhost:3100/admin",
      "//evil.example/admin",
      "/\\evil.example",
      "\\\\evil.example",
      "/%2F%2Fevil.example",
      "javascript:alert(1)",
      "data:text/html,x",
      "/admin/../sign-in",
      "/sign-in",
      "/sign-in?redirect=/admin",
      "/sign-up",
      "/admin/prices",
      "/admin@evil.example",
      "/\tadmin",
      "/admin\n",
      "admin",
      "",
      "/".padEnd(600, "a"),
      undefined,
      null,
      42,
      ["/admin"],
    ]) {
      expect(safeReturnPath(value), String(value)).toBeNull();
    }
  });

  it("builds the sign-in URL only from a safe return path", () => {
    expect(signInHref("/admin?tab=agenda")).toBe("/sign-in?redirect=%2Fadmin%3Ftab%3Dagenda");
    expect(signInHref("https://evil.example")).toBe("/sign-in");
    expect(signInHref(null)).toBe("/sign-in");
  });

  it("sends owner and staff to /admin, customers to /account, and never redirects on 401/errors", () => {
    const owner: AdminAccess = {
      status: "granted",
      session: { role: "owner", permissions: ownerPermissions },
    };
    const staff: AdminAccess = {
      status: "granted",
      session: { role: "staff", permissions: staffPermissions },
    };
    const customer: AdminAccess = { status: "forbidden" };
    expect(signInDestination(owner, null)).toBe("/admin");
    expect(signInDestination(staff, null)).toBe("/admin");
    expect(signInDestination(owner, "/admin?tab=prijzen")).toBe("/admin?tab=prijzen");
    expect(signInDestination(owner, "/account")).toBe("/account");
    expect(signInDestination(customer, null)).toBe("/account");
    expect(signInDestination(customer, "/admin")).toBe("/account");
    expect(signInDestination(customer, "/admin?tab=prijzen")).toBe("/account");
    expect(signInDestination(customer, "/")).toBe("/");
    expect(signInDestination({ status: "unauthenticated" }, "/admin")).toBeNull();
    expect(signInDestination({ status: "unavailable", reason: "network" }, "/admin")).toBeNull();
  });
});

describe("admin sections per role (UI mirror of the API matrix)", () => {
  const owner = { role: "owner" as const, permissions: ownerPermissions };
  const staff = { role: "staff" as const, permissions: staffPermissions };

  it("opens every section for the owner", () => {
    for (const tab of Object.keys(adminTabPermissions))
      expect(canOpenTab(owner, tab), tab).toBe(true);
  });

  it("limits staff to bookings, agenda, blocks, enquiries and customers", () => {
    const open = Object.keys(adminTabPermissions).filter((tab) => canOpenTab(staff, tab));
    expect(open).toEqual([
      "dashboard",
      "agenda",
      "reservaties",
      "blokkades",
      "aanvragen",
      "klanten",
    ]);
  });

  it("opens nothing unknown", () => {
    expect(canOpenTab(owner, "constructor")).toBe(false);
    expect(canOpenTab(owner, "staff")).toBe(false);
  });
});

describe("public API origin for the browser", () => {
  it("accepts https origins and loopback http only", () => {
    expect(validApiOrigin("https://autowascenter.be")).toBe("https://autowascenter.be");
    expect(validApiOrigin(" http://127.0.0.1:3101 ")).toBe("http://127.0.0.1:3101");
    expect(validApiOrigin("http://localhost:3101/")).toBe("http://localhost:3101");
    for (const value of [
      "",
      undefined,
      null,
      "http://autowascenter.be",
      "https://autowascenter.be/api",
      "https://user:pw@autowascenter.be",
      "https://autowascenter.be?x=1",
      "javascript:alert(1)",
      "not a url",
    ]) {
      expect(validApiOrigin(value), String(value)).toBe("");
    }
  });
});
