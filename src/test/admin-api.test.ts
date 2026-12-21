import { describe, expect, it, vi } from "vitest";
import {
  AdminApiError,
  adminErrorMessage,
  auditSummary,
  bookingActions,
  centsToInput,
  createAdminClient,
  parseEuroInput,
  parseMinutesInput,
  queryString,
  zonedIso,
  zonedParts,
} from "@/lib/admin-api";

/** F4.8: the one admin API client (Clerk token, error handling, time-outs) and its helpers. */

const API = "http://api.test";
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function client(
  fetchImpl: typeof fetch,
  extra: Partial<Parameters<typeof createAdminClient>[0]> = {},
) {
  const getToken = vi.fn(async (fresh: boolean) => (fresh ? "fresh-token" : "cached-token"));
  const onUnauthenticated = vi.fn();
  const api = createAdminClient({
    apiOrigin: API,
    getToken,
    onUnauthenticated,
    fetchImpl,
    ...extra,
  });
  return { api, getToken, onUnauthenticated };
}

describe("admin API client", () => {
  it("sends the Clerk token as Bearer, no cookies, no cache, and returns the bare data", async () => {
    const fetchImpl = vi.fn(async () => json(200, { data: { id: "x" } }));
    const { api } = client(fetchImpl);
    await expect(api.get("/settings")).resolves.toEqual({ id: "x" });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${API}/api/v1/admin/settings`);
    expect(init.headers).toMatchObject({ authorization: "Bearer cached-token" });
    expect(init.credentials).toBe("omit");
    expect(init.cache).toBe("no-store");
  });

  it("returns data with page information for lists and builds the query string", async () => {
    const fetchImpl = vi.fn(async () =>
      json(200, { data: [{ id: 1 }], page: { page: 2, pageSize: 25, total: 26 } }),
    );
    const { api } = client(fetchImpl);
    const result = await api.get("/booking-requests", {
      page: 2,
      q: "AW-1",
      status: undefined,
      from: "",
    });
    expect(result).toEqual({ data: [{ id: 1 }], page: { page: 2, pageSize: 25, total: 26 } });
    expect(String((fetchImpl.mock.calls[0] as unknown as [string])[0])).toBe(
      `${API}/api/v1/admin/booking-requests?page=2&q=AW-1`,
    );
  });

  it("sends JSON bodies and DELETE versions as a query parameter", async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "DELETE"
        ? new Response(null, { status: 204 })
        : json(201, { data: { ok: 1 } }),
    );
    const { api } = client(fetchImpl as unknown as typeof fetch);
    await api.post("/blocked-periods", { reason: "Verlof" });
    expect(fetchImpl.mock.calls[0]![1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ reason: "Verlof" }),
    });
    await expect(
      api.delete("/blocked-periods/b1", { expectedVersion: 3 }),
    ).resolves.toBeUndefined();
    expect(String(fetchImpl.mock.calls[1]![0])).toBe(
      `${API}/api/v1/admin/blocked-periods/b1?expectedVersion=3`,
    );
  });

  it("retries a 401 once with a fresh Clerk token", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(json(401, { error: { code: "UNAUTHENTICATED" } }))
      .mockResolvedValueOnce(json(200, { data: { ok: true } }));
    const { api, getToken, onUnauthenticated } = client(fetchImpl);
    await expect(api.get("/staff")).resolves.toEqual({ ok: true });
    expect(getToken).toHaveBeenLastCalledWith(true);
    expect(fetchImpl.mock.calls[1]![1].headers).toMatchObject({
      authorization: "Bearer fresh-token",
    });
    expect(onUnauthenticated).not.toHaveBeenCalled();
  });

  it("clears the admin session after a persistent 401", async () => {
    const fetchImpl = vi.fn(async () =>
      json(401, { error: { code: "UNAUTHENTICATED", message: "Meld je eerst aan." } }),
    );
    const { api, onUnauthenticated } = client(fetchImpl);
    const error = await api.get("/staff").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AdminApiError);
    expect((error as AdminApiError).kind).toBe("unauthenticated");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(onUnauthenticated).toHaveBeenCalledOnce();
    expect(adminErrorMessage(error)).toMatch(/opnieuw aan/);
  });

  it("reports 403 as missing permission, without clearing the session", async () => {
    const fetchImpl = vi.fn(async () => json(403, { error: { code: "FORBIDDEN", message: "x" } }));
    const { api, onUnauthenticated } = client(fetchImpl);
    const error = (await api.put("/prices", {}).catch((e: unknown) => e)) as AdminApiError;
    expect(error.kind).toBe("forbidden");
    expect(adminErrorMessage(error)).toBe("Je hebt geen toestemming voor deze actie.");
    expect(onUnauthenticated).not.toHaveBeenCalled();
  });

  it("keeps the details of a 409 (version, appointments, usage) and of validation fields", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        json(409, { error: { code: "VERSION_CONFLICT", message: "m", currentVersion: 4 } }),
      )
      .mockResolvedValueOnce(
        json(409, {
          error: {
            code: "WORK_HOURS_CONFLICT",
            message: "Bevestigde afspraken vallen buiten deze werkuren.",
            appointments: [{ reference: "AW-1", scheduledStartAt: "2027-03-01T08:00:00Z" }],
          },
        }),
      )
      .mockResolvedValueOnce(
        json(400, {
          error: {
            code: "VALIDATION_ERROR",
            message: "Controleer",
            fields: { name: "Verplicht." },
          },
        }),
      );
    const { api } = client(fetchImpl);
    const conflict = (await api.patch("/settings", {}).catch((e: unknown) => e)) as AdminApiError;
    expect(conflict).toMatchObject({
      status: 409,
      code: "VERSION_CONFLICT",
      details: { currentVersion: 4 },
    });
    expect(adminErrorMessage(conflict)).toMatch(/intussen/);
    const hours = (await api
      .put("/detailing-work-hours", {})
      .catch((e: unknown) => e)) as AdminApiError;
    expect(hours.details["appointments"]).toEqual([
      { reference: "AW-1", scheduledStartAt: "2027-03-01T08:00:00Z" },
    ]);
    expect(adminErrorMessage(hours)).toBe("Bevestigde afspraken vallen buiten deze werkuren.");
    const invalid = (await api.post("/services", {}).catch((e: unknown) => e)) as AdminApiError;
    expect(invalid.kind).toBe("validation");
    expect(invalid.fields).toEqual({ name: "Verplicht." });
  });

  it("turns a network failure and a time-out into retryable errors", async () => {
    const offline = client(vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    const network = (await offline.api.get("/schedule").catch((e: unknown) => e)) as AdminApiError;
    expect(network.code).toBe("NETWORK");
    expect(adminErrorMessage(network)).toMatch(/invoer blijft bewaard/);

    const hanging = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) =>
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          ),
        ),
    );
    const slow = client(hanging as unknown as typeof fetch, { timeoutMs: 20 });
    const timeout = (await slow.api.get("/schedule").catch((e: unknown) => e)) as AdminApiError;
    expect(timeout.code).toBe("TIMEOUT");
    expect(timeout.kind).toBe("unavailable");
  });

  it("never sends a token it does not have", async () => {
    const fetchImpl = vi.fn(async () => json(401, { error: { code: "UNAUTHENTICATED" } }));
    const api = createAdminClient({ apiOrigin: API, getToken: async () => null, fetchImpl });
    await expect(api.get("/session")).rejects.toBeInstanceOf(AdminApiError);
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(
      (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].headers,
    ).not.toHaveProperty("authorization");
  });
});

describe("money, minutes and times", () => {
  it("reads euro input as whole cents and refuses anything ambiguous", () => {
    expect(parseEuroInput("149")).toBe(14_900);
    expect(parseEuroInput("149,5")).toBe(14_950);
    expect(parseEuroInput("€ 79,99")).toBe(7_999);
    expect(parseEuroInput("79.50")).toBe(7_950);
    expect(parseEuroInput("1.049,00")).toBe(104_900);
    expect(parseEuroInput("0")).toBe(0);
    for (const bad of ["", "abc", "12,345", "-5", "1e3", "12,3,4"])
      expect(parseEuroInput(bad), bad).toBeNull();
    expect(centsToInput(14_950)).toBe("149,50");
    expect(centsToInput(7_900)).toBe("79");
    expect(centsToInput(null)).toBe("");
  });

  it("accepts whole minutes 1..1440 only and never fills in a default", () => {
    expect(parseMinutesInput("90")).toBe(90);
    for (const bad of ["", "0", "1441", "1.5", "90 min", "-1"])
      expect(parseMinutesInput(bad), bad).toBeNull();
  });

  it("writes Brussels wall-clock times with the right offset (winter and summer time)", () => {
    expect(zonedIso("2027-01-15", "09:00", "Europe/Brussels")).toBe("2027-01-15T09:00:00+01:00");
    expect(zonedIso("2027-07-15", "09:00", "Europe/Brussels")).toBe("2027-07-15T09:00:00+02:00");
    expect(zonedParts("2027-07-15T07:30:00Z", "Europe/Brussels")).toEqual({
      date: "2027-07-15",
      time: "09:30",
    });
  });

  it("drops empty query values", () => {
    expect(queryString({ a: 1, b: "", c: null, d: undefined, e: false })).toBe("?a=1&e=false");
    expect(queryString(undefined)).toBe("");
  });
});

describe("booking actions and audit summaries", () => {
  it("offers only the transitions the domain allows", () => {
    expect(bookingActions("requested")).toMatchObject({
      review: true,
      accept: true,
      schedule: false,
      cancel: true,
    });
    expect(bookingActions("accepted")).toMatchObject({
      review: false,
      schedule: true,
      complete: false,
    });
    expect(bookingActions("confirmed")).toMatchObject({
      reschedule: true,
      release: true,
      complete: true,
      finalPrice: false,
    });
    for (const final of ["completed", "cancelled"])
      expect(Object.values(bookingActions(final)).some(Boolean), final).toBe(false);
  });

  it("never shows personal data in an audit summary", () => {
    const summary = auditSummary({
      before: { amountCents: 7_900, email: "klant@example.test", version: 1 },
      after: { amountCents: 8_400, email: "ander@example.test", version: 2 },
    });
    expect(summary).toContain("amountCents: 7900 → 8400");
    expect(summary).not.toContain("example.test");
    expect(summary).not.toContain("version");
  });
});
