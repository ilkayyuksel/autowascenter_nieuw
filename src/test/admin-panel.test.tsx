import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { ownerPermissions, staffPermissions } from "./admin-fixtures";
import { isAccessProbe } from "./access-probe";

/**
 * F4.8: the admin screens against a small in-memory stand-in of the admin API. Every screen reads
 * only from the API, sends only what the API expects, and reports success only after the API
 * answered. (Database behaviour itself is tested in backend/test against PostgreSQL.)
 */

vi.mock("@clerk/tanstack-react-start", async () => {
  const pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  const state = { isLoaded: true, isSignedIn: true, userId: "user_x", sessionId: "sess_x" };
  return {
    useAuth: () => ({ ...state, getToken: async () => "session-token" }),
    useUser: () => ({
      isLoaded: true,
      user: { fullName: "Test Eigenaar", primaryEmailAddress: null },
    }),
    useClerk: () => ({ signOut: vi.fn() }),
    ClerkProvider: pass,
    ClerkLoaded: pass,
    ClerkLoading: () => null,
    Show: ({ when, children }: { when: string; children?: ReactNode }) =>
      when === "signed-in" ? <>{children}</> : null,
    SignIn: () => null,
    SignUp: () => null,
    UserButton: () => null,
    SignOutButton: pass,
  };
});

const { AuthProvider } = await import("@/components/autowas/auth");
const { AdminGuard } = await import("@/components/autowas/admin-access");
const { Admin } = await import("@/components/autowas/admin");

const API = "http://api.test";
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Call = { method: string; path: string; query: URLSearchParams; body: unknown };
type Handler = (call: Call) => Response | Promise<Response> | undefined;

let calls: Call[];
let handler: Handler;
let role: "owner" | "staff";
let queryClient: QueryClient;

const booking = (overrides: Record<string, unknown> = {}) => ({
  id: "b1",
  reference: "AW-2027-0001",
  status: "requested",
  location: "detailcenter",
  contactFirstName: "Sam",
  contactLastName: "Peeters",
  contactEmail: "sam@example.test",
  contactPhone: "+32470000000",
  vehicleCategoryName: "Personenwagen",
  vehicleMakeModel: null,
  travelZoneName: null,
  customerId: null,
  postcode: null,
  street: null,
  city: null,
  coveredGarage: null,
  notes: null,
  preferredDate: "2027-03-15",
  alternativeDate: null,
  preferredPeriod: "morning",
  priceKind: "exact",
  servicesSubtotalCents: 14_900,
  travelFeeCents: 0,
  onSiteMinimumCents: null,
  totalCents: 14_900,
  finalPriceCents: null,
  finalPriceSetAt: null,
  customerAgreedAt: null,
  customerAgreedPriceCents: null,
  totalDurationMinutes: null,
  scheduledStartAt: null,
  scheduledEndAt: null,
  adminNotes: null,
  cancelledAt: null,
  cancellationReason: null,
  source: "website",
  createdAt: "2027-03-01T10:00:00Z",
  updatedAt: "2027-03-01T10:00:00Z",
  version: 1,
  items: [
    {
      serviceSlug: "interieur",
      serviceName: "Interieurreiniging",
      role: "main",
      priceKind: "exact",
      amountCents: 14_900,
      snapshotDurationMinutes: null,
      currentDuration: { status: "configured", minutes: 120, source: "service_default" },
    },
  ],
  currentTotalDurationMinutes: 120,
  durationsMissing: [],
  history: [
    {
      fromStatus: null,
      toStatus: "requested",
      actor: "customer",
      staffMember: null,
      note: null,
      createdAt: "2027-03-01T10:00:00Z",
    },
  ],
  ...overrides,
});

