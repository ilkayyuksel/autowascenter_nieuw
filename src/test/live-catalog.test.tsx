import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { hydrateRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { initialCatalog, resolveZone } from "../../packages/domain/src/index.ts";
import { Booking } from "@/components/autowas/booking";
import { DetailPriceBoard, ZoneList } from "@/components/autowas/detail-prices";
import { SiteAuthProvider } from "@/components/autowas/admin-access";
import { useFormSubmission } from "@/components/autowas/form-submit";
import { createBookingModel } from "@/lib/booking";
import {
  catalogFromDomain,
  createPublicDataLoader,
  fetchPublicResource,
  PublicApiError,
  toDomainCatalog,
  type PublicCatalog,
} from "@/lib/public-site";
import { submitPublicForm } from "@/lib/public-api";
import { regionDirectory, regionsFor } from "@/lib/regions";
import { RegionPage } from "@/components/autowas/regions";
import { serverApiOrigin } from "@/lib/site-data";
import {
  buildSiteInfo,
  groupOpeningHours,
  localBusinessJsonLd,
  phoneNumber,
  shortHours,
} from "@/lib/site-info";
import { siteData, WithSite } from "./site-fixtures";

/*
 * F4.7: the public website reads catalogue, prices, zones, business details and opening hours
 * from the API. These tests cover the client, its cache, the model built from an API answer, the
 * "no old prices" rule and the Clerk session token on public forms.
 */

const API = "http://api.test";
const plain = (value: string | null | undefined) => (value ?? "").replace(/[\u00a0\u202f]/g, " ");

/** The seeded catalogue as the API returns it, with an optional change "made in the admin". */
function apiCatalog(change?: (c: PublicCatalog) => void, revision = "r1"): PublicCatalog {
  const data = structuredClone(catalogFromDomain(initialCatalog, revision));
  change?.(data);
  return data;
}
const business = {
  phone: "+32484461166",
  whatsapp: "+32470564063",
  email: "info@example.test",
  address: { street: "Teststraat 5", postcode: "9100", city: "Sint-Niklaas" },
  vatNumber: "BE 1012.380.981",
  timezone: "Europe/Brussels",
};
const openingHours = {
  timezone: "Europe/Brussels",
  weekly: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
    weekday,
    closed: false,
    opensAt: "09:00",
    closesAt: weekday === 7 ? "18:00" : "19:00",
  })),
  detailingWorkHours: [],
  closedDays: [],
};
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(status < 400 ? { data } : { error: data }), {
    status,
    headers: { "content-type": "application/json" },
  });
