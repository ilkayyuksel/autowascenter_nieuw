import { readFileSync } from "node:fs";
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

import { asAccessProbe, isAccessProbe } from "./access-probe";

/**
 * Account popup: the account button in the header opens the customer's own account over the
 * current page. Everything comes from an in-memory stand-in of /api/v1/me; the page behind it is
 * never left. Ownership, sorting, paging and isolation are tested against PostgreSQL in
 * backend/test/customer-appointments.test.ts.
 */

const clerk = vi.hoisted(() => {
  type State = { isLoaded: boolean; isSignedIn: boolean; userId: string | null };
  let state: State = { isLoaded: true, isSignedIn: true, userId: "user_c" };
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
    useAuth: () => ({ ...useState(), sessionId: "sess", getToken: async () => "session-token" }),
    useUser: () => ({ isLoaded: true, user: null }),
    useClerk: () => ({ signOut: clerk.signOut, openSignIn: clerk.openSignIn }),
    ClerkProvider: pass,
    ClerkLoaded: pass,
    ClerkLoading: () => null,
    Show: ({ when, children }: { when: string; children?: ReactNode }) =>
      (when === "signed-in") === clerk.get().isSignedIn ? <>{children}</> : null,
    SignIn: () => null,
    SignUp: () => null,
    // Clerk's generated avatar menu: must no longer appear in the header.
    UserButton: () => <div data-testid="clerk-user-button" />,
    SignOutButton: pass,
  };
});

const { AuthProvider, AccountMenu, MobileAccountMenu } = await import("@/components/autowas/auth");

const API = "http://api.test";
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Call = {
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
};
type Handler = (call: Call) => Response | Promise<Response> | undefined;

let calls: Call[];
let handler: Handler;
let queryClient: QueryClient;

const individual = {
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
  billingAddress: {
    street: "Factuurstraat",
    houseNumber: "1",
    box: null,
    postcode: "9000",
    city: "Gent",
    country: "BE",
  },
  serviceAddress: {
    street: "Dienststraat",
    houseNumber: "2",
    box: null,
    postcode: "9100",
    city: "Sint-Niklaas",
    country: "BE",
  },
  missing: [] as string[],
};
let profile: Record<string, unknown>;

const booking = (overrides: Record<string, unknown> = {}) => ({
  reference: "AW-2027-00001",
  status: "requested",
  location: "detailcenter",
  vehicleCategoryName: "SUV",
  vehicleMakeModel: null,
  postcode: null,
  street: null,
  city: null,
  travelZoneName: null,
  preferredDate: "2099-03-15",
  alternativeDate: null,
  preferredPeriod: "morning",
  priceKind: "exact",
  totalCents: 19_900,
  travelFeeCents: 0,
  servicesSubtotalCents: 19_900,
  finalPriceCents: null,
  customerAgreedAt: null,
  customerAgreedPriceCents: null,
  cancelledAt: null,
  scheduledStartAt: null,
  scheduledEndAt: null,
  totalDurationMinutes: 180,
  version: 1,
  createdAt: "2027-03-01T10:00:00Z",
  services: ["Interieurreiniging"],
  extras: [],
  ...overrides,
});

const detailOf = (b: ReturnType<typeof booking>) => ({
  ...b,
  items: [
    {
      service: "interior",
      name: "Interieurreiniging",
      priceKind: "exact",
      amountCents: 19_900,
      role: "main",
    },
  ],
  history: [
    { fromStatus: null, toStatus: "requested", actor: "customer", createdAt: b.createdAt },
    ...(b.status !== "requested"
      ? [
          {
            fromStatus: "requested",
            toStatus: b.status,
            actor: b.status === "cancelled" ? "customer" : "staff",
            createdAt: "2027-03-02T10:00:00Z",
          },
        ]
      : []),
  ],
});

// In server order: upcoming soonest first, past most recent first.
let upcoming: ReturnType<typeof booking>[];
let past: ReturnType<typeof booking>[];