async function renderAdmin(path: string) {
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={queryClient}>
        <AuthProvider publishableKey="pk_test_YXV0b3dhc2NlbnRlci50ZXN0JA==" apiOrigin={API}>
          <Outlet />
        </AuthProvider>
      </QueryClientProvider>
    ),
  });
  const adminRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/admin",
    validateSearch: z.object({ tab: z.string().optional() }).passthrough(),
    component: () => (
      <AdminGuard>
        <Admin />
      </AdminGuard>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([adminRoute]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await act(async () => {
    render(<RouterProvider router={router} />);
  });
  await screen.findByRole("navigation", { name: "Beheernavigatie" });
  return router;
}

const sent = (method: string, path: string) =>
  calls.filter((c) => c.method === method && c.path === path);

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => {
  calls = [];
  role = "owner";
  handler = () => undefined;
  queryClient = new QueryClient();
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (isAccessProbe(input)) return json(200, { data: { staffRole: role } });
    const call: Call = {
      method: init?.method ?? "GET",
      path: url.pathname.replace("/api/v1/admin", ""),
      query: url.searchParams,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    if (url.pathname === "/api/v1/admin/session") {
      return json(200, {
        data: {
          role,
          permissions: role === "owner" ? ownerPermissions : staffPermissions,
          staffMemberId: "s-me",
          displayName: "Test Eigenaar",
        },
      });
    }
    calls.push(call);
    return (
      (await handler(call)) ?? json(200, { data: [], page: { page: 1, pageSize: 25, total: 0 } })
    );
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("bookings", () => {
  it("accepts a request with the current version and shows success only after the API answered", async () => {
    let current = booking();
    handler = ({ method, path, body }) => {
      if (method === "GET" && path === "/booking-requests/b1") return json(200, { data: current });
      if (method === "POST" && path === "/booking-requests/b1/accept") {
        expect(body).toEqual({ expectedVersion: 1 });
        current = booking({
          status: "accepted",
          version: 2,
          history: [
            ...current.history,
            {
              fromStatus: "requested",
              toStatus: "accepted",
              actor: "staff",
              staffMember: { id: "s-me", displayName: "Test Eigenaar" },
              note: null,
              createdAt: "2027-03-02T09:00:00Z",
            },
          ],
        });
        return json(200, { data: current });
      }
      return undefined;
    };
    await renderAdmin("/admin?tab=reservaties&id=b1");
    expect(await screen.findByText(/Aanvraag AW-2027-0001/)).toBeInTheDocument();
    expect(screen.getByText(/geen bevestigde afspraak/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Aanvaarden" }));
    const dialog = await screen.findByRole("dialog");
    expect(screen.queryByText("De aanvraag is aanvaard.")).toBeNull();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Aanvaarden" }));
    });
    expect(await screen.findByText("De aanvraag is aanvaard.")).toBeInTheDocument();
    expect(sent("POST", "/booking-requests/b1/accept")).toHaveLength(1);
    // Refetched from the API after saving: the new status and history come from the server.
    await waitFor(() =>
      expect(sent("GET", "/booking-requests/b1").length).toBeGreaterThanOrEqual(2),
    );
    expect(screen.getAllByText("Aanvaard").length).toBeGreaterThan(0);
    // Accepted is not confirmed: no "Ingepland (bevestigd)" status anywhere.
    expect(screen.queryByText("Ingepland (bevestigd)")).toBeNull();
  });

  it("does not cancel without a reason, and sends the reason when given", async () => {
    handler = ({ method, path }) => {
      if (method === "GET" && path === "/booking-requests/b1")
        return json(200, { data: booking() });
      if (method === "POST" && path === "/booking-requests/b1/cancel")
        return json(200, { data: booking({ status: "cancelled", version: 2 }) });
      return undefined;
    };
    await renderAdmin("/admin?tab=reservaties&id=b1");
    fireEvent.click(await screen.findByRole("button", { name: "Annuleren" }));
    const dialog = await screen.findByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: "Annuleren bevestigen" });
    await act(async () => {
      fireEvent.submit(confirm.closest("form")!);
    });
    expect(sent("POST", "/booking-requests/b1/cancel")).toHaveLength(0);
    fireEvent.change(within(dialog).getByLabelText("Reden (verplicht)"), {
      target: { value: "Klant belde af" },
    });
    await act(async () => {
      fireEvent.click(confirm);
    });
    await waitFor(() => expect(sent("POST", "/booking-requests/b1/cancel")).toHaveLength(1));
    expect(sent("POST", "/booking-requests/b1/cancel")[0]!.body).toEqual({
      expectedVersion: 1,
      reason: "Klant belde af",
    });
  });

  it("explains a version conflict, reloads, and keeps the dialog open", async () => {
    handler = ({ method, path }) => {
      if (method === "GET" && path === "/booking-requests/b1")
        return json(200, { data: booking() });
      if (method === "POST" && path === "/booking-requests/b1/review")
        return json(409, { error: { code: "VERSION_CONFLICT", message: "x", currentVersion: 2 } });
      return undefined;
    };
    await renderAdmin("/admin?tab=reservaties&id=b1");
    fireEvent.click(await screen.findByRole("button", { name: "In behandeling nemen" }));
    const dialog = await screen.findByRole("dialog");
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "In behandeling nemen" }));
    });
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      /intussen door iemand anders gewijzigd/,
    );
    await waitFor(() =>
      expect(sent("GET", "/booking-requests/b1").length).toBeGreaterThanOrEqual(2),
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("shows a schedule conflict and sends the start time with the Brussels offset", async () => {
    handler = ({ method, path }) => {
      if (method === "GET" && path === "/booking-requests/b1")
        return json(200, { data: booking({ status: "accepted", version: 3 }) });
      if (method === "POST" && path === "/booking-requests/b1/schedule")
        return json(409, {
          error: {
            code: "SCHEDULE_CONFLICT",
            message: "Dit tijdvak overlapt met een andere afspraak.",
            reference: "AW-2027-0009",
          },
        });
      return undefined;
    };
    await renderAdmin("/admin?tab=reservaties&id=b1");
    fireEvent.click(await screen.findByRole("button", { name: "Definitief inplannen" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Startuur"), { target: { value: "10:30" } });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Inplannen" }));
    });
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "overlapt met een andere afspraak",
    );
    expect(sent("POST", "/booking-requests/b1/schedule")[0]!.body).toEqual({
      expectedVersion: 3,
      startAt: "2027-03-15T10:30:00+01:00",
    });
    expect(screen.queryByText(/ingepland en bevestigd/)).toBeNull();
  });

  it("lists bookings with search, status filter and paging taken from the URL", async () => {
    handler = ({ method, path }) =>
      method === "GET" && path === "/booking-requests"
        ? json(200, { data: [booking()], page: { page: 2, pageSize: 25, total: 30 } })
        : undefined;
    await renderAdmin("/admin?tab=reservaties&q=Peeters&status=requested&page=2");
    expect(await screen.findByRole("button", { name: "AW-2027-0001" })).toBeInTheDocument();
    const query = sent("GET", "/booking-requests")[0]!.query;
    expect(query.get("q")).toBe("Peeters");
    expect(query.get("status")).toBe("requested");
    expect(query.get("page")).toBe("2");
    expect(screen.getByText(/Pagina 2 van 2 · 30 resultaten/)).toBeInTheDocument();
  });
});