/** A stand-in API answering the three public resources from mutable state. */
function fakeApi(state: { catalog: PublicCatalog; down?: boolean }) {
  return vi.fn(async (url: string | URL | Request) => {
    if (state.down) throw new TypeError("fetch failed");
    const path = new URL(String(url)).pathname;
    if (path === "/api/v1/catalog") return json(state.catalog);
    if (path === "/api/v1/business") return json(business);
    if (path === "/api/v1/opening-hours") return json(openingHours);
    return json({ code: "NOT_FOUND" }, 404);
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

describe("public data client", () => {
  it("loads catalogue, business details and opening hours from the three public endpoints", async () => {
    const fetchImpl = fakeApi({ catalog: apiCatalog() });
    const load = createPublicDataLoader({ origin: API, fetchImpl });
    const site = await load();
    expect(site.catalog.status).toBe("ok");
    expect(site.business).toEqual({ status: "ok", data: business });
    expect(site.openingHours.status).toBe("ok");
    expect(fetchImpl.mock.calls.map(([url]) => String(url)).sort()).toEqual([
      `${API}/api/v1/business`,
      `${API}/api/v1/catalog`,
      `${API}/api/v1/opening-hours`,
    ]);
  });

  it("caches briefly, then shows an admin change without redeploy", async () => {
    let clock = 0;
    const state = { catalog: apiCatalog(undefined, "r1") };
    const fetchImpl = fakeApi(state);
    const load = createPublicDataLoader({ origin: API, fetchImpl, now: () => clock });
    await load();
    state.catalog = apiCatalog((c) => {
      const offer = c.prices.find((p) => p.service === "interior" && p.vehicle === "compact")!;
      offer.amountCents = 15900;
    }, "r2");
    clock = 5_000; // within the 10 s catalogue cache
    let site = await load();
    expect(site.catalog.status === "ok" && site.catalog.data.revision).toBe("r1");
    clock = 10_001;
    site = await load();
    expect(site.catalog.status === "ok" && site.catalog.data.revision).toBe("r2");
    const model = site.catalog.status === "ok" ? createBookingModel(site.catalog.data) : null;
    const interior = model!.services.find((s) => s.id === "interior")!;
    expect(model!.priceFor(interior, "compact", "Detailcenter")).toBe(159);
  });

  it("never caches a failure: the next request tries the API again", async () => {
    const state = { catalog: apiCatalog(), down: true };
    const fetchImpl = fakeApi(state);
    const onError = vi.fn();
    const load = createPublicDataLoader({ origin: API, fetchImpl, onError });
    const failed = await load();
    expect(failed.catalog).toEqual({ status: "unavailable", reason: "network" });
    expect(onError).toHaveBeenCalledWith("catalog", expect.any(PublicApiError));
    state.down = false;
    expect((await load()).catalog.status).toBe("ok");
  });

  it("asks the API once while a request for the same resource is still running", async () => {
    const fetchImpl = fakeApi({ catalog: apiCatalog() });
    const load = createPublicDataLoader({ origin: API, fetchImpl });
    await Promise.all([load(), load(), load()]);
    expect(fetchImpl).toHaveBeenCalledTimes(3); // one per resource, not nine
  });

  it("gives up after the time-out instead of hanging the page", async () => {
    const hanging = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_, reject) =>
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
        ),
    );
    await expect(
      fetchPublicResource(API, "catalog", { fetchImpl: hanging as typeof fetch, timeoutMs: 20 }),
    ).rejects.toMatchObject({ reason: "timeout" });
  });

  it("rejects HTTP errors and answers of an unexpected shape", async () => {
    const error = vi.fn(async () => json({ code: "INTERNAL" }, 500));
    await expect(
      fetchPublicResource(API, "catalog", { fetchImpl: error as typeof fetch }),
    ).rejects.toMatchObject({ reason: "http", status: 500 });
    const wrong = vi.fn(async () => json({ services: "none" }));
    await expect(
      fetchPublicResource(API, "catalog", { fetchImpl: wrong as typeof fetch }),
    ).rejects.toMatchObject({ reason: "invalid" });
    const notJson = vi.fn(async () => new Response("<html>", { status: 200 }));
    await expect(
      fetchPublicResource(API, "business", { fetchImpl: notJson as typeof fetch }),
    ).rejects.toMatchObject({ reason: "invalid" });
  });

  it("is not configured without an API origin, and never invents data", async () => {
    const load = createPublicDataLoader({ origin: null, fetchImpl: vi.fn() });
    const site = await load();
    expect(site.catalog).toEqual({ status: "unavailable", reason: "not_configured" });
  });

  it("uses the internal Compose address on the web server, without hardcoded hosts", () => {
    expect(serverApiOrigin({ API_INTERNAL_ORIGIN: "http://api:3001" })).toBe("http://api:3001");
    expect(serverApiOrigin({ PUBLIC_API_ORIGIN: "http://127.0.0.1:3101" })).toBe(
      "http://127.0.0.1:3101",
    );
    expect(serverApiOrigin({ API_INTERNAL_ORIGIN: "http://user:pw@api:3001" })).toBeNull();
    expect(serverApiOrigin({ API_INTERNAL_ORIGIN: "ftp://api" })).toBeNull();
    // A public plain-http origin is refused for the browser path as well.
    expect(serverApiOrigin({ PUBLIC_API_ORIGIN: "http://example.com" })).toBeNull();
    expect(serverApiOrigin({})).toBeNull();
  });
});

