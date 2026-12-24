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

import {
  customerCanCancel,
  ownPrice,
  ownStatusLabel,
  ownSummary,
  type OwnBooking,
} from "@/lib/account-api";
import { asAccessProbe, isAccessProbe } from "./access-probe";

/**
 * F4.9: the customer portal against an in-memory stand-in of /api/v1/me. It reads only from the
 * API, sends only what the API expects (never a customer id or e-mail address), and reports
 * success only after the API answered. Ownership and the database rules are tested against
 * PostgreSQL in backend/test/customer-portal.test.ts.
 */

const clerk = vi.hoisted(() => {
  type State = {
    isLoaded: boolean;
    isSignedIn: boolean;
    userId: string | null;
    sessionId: string | null;
  };
  let state: State = { isLoaded: true, isSignedIn: true, userId: "user_c", sessionId: "sess_c" };
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set(next: Partial<State>) {
      state = { ...state, ...next };
      listeners.forEach((l) => l());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    signOut: (() => {}) as unknown as import("vitest").Mock,
    openSignIn: (() => {}) as unknown as import("vitest").Mock,
  };
});

vi.mock("@clerk/tanstack-react-start", async () => {
  const React = await import("react");
  const useState = () => React.useSyncExternalStore(clerk.subscribe, clerk.get, clerk.get);
  const pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    useAuth: () => ({ ...useState(), getToken: async () => "session-token" }),
    useUser: () => ({ isLoaded: true, user: null }),
    useClerk: () => ({ signOut: clerk.signOut, openSignIn: clerk.openSignIn }),
    ClerkProvider: pass,
    ClerkLoaded: pass,
    ClerkLoading: () => null,
    Show: ({ when, children }: { when: string; children?: ReactNode }) =>
      (when === "signed-in") === clerk.get().isSignedIn ? <>{children}</> : null,
    SignIn: () => null,
    SignUp: () => null,
    UserButton: () => null,
    SignOutButton: pass,
  };
});

const { AuthProvider } = await import("@/components/autowas/auth");
const { Account } = await import("@/components/autowas/account");

const API = "http://api.test";
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Call = { method: string; path: string; body: unknown; auth: string | null };
type Handler = (call: Call) => Response | Promise<Response> | undefined;

let calls: Call[];
let handler: Handler;
let queryClient: QueryClient;
/** Answer of /api/v1/admin/session: a customer is not staff (403); an expired session 401. */
let adminSession: () => Response;

const profile = {
  firstName: "Anna",
  lastName: "Janssens",
  email: "anna@example.test",
  emailVerified: true,
  phone: "+32470000001",
  version: 3,
  createdAt: "2027-01-01T10:00:00Z",
  staffRole: null,
  accountType: "individual",
  onboardingCompleted: true,
  company: null,
  companyActive: false,
  billingAddress: null,
  serviceAddress: null,
  missing: [] as string[],
  account: { outcome: "existing", claimedRequests: 0 },
};

const own = (overrides: Record<string, unknown> = {}) => ({
  reference: "AW-2027-00001",
  status: "requested",
  location: "on_site",
  vehicleCategoryName: "SUV",
  vehicleMakeModel: "Volvo XC60",
  postcode: "9100",
  street: "Kerkstraat 1",
  city: "Sint-Niklaas",
  travelZoneName: "Zone 1",
  preferredDate: "2027-03-15",
  alternativeDate: "2027-03-16",
  preferredPeriod: "morning",
  priceKind: "exact",
  totalCents: 19_900,
  travelFeeCents: 1_500,
  servicesSubtotalCents: 18_400,
  finalPriceCents: null,
  customerAgreedAt: null,
  customerAgreedPriceCents: null,
  cancelledAt: null,
  scheduledStartAt: null,
  scheduledEndAt: null,
  version: 1,
  createdAt: "2027-03-01T10:00:00Z",
  services: ["Interieurreiniging"],
  extras: ["Zetels shampooën"],
  ...overrides,
});

