import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
import { asAccessProbe, isAccessProbe } from "./access-probe";

/**
 * A Clerk stand-in: the tests set who is signed in; useAuth/useUser follow it like Clerk's hooks.
 * Everything the guard decides still comes from the (mocked) API response, as in production.
 */
const clerk = vi.hoisted(() => {
  type State = {
    isLoaded: boolean;
    isSignedIn: boolean;
    userId: string | null;
    sessionId: string | null;
  };
  let state: State = { isLoaded: true, isSignedIn: false, userId: null, sessionId: null };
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
    getToken: (() => {}) as unknown as import("vitest").Mock,
    signOut: (() => {}) as unknown as import("vitest").Mock,
  };
});

vi.mock("@clerk/tanstack-react-start", async () => {
  const React = await import("react");
  const useState = () => React.useSyncExternalStore(clerk.subscribe, clerk.get, clerk.get);
  const pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    useAuth: () => ({ ...useState(), getToken: clerk.getToken }),
    useUser: () => {
      const s = useState();
      return {
        isLoaded: s.isLoaded,
        user: s.isSignedIn
          ? {
              fullName: "Test Medewerker",
              primaryEmailAddress: { emailAddress: "medewerker@example.test" },
            }
          : null,
      };
    },
    useClerk: () => ({ signOut: clerk.signOut }),
    ClerkProvider: pass,
    ClerkLoaded: pass,
    ClerkLoading: () => null,
    Show: ({ when, children }: { when: string; children?: ReactNode }) => {
      const s = useState();
      return (when === "signed-in") === s.isSignedIn ? <>{children}</> : null;
    },
    SignIn: (props: { forceRedirectUrl?: string }) => (
      <div data-testid="clerk-sign-in" data-force-redirect={props.forceRedirectUrl} />
    ),
    SignUp: () => <div data-testid="clerk-sign-up" />,
    UserButton: () => <div data-testid="user-button" />,
    SignOutButton: pass,
  };
});

const { AuthPage, AccountMenu, AuthProvider, MobileAccountMenu } =
  await import("@/components/autowas/auth");
const { AdminGuard, ADMIN_ACCESS_KEY } = await import("@/components/autowas/admin-access");
const { Admin } = await import("@/components/autowas/admin");
const { safeReturnPath } = await import("@/lib/admin-access");

const API = "http://api.test";
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const owner = () => json(200, { data: { role: "owner", permissions: ownerPermissions } });
const staff = () => json(200, { data: { role: "staff", permissions: staffPermissions } });
const forbidden = () => json(403, { error: { code: "FORBIDDEN" } });
const unauthenticated = () => json(401, { error: { code: "UNAUTHENTICATED" } });

let fetchMock: import("vitest").Mock;
/** The panel's data requests (F4.8); the API is "unavailable" for them unless a test says otherwise. */
let dataFetchMock: import("vitest").Mock;
let queryClient: QueryClient;

function signIn(userId = "user_1") {
  clerk.set({ isLoaded: true, isSignedIn: true, userId, sessionId: `sess_${userId}` });
}