describe("booking model from the API catalogue", () => {
  it("shows exact, from and on-request prices per vehicle and location, VAT included", () => {
    const model = createBookingModel(apiCatalog());
    const s = (id: string) => model.services.find((x) => x.id === id)!;
    expect(plain(model.priceLabel(s("interior"), "suv", "Detailcenter"))).toBe("€ 179");
    expect(plain(model.priceLabel(s("interior"), "suv", "Op locatie"))).toBe("€ 199");
    expect(plain(model.priceLabel(s("polish-1"), "compact", "Detailcenter"))).toBe("vanaf € 299");
    expect(model.priceLabel(s("residue"), "compact", "Detailcenter")).toBe("Op aanvraag");
    expect(model.priceLabel(s("interior"), "camper", "Detailcenter")).toBe("Op aanvraag");
  });

  it("drops a service the owner deactivated and shows a new one", () => {
    const model = createBookingModel(
      apiCatalog((c) => {
        c.services = c.services.filter((s) => s.slug !== "glass");
        c.prices = c.prices.filter((p) => p.service !== "glass");
        c.services.push({
          slug: "headlights",
          name: "Koplampen herstellen",
          description: "Nieuw",
          category: "extra",
          role: "extra",
          exclusiveGroup: null,
          requiresCoveredGarageOnSite: false,
          bookable: true,
        });
        for (const vehicle of ["compact", "suv", "large", "camper"])
          for (const location of ["detailcenter", "on_site"] as const)
            c.prices.push({
              service: "headlights",
              vehicle,
              location,
              available: true,
              priceKind: "exact",
              amountCents: 4900,
            });
      }),
    );
    expect(model.services.some((s) => s.id === "glass")).toBe(false);
    const added = model.services.find((s) => s.id === "headlights")!;
    expect(model.priceFor(added, "compact", "Detailcenter")).toBe(49);
    expect(
      model.bookingQuote(["interior", "headlights"], "compact", "Detailcenter", "").total,
    ).toBe(198);
  });

  it("does not offer a visible service that cannot be requested online", () => {
    const model = createBookingModel(
      apiCatalog((c) => {
        c.services.find((s) => s.slug === "wheels")!.bookable = false;
      }),
    );
    const wheels = model.services.find((s) => s.id === "wheels")!;
    expect(model.bookableServices.some((s) => s.id === "wheels")).toBe(false);
    expect(model.selectionBlock(wheels, [], "Detailcenter", null)).toMatch(/niet online/);
  });

  it("keeps the five zones, the €150 minimum and the postcode rules of the API", () => {
    const model = createBookingModel(apiCatalog());
    expect(model.zones.map((z) => z.fee)).toEqual([0, 15, 30, 45, 60]);
    expect(model.ON_LOCATION_MINIMUM).toBe(150);
    // Same answer as the backend's domain function for every Belgian postcode.
    for (let postcode = 1000; postcode <= 9999; postcode++) {
      const code = String(postcode);
      expect(model.suggestZone(code)).toBe(resolveZone(initialCatalog, code)?.slug ?? "");
    }
  });

  it("uses a new zone and rule from the admin for postcodes and region pages", () => {
    const catalog = apiCatalog((c) => {
      c.travelZones.push({ slug: "limburg", name: "Limburg", feeCents: 7500 });
      c.zoneRules.push({ zone: "limburg", postcodeFrom: 3500, postcodeTo: 3999, priority: 1 });
    });
    const model = createBookingModel(catalog);
    expect(model.suggestZone("3500")).toBe("limburg");
    expect(model.outsideServiceArea("3500")).toBe(false);
    expect(model.bookingQuote(["interior"], "compact", "Op locatie", "limburg").travelFee).toBe(75);
  });

  it("resolves the zone of all 22 regional pages from the live rules", () => {
    const regions = regionsFor(toDomainCatalog(apiCatalog()));
    expect(regions).toHaveLength(22);
    for (const region of regions) {
      expect(region.zone, region.slug).toBe(resolveZone(initialCatalog, region.postcode)?.slug);
      expect(`${region.story} ${region.advice}`).not.toMatch(/\{(minimum|localZone|localFee)\}/);
    }
    // A changed minimum flows into the regional copy; without a catalogue no amount at all.
    const changed = regionsFor(toDomainCatalog(apiCatalog((c) => (c.onSiteMinimumCents = 17500))));
    expect(changed.map((r) => `${r.story} ${r.advice}`).join(" ")).toContain("€175");
    const unknown = regionsFor(null);
    expect(unknown.every((r) => r.zone === undefined && r.fee === undefined)).toBe(true);
    expect(unknown.map((r) => `${r.story} ${r.advice}`).join(" ")).not.toMatch(/€\s?\d/);
    expect(regionDirectory).toHaveLength(22);
  });
});