describe("network failure", () => {
  it("keeps what was typed and offers to try again", async () => {
    handler = ({ method, path }) => {
      if (method === "POST" && path === "/blocked-periods")
        return Promise.reject(new TypeError("Failed to fetch"));
      return undefined;
    };
    await renderAdmin("/admin?tab=blokkades");
    fireEvent.click(await screen.findByRole("button", { name: /Blokkade toevoegen/ }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Reden (intern)"), {
      target: { value: "Jaarlijks verlof" },
    });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Opslaan" }));
    });
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      /niet bereikbaar.*invoer blijft bewaard/,
    );
    expect(within(dialog).getByLabelText("Reden (intern)")).toHaveValue("Jaarlijks verlof");
    expect(screen.queryByText("De blokkade is toegevoegd.")).toBeNull();
  });

  it("shows a retry when a screen cannot load", async () => {
    let fail = true;
    handler = ({ path }) =>
      path === "/settings"
        ? fail
          ? json(503, {
              error: { code: "SERVICE_UNAVAILABLE", message: "Tijdelijk niet beschikbaar." },
            })
          : json(200, {
              data: {
                onSiteMinimumCents: 15_000,
                maxPreferenceDaysAhead: 180,
                phone: "+32 9 000 00 00",
                whatsapp: "+32 470 00 00 00",
                email: "info@example.test",
                street: "Straat 1",
                postcode: "9000",
                city: "Gent",
                vatNumber: "",
                timezone: "Europe/Brussels",
                version: 1,
              },
            })
        : undefined;
    await renderAdmin("/admin?tab=instellingen");
    const error = await screen.findByTestId("admin-error");
    fail = false;
    await act(async () => {
      fireEvent.click(within(error).getByRole("button", { name: /Opnieuw proberen/ }));
    });
    expect(await screen.findByDisplayValue("info@example.test")).toBeInTheDocument();
    expect(screen.queryByText(/SMTP/i)).toBeNull();
  });
});