async function renderAt(path: string, { header = false }: { header?: boolean } = {}) {
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={queryClient}>
        <AuthProvider publishableKey="pk_test_YXV0b3dhc2NlbnRlci50ZXN0JA==" apiOrigin={API}>
          {header && (
            <header data-testid="site-header">
              <AccountMenu />
              <MobileAccountMenu />
            </header>
          )}
          <Outlet />
        </AuthProvider>
      </QueryClientProvider>
    ),
  });
  const signInRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/sign-in/$",
    validateSearch: z.object({ redirect: z.string().optional().catch(undefined) }),
    component: () => {
      const { redirect } = signInRoute.useSearch();
      return <AuthPage mode="sign-in" returnPath={safeReturnPath(redirect)} />;
    },
  });
  const routes = [
    createRoute({ getParentRoute: () => rootRoute, path: "/", component: () => <p>home-page</p> }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/account",
      component: () => <p>account-page</p>,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/admin",
      validateSearch: z.object({ tab: z.string().optional() }).passthrough(),
      component: () => (
        <AdminGuard>
          <Admin />
        </AdminGuard>
      ),
    }),
    signInRoute,
  ];
  const router = createRouter({
    routeTree: rootRoute.addChildren(routes),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await act(async () => {
    render(<RouterProvider router={router} />);
  });
  return router;
}

const adminNav = () => screen.queryByRole("navigation", { name: "Beheernavigatie" });
const location = (router: { state: { location: { pathname: string; searchStr: string } } }) =>
  `${router.state.location.pathname}${router.state.location.searchStr}`;
const adminCalls = () =>
  fetchMock.mock.calls.filter(([url]) => String(url) === `${API}/api/v1/admin/session`);
/** F4.14: GET /me/access, asked before the admin session. */
const probeCalls = () =>
  fetchMock.mock.calls.filter(([url]) => String(url) === `${API}/api/v1/me/access`);

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => {
  clerk.set({ isLoaded: true, isSignedIn: false, userId: null, sessionId: null });
  clerk.getToken = vi.fn(async () => "session-token");
  clerk.signOut = vi.fn(async () => {
    clerk.set({ isSignedIn: false, userId: null, sessionId: null });
  });
  fetchMock = vi.fn(async () => forbidden());
  dataFetchMock = vi.fn(async () => json(503, { error: { code: "SERVICE_UNAVAILABLE" } }));
  // The access check (GET /admin/session) and the panel's data calls are answered separately, so
  // the guard tests keep exact counts of access checks.
  vi.stubGlobal("fetch", async (url: RequestInfo | URL, init?: RequestInit) =>
    isAccessProbe(url)
      ? asAccessProbe(await fetchMock(url, init))
      : String(url).startsWith(`${API}/api/v1/admin/`) &&
          String(url) !== `${API}/api/v1/admin/session`
        ? dataFetchMock(url, init)
        : fetchMock(url, init),
  );
  queryClient = new QueryClient();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("guest", () => {
  it("is sent from /admin to the sign-in page with a safe return path, and sees no admin content", async () => {
    const router = await renderAt("/admin");
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/sign-in\/?$/));
    expect(router.state.location.search).toEqual({ redirect: "/admin" });
    expect(adminNav()).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByTestId("clerk-sign-in")).toHaveAttribute(
      "data-force-redirect",
      "/sign-in?redirect=%2Fadmin",
    );
  });

  it("is blocked on a deep link to an admin section and comes back to it after sign-in", async () => {
    const router = await renderAt("/admin?tab=prijzen");
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/sign-in\/?$/));
    expect(router.state.location.search).toEqual({ redirect: "/admin?tab=prijzen" });
    expect(adminNav()).toBeNull();
    expect(screen.queryByText(/Prijsmatrix/)).toBeNull();
  });

  it("sees only the loading gate while Clerk is still loading (also what the server renders)", async () => {
    clerk.set({ isLoaded: false });
    const router = await renderAt("/admin");
    expect(screen.getByRole("heading", { name: "Toegang controleren…" })).toBeInTheDocument();
    expect(adminNav()).toBeNull();
    expect(router.state.location.pathname).toBe("/admin");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not see the admin link in the header", async () => {
    await renderAt("/", { header: true });
    expect(screen.queryByTestId("admin-link")).toBeNull();
    expect(screen.getAllByRole("link", { name: /Inloggen/ }).length).toBeGreaterThan(0);
  });
});