describe("business details and opening hours from the API", () => {
  it("formats phone numbers and groups opening hours", () => {
    expect(phoneNumber("+32484461166")).toEqual({ display: "0484 46 11 66", e164: "+32484461166" });
    const groups = groupOpeningHours(openingHours.weekly);
    expect(groups.map((g) => [g.label, g.opens, g.closes])).toEqual([
      ["Maandag – zaterdag", "09:00", "19:00"],
      ["Zondag", "09:00", "18:00"],
    ]);
    expect(shortHours(groups)).toBe("Ma – za 09:00 – 19:00 · Zo 09:00 – 18:00");
  });

  it("shows a closed day and leaves it out of structured data", () => {
    const weekly = openingHours.weekly.map((d) =>
      d.weekday === 1 ? { ...d, closed: true, opensAt: null, closesAt: null } : d,
    );
    const info = buildSiteInfo(business, { ...openingHours, weekly });
    expect(info.live).toEqual({ business: true, openingHours: true });
    expect(info.openingHours[0]).toMatchObject({ label: "Maandag", closed: true });
    const data = localBusinessJsonLd(info, "/media/x.jpg");
    expect(data.address.streetAddress).toBe("Teststraat 5");
    expect(data.openingHoursSpecification.flatMap((h) => h.dayOfWeek)).not.toContain("Monday");
    expect(data.telephone).toBe("+32484461166");
  });

  it("falls back to the published contact details only, flagged as not live", () => {
    const info = buildSiteInfo(null, null);
    expect(info.live).toEqual({ business: false, openingHours: false });
    expect(info.business.street).toBe("Raapstraat 34");
  });
});

/** Renders inside a router (the retry button needs one) with the given public data. */
async function renderWithSite(node: ReactNode, site = siteData()) {
  const rootRoute = createRootRoute({ component: () => <WithSite site={site}>{node}</WithSite> });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await act(async () => {
    render(<RouterProvider router={router} />);
  });
  return router;
}

describe("API outage: no old prices", () => {
  it("shows a clear message with retry instead of a price board", async () => {
    const router = await renderWithSite(<DetailPriceBoard />, siteData(null));
    const notice = await screen.findByTestId("catalog-unavailable");
    expect(notice.textContent).toMatch(/niet laden/);
    expect(document.body.textContent).not.toMatch(/€\s?\d/);
    const invalidate = vi.spyOn(router, "invalidate").mockResolvedValue();
    fireEvent.click(screen.getByRole("button", { name: /Opnieuw proberen/ }));
    expect(invalidate).toHaveBeenCalled();
  });

  it("shows no zone fees and no wizard prices, and keeps the draft", async () => {
    sessionStorage.setItem(
      "autowas-booking-request",
      JSON.stringify({ location: "Detailcenter", vehicle: "suv" }),
    );
    await renderWithSite(
      <>
        <ZoneList />
        <Booking />
      </>,
      siteData(null),
    );
    expect(await screen.findAllByTestId("catalog-unavailable")).toHaveLength(2);
    expect(document.body.textContent).not.toMatch(/€\s?\d/);
    expect(screen.queryByRole("button", { name: /Verder/ })).toBeNull();
    expect(sessionStorage.getItem("autowas-booking-request")).toContain("suv");
    sessionStorage.clear();
  });

  it("renders the live board with the API prices", async () => {
    await renderWithSite(
      <DetailPriceBoard />,
      siteData(
        apiCatalog((c) => {
          c.prices.find(
            (p) =>
              p.service === "exterior" && p.vehicle === "compact" && p.location === "detailcenter",
          )!.amountCents = 8400;
        }),
      ),
    );
    expect(plain(document.body.textContent)).toContain("€ 84");
    expect(screen.queryByTestId("catalog-unavailable")).toBeNull();
  });
});