describe("prices", () => {
  it("sends euro input as whole cents with the row version, then checks the public catalogue", async () => {
    let amount = 7_900;
    const publicFetch = vi.fn();
    handler = ({ method, path, body }) => {
      if (path === "/services")
        return json(200, {
          data: [
            {
              id: "sv1",
              slug: "interieur",
              categoryId: "c1",
              category: "detailing",
              name: "Interieurreiniging",
              description: "",
              role: "main",
              exclusiveGroup: null,
              requiresCoveredGarageOnSite: false,
              bookable: true,
              visible: true,
              active: true,
              sortOrder: 0,
              imagePath: null,
              usedInBookingRequests: false,
              version: 1,
            },
          ],
        });
      if (path === "/vehicle-categories")
        return json(200, {
          data: [
            {
              id: "v1",
              slug: "personenwagen",
              name: "Personenwagen",
              description: "",
              examples: "",
              sortOrder: 0,
              active: true,
              offerCount: 2,
              version: 1,
            },
          ],
        });
      if (method === "GET" && path === "/prices")
        return json(200, {
          data: {
            vatIncluded: true,
            currency: "EUR",
            unit: "cents",
            prices: [
              {
                id: "p1",
                service: "interieur",
                serviceName: "Interieurreiniging",
                serviceActive: true,
                vehicle: "personenwagen",
                vehicleName: "Personenwagen",
                vehicleActive: true,
                location: "detailcenter",
                available: true,
                priceKind: "exact",
                amountCents: amount,
                updatedAt: "2027-01-01T00:00:00Z",
                version: 5,
              },
            ],
          },
        });
      if (method === "PUT" && path === "/prices") {
        amount = 8_450;
        expect(body).toEqual({
          changes: [
            {
              service: "interieur",
              vehicle: "personenwagen",
              location: "detailcenter",
              available: true,
              priceKind: "exact",
              amountCents: 8_450,
              expectedVersion: 5,
            },
          ],
        });
        return json(200, { data: { prices: [] } });
      }
      if (path === "/api/v1/catalog") {
        publicFetch();
        return json(200, {
          data: {
            catalogVersion: "1",
            revision: "r2",
            vatIncluded: true,
            vehicleCategories: [],
            serviceCategories: [],
            services: [],
            prices: [
              {
                service: "interieur",
                vehicle: "personenwagen",
                location: "detailcenter",
                available: true,
                priceKind: "exact",
                amountCents: 8_450,
              },
            ],
            travelZones: [],
            zoneRules: [],
            onSiteMinimumCents: 15_000,
            maxPreferenceDaysAhead: 180,
            timezone: "Europe/Brussels",
          },
        });
      }
      return undefined;
    };
    await renderAdmin("/admin?tab=prijzen");
    expect(screen.getByText("Prijsmatrix · inclusief btw")).toBeInTheDocument();
    const input = await screen.findByLabelText("Bedrag Personenwagen Detailcenter");
    expect(input).toHaveValue("79");
    fireEvent.change(input, { target: { value: "84,50" } });
    fireEvent.click(screen.getByRole("button", { name: "Prijzen opslaan" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("note")).toHaveTextContent(/meteen op de website/);
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Opslaan" }));
    });
    expect(await screen.findByText("1 prijs opgeslagen.")).toBeInTheDocument();
    expect(
      await screen.findByText(/publieke catalogus toont de nieuwe prijzen/),
    ).toBeInTheDocument();
    expect(publicFetch).toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByLabelText("Bedrag Personenwagen Detailcenter")).toHaveValue("84,50"),
    );
    expect(sent("GET", "/prices").length).toBeGreaterThanOrEqual(2);
  });

  it("refuses an amount that is not a euro value before anything is sent", async () => {
    handler = ({ path }) => {
      if (path === "/services")
        return json(200, {
          data: [
            {
              id: "sv1",
              slug: "interieur",
              categoryId: "c1",
              category: "detailing",
              name: "Interieurreiniging",
              description: "",
              role: "main",
              exclusiveGroup: null,
              requiresCoveredGarageOnSite: false,
              bookable: true,
              visible: true,
              active: true,
              sortOrder: 0,
              imagePath: null,
              usedInBookingRequests: false,
              version: 1,
            },
          ],
        });
      if (path === "/vehicle-categories")
        return json(200, {
          data: [
            {
              id: "v1",
              slug: "personenwagen",
              name: "Personenwagen",
              description: "",
              examples: "",
              sortOrder: 0,
              active: true,
              offerCount: 0,
              version: 1,
            },
          ],
        });
      if (path === "/prices") return json(200, { data: { vatIncluded: true, prices: [] } });
      return undefined;
    };
    await renderAdmin("/admin?tab=prijzen");
    fireEvent.click(await screen.findByLabelText("Personenwagen Detailcenter aangeboden"));
    fireEvent.change(screen.getByLabelText("Bedrag Personenwagen Detailcenter"), {
      target: { value: "veel" },
    });
    expect(screen.getByText(/Geef een bedrag in euro/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Prijzen opslaan" })).toBeDisabled();
    expect(sent("PUT", "/prices")).toHaveLength(0);
  });
});

