import { useAuth, useClerk } from "@clerk/tanstack-react-start";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { createContext, useContext, useEffect, useRef, type ReactNode } from "react";

import {
  fetchAdminAccess,
  safeReturnPath,
  type AdminAccess,
  type AdminSession,
} from "@/lib/admin-access";

/**
 * Admin access in the browser (F4.1). One query asks the API who the signed-in user is as staff;
 * the header, the post-sign-in redirect and the AdminGuard all read that one answer. The answer is
 * keyed per Clerk user and session, dropped on sign-out, re-checked on focus, every minute while
 * it grants access, and never replaced by an older success when a re-check fails.
 */

/** Whether Clerk is configured, and where the API lives ("" = same origin). */
export interface SiteAuth {
  enabled: boolean;
  apiOrigin: string;
  /**
   * The signed-in visitor's Clerk session token, or null for a guest (F4.7). `fresh` skips
   * Clerk's token cache, for one retry after the API answered 401. Absent without Clerk.
   */
  sessionToken?: (fresh: boolean) => Promise<string | null>;
  /**
   * F4.12: whether Clerk finished loading (absent: nothing to wait for) and the signed-in Clerk
   * user id (null for a guest). The booking wizard keys its draft and profile on it; it is never
   * sent to the API as identity, which comes from the session token only.
   */
  ready?: boolean;
  userId?: string | null;
}
const SiteAuthContext = createContext<SiteAuth>({ enabled: false, apiOrigin: "" });
export const SiteAuthProvider = SiteAuthContext.Provider;
export const useSiteAuth = () => useContext(SiteAuthContext);

export type AdminAccessState =
  | { phase: "disabled" }
  | { phase: "loading" }
  | { phase: "signed-out" }
  | { phase: "checked"; access: AdminAccess; checking: boolean; recheck: () => void };

const AdminAccessContext = createContext<AdminAccessState>({ phase: "disabled" });
export const useAdminAccess = () => useContext(AdminAccessContext);

export const ADMIN_ACCESS_KEY = ["admin-access"] as const;

/** Forget every admin answer (sign-out, refused session). */
export const clearAdminAccess = (queryClient: QueryClient) =>
  queryClient.removeQueries({ queryKey: ADMIN_ACCESS_KEY });

/** Rendered inside ClerkProvider only (auth.tsx); without Clerk the context stays "disabled". */
export function AdminAccessProvider({
  apiOrigin,
  children,
}: {
  apiOrigin: string;
  children: ReactNode;
}) {
  const { isLoaded, isSignedIn, userId, sessionId, getToken } = useAuth();
  const queryClient = useQueryClient();
  const signedIn = isLoaded && isSignedIn === true;

  useEffect(() => {
    if (isLoaded && !isSignedIn) clearAdminAccess(queryClient);
  }, [isLoaded, isSignedIn, queryClient]);

  const query = useQuery({
    queryKey: [...ADMIN_ACCESS_KEY, userId ?? null, sessionId ?? null, apiOrigin],
    enabled: signedIn,
    // Never throws: every failure is an AdminAccess that keeps the panel closed.
    queryFn: async (): Promise<AdminAccess> => {
      const ask = async (skipCache: boolean) => {
        let token: string | null;
        try {
          token = await getToken(skipCache ? { skipCache: true } : undefined);
        } catch {
          return { status: "unavailable", reason: "token" } as const;
        }
        return fetchAdminAccess({ apiOrigin, token });
      };
      const first = await ask(false);
      // A cached token may just have expired: ask Clerk once for a fresh one before giving up.
      return first.status === "unauthenticated" ? ask(true) : first;
    },
    staleTime: 30_000,
    gcTime: 60_000,
    retry: false,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    refetchInterval: (q) => (q.state.data?.status === "granted" ? 60_000 : false),
  });

  let state: AdminAccessState;
  if (!isLoaded) state = { phase: "loading" };
  else if (!signedIn) state = { phase: "signed-out" };
  else if (!query.data) state = { phase: "loading" };
  else {
    state = {
      phase: "checked",
      access: query.data,
      checking: query.isFetching,
      recheck: () => void query.refetch(),
    };
  }
  return <AdminAccessContext.Provider value={state}>{children}</AdminAccessContext.Provider>;
}

const AdminSessionContext = createContext<AdminSession | null>(null);

/** The session the API confirmed; only available below AdminGuard. */
export function useAdminSession(): AdminSession {
  const session = useContext(AdminSessionContext);
  if (!session) throw new Error("useAdminSession outside AdminGuard");
  return session;
}

function AdminGate({
  label,
  title,
  text,
  busy = false,
  children,
}: {
  label: string;
  title: string;
  text: string;
  busy?: boolean;
  children?: ReactNode;
}) {
  return (
    <section className="aw-notfound admin-gate" aria-busy={busy} data-testid="admin-gate">
      <div className="aw-container">
        <span className="aw-label">{label}</span>
        <h1 className="aw-h1">{title}</h1>
        <p className="aw-lead" role={busy ? "status" : undefined}>
          {text}
        </p>
        {children && <div className="aw-actions">{children}</div>}
      </div>
    </section>
  );
}