function defaultData() {
  upcoming = [
    booking({
      reference: "AW-2027-00010",
      status: "accepted",
      scheduledStartAt: "2099-03-10T08:00:00.000Z",
      scheduledEndAt: "2099-03-10T11:00:00.000Z",
    }),
    booking({
      reference: "AW-2027-00011",
      status: "confirmed",
      scheduledStartAt: "2099-03-12T08:00:00.000Z",
      scheduledEndAt: "2099-03-12T11:20:00.000Z",
      totalDurationMinutes: 200,
      finalPriceCents: 22_800,
      customerAgreedAt: "2027-03-05T10:00:00Z",
    }),
    booking({ reference: "AW-2027-00012", status: "requested", preferredDate: "2099-03-20" }),
    booking({ reference: "AW-2027-00013", status: "under_review", preferredDate: "2099-03-25" }),
  ];
  past = [
    booking({
      reference: "AW-2027-00005",
      status: "completed",
      scheduledStartAt: "2027-02-10T08:00:00.000Z",
      scheduledEndAt: "2027-02-10T11:00:00.000Z",
    }),
    booking({
      reference: "AW-2027-00004",
      status: "cancelled",
      cancelledAt: "2027-02-01T10:00:00Z",
      preferredDate: "2027-02-05",
    }),
  ];
}

function appointmentsAnswer(call: Call) {
  const list = call.query["group"] === "past" ? past : upcoming;
  const page = Number(call.query["page"] ?? 1);
  const pageSize = Number(call.query["pageSize"] ?? 10);
  return json(200, {
    data: list.slice((page - 1) * pageSize, page * pageSize),
    page: { page, pageSize, total: list.length },
  });
}

function HomePage() {
  return (
    <div>
      <p>home-page</p>
      <label>
        Notitie op de pagina
        <input data-testid="page-input" />
      </label>
    </div>
  );
}