describe("agenda (F4.16)", () => {
  it("shows a reservation with start, end, duration, location, treatments and that it is not confirmed", async () => {
    handler = ({ method, path, query }) => {
      if (method === "GET" && path === "/schedule") {
        expect(query.get("from")).toBe("2027-03-15");
        return json(200, {
          data: {
            detailingWorkHours: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
              weekday,
              status: "open",
              opensAt: "09:00",
              closesAt: "17:00",
            })),
            appointments: [
              {
                id: "b9",
                reference: "AW-2027-0009",
                status: "requested",
                location: "on_site",
                contactFirstName: "Sam",
                contactLastName: "Peeters",
                vehicleCategoryName: "SUV",
                travelZoneName: "Zone 1",
                scheduledStartAt: "2027-03-15T09:00:00.000Z",
                scheduledEndAt: "2027-03-15T11:00:00.000Z",
                totalDurationMinutes: 120,
                services: ["Interieurreiniging", "Exterieur"],
                version: 1,
                kind: "reservation",
                blocksCapacity: true,
              },
            ],
            requests: [],
            blockedPeriods: [],
          },
        });
      }
      return undefined;
    };
    await renderAdmin("/admin?tab=agenda&view=day&date=2027-03-15");
    const day = await screen.findByRole("region", { name: /15/ });
    expect(day).toHaveTextContent("10:00–12:00");
    expect(day).toHaveTextContent("Gereserveerd · nog niet bevestigd");
    expect(day).toHaveTextContent("Interieurreiniging, Exterieur");
    expect(day).toHaveTextContent("AW-2027-0009");
    expect(day).toHaveTextContent(/2 u|120/);
    expect(day).not.toHaveTextContent("Ingepland (bevestigd)");
  });
});