describe("signed-in customer", () => {
  beforeEach(() => {
    signIn("user_customer");
    fetchMock.mockImplementation(async () => forbidden());
  });

  it("gets the refusal page on /admin (API 403), stays there and sees no admin data", async () => {
    const router = await renderAt("/admin");
    expect(
      await screen.findByRole("heading", { name: "Je hebt geen toegang tot deze pagina." }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Naar de homepagina" })).toHaveAttribute("href", "/");
    expect(screen.getByRole("link", { name: "Naar mijn account" })).toHaveAttribute(
      "href",
      "/account",
    );
    expect(adminNav()).toBeNull();
    expect(screen.queryByText(/Alles onder controle/)).toBeNull();
    expect(router.state.location.pathname).toBe("/admin");
    const [, init] = probeCalls()[0]!;
    expect((init as RequestInit).headers).toMatchObject({ authorization: "Bearer session-token" });
    // F4.14: a customer is recognised from the access probe; no expected 403 from /admin/session.
    expect(adminCalls()).toHaveLength(0);
  });

  it("is blocked on /admin?tab=prijzen as well", async () => {
    await renderAt("/admin?tab=prijzen");
    expect(
      await screen.findByRole("heading", { name: "Je hebt geen toegang tot deze pagina." }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Prijsmatrix/)).toBeNull();
    expect(adminNav()).toBeNull();
  });

  it("gets not-found on a made-up admin sub-route, never the panel", async () => {
    await renderAt("/admin/prices");
    expect(await screen.findByText("Not Found")).toBeInTheDocument();
    expect(adminNav()).toBeNull();
  });

  it("goes to /account after sign-in, also when the sign-in started from /admin", async () => {
    const router = await renderAt("/sign-in?redirect=%2Fadmin");
    await waitFor(() => expect(location(router)).toBe("/account"));
    expect(screen.getByText("account-page")).toBeInTheDocument();
  });

  it("goes to a safe non-admin return path after sign-in", async () => {
    const router = await renderAt("/sign-in?redirect=%2F");
    await waitFor(() => expect(location(router)).toBe("/"));
  });

  it("sees no admin link in the header but keeps the account menu", async () => {
    await renderAt("/", { header: true });
    await waitFor(() => expect(probeCalls().length).toBeGreaterThan(0));
    expect(adminCalls()).toHaveLength(0);
    expect(screen.queryByTestId("admin-link")).toBeNull();
    expect(screen.getByTestId("user-button")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Afmelden" })).toBeInTheDocument();
  });
});

describe("deactivated staff member", () => {
  it("is refused like a customer: the API answers 403 for an inactive staff_members row", async () => {
    signIn("user_inactive_staff");
    fetchMock.mockImplementation(async () => forbidden());
    await renderAt("/admin");
    expect(
      await screen.findByRole("heading", { name: "Je hebt geen toegang tot deze pagina." }),
    ).toBeInTheDocument();
    expect(adminNav()).toBeNull();
  });
});

describe("active owner", () => {
  beforeEach(() => {
    signIn("user_owner");
    fetchMock.mockImplementation(async () => owner());
  });

  it("opens /admin with every section, the name and the role", async () => {
    await renderAt("/admin");
    const nav = await screen.findByRole("navigation", { name: "Beheernavigatie" });
    expect(nav.querySelectorAll("a")).toHaveLength(16);
    expect(screen.getByTestId("admin-identity")).toHaveTextContent("Test Medewerker");
    expect(screen.getByTestId("admin-identity")).toHaveTextContent("Admin · Owner");
    expect(screen.getByRole("button", { name: "Afmelden" })).toBeInTheDocument();
    expect(screen.queryByText(/Geen toegangsbeveiliging/)).toBeNull();
    expect(screen.queryByText(/fictief profiel/)).toBeNull();
    // F4.8: no demo data any more; the dashboard asks the API (unavailable here) and says so.
    expect(screen.queryByText(/fictieve demogegevens/)).toBeNull();
    expect((await screen.findAllByTestId("admin-error")).length).toBeGreaterThan(0);
    expect(dataFetchMock).toHaveBeenCalled();
  });

  it("gets not-found on a made-up admin sub-route as well (sections are ?tab=)", async () => {
    await renderAt("/admin/prices");
    expect(await screen.findByText("Not Found")).toBeInTheDocument();
    expect(adminNav()).toBeNull();
  });

  it("opens owner-only sections through a deep link (prices and durations)", async () => {
    await renderAt("/admin?tab=prijzen");
    expect(await screen.findByText(/Prijsmatrix · inclusief btw/)).toBeInTheDocument();
    expect(screen.queryByTestId("admin-tab-denied")).toBeNull();
  });

  it("is sent to /admin after sign-in", async () => {
    const router = await renderAt("/sign-in");
    await waitFor(() => expect(location(router)).toBe("/admin"));
    expect(await screen.findByRole("navigation", { name: "Beheernavigatie" })).toBeInTheDocument();
  });

  it("returns to the requested admin section after sign-in", async () => {
    const router = await renderAt("/sign-in?redirect=%2Fadmin%3Ftab%3Dagenda");
    await waitFor(() => expect(location(router)).toBe("/admin?tab=agenda"));
  });

  it("ignores an external redirect after sign-in (no open redirect)", async () => {
    const router = await renderAt("/sign-in?redirect=https%3A%2F%2Fevil.example%2Fadmin");
    await waitFor(() => expect(location(router)).toBe("/admin"));
  });

  it("sees 'Beheer' with the role in the header, linking to /admin", async () => {
    await renderAt("/", { header: true });
    const links = await screen.findAllByTestId("admin-link");
    expect(links[0]).toHaveAttribute("href", "/admin");
    expect(links[0]).toHaveTextContent("Beheer");
    expect(links[0]).toHaveTextContent("Owner");
  });

  it("loses admin state immediately on sign-out and must sign in again for /admin", async () => {
    const router = await renderAt("/admin");
    await screen.findByRole("navigation", { name: "Beheernavigatie" });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Afmelden" }));
    });
    expect(clerk.signOut).toHaveBeenCalledWith({ redirectUrl: "/" });
    expect(adminNav()).toBeNull();
    const cached = queryClient.getQueryCache().findAll({ queryKey: ADMIN_ACCESS_KEY });
    expect(cached.filter((q) => q.state.data !== undefined)).toHaveLength(0);
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/sign-in\/?$/));

    // Back in the browser history: /admin is checked again and still needs a sign-in.
    await act(async () => {
      router.history.push("/admin");
    });
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/sign-in\/?$/));
    expect(adminNav()).toBeNull();
  });

  it("re-checks the role: an owner demoted to staff loses owner sections after the next check", async () => {
    await renderAt("/admin?tab=prijzen");
    await screen.findByText(/Prijsmatrix · inclusief btw/);
    fetchMock.mockImplementation(async () => staff());
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ADMIN_ACCESS_KEY });
    });
    expect(await screen.findByTestId("admin-tab-denied")).toBeInTheDocument();
    expect(screen.queryByText(/Prijsmatrix · inclusief btw/)).toBeNull();
  });

  it("is locked out when a re-check finds the staff record deactivated", async () => {
    await renderAt("/admin");
    await screen.findByRole("navigation", { name: "Beheernavigatie" });
    fetchMock.mockImplementation(async () => forbidden());
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ADMIN_ACCESS_KEY });
    });
    expect(
      await screen.findByRole("heading", { name: "Je hebt geen toegang tot deze pagina." }),
    ).toBeInTheDocument();
    expect(adminNav()).toBeNull();
  });
});