async function renderSite(path = "/") {
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={queryClient}>
        <AuthProvider publishableKey="pk_test_YXV0b3dhc2NlbnRlci50ZXN0JA==" apiOrigin={API}>
          <header>
            <AccountMenu />
          </header>
          <Outlet />
        </AuthProvider>
      </QueryClientProvider>
    ),
  });
  const home = createRoute({ getParentRoute: () => rootRoute, path: "/", component: HomePage });
  const accountPage = createRoute({
    getParentRoute: () => rootRoute,
    path: "/account",
    component: () => <p>account-page</p>,
  });
  const other = createRoute({
    getParentRoute: () => rootRoute,
    path: "/$",
    component: () => <p>other-page</p>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([home, accountPage, other]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await act(async () => {
    render(<RouterProvider router={router} />);
  });
  return router;
}

const accountButton = () => screen.findByRole("button", { name: "Mijn account openen" });
async function openAccount() {
  fireEvent.click(await accountButton());
  return screen.findByTestId("account-modal");
}
const appointmentCalls = (group?: string) =>
  calls.filter(
    (c) => c.path === "/appointments" && (group === undefined || c.query["group"] === group),
  );
const refsIn = (container: HTMLElement) =>
  within(container)
    .getAllByTestId("account-appointment")
    .map((el) => el.getAttribute("data-reference"));

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => {
  calls = [];
  profile = { ...individual };
  defaultData();
  clerk.set({ isLoaded: true, isSignedIn: true, userId: "user_c" });
  clerk.signOut = vi.fn(async () => {});
  clerk.openSignIn = vi.fn();
  queryClient = new QueryClient();
  handler = (call) => {
    if (call.method === "GET" && call.path === "") return json(200, { data: profile });
    if (call.method === "GET" && call.path === "/appointments") return appointmentsAnswer(call);
    const detail = /^\/booking-requests\/(AW-\d{4}-\d+)$/.exec(call.path);
    if (call.method === "GET" && detail) {
      const found = [...upcoming, ...past].find((b) => b.reference === detail[1]);
      return found
        ? json(200, { data: detailOf(found) })
        : json(404, { error: { code: "NOT_FOUND", message: "Niet gevonden." } });
    }
    return undefined;
  };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (isAccessProbe(input))
      return asAccessProbe(json(403, { error: { code: "FORBIDDEN", message: "Geen toegang." } }));
    if (url.pathname === "/api/v1/admin/session")
      return json(403, { error: { code: "FORBIDDEN", message: "Geen toegang." } });
    const call: Call = {
      method: init?.method ?? "GET",
      path: url.pathname.replace("/api/v1/me", ""),
      query: Object.fromEntries(url.searchParams),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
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

describe("account button", () => {
  it("is a labelled user-round icon button, not Clerk's generated avatar", async () => {
    await renderSite();
    const button = await accountButton();
    expect(button).toHaveTextContent("Account");
    expect(button).toHaveAttribute("aria-haspopup", "dialog");
    expect(button.querySelector("svg.lucide-user-round")).not.toBeNull();
    expect(button.querySelector("img")).toBeNull();
    expect(screen.queryByTestId("clerk-user-button")).toBeNull();
  });

  it("uses the house style tokens: navy, blue and light blue, no purple", () => {
    const css = readFileSync("src/styles.css", "utf8");
    const rules = css.match(/\.aw-account-btn[^{]*\{[^}]*\}/g) ?? [];
    expect(rules.length).toBeGreaterThan(2);
    const all = rules.join("\n");
    expect(all).toMatch(/var\(--aw-blue\)/);
    expect(all).toMatch(/var\(--aw-sky/);
    expect(all).toMatch(/var\(--aw-navy\)/);
    // Purple hues (oklch around 280–330) and named purples never appear in the account styles.
    expect(all).not.toMatch(/oklch\([^)]*\s(2[89]\d|3[0-3]\d)(\.\d+)?\s*\)/);
    expect(all).not.toMatch(/purple|violet|#7c3aed|#6c47ff/i);
  });

  it("is not shown to a guest, who gets the sign-in button instead", async () => {
    clerk.set({ isSignedIn: false, userId: null });
    await renderSite();
    expect(await screen.findByTestId("sign-in-button")).toBeInTheDocument();
    expect(screen.queryByTestId("account-button")).toBeNull();
  });
});

describe("account popup", () => {
  it("opens over the current page without navigating, and Escape closes it", async () => {
    const router = await renderSite();
    fireEvent.change(screen.getByTestId("page-input"), { target: { value: "niet kwijtraken" } });
    const button = await accountButton();
    const modal = await openAccount();
    expect(router.state.location.pathname).toBe("/");
    expect(screen.queryByText("account-page")).toBeNull();
    // The page stays in the document behind the popup, hidden from assistive technology.
    expect(screen.getByText("home-page")).toBeInTheDocument();
    expect(screen.getByTestId("page-input").closest("[aria-hidden='true']")).not.toBeNull();
    // Focus starts on the popup's title (screen readers announce "Mijn account").
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(modal).getByRole("heading", { level: 2, name: "Mijn account" }),
      ),
    );
    expect(modal).toHaveAttribute("role", "dialog");

    fireEvent.keyDown(modal, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("account-modal")).toBeNull());
    expect(router.state.location.pathname).toBe("/");
    expect(screen.getByTestId("page-input")).toHaveValue("niet kwijtraken");
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it("closes with the close button", async () => {
    await renderSite();
    const modal = await openAccount();
    expect(modal).toHaveAttribute("role", "dialog");
    fireEvent.click(within(modal).getByRole("button", { name: "Sluiten" }));
    await waitFor(() => expect(screen.queryByTestId("account-modal")).toBeNull());
  });

  it("shows the overview with the person, account type and the next appointment", async () => {
    await renderSite();
    const modal = await openAccount();
    const overview = await within(modal).findByTestId("account-overview");
    expect(within(overview).getByRole("heading", { name: "Welkom, Anna" })).toBeInTheDocument();
    expect(overview).toHaveTextContent("Anna Janssens");
    expect(overview).toHaveTextContent("anna@example.test");
    expect(overview).toHaveTextContent("+32470000001");
    expect(within(overview).getByTestId("account-type")).toHaveTextContent("Particulier");
    const next = await within(overview).findByText(/AW-2027-00010/);
    expect(next).toBeInTheDocument();
    const nextBlock = within(overview).getByTestId("account-next");
    expect(nextBlock).toHaveTextContent("Aanvaard");
    expect(nextBlock).toHaveTextContent("Tijdstip gereserveerd, nog niet bevestigd");
    expect(
      await within(overview).findByRole("button", { name: /Alle afspraken bekijken \(6\)/ }),
    ).toBeInTheDocument();
    expect(
      within(overview).getByRole("button", { name: /Mijn gegevens bekijken/ }),
    ).toBeInTheDocument();
  });

  it("shows a clean empty state without appointments, with a link to request one", async () => {
    upcoming = [];
    past = [];
    await renderSite();
    const modal = await openAccount();
    const empty = await within(modal).findByTestId("account-no-appointments");
    expect(empty).toHaveTextContent("Je hebt nog geen afspraken.");
    expect(within(empty).getByRole("link", { name: /Afspraak aanvragen/ })).toHaveAttribute(
      "href",
      "/exclusieve-detailing#boeken",
    );
    fireEvent.click(within(modal).getByTestId("account-nav-afspraken"));
    expect(
      await within(modal).findByText("Geen komende afspraken of lopende aanvragen."),
    ).toBeInTheDocument();
    expect(
      within(modal).getByText("Nog geen afgeronde of geannuleerde afspraken."),
    ).toBeInTheDocument();
    expect(within(modal).queryByTestId("account-appointment")).toBeNull();
  });

  it("asks only for the onboarding while the registration is not completed", async () => {
    profile = { ...individual, onboardingCompleted: false, accountType: null, missing: ["phone"] };
    await renderSite();
    const modal = await openAccount();
    expect(await within(modal).findByTestId("account-onboarding")).toBeInTheDocument();
    expect(within(modal).queryByTestId("account-nav-afspraken")).toBeNull();
    // No empty menu column: the form takes the full width of the popup.
    expect(within(modal).getByTestId("account-layout")).toHaveClass("aw-acc__layout--single");
    expect(appointmentCalls()).toHaveLength(0);
  });

  it("shows an error with a retry when the API is unreachable", async () => {
    handler = () => json(503, { error: { code: "SERVICE_UNAVAILABLE", message: "Even niet." } });
    await renderSite();
    const modal = await openAccount();
    expect(await within(modal).findByTestId("account-error")).toBeInTheDocument();
    expect(within(modal).getByRole("button", { name: /Opnieuw/ })).toBeInTheDocument();
  });
});

describe("my appointments", () => {
  async function openAppointments() {
    await renderSite();
    const modal = await openAccount();
    fireEvent.click(await within(modal).findByTestId("account-nav-afspraken"));
    await within(modal).findByTestId("account-appointments");
    await waitFor(() =>
      expect(within(modal).getAllByTestId("account-appointment")).toHaveLength(6),
    );
    return modal;
  }

  it("lists upcoming soonest first and past most recent first, with the real statuses", async () => {
    const modal = await openAppointments();
    const upcomingBox = within(modal).getByTestId("appointments-upcoming");
    const pastBox = within(modal).getByTestId("appointments-past");
    expect(refsIn(upcomingBox)).toEqual([
      "AW-2027-00010",
      "AW-2027-00011",
      "AW-2027-00012",
      "AW-2027-00013",
    ]);
    expect(refsIn(pastBox)).toEqual(["AW-2027-00005", "AW-2027-00004"]);
    const status = (ref: string) =>
      within(modal)
        .getAllByTestId("account-appointment")
        .find((el) => el.getAttribute("data-reference") === ref)!;
    expect(status("AW-2027-00010")).toHaveTextContent("Tijdstip gereserveerd, nog niet bevestigd");
    expect(status("AW-2027-00011")).toHaveTextContent("Bevestigd");
    expect(status("AW-2027-00011")).not.toHaveTextContent("gereserveerd");
    expect(status("AW-2027-00011")).toHaveTextContent("3 u 20 min");
    expect(status("AW-2027-00012")).toHaveTextContent("Aanvraag ontvangen");
    // A request without a chosen time shows the preference, never an invented time.
    expect(status("AW-2027-00012")).toHaveTextContent("nog geen tijdstip");
    expect(status("AW-2027-00013")).toHaveTextContent("In behandeling");
    expect(status("AW-2027-00005")).toHaveTextContent("Afgewerkt");
    expect(status("AW-2027-00004")).toHaveTextContent("Geannuleerd");
    // Times in Europe/Brussels: 08:00 UTC on 12 March 2099 is 09:00 in Brussels.
    expect(status("AW-2027-00011")).toHaveTextContent(/09:00.*12:20/);
  });

  it("loads older appointments page by page", async () => {
    past = Array.from({ length: 13 }, (_, i) =>
      booking({
        reference: `AW-2026-${String(100 - i).padStart(5, "0")}`,
        status: i % 2 ? "cancelled" : "completed",
        preferredDate: `2026-0${1 + (i % 9)}-10`,
      }),
    );
    await renderSite();
    const modal = await openAccount();
    fireEvent.click(await within(modal).findByTestId("account-nav-afspraken"));
    const pastBox = await within(modal).findByTestId("appointments-past");
    await waitFor(() => expect(refsIn(pastBox)).toHaveLength(10));
    const more = within(pastBox).getByTestId("appointments-past-more");
    expect(more).toHaveTextContent("Oudere afspraken laden (10 van 13)");
    fireEvent.click(more);
    await waitFor(() => expect(refsIn(pastBox)).toHaveLength(13));
    expect(refsIn(pastBox)).toEqual(past.map((b) => b.reference));
    expect(appointmentCalls("past").map((c) => c.query["page"])).toEqual(["1", "2"]);
    expect(within(pastBox).queryByTestId("appointments-past-more")).toBeNull();
  });

  it("does not ask again when switching between sections", async () => {
    const modal = await openAppointments();
    const before = appointmentCalls().length;
    fireEvent.click(within(modal).getByTestId("account-nav-overzicht"));
    await within(modal).findByTestId("account-overview");
    fireEvent.click(within(modal).getByTestId("account-nav-afspraken"));
    await within(modal).findByTestId("account-appointments");
    expect(appointmentCalls().length).toBe(before);
    expect(calls.filter((c) => c.path === "").length).toBe(1);
  });

  it("opens the details inside the popup and goes back to the list", async () => {
    const router = await renderSite();
    const modal = await openAccount();
    fireEvent.click(await within(modal).findByTestId("account-nav-afspraken"));
    const row = (await within(modal).findAllByTestId("account-appointment")).find(
      (el) => el.getAttribute("data-reference") === "AW-2027-00011",
    )!;
    fireEvent.click(row);
    const detail = await within(modal).findByTestId("account-detail");
    expect(detail).toHaveTextContent("AW-2027-00011");
    expect(detail).toHaveTextContent("Definitieve afspraak");
    expect(detail).toHaveTextContent("Behandelingsduur");
    expect(detail).toHaveTextContent("3 u 20 min");
    expect(detail).toHaveTextContent("Verloop");
    expect(within(modal).getByTestId("account-confirmed-note")).toBeInTheDocument();
    expect(within(detail).queryByRole("button", { name: "Aanvraag annuleren" })).toBeNull();
    expect(router.state.location.pathname).toBe("/");
    fireEvent.click(within(modal).getByTestId("account-detail-back"));
    expect(await within(modal).findByTestId("account-appointments")).toBeInTheDocument();
  });

  it("shows a completed and a cancelled appointment without a cancel action", async () => {
    await renderSite();
    const modal = await openAccount();
    fireEvent.click(await within(modal).findByTestId("account-nav-afspraken"));
    for (const [ref, label] of [
      ["AW-2027-00005", "Afgewerkt"],
      ["AW-2027-00004", "Geannuleerd"],
    ] as const) {
      const row = (await within(modal).findAllByTestId("account-appointment")).find(
        (el) => el.getAttribute("data-reference") === ref,
      )!;
      fireEvent.click(row);
      const detail = await within(modal).findByTestId("account-detail");
      expect(detail).toHaveTextContent(ref);
      expect(detail).toHaveTextContent(label);
      expect(within(detail).queryByRole("button", { name: "Aanvraag annuleren" })).toBeNull();
      fireEvent.click(within(modal).getByTestId("account-detail-back"));
      await within(modal).findByTestId("account-appointments");
    }
  });
});

describe("cancelling inside the popup", () => {
  async function openDetail(ref: string) {
    await renderSite();
    const modal = await openAccount();
    fireEvent.click(await within(modal).findByTestId("account-nav-afspraken"));
    const row = (await within(modal).findAllByTestId("account-appointment")).find(
      (el) => el.getAttribute("data-reference") === ref,
    )!;
    fireEvent.click(row);
    await within(modal).findByTestId("account-detail");
    return modal;
  }

  it("cancels after confirmation, sends only the version and shows the new status", async () => {
    const base = handler;
    handler = (call) => {
      if (call.method === "POST" && call.path === "/booking-requests/AW-2027-00010/cancel") {
        const [row] = upcoming.splice(0, 1);
        const cancelled = { ...row!, status: "cancelled", version: 2, scheduledStartAt: null };
        past = [cancelled, ...past];
        return json(200, { data: detailOf(cancelled) });
      }
      return base(call);
    };
    const modal = await openDetail("AW-2027-00010");
    const availabilityKey = ["availability", "x"];
    queryClient.setQueryData(availabilityKey, { kind: "ok" });
    fireEvent.click(within(modal).getByRole("button", { name: "Aanvraag annuleren" }));
    const dialog = await screen.findByRole("dialog", { name: "Aanvraag annuleren?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Ja, annuleer mijn aanvraag" }));
    await waitFor(() =>
      expect(within(modal).getByTestId("account-detail")).toHaveTextContent("Geannuleerd"),
    );
    const posted = calls.filter((c) => c.method === "POST");
    expect(posted).toHaveLength(1);
    expect(posted[0]!.body).toEqual({ expectedVersion: 1 });
    expect(
      await within(modal).findByText(/Je aanvraag AW-2027-00010 is geannuleerd/),
    ).toBeInTheDocument();
    // The released start time is asked again by the booking wizard.
    expect(queryClient.getQueryState(availabilityKey)?.isInvalidated).toBe(true);
    fireEvent.click(within(modal).getByTestId("account-detail-back"));
    const pastBox = await within(modal).findByTestId("appointments-past");
    await waitFor(() => expect(refsIn(pastBox)[0]).toBe("AW-2027-00010"));
  });

  it("does nothing when the confirmation is cancelled", async () => {
    const modal = await openDetail("AW-2027-00012");
    fireEvent.click(within(modal).getByRole("button", { name: "Aanvraag annuleren" }));
    const dialog = await screen.findByRole("dialog", { name: "Aanvraag annuleren?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Annuleren" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Aanvraag annuleren?" })).toBeNull(),
    );
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
    // The account popup itself stays open.
    expect(screen.getByTestId("account-modal")).toBeInTheDocument();
  });

  it("shows the server's refusal when the request was confirmed meanwhile", async () => {
    const base = handler;
    handler = (call) => {
      if (call.method === "POST" && call.path.endsWith("/cancel"))
        return json(409, {
          error: { code: "CONFIRMED_NOT_CANCELLABLE", message: "Bevestigde afspraak." },
        });
      return base(call);
    };
    const modal = await openDetail("AW-2027-00012");
    fireEvent.click(within(modal).getByRole("button", { name: "Aanvraag annuleren" }));
    const dialog = await screen.findByRole("dialog", { name: "Aanvraag annuleren?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Ja, annuleer mijn aanvraag" }));
    expect(await within(dialog).findByText(/definitief bevestigd/)).toBeInTheDocument();
  });
});

describe("my details", () => {
  async function openDetails() {
    await renderSite();
    const modal = await openAccount();
    fireEvent.click(await within(modal).findByTestId("account-nav-gegevens"));
    return within(modal).findByTestId("account-details");
  }

  it("shows the individual profile with separate billing and service addresses", async () => {
    const details = await openDetails();
    const facts = within(details).getByTestId("account-facts");
    expect(facts).toHaveTextContent("Particulier");
    expect(facts).toHaveTextContent("Factuurstraat 1, 9000 Gent");
    expect(facts).toHaveTextContent("Dienststraat 2, 9100 Sint-Niklaas");
    expect(facts).not.toHaveTextContent("Bedrijfsnaam");
    expect(facts).not.toHaveTextContent("Btw-nummer");
  });

  it("shows the company fields only for a business account", async () => {
    profile = {
      ...individual,
      accountType: "business",
      companyActive: true,
      company: {
        companyName: "Proef BV",
        vatNumber: "BE0403170701",
        enterpriseNumber: "0403170701",
        billingEmail: "factuur@example.test",
      },
    };
    const details = await openDetails();
    const facts = within(details).getByTestId("account-facts");
    expect(facts).toHaveTextContent("Bedrijf");
    expect(facts).toHaveTextContent("Proef BV");
    expect(facts).toHaveTextContent("BE 0403.170.701");
    expect(facts).toHaveTextContent("0403170701");
    expect(facts).toHaveTextContent("factuur@example.test");
    expect(facts).toHaveTextContent("Achternaam contactpersoon");
  });

  it("edits through PATCH /me, keeps the e-mail read-only and the success message after the refetch", async () => {
    const base = handler;
    handler = (call) => {
      if (call.method === "PATCH" && call.path === "") {
        profile = { ...profile, ...(call.body as object), version: 4 };
        delete (profile as Record<string, unknown>)["expectedVersion"];
        return json(200, { data: profile });
      }
      return base(call);
    };
    const details = await openDetails();
    fireEvent.click(within(details).getByTestId("account-edit"));
    const email = within(details).getByLabelText(/E-mailadres/) as HTMLInputElement;
    expect(email.readOnly).toBe(true);
    const phone = within(details).getByLabelText(/Gsm-nummer/);
    fireEvent.change(phone, { target: { value: "+32470000099" } });
    fireEvent.click(
      within(details).getByRole("button", { name: /Opslaan|Gegevens opslaan|Wijzigingen opslaan/ }),
    );
    await waitFor(() => expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(1));
    const body = calls.find((c) => c.method === "PATCH")!.body as Record<string, unknown>;
    expect(body["expectedVersion"]).toBe(3);
    expect(body["phone"]).toBe("+32470000099");
    for (const forbidden of ["email", "customerId", "role", "staffRole"])
      expect(body[forbidden]).toBeUndefined();
    // The refetch after saving (version 4) must not drop the success message.
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "GET" && c.path === "").length).toBe(2),
    );
    expect(await within(details).findByRole("status")).toHaveTextContent(/opgeslagen|bewaard/i);
    await new Promise((r) => setTimeout(r, 50));
    expect(within(details).getByRole("status")).toHaveTextContent(/opgeslagen|bewaard/i);
  });
});

describe("mobile menu", () => {
  it("opens the account popup from the mobile menu and closes the menu", async () => {
    const closeMenu = vi.fn();
    const rootRoute = createRootRoute({
      component: () => (
        <QueryClientProvider client={queryClient}>
          <AuthProvider publishableKey="pk_test_YXV0b3dhc2NlbnRlci50ZXN0JA==" apiOrigin={API}>
            <MobileAccountMenu onOpenAccount={closeMenu} />
            <Outlet />
          </AuthProvider>
        </QueryClientProvider>
      ),
    });
    const home = createRoute({ getParentRoute: () => rootRoute, path: "/", component: HomePage });
    const router = createRouter({
      routeTree: rootRoute.addChildren([home]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    await act(async () => {
      render(<RouterProvider router={router} />);
    });
    fireEvent.click(await screen.findByTestId("mobile-account-button"));
    expect(closeMenu).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId("account-modal")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/");
  });
});