/** Signs out of Clerk and drops every admin answer first, so nothing outlives the session. */
export function AdminSignOutButton({
  className,
  redirectUrl = "/",
  children = "Afmelden",
}: {
  className?: string;
  redirectUrl?: string;
  children?: ReactNode;
}) {
  const { signOut } = useClerk();
  const queryClient = useQueryClient();
  return (
    <button
      type="button"
      className={className}
      onClick={() => {
        clearAdminAccess(queryClient);
        void signOut({ redirectUrl });
      }}
    >
      {children}
    </button>
  );
}

/**
 * The one guard for the admin panel (`/admin` and every `?tab=` section). It renders the panel
 * only after the API confirmed an active owner or staff member for the current session; until
 * then, and on every refusal or failure, only a neutral gate. The server render is always the
 * loading gate (Clerk's state exists in the browser only), so a guest's HTML holds no admin data.
 */
export function AdminGuard({ children }: { children: ReactNode }) {
  const state = useAdminAccess();
  const navigate = useNavigate();
  const location = useLocation();
  const returnPath = safeReturnPath(location.href) ?? "/admin";

  // Once per signed-out phase: while the navigation runs, the location already shows /sign-in.
  const redirected = useRef(false);
  useEffect(() => {
    if (state.phase !== "signed-out") {
      redirected.current = false;
      return;
    }
    if (redirected.current) return;
    redirected.current = true;
    // replace: "back" from the sign-in page must not bounce through /admin again.
    void navigate({
      to: "/sign-in/$",
      params: { _splat: "" },
      search: { redirect: returnPath },
      replace: true,
    });
  }, [state.phase, navigate, returnPath]);

  if (state.phase === "disabled") {
    return (
      <AdminGate
        label="Beheer"
        title="Beheer is niet beschikbaar."
        text="Aanmelden is op deze omgeving niet ingesteld, daarom blijft de beheeromgeving gesloten."
      >
        <Link to="/" className="aw-btn aw-btn--primary">
          Naar de homepagina
        </Link>
      </AdminGate>
    );
  }
  if (state.phase === "loading") {
    return (
      <AdminGate
        busy
        label="Beheer"
        title="Toegang controleren…"
        text="Even geduld, we controleren je aanmelding."
      />
    );
  }
  if (state.phase === "signed-out") {
    return (
      <AdminGate
        busy
        label="Beheer"
        title="Aanmelden vereist."
        text="Je wordt doorgestuurd naar de aanmeldpagina…"
      >
        <Link
          to="/sign-in/$"
          params={{ _splat: "" }}
          search={{ redirect: returnPath }}
          className="aw-btn aw-btn--primary"
        >
          Naar aanmelden
        </Link>
      </AdminGate>
    );
  }
  const { access } = state;
  if (access.status === "granted") {
    return (
      <AdminSessionContext.Provider value={access.session}>{children}</AdminSessionContext.Provider>
    );
  }
  if (access.status === "forbidden") {
    return (
      <AdminGate
        label="Geen toegang"
        title="Je hebt geen toegang tot deze pagina."
        text="Dit deel van de website is alleen voor medewerkers van Autowascenter."
      >
        <Link to="/" className="aw-btn aw-btn--primary">
          Naar de homepagina
        </Link>
        <Link to="/account" className="aw-btn aw-btn--outline">
          Naar mijn account
        </Link>
      </AdminGate>
    );
  }
  if (access.status === "unauthenticated") {
    return (
      <AdminGate
        label="Sessie verlopen"
        title="Meld je opnieuw aan."
        text="Je sessie is verlopen of kon niet bevestigd worden. Meld je af en opnieuw aan om verder te gaan."
      >
        <AdminSignOutButton
          className="aw-btn aw-btn--primary"
          redirectUrl={`/sign-in?redirect=${encodeURIComponent(returnPath)}`}
        >
          Opnieuw aanmelden
        </AdminSignOutButton>
      </AdminGate>
    );
  }
  return (
    <AdminGate
      label="Niet bereikbaar"
      title="Je toegang kan nu niet bevestigd worden."
      text="De beheerserver is tijdelijk niet bereikbaar. Zonder bevestiging blijft de beheeromgeving gesloten."
      busy={state.checking}
    >
      <button
        type="button"
        className="aw-btn aw-btn--primary"
        onClick={state.recheck}
        disabled={state.checking}
      >
        {state.checking ? "Bezig met controleren…" : "Opnieuw proberen"}
      </button>
      <Link to="/" className="aw-btn aw-btn--outline">
        Naar de homepagina
      </Link>
    </AdminGate>
  );
}