describe("active staff member", () => {
  beforeEach(() => {
    signIn("user_staff");
    fetchMock.mockImplementation(async () => staff());
  });

  it("opens /admin with only the sections the staff role may use", async () => {
    await renderAt("/admin");
    const nav = await screen.findByRole("navigation", { name: "Beheernavigatie" });
    const labels = [...nav.querySelectorAll("a")].map((a) => a.textContent?.trim());
    expect(labels).toEqual(["Dashboard", "Boekingen", "Agenda", "Blokkades", "Inbox", "Klanten"]);
    expect(screen.getByTestId("admin-identity")).toHaveTextContent("Admin · Staff");
  });

  it("gets a refusal for an owner section opened by URL, without its content", async () => {
    await renderAt("/admin?tab=prijzen");
    expect(await screen.findByTestId("admin-tab-denied")).toHaveTextContent(
      "Geen toegang tot deze sectie",
    );
    expect(screen.queryByText(/Prijsmatrix/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Voertuig toevoegen/ })).toBeNull();
  });

  it("is sent to /admin after sign-in", async () => {
    const router = await renderAt("/sign-in");
    await waitFor(() => expect(location(router)).toBe("/admin"));
  });
});

describe("expired or refused session", () => {
  beforeEach(() => signIn("user_owner"));

  it("retries once with a fresh Clerk token before giving up", async () => {
    fetchMock
      .mockImplementationOnce(async () => unauthenticated())
      .mockImplementation(async () => owner());
    await renderAt("/admin");
    expect(await screen.findByRole("navigation", { name: "Beheernavigatie" })).toBeInTheDocument();
    expect(clerk.getToken).toHaveBeenCalledWith({ skipCache: true });
  });

  it("asks to sign in again on a persistent 401, without showing admin data or looping", async () => {
    fetchMock.mockImplementation(async () => unauthenticated());
    const router = await renderAt("/admin");
    expect(
      await screen.findByRole("heading", { name: "Meld je opnieuw aan." }),
    ).toBeInTheDocument();
    expect(adminNav()).toBeNull();
    expect(router.state.location.pathname).toBe("/admin");
    expect(probeCalls()).toHaveLength(2);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Opnieuw aanmelden" }));
    });
    expect(clerk.signOut).toHaveBeenCalledWith({ redirectUrl: "/sign-in?redirect=%2Fadmin" });
  });

  it("stays on the sign-in page with a message when the API refuses the token (no loop)", async () => {
    fetchMock.mockImplementation(async () => unauthenticated());
    const router = await renderAt("/sign-in?redirect=%2Fadmin");
    expect(await screen.findByText(/Je aanmelding kon niet bevestigd worden/)).toBeInTheDocument();
    expect(router.state.location.pathname).toMatch(/^\/sign-in\/?$/);
    expect(probeCalls()).toHaveLength(2);
  });
});