describe("travel buffer (F4.17)", () => {
  const settingsRow = (version: number, travelBufferMinutes: number | null) => ({
    onSiteMinimumCents: 15_000,
    maxPreferenceDaysAhead: 180,
    slotIntervalMinutes: 30,
    travelBufferMinutes,
    phone: "+32 9 000 00 00",
    whatsapp: "+32 470 00 00 00",
    email: "info@example.test",
    street: "Straat 1",
    postcode: "9000",
    city: "Gent",
    vatNumber: "",
    timezone: "Europe/Brussels",
    version,
  });

  /** A fake PATCH /settings that stores the value, so a reload shows what was saved. */
  function settingsServer(initial: number | null, refuse?: (value: unknown) => Response | null) {
    let state = settingsRow(1, initial);
    const patches: Record<string, unknown>[] = [];
    handler = ({ method, path, body }) => {
      if (path !== "/settings") return undefined;
      if (method === "GET") return json(200, { data: state });
      if (method === "PATCH") {
        const patch = body as Record<string, unknown>;
        patches.push(patch);
        const refusal = refuse?.(patch["travelBufferMinutes"]);
        if (refusal) return refusal;
        state = { ...state, ...patch, version: state.version + 1 } as typeof state;
        return json(200, { data: state });
      }
      return undefined;
    };
    return { patches, current: () => state };
  }

  async function save() {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Opslaan" }));
    });
    const dialog = await screen.findByRole("dialog");
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Opslaan" }));
    });
    return dialog;
  }
  const input = () => screen.getByLabelText(/Reistijdbuffer tussen verschillende locaties/);

  it("empty means not configured, with the help text; the field takes 0–240 in steps of 5", async () => {
    settingsServer(null);
    await renderAdmin("/admin?tab=instellingen");
    const field = await screen.findByTestId("travel-buffer-input");
    expect(field).toHaveValue(null);
    expect(field).toHaveAttribute("min", "0");
    expect(field).toHaveAttribute("max", "240");
    expect(field).toHaveAttribute("step", "5");
    expect(screen.getByText(/geldt niet tussen afspraken op dezelfde locatie/)).toBeInTheDocument();
    expect(screen.getByText(/Momenteel: nog niet ingesteld/)).toBeInTheDocument();
  });

  it("refuses an invalid value before sending anything", async () => {
    const server = settingsServer(null);
    await renderAdmin("/admin?tab=instellingen");
    await screen.findByTestId("travel-buffer-input");
    for (const bad of ["7", "245", "-5"]) {
      fireEvent.change(input(), { target: { value: bad } });
      expect(
        screen.getByText("Een veelvoud van 5, van 0 tot 240 minuten, of leeg."),
      ).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Opslaan" })).toBeDisabled();
    }
    expect(server.patches).toEqual([]);
  });

  it("saves 30, keeps the success message after the form reloads, and shows the saved value", async () => {
    const server = settingsServer(null);
    await renderAdmin("/admin?tab=instellingen");
    await screen.findByTestId("travel-buffer-input");
    fireEvent.change(input(), { target: { value: "30" } });
    await save();
    expect(server.patches).toEqual([{ expectedVersion: 1, travelBufferMinutes: 30 }]);
    expect(await screen.findByText("De bedrijfsgegevens zijn opgeslagen.")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("travel-buffer-input")).toHaveValue(30));
    expect(screen.queryByText(/Momenteel: nog niet ingesteld/)).toBeNull();
    // Still visible after the refetch remounted the form; exactly one request was sent.
    expect(screen.getByText("De bedrijfsgegevens zijn opgeslagen.")).toBeInTheDocument();
    expect(server.patches).toHaveLength(1);
    expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(1);
  });

  it("0 is an explicit choice, sent as 0 and never as empty", async () => {
    const server = settingsServer(null);
    await renderAdmin("/admin?tab=instellingen");
    await screen.findByTestId("travel-buffer-input");
    fireEvent.change(input(), { target: { value: "0" } });
    await save();
    expect(server.patches[0]).toEqual({ expectedVersion: 1, travelBufferMinutes: 0 });
    await waitFor(() => expect(screen.getByTestId("travel-buffer-input")).toHaveValue(0));
    expect(screen.queryByText(/Momenteel: nog niet ingesteld/)).toBeNull();
  });

  it("emptying the field sends null (not configured)", async () => {
    const server = settingsServer(30);
    await renderAdmin("/admin?tab=instellingen");
    await waitFor(() => expect(screen.getByTestId("travel-buffer-input")).toHaveValue(30));
    fireEvent.change(input(), { target: { value: "" } });
    const dialog = await save();
    expect(server.patches[0]).toEqual({ expectedVersion: 1, travelBufferMinutes: null });
    expect(dialog).toBeTruthy();
  });

  it("a buffer that conflicts with the planning is refused: the pairs and missing minutes stay visible", async () => {
    const server = settingsServer(0, (value) =>
      value === 60
        ? json(409, {
            error: {
              code: "TRAVEL_BUFFER_SETTING_CONFLICT",
              message:
                "Deze reistijdbuffer past niet bij de bestaande planning: sommige opeenvolgende afspraken op verschillende locaties liggen te dicht bij elkaar. Er werd niets gewijzigd.",
              conflicts: [
                {
                  earlier: {
                    reference: "AW-2027-0011",
                    endAt: "2027-03-15T09:30:00.000Z",
                    location: "detailcenter",
                  },
                  later: {
                    reference: "AW-2027-0012",
                    startAt: "2027-03-15T10:00:00.000Z",
                    location: "on_site",
                  },
                  date: "2027-03-15",
                  gapMinutes: 30,
                  requiredMinutes: 60,
                  missingMinutes: 30,
                },
              ],
            },
          })
        : null,
    );
    await renderAdmin("/admin?tab=instellingen");
    await waitFor(() => expect(screen.getByTestId("travel-buffer-input")).toHaveValue(0));
    fireEvent.change(input(), { target: { value: "60" } });
    const dialog = await save();
    expect(
      await within(dialog).findByText(/past niet bij de bestaande planning/),
    ).toBeInTheDocument();
    const list = within(dialog).getByTestId("travel-buffer-conflicts");
    expect(list).toHaveTextContent("AW-2027-0011 eindigt om 10:30");
    expect(list).toHaveTextContent("AW-2027-0012 begint om 11:00");
    expect(list).toHaveTextContent("30 min ertussen, 30 min tekort");
    expect(server.current().travelBufferMinutes).toBe(0);
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Annuleren" }));
    });
    // The error stays on the panel with the typed value, so the owner can correct the planning.
    expect(screen.getByTestId("travel-buffer-conflicts")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/past niet bij de bestaande planning/);
    expect(screen.getByTestId("travel-buffer-input")).toHaveValue(60);
    expect(server.patches).toHaveLength(1);
  });

  it("the agenda shows the buffer and pairs that lie too close, never as treatment time", async () => {
    handler = ({ method, path }) => {
      if (method === "GET" && path === "/schedule")
        return json(200, {
          data: {
            detailingWorkHours: [],
            travelBufferMinutes: 30,
            travelConflicts: [
              {
                earlierReference: "AW-2027-0011",
                laterReference: "AW-2027-0012",
                gapMinutes: 0,
                missingMinutes: 30,
              },
            ],
            appointments: [],
            requests: [],
            blockedPeriods: [],
          },
        });
      return undefined;
    };
    await renderAdmin("/admin?tab=agenda&view=day&date=2027-03-15");
    expect(await screen.findByTestId("agenda-travel-buffer")).toHaveTextContent(
      "Reistijdbuffer tussen verschillende locaties: 30 minuten. Die tijd zit tussen de afspraken, niet in de duur ervan.",
    );
    expect(screen.getByTestId("agenda-travel-conflicts")).toHaveTextContent(
      "AW-2027-0011 → AW-2027-0012: 0 min ertussen, 30 min tekort",
    );
  });

  it("the agenda says when the buffer is not configured", async () => {
    handler = ({ method, path }) =>
      method === "GET" && path === "/schedule"
        ? json(200, {
            data: {
              detailingWorkHours: [],
              travelBufferMinutes: null,
              travelConflicts: [],
              appointments: [],
              requests: [],
              blockedPeriods: [],
            },
          })
        : undefined;
    await renderAdmin("/admin?tab=agenda&view=day&date=2027-03-15");
    expect(await screen.findByTestId("agenda-travel-buffer")).toHaveTextContent(
      /nog niet ingesteld/,
    );
    expect(screen.queryByTestId("agenda-travel-conflicts")).toBeNull();
  });
});