describe("wizard with API data", () => {
  it("prices the request with the current API catalogue", { timeout: 20_000 }, async () => {
    sessionStorage.clear();
    await renderWithSite(
      <Booking />,
      siteData(
        apiCatalog((c) => {
          for (const p of c.prices.filter((x) => x.service === "interior" && x.vehicle === "suv"))
            p.amountCents = p.location === "detailcenter" ? 18900 : 20900;
        }),
      ),
    );
    await screen.findByRole("heading", { name: "Waar mogen we je wagen verzorgen?" });
    fireEvent.click(screen.getByRole("button", { name: /In ons detailcenter/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Verder/ }));
    fireEvent.click(screen.getByRole("button", { name: /SUV \/ crossover/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Verder/ }));
    fireEvent.click(screen.getByRole("button", { name: /Diep clean interieur/ }));
    expect(plain(screen.getByTestId("booking-total").textContent)).toContain("€ 189");
  });
});

describe("service descriptions from the API (F4.14)", () => {
  const edited = "Uit de admin: stoomreiniging van zetels en tapijten.";
  const site = () =>
    siteData(
      apiCatalog((c) => {
        c.services.find((s) => s.slug === "interior")!.description = edited;
        // An empty description renders nothing: no placeholder, no hardcoded replacement.
        for (const s of c.services) if (s.slug !== "interior") s.description = "";
      }),
    );

  it("shows the admin's description on the price board, without hardcoded text", async () => {
    await renderWithSite(<DetailPriceBoard />, site());
    const shown = screen.getAllByTestId("service-description");
    expect(shown.map((n) => n.textContent)).toEqual([edited]);
  });

  it("shows it on the regional pages", async () => {
    await renderWithSite(<RegionPage region={regionsFor(null)[0]!} />, site());
    const shown = screen.getAllByTestId("service-description");
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.every((n) => n.textContent === edited)).toBe(true);
  });

  it("shows it with the treatment choice in the wizard", { timeout: 20_000 }, async () => {
    sessionStorage.clear();
    await renderWithSite(<Booking />, site());
    await screen.findByRole("heading", { name: "Waar mogen we je wagen verzorgen?" });
    fireEvent.click(screen.getByRole("button", { name: /In ons detailcenter/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Verder/ }));
    fireEvent.click(screen.getByRole("button", { name: /SUV \/ crossover/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Verder/ }));
    expect(screen.getByRole("button", { name: /Diep clean interieur/ })).toHaveTextContent(edited);
  });
});