const detail = (overrides: Record<string, unknown> = {}) => ({
  ...own(overrides),
  services: undefined,
  extras: undefined,
  items: [
    {
      service: "interior",
      name: "Interieurreiniging",
      priceKind: "exact",
      amountCents: 14_900,
      role: "main",
    },
    {
      service: "seats",
      name: "Zetels shampooën",
      priceKind: "exact",
      amountCents: 3_500,
      role: "extra",
    },
  ],
  history: [
    {
      fromStatus: null,
      toStatus: "requested",
      actor: "customer",
      createdAt: "2027-03-01T10:00:00Z",
    },
  ],
  ...overrides,
});

const future = "2099-05-10T07:00:00.000Z";
const rows = [
  own({
    reference: "AW-2027-00004",
    status: "confirmed",
    scheduledStartAt: future,
    scheduledEndAt: "2099-05-10T09:00:00.000Z",
  }),
  own({ reference: "AW-2027-00003", status: "cancelled", cancelledAt: "2027-03-03T10:00:00Z" }),
  own({ reference: "AW-2027-00002", status: "under_review" }),
  own({ reference: "AW-2027-00001", status: "requested" }),
];

async function renderAccount(path: string) {
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={queryClient}>
        <AuthProvider publishableKey="pk_test_YXV0b3dhc2NlbnRlci50ZXN0JA==" apiOrigin={API}>
          <Outlet />
        </AuthProvider>
      </QueryClientProvider>
    ),
  });
  const param = z.string().max(200).optional().catch(undefined);
  const accountRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/account",
    validateSearch: z.object({
      tab: param,
      status: param,
      ref: param,
      terug: z.enum(["boeken"]).optional().catch(undefined),
    }),
    component: Account,
  });
  const signInRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/sign-in/$",
    validateSearch: z.object({ redirect: z.string().optional() }),
    component: () => <p>sign-in-page</p>,
  });
  const otherRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/$",
    component: () => <p>other-page</p>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([accountRoute, signInRoute, otherRoute]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await act(async () => {
    render(<RouterProvider router={router} />);
  });
  return router;
}