describe("hours, promotions and staff", () => {
  it("lists the appointments a work-hours change would break and changes nothing", async () => {
    const week = {
      days: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
        weekday,
        status: weekday < 6 ? "open" : "closed",
        opensAt: weekday < 6 ? "08:00" : null,
        closesAt: weekday < 6 ? "17:00" : null,
      })),
      revision: "rev-1",
    };
    handler = ({ method, path, body }) => {
      if (method === "GET" && (path === "/opening-hours" || path === "/detailing-work-hours"))
        return json(200, { data: week });
      if (method === "PUT" && path === "/detailing-work-hours") {
        expect(body).toEqual({ revision: "rev-1", days: [{ weekday: 1, status: "closed" }] });
        return json(409, {
          error: {
            code: "WORK_HOURS_CONFLICT",
            message: "Bevestigde afspraken vallen buiten deze werkuren. Herplan die eerst.",
            appointments: [{ reference: "AW-2027-0042", scheduledStartAt: "2027-03-15T08:00:00Z" }],
          },
        });
      }
      return undefined;
    };
    await renderAdmin("/admin?tab=uren");
    await waitFor(() => expect(screen.getAllByLabelText("Status Maandag")).toHaveLength(2));
    const statuses = screen.getAllByLabelText("Status Maandag");
    fireEvent.change(statuses[1]!, { target: { value: "closed" } });
    fireEvent.click(screen.getByRole("button", { name: "Werkuren opslaan" }));
    const dialog = await screen.findByRole("dialog");
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Opslaan" }));
    });
    expect(await within(dialog).findByText(/AW-2027-0042/)).toBeInTheDocument();
    expect(within(dialog).getByText(/nooit automatisch verplaatst/)).toBeInTheDocument();
    expect(screen.queryByText("De werkuren zijn opgeslagen.")).toBeNull();
  });

  it("says plainly that promotions are not applied to prices", async () => {
    handler = ({ path }) =>
      path === "/promotions"
        ? json(200, {
            data: [
              {
                id: "pr1",
                name: "Lente",
                discountPercent: 10,
                startsOn: "2027-04-01",
                endsOn: "2027-04-30",
                active: true,
                referencePriceCents: 14_900,
                services: ["interieur"],
                appliedToPrices: false,
                version: 1,
              },
            ],
          })
        : path === "/services"
          ? json(200, { data: [] })
          : undefined;
    await renderAdmin("/admin?tab=promoties");
    expect(await screen.findByText("Lente")).toBeInTheDocument();
    expect(screen.getAllByText(/Niet toegepast op prijzen/).length).toBeGreaterThanOrEqual(2);
  });

  it("offers no role or access change for one's own staff record", async () => {
    handler = ({ path }) =>
      path === "/staff"
        ? json(200, {
            data: [
              {
                id: "s-me",
                clerkUserId: "user_abcdefghij",
                displayName: "Test Eigenaar",
                role: "owner",
                active: true,
                createdAt: "2027-01-01T00:00:00Z",
                version: 1,
              },
              {
                id: "s-2",
                clerkUserId: "user_klmnopqrst",
                displayName: "Medewerker Twee",
                role: "staff",
                active: true,
                createdAt: "2027-01-02T00:00:00Z",
                version: 1,
              },
            ],
          })
        : undefined;
    await renderAdmin("/admin?tab=medewerkers");
    const mine = (await screen.findByText("Jij")).closest("tr")!;
    expect(within(mine).queryByRole("button")).toBeNull();
    const other = screen.getByText("Medewerker Twee").closest("tr")!;
    expect(within(other).getByRole("button", { name: "Eigenaar maken" })).toBeInTheDocument();
  });

  it("shows an API refusal (403) as missing permission, without data", async () => {
    handler = ({ path }) =>
      path === "/gallery"
        ? json(403, {
            error: { code: "FORBIDDEN", message: "Je hebt geen toegang tot deze actie." },
          })
        : undefined;
    await renderAdmin("/admin?tab=galerij");
    expect(await screen.findByTestId("admin-error")).toHaveTextContent("Geen toestemming.");
    expect(screen.queryByRole("button", { name: /Opnieuw proberen/ })).toBeNull();
  });
});