describe("Clerk session on public forms", () => {
  const ok = () => json({ reference: "AW-1", status: "requested" }, 201);

  it("sends the session token when signed in and none for a guest", async () => {
    const fetchImpl = vi.fn(async () => ok());
    await submitPublicForm(
      API,
      "booking-request",
      {},
      {
        idempotencyKey: "k1",
        formToken: "t",
        sessionToken: "session-abc",
        fetchImpl: fetchImpl as typeof fetch,
      },
    );
    await submitPublicForm(
      API,
      "contact",
      {},
      {
        idempotencyKey: "k2",
        formToken: "t",
        fetchImpl: fetchImpl as typeof fetch,
      },
    );
    const headers = fetchImpl.mock.calls.map(
      (call) =>
        ((call as unknown as [string, RequestInit])[1].headers ?? {}) as Record<string, string>,
    );
    expect(headers[0]?.["authorization"]).toBe("Bearer session-abc");
    expect(headers[1]).not.toHaveProperty("authorization");
  });

  it("retries once with a fresh token on 401, with the same Idempotency-Key", async () => {
    const calls: { auth: string | undefined; key: string | undefined }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith("/api/v1/form-tokens")) return json({ formToken: "ft" }, 201);
        const headers = (init?.headers ?? {}) as Record<string, string>;
        calls.push({ auth: headers["authorization"], key: headers["idempotency-key"] });
        return calls.length === 1 ? json({ code: "UNAUTHENTICATED" }, 401) : ok();
      }),
    );
    const sessionToken = vi.fn(async (fresh: boolean) => (fresh ? "fresh" : "stale"));
    const wrapper = ({ children }: { children: ReactNode }) => (
      <SiteAuthProvider value={{ enabled: true, apiOrigin: API, sessionToken }}>
        {children}
      </SiteAuthProvider>
    );
    const { result } = renderHook(() => useFormSubmission("booking-request"), { wrapper });
    let outcome: Awaited<ReturnType<typeof result.current.submit>> = null;
    await act(async () => {
      outcome = await result.current.submit({ a: 1 });
    });
    expect(outcome).toMatchObject({ kind: "stored", reference: "AW-1" });
    expect(calls.map((c) => c.auth)).toEqual(["Bearer stale", "Bearer fresh"]);
    expect(calls[0]?.key).toBe(calls[1]?.key);
    vi.unstubAllGlobals();
  });

  it("reports an expired session instead of a stored request", async () => {
    const fetchImpl = vi.fn(async () => json({ code: "UNAUTHENTICATED" }, 401));
    const result = await submitPublicForm(
      API,
      "booking-request",
      {},
      {
        idempotencyKey: "k",
        formToken: null,
        sessionToken: "old",
        fetchImpl: fetchImpl as typeof fetch,
      },
    );
    expect(result.kind).toBe("session-expired");
  });
});

describe("SSR and hydration", () => {
  it("hydrates the server-rendered price board without a mismatch", async () => {
    const site = siteData(apiCatalog());
    const tree = (
      <WithSite site={site}>
        <DetailPriceBoard />
      </WithSite>
    );
    const html = renderToString(tree);
    expect(plain(html)).toContain("€ 149");
    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.appendChild(container);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const recoverable = vi.fn();
    await act(async () => {
      hydrateRoot(container, tree, { onRecoverableError: recoverable });
    });
    expect(recoverable).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
    container.remove();
  });
});

describe("no static price source in public code", () => {
  it("keeps the seeded catalogue out of every public module", () => {
    const root = resolve(__dirname, "..");
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(ts|tsx)$/.test(name)) files.push(path);
      }
    };
    walk(root);
    // Allowed: tests, and the clearly marked demo model for the admin/portal demo screens.
    const allowed = new Set(["lib/demo-catalog.ts"]);
    const offenders = files
      .map((f) => relative(root, f).replace(/\\/g, "/"))
      .filter((f) => !f.startsWith("test/") && !allowed.has(f))
      .filter((f) => /initialCatalog|initial-catalog/.test(readFileSync(join(root, f), "utf8")));
    expect(offenders).toEqual([]);
    // Public pages never reach the demo model.
    const publicImports = files
      .map((f) => relative(root, f).replace(/\\/g, "/"))
      .filter((f) => /^(routes\/(?!admin|account)|components\/autowas\/(?!admin|portal))/.test(f))
      .filter((f) => readFileSync(join(root, f), "utf8").includes("demo-catalog"));
    expect(publicImports).toEqual([]);
  });
});