const sent = (method: string, path: string) =>
  calls.filter((c) => c.method === method && c.path === path);

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => {
  calls = [];
  clerk.set({ isLoaded: true, isSignedIn: true, userId: "user_c", sessionId: "sess_c" });
  clerk.signOut = vi.fn(async () => {});
  clerk.openSignIn = vi.fn();
  queryClient = new QueryClient();
  adminSession = () => json(403, { error: { code: "FORBIDDEN", message: "Geen toegang." } });
  handler = ({ method, path }) => {
    if (method === "GET" && path === "") return json(200, { data: profile });
    if (method === "GET" && path === "/booking-requests") return json(200, { data: rows });
    return undefined;
  };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (isAccessProbe(input)) return asAccessProbe(adminSession());
    if (url.pathname === "/api/v1/admin/session") return adminSession();
    const headers = new Headers(init?.headers);
    const call: Call = {
      method: init?.method ?? "GET",
      path: url.pathname.replace("/api/v1/me", ""),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      auth: headers.get("authorization"),
    };
    calls.push(call);
    return (
      (await handler(call)) ??
      json(404, { error: { code: "NOT_FOUND", message: "Niet gevonden." } })
    );
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("account guard", () => {
  it("opens the sign-in modal for a guest, with the account page as return path, without asking the API", async () => {
    clerk.set({ isSignedIn: false, userId: null, sessionId: null });
    const router = await renderAccount("/account?tab=afspraken");
    await waitFor(() =>
      expect(clerk.openSignIn).toHaveBeenCalledWith({
        withSignUp: true,
        forceRedirectUrl: "/account?tab=afspraken",
        signUpForceRedirectUrl: "/account?tab=afspraken",
      }),
    );
    expect(router.state.location.pathname).toBe("/account");
    expect(screen.getByRole("heading", { name: "Aanmelden vereist." })).toBeInTheDocument();
    expect(calls).toEqual([]);
    // Only the gate: none of the portal itself.
    expect(screen.queryByTestId("account-stats")).toBeNull();
    expect(screen.queryByText(/Welkom/)).toBeNull();
  });

  it("asks to sign in again when the session is no longer accepted", async () => {
    // The API refuses the token everywhere (expired or revoked Clerk session).
    adminSession = () => json(401, { error: { code: "UNAUTHENTICATED" } });
    handler = () =>
      json(401, { error: { code: "UNAUTHENTICATED", message: "Meld je eerst aan." } });
    await renderAccount("/account");
    expect(await screen.findByText(/Je sessie is verlopen/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Opnieuw aanmelden" })).toBeInTheDocument();
    // One try with the cached token and one with a fresh token, then it stops: no request loop.
    await new Promise((r) => setTimeout(r, 200));
    expect(sent("GET", "").length).toBeLessThanOrEqual(2);
    expect(screen.queryByTestId("account-stats")).toBeNull();
  });
});

describe("dashboard", () => {
  it("welcomes the customer and counts their own requests from the API", async () => {
    await renderAccount("/account");
    expect(await screen.findByText(/Welkom, Anna\./)).toBeInTheDocument();
    expect(await screen.findByTestId("stat-total")).toHaveTextContent("4");
    expect(screen.getByTestId("stat-open")).toHaveTextContent("2");
    expect(screen.getByTestId("stat-confirmed")).toHaveTextContent("1");
    expect(screen.getByText("EERSTVOLGENDE BEVESTIGDE AFSPRAAK")).toBeInTheDocument();
    // Every request carries the Clerk session token; no demo wording.
    expect(calls.every((c) => c.auth === "Bearer session-token")).toBe(true);
    expect(screen.queryByText(/demo/i)).toBeNull();
    // The account is resolved (GET /me) before the list is read.
    expect(calls[0]?.path).toBe("");
  });

  it("shows an empty state with a link to a new request", async () => {
    handler = ({ path }) => (path === "" ? json(200, { data: profile }) : json(200, { data: [] }));
    await renderAccount("/account");
    expect(await screen.findByText("Nog geen aanvragen.")).toBeInTheDocument();
    expect(screen.getByText("Nog geen bevestigde afspraak.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Nieuwe aanvraag/ })).toHaveAttribute(
      "href",
      "/exclusieve-detailing#boeken",
    );
  });

  it("shows a network error with retry and recovers", async () => {
    let fail = true;
    handler = ({ path }) => {
      if (path === "") return json(200, { data: profile });
      if (fail) throw new TypeError("network down");
      return json(200, { data: rows });
    };
    await renderAccount("/account?tab=afspraken");
    expect(await screen.findByText(/De server is niet bereikbaar/)).toBeInTheDocument();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: /Opnieuw proberen/ }));
    expect(await screen.findAllByTestId("account-booking")).toHaveLength(4);
  });
});

describe("mijn afspraken", () => {
  it("lists every own request and filters by status", async () => {
    const router = await renderAccount("/account?tab=afspraken");
    expect(await screen.findAllByTestId("account-booking")).toHaveLength(4);
    const filters = screen.getByRole("navigation", { name: "Filter op status" });
    for (const label of [
      "Alle",
      "Aanvraag ontvangen",
      "In behandeling",
      "Aanvaard",
      "Bevestigd",
      "Afgewerkt",
      "Geannuleerd",
    ])
      expect(within(filters).getByRole("link", { name: new RegExp(label) })).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(within(filters).getByRole("link", { name: /Geannuleerd/ }));
    });
    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({ status: "cancelled" }),
    );
    expect(screen.getAllByTestId("account-booking")).toHaveLength(1);
    expect(screen.getByText(/AW-2027-00003/)).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(within(filters).getByRole("link", { name: /Afgewerkt/ }));
    });
    expect(await screen.findByText("Geen aanvragen met deze status.")).toBeInTheDocument();
  });

  it("shows a preference as a preference, and a confirmed slot only when the API gives one", async () => {
    await renderAccount("/account?tab=afspraken");
    const cards = await screen.findAllByTestId("account-booking");
    expect(cards[0]).toHaveTextContent(/Afspraak: /);
    expect(cards[0]).toHaveTextContent("Bevestigd");
    expect(cards[3]).toHaveTextContent(/Voorkeur: .*Voormiddag/);
    expect(cards[3]).not.toHaveTextContent(/Afspraak: /);
    expect(cards[3]).toHaveTextContent("Interieurreiniging + Zetels shampooën");
    expect(cards[3]).toHaveTextContent("Volvo XC60");
  });

  it("opens the detail of an own request with all its data", async () => {
    handler = ({ method, path }) => {
      if (path === "") return json(200, { data: profile });
      if (method === "GET" && path === "/booking-requests/AW-2027-00001")
        return json(200, { data: detail() });
      return undefined;
    };
    await renderAccount("/account?tab=afspraken&ref=AW-2027-00001");
    const card = await screen.findByTestId("account-detail");
    expect(card).toHaveTextContent("AW-2027-00001");
    expect(card).toHaveTextContent("Je voorkeur (nog geen afspraak)");
    expect(card).toHaveTextContent("Kerkstraat 1, 9100 Sint-Niklaas");
    expect(card).toHaveTextContent("Zetels shampooën");
    expect(card).toHaveTextContent("Verplaatsingskost");
    expect(card).toHaveTextContent("Prijsindicatie bij aanvraag");
    expect(card).toHaveTextContent("Aanvraag ontvangen door jou");
    expect(screen.queryByTestId("account-slot")).toBeNull();
  });

  it("F4.16: a chosen start time is shown as reserved, never as a confirmed appointment", async () => {
    const reserved = {
      status: "under_review",
      preferredPeriod: "no_preference",
      alternativeDate: null,
      scheduledStartAt: "2099-05-11T07:00:00.000Z",
      scheduledEndAt: "2099-05-11T09:00:00.000Z",
    };
    handler = ({ method, path }) => {
      if (path === "") return json(200, { data: profile });
      if (method === "GET" && path === "/booking-requests/AW-2027-00002")
        return json(200, { data: detail({ reference: "AW-2027-00002", ...reserved }) });
      return undefined;
    };
    await renderAccount("/account?tab=afspraken&ref=AW-2027-00002");
    const card = await screen.findByTestId("account-detail");
    expect(screen.getByTestId("account-reserved-slot")).toHaveTextContent(/09:00/);
    expect(card).toHaveTextContent(/gereserveerd, nog niet bevestigd/);
    expect(card).not.toHaveTextContent("Je voorkeur (nog geen afspraak)");
    expect(screen.queryByTestId("account-slot")).toBeNull();
  });

  it("shows a neutral not-found for a reference that is not the customer's own", async () => {
    await renderAccount("/account?tab=afspraken&ref=AW-2027-99999");
    expect(await screen.findByTestId("account-not-found")).toHaveTextContent(
      "Deze aanvraag werd niet gevonden.",
    );
    expect(screen.queryByTestId("account-detail")).toBeNull();
  });
});