describe("staff member", () => {
  it("can assign an enquiry to themselves", async () => {
    role = "staff";
    handler = ({ method, path, body }) => {
      if (method === "GET" && path === "/enquiries/e1")
        return json(200, {
          data: {
            id: "e1",
            reference: "AV-2027-00001",
            type: "contact",
            status: "new",
            name: "An",
            email: "an@example.test",
            phone: null,
            subject: "Vraag",
            message: "Hallo",
            details: null,
            handledBy: null,
            answeredAt: null,
            createdAt: "2027-03-01T10:00:00Z",
            version: 4,
          },
        });
      if (method === "PATCH" && path === "/enquiries/e1") {
        expect(body).toEqual({ expectedVersion: 4, handledBy: "s-me" });
        return json(200, { data: {} });
      }
      return undefined;
    };
    await renderAdmin("/admin?tab=aanvragen&id=e1");
    fireEvent.click(await screen.findByRole("button", { name: "Aan mij toewijzen" }));
    const dialog = await screen.findByRole("dialog");
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Bevestigen" }));
    });
    expect(await screen.findByText("Het bericht is bijgewerkt.")).toBeInTheDocument();
    // The owner-only staff list is never requested by a staff member.
    expect(sent("GET", "/staff")).toHaveLength(0);
  });
});