describe("API unreachable: fail closed", () => {
  beforeEach(() => signIn("user_owner"));

  it("shows an error with a retry instead of the panel, and opens it once the API answers", async () => {
    fetchMock.mockImplementation(async () => Promise.reject(new TypeError("Failed to fetch")));
    await renderAt("/admin");
    expect(
      await screen.findByRole("heading", { name: "Je toegang kan nu niet bevestigd worden." }),
    ).toBeInTheDocument();
    expect(adminNav()).toBeNull();
    fetchMock.mockImplementation(async () => owner());
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Opnieuw proberen" }));
    });
    expect(await screen.findByRole("navigation", { name: "Beheernavigatie" })).toBeInTheDocument();
  });

  it("does not keep an earlier grant when a re-check fails", async () => {
    fetchMock.mockImplementation(async () => owner());
    await renderAt("/admin");
    await screen.findByRole("navigation", { name: "Beheernavigatie" });
    fetchMock.mockImplementation(async () => json(503, {}));
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ADMIN_ACCESS_KEY });
    });
    expect(
      await screen.findByRole("heading", { name: "Je toegang kan nu niet bevestigd worden." }),
    ).toBeInTheDocument();
    expect(adminNav()).toBeNull();
  });

  it("treats a 500 as no access", async () => {
    fetchMock.mockImplementation(async () => json(500, {}));
    await renderAt("/admin");
    expect(
      await screen.findByRole("heading", { name: "Je toegang kan nu niet bevestigd worden." }),
    ).toBeInTheDocument();
    expect(adminNav()).toBeNull();
  });

  it("does not redirect after sign-in while the API is down", async () => {
    fetchMock.mockImplementation(async () => Promise.reject(new TypeError("Failed to fetch")));
    const router = await renderAt("/sign-in?redirect=%2Fadmin");
    expect(await screen.findByText(/de server is tijdelijk niet bereikbaar/)).toBeInTheDocument();
    expect(router.state.location.pathname).toMatch(/^\/sign-in\/?$/);
  });
});

describe("without Clerk configured", () => {
  it("keeps /admin closed", async () => {
    const rootRoute = createRootRoute({
      component: () => (
        <QueryClientProvider client={queryClient}>
          <AuthProvider publishableKey={null}>
            <Outlet />
          </AuthProvider>
        </QueryClientProvider>
      ),
    });
    const adminRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/admin",
      component: () => (
        <AdminGuard>
          <Admin />
        </AdminGuard>
      ),
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([adminRoute]),
      history: createMemoryHistory({ initialEntries: ["/admin"] }),
    });
    await act(async () => {
      render(<RouterProvider router={router} />);
    });
    expect(
      await screen.findByRole("heading", { name: "Beheer is niet beschikbaar." }),
    ).toBeInTheDocument();
    expect(adminNav()).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