describe("cancellation", () => {
  it("asks for confirmation, sends only the version and reason, and confirms after the API answered", async () => {
    let current = detail();
    handler = ({ method, path, body }) => {
      if (path === "") return json(200, { data: profile });
      if (method === "GET" && path === "/booking-requests/AW-2027-00001")
        return json(200, { data: current });
      if (method === "POST" && path === "/booking-requests/AW-2027-00001/cancel") {
        expect(body).toEqual({ expectedVersion: 1, reason: "Andere planning" });
        current = detail({ status: "cancelled", version: 2, cancelledAt: "2027-03-02T10:00:00Z" });
        return json(200, { data: current });
      }
      return undefined;
    };
    await renderAccount("/account?tab=afspraken&ref=AW-2027-00001");
    fireEvent.click(await screen.findByRole("button", { name: "Aanvraag annuleren" }));
    const dialog = await screen.findByRole("dialog");
    expect(sent("POST", "/booking-requests/AW-2027-00001/cancel")).toHaveLength(0);
    fireEvent.change(within(dialog).getByLabelText(/Reden/), {
      target: { value: "Andere planning" },
    });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Ja, annuleer mijn aanvraag" }));
    });
    expect(
      await screen.findByText("Je aanvraag AW-2027-00001 is geannuleerd."),
    ).toBeInTheDocument();
    expect(sent("POST", "/booking-requests/AW-2027-00001/cancel")).toHaveLength(1);
    await waitFor(() =>
      expect(sent("GET", "/booking-requests/AW-2027-00001").length).toBeGreaterThanOrEqual(2),
    );
    expect(
      await screen.findByText(ownStatusLabel.cancelled, { selector: ".status-badge" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Aanvraag annuleren" })).toBeNull();
  });

  it("closing the dialog cancels nothing", async () => {
    handler = ({ path }) =>
      path === "" ? json(200, { data: profile }) : json(200, { data: detail() });
    await renderAccount("/account?tab=afspraken&ref=AW-2027-00001");
    fireEvent.click(await screen.findByRole("button", { name: "Aanvraag annuleren" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Annuleren" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
  });

  it("offers no online cancellation for a confirmed appointment", async () => {
    handler = ({ path }) =>
      path === ""
        ? json(200, { data: profile })
        : json(200, {
            data: detail({
              status: "confirmed",
              scheduledStartAt: future,
              scheduledEndAt: "2099-05-10T09:00:00.000Z",
            }),
          });
    await renderAccount("/account?tab=afspraken&ref=AW-2027-00001");
    expect(await screen.findByTestId("account-confirmed-note")).toHaveTextContent(
      "Deze afspraak is definitief bevestigd. Neem contact met ons op om een annulering te bespreken.",
    );
    expect(screen.getByTestId("account-slot")).toBeInTheDocument();
    expect(screen.getByText("Definitieve afspraak")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Aanvraag annuleren" })).toBeNull();
  });

  it("shows the server's refusal when the request was confirmed meanwhile, and keeps the dialog open", async () => {
    handler = ({ method, path }) => {
      if (path === "") return json(200, { data: profile });
      if (method === "POST")
        return json(409, {
          error: {
            code: "CONFIRMED_NOT_CANCELLABLE",
            message:
              "Deze afspraak is definitief bevestigd. Neem contact met ons op om een annulering te bespreken.",
          },
        });
      return json(200, { data: detail() });
    };
    await renderAccount("/account?tab=afspraken&ref=AW-2027-00001");
    fireEvent.click(await screen.findByRole("button", { name: "Aanvraag annuleren" }));
    const dialog = await screen.findByRole("dialog");
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Ja, annuleer mijn aanvraag" }));
    });
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Deze afspraak is definitief bevestigd.",
    );
    expect(screen.queryByText(/is geannuleerd\./)).toBeNull();
  });
});

describe("onboarding (F4.10)", () => {
  const fresh = {
    ...profile,
    phone: null,
    accountType: null,
    onboardingCompleted: false,
    missing: ["phone", "accountType"],
    version: 1,
  };

  it("shows only the registration step until it is completed, with company fields for a business", async () => {
    let current: Record<string, unknown> = fresh;
    handler = ({ method, path, body }) => {
      if (method === "GET" && path === "") return json(200, { data: current });
      if (method === "POST" && path === "/onboarding") {
        expect(body).toEqual({
          firstName: "Anna",
          lastName: "Janssens",
          phone: "0470 12 34 56",
          accountType: "business",
          company: {
            companyName: "Glans BV",
            vatNumber: "BE 0403.170.701",
            enterpriseNumber: null,
            billingEmail: null,
          },
        });
        current = {
          ...profile,
          accountType: "business",
          company: {
            companyName: "Glans BV",
            vatNumber: "BE0403170701",
            enterpriseNumber: null,
            billingEmail: null,
          },
          companyActive: true,
          missing: ["billingAddress"],
          version: 2,
        };
        return json(200, { data: current });
      }
      return json(200, { data: [] });
    };
    await renderAccount("/account");
    expect(await screen.findByTestId("account-onboarding")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Mijn account" })).toBeNull();
    expect(screen.getByLabelText(/^E-mailadres/)).toHaveAttribute("readonly");
    // No role choice anywhere in the registration.
    expect(screen.queryByText(/beheerder|eigenaar|medewerker/i)).toBeNull();
    expect(screen.queryByTestId("company-fields")).toBeNull();

    fireEvent.change(screen.getByLabelText(/^Gsm-nummer/), { target: { value: "0470 12 34 56" } });
    fireEvent.click(screen.getByRole("radio", { name: /Bedrijf/ }));
    expect(screen.getByTestId("company-fields")).toBeInTheDocument();
    // Client-side check first: the company name is required, nothing is sent.
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Registratie voltooien" }));
    });
    expect(screen.getByText("Vul de bedrijfsnaam in.")).toBeInTheDocument();
    expect(sent("POST", "/onboarding")).toHaveLength(0);

    fireEvent.change(screen.getByLabelText(/^Bedrijfsnaam/), { target: { value: "Glans BV" } });
    fireEvent.change(screen.getByLabelText(/^Btw-nummer/), {
      target: { value: "BE 0403.170.701" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Registratie voltooien" }));
    });
    expect(sent("POST", "/onboarding")).toHaveLength(1);
    // Completed: the portal opens with the summary and what is still missing.
    expect(await screen.findByTestId("account-summary")).toHaveTextContent("Glans BV");
    expect(screen.getByTestId("account-type")).toHaveTextContent("Bedrijf");
    expect(screen.getByTestId("account-missing")).toHaveTextContent("facturatieadres");
  });

  it("an individual registers without any address", async () => {
    handler = ({ method, path, body }) => {
      if (method === "GET" && path === "") return json(200, { data: fresh });
      if (method === "POST" && path === "/onboarding") {
        expect(body).toEqual({
          firstName: "Anna",
          lastName: "Janssens",
          phone: "0470 12 34 56",
          accountType: "individual",
        });
        return json(200, { data: { ...profile, onboardingCompleted: true } });
      }
      return json(200, { data: [] });
    };
    await renderAccount("/account");
    await screen.findByTestId("account-onboarding");
    fireEvent.change(screen.getByLabelText(/^Gsm-nummer/), { target: { value: "0470 12 34 56" } });
    fireEvent.click(screen.getByRole("radio", { name: /Particulier/ }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Registratie voltooien" }));
    });
    expect(sent("POST", "/onboarding")).toHaveLength(1);
  });

  it("F4.12: from the booking wizard, returns to the request after the registration", async () => {
    handler = ({ method, path }) => {
      if (method === "GET" && path === "") return json(200, { data: fresh });
      if (method === "POST" && path === "/onboarding")
        return json(200, { data: { ...profile, onboardingCompleted: true } });
      return json(200, { data: [] });
    };
    const router = await renderAccount("/account?terug=boeken");
    await screen.findByTestId("account-onboarding");
    const banner = screen.getByTestId("account-return");
    expect(banner).toHaveTextContent("Je aanvraag voor exclusieve detailing staat nog klaar.");
    expect(within(banner).getByRole("link", { name: "Terug naar je aanvraag" })).toHaveAttribute(
      "href",
      "/exclusieve-detailing#boeken",
    );
    fireEvent.change(screen.getByLabelText(/^Gsm-nummer/), { target: { value: "0470 12 34 56" } });
    fireEvent.click(screen.getByRole("radio", { name: /Particulier/ }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Registratie voltooien" }));
    });
    await waitFor(() => expect(router.state.location.pathname).toBe("/exclusieve-detailing"));
    expect(router.state.location.hash).toBe("boeken");
  });

  it("keeps the input and shows the server's field errors", async () => {
    handler = ({ method, path }) => {
      if (method === "GET" && path === "") return json(200, { data: fresh });
      if (method === "POST")
        return json(400, {
          error: {
            code: "VALIDATION_ERROR",
            message: "Controleer de ingevulde gegevens.",
            fields: { phone: "Vul een geldig telefoonnummer in." },
          },
        });
      return json(200, { data: [] });
    };
    await renderAccount("/account");
    await screen.findByTestId("account-onboarding");
    fireEvent.change(screen.getByLabelText(/^Gsm-nummer/), { target: { value: "0470 12 34 56" } });
    fireEvent.click(screen.getByRole("radio", { name: /Particulier/ }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Registratie voltooien" }));
    });
    expect(await screen.findByText("Vul een geldig telefoonnummer in.")).toBeInTheDocument();
    expect(screen.getByLabelText(/^Gsm-nummer/)).toHaveValue("0470 12 34 56");
    expect(screen.queryByText("Je registratie is voltooid.")).toBeNull();
  });
});

describe("profile", () => {
  const business = {
    ...profile,
    accountType: "business",
    company: {
      companyName: "Glans BV",
      vatNumber: "BE0403170701",
      enterpriseNumber: null,
      billingEmail: null,
    },
    companyActive: true,
    billingAddress: {
      street: "Markt",
      houseNumber: "1",
      box: null,
      postcode: "9100",
      city: "Sint-Niklaas",
      country: "BE",
    },
  };

  it("an individual sees no company fields and saves names, gsm and addresses with the version", async () => {
    handler = ({ method, path, body }) => {
      if (method === "GET" && path === "") return json(200, { data: profile });
      if (method === "PATCH" && path === "") {
        expect(body).toEqual({
          firstName: "Anna",
          lastName: "Janssens",
          phone: "+32470000002",
          accountType: "individual",
          billingAddress: null,
          serviceAddress: {
            street: "Kerkstraat",
            houseNumber: "12",
            box: null,
            postcode: "9100",
            city: "Sint-Niklaas",
            country: "BE",
          },
          expectedVersion: 3,
        });
        return json(200, { data: { ...profile, phone: "+32470000002", version: 4 } });
      }
      return json(200, { data: [] });
    };
    await renderAccount("/account?tab=profiel");
    await screen.findByTestId("account-profile");
    expect(screen.queryByTestId("company-fields")).toBeNull();
    expect(screen.getByLabelText(/^E-mailadres/)).toHaveAttribute("readonly");
    fireEvent.change(screen.getByLabelText(/^Gsm-nummer/), { target: { value: "+32470000002" } });
    fireEvent.click(screen.getByLabelText("Een standaard serviceadres gebruiken"));
    const service = screen.getByTestId("address-serviceAddress");
    fireEvent.change(within(service).getByLabelText(/^Straat/), {
      target: { value: "Kerkstraat" },
    });
    fireEvent.change(within(service).getByLabelText(/^Huisnummer/), { target: { value: "12" } });
    fireEvent.change(within(service).getByLabelText(/^Postcode/), { target: { value: "9100" } });
    fireEvent.change(within(service).getByLabelText(/^Gemeente/), {
      target: { value: "Sint-Niklaas" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Gegevens opslaan" }));
    });
    expect(await screen.findByText("Je gegevens zijn opgeslagen.")).toBeInTheDocument();
    expect(sent("PATCH", "")).toHaveLength(1);
  });

  it("a business edits company and billing details; an invalid postcode is caught before sending", async () => {
    handler = ({ method, path }) => {
      if (method === "GET" && path === "") return json(200, { data: business });
      if (method === "PATCH") return json(200, { data: { ...business, version: 4 } });
      return json(200, { data: [] });
    };
    await renderAccount("/account?tab=profiel");
    await screen.findByTestId("company-fields");
    expect(screen.getByText("Contactpersoon")).toBeInTheDocument();
    expect(screen.getByLabelText(/^Btw-nummer/)).toHaveValue("BE 0403.170.701");
    const billing = screen.getByTestId("address-billingAddress");
    fireEvent.change(within(billing).getByLabelText(/^Postcode/), { target: { value: "91" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Gegevens opslaan" }));
    });
    expect(screen.getByText("Vul een Belgische postcode van 4 cijfers in.")).toBeInTheDocument();
    expect(sent("PATCH", "")).toHaveLength(0);
    // Annuleren restores the stored values.
    fireEvent.click(screen.getByRole("button", { name: "Annuleren" }));
    expect(
      within(screen.getByTestId("address-billingAddress")).getByLabelText(/^Postcode/),
    ).toHaveValue("9100");
  });

  it("switching from business to individual asks for confirmation and keeps the company stored", async () => {
    let patches = 0;
    handler = ({ method, path, body }) => {
      if (method === "GET" && path === "") return json(200, { data: business });
      if (method === "PATCH") {
        patches += 1;
        expect((body as Record<string, unknown>)["accountType"]).toBe("individual");
        expect(body).not.toHaveProperty("company");
        return json(200, {
          data: { ...business, accountType: "individual", companyActive: false, version: 4 },
        });
      }
      return json(200, { data: [] });
    };
    await renderAccount("/account?tab=profiel");
    await screen.findByTestId("company-fields");
    fireEvent.click(screen.getByRole("radio", { name: /Particulier/ }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("niet verwijderd");
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Ja, particulier" }));
    });
    // Confirming only changes the form; it must not submit the surrounding profile form.
    expect(patches).toBe(0);
    expect(screen.queryByTestId("company-fields")).toBeNull();
    expect(screen.getByTestId("inactive-company")).toHaveTextContent("Glans BV");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Gegevens opslaan" }));
    });
    expect(await screen.findByText("Je gegevens zijn opgeslagen.")).toBeInTheDocument();
    expect(patches).toBe(1);
  });

  it("asks to verify the e-mail address when the API refuses an unverified account", async () => {
    handler = () =>
      json(403, {
        error: { code: "EMAIL_NOT_VERIFIED", message: "Bevestig eerst je e-mailadres." },
      });
    await renderAccount("/account");
    expect(await screen.findByText("Bevestig eerst je e-mailadres.")).toBeInTheDocument();
    expect(screen.queryByTestId("account-stats")).toBeNull();
  });
});

describe("sign-out", () => {
  it("signs out of Clerk", async () => {
    await renderAccount("/account");
    await screen.findByTestId("account-stats");
    fireEvent.click(screen.getByRole("button", { name: /Afmelden/ }));
    expect(clerk.signOut).toHaveBeenCalledWith({ redirectUrl: "/" });
  });
});

describe("account rules", () => {
  it("mirrors the domain rule for online cancellation", () => {
    expect(["requested", "under_review", "accepted"].every(customerCanCancel)).toBe(true);
    expect(["confirmed", "completed", "cancelled"].some(customerCanCancel)).toBe(false);
  });
  it("prefers the agreed final price over the indication", () => {
    expect(
      ownPrice({
        finalPriceCents: 25_000,
        totalCents: 19_900,
        priceKind: "exact",
        customerAgreedAt: "x",
      }),
    ).toEqual({
      cents: 25_000,
      label: "Overeengekomen eindprijs",
      from: false,
    });
    expect(
      ownPrice({
        finalPriceCents: null,
        totalCents: null,
        priceKind: "on_request",
        customerAgreedAt: null,
      }).cents,
    ).toBeNull();
    expect(ownSummary(rows as unknown as OwnBooking[])).toEqual({
      open: 2,
      confirmed: 1,
      total: 4,
    });
  });
});
