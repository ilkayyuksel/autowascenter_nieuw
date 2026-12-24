import {
  ClerkLoaded,
  ClerkLoading,
  ClerkProvider,
  Show,
  SignIn,
  SignOutButton,
  SignUp,
  useAuth,
  useUser,
} from "@clerk/tanstack-react-start";
import { Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { LogIn, ShieldCheck, UserRound } from "lucide-react";

import {
  AdminAccessProvider,
  AdminSignOutButton,
  SiteAuthProvider,
  useAdminAccess,
  useSiteAuth,
} from "@/components/autowas/admin-access";
import { AuthModalButton } from "@/components/autowas/auth-modal";
import {
  AccountButton,
  AccountModalProvider,
  useAccountModal,
} from "@/components/autowas/account-modal";
import { PageIntro } from "@/components/autowas/page-intro";
import { roleLabel, signInDestination, signInHref } from "@/lib/admin-access";
import { clerkLocalization } from "@/lib/clerk-localization";

/**
 * Clerk in the website (F3.1): ClerkProvider only, without Clerk's global server middleware, so
 * every public page renders without Clerk and without a secret. Signed-in state is known in the
 * browser only. Showing or hiding UI here is never authorisation: the API checks every token and
 * every role itself.
 */
const useAuthEnabled = () => useSiteAuth().enabled;

const appearance = {
  variables: {
    colorPrimary: "oklch(0.53 0.24 262)",
    colorForeground: "oklch(0.22 0.034 257)",
    fontFamily: "Manrope, sans-serif",
    borderRadius: "4px",
  },
  elements: {
    // The sign-in modal: centred over the page, dark-blue backdrop; "safe center" keeps the top of
    // a tall form reachable on small screens (the backdrop scrolls).
    modalBackdrop: {
      alignItems: "safe center",
      backgroundColor: "rgba(11, 26, 51, 0.72)",
    },
    modalCloseButton: { color: "oklch(0.22 0.034 257)" },
  },
};

export function AuthProvider({
  publishableKey,
  apiOrigin = "",
  children,
}: {
  publishableKey: string | null;
  apiOrigin?: string;
  children: ReactNode;
}) {
  if (!publishableKey) {
    return <SiteAuthProvider value={{ enabled: false, apiOrigin }}>{children}</SiteAuthProvider>;
  }
  return (
    <ClerkProvider
      publishableKey={publishableKey}
      signInUrl="/sign-in"
      signUpUrl="/sign-up"
      signInFallbackRedirectUrl="/"
      signUpFallbackRedirectUrl="/"
      afterSignOutUrl="/"
      telemetry={{ disabled: true }}
      appearance={appearance}
      localization={clerkLocalization}
    >
      <ClerkSiteAuth apiOrigin={apiOrigin}>
        <AdminAccessProvider apiOrigin={apiOrigin}>
          <AccountModalProvider>{children}</AccountModalProvider>
        </AdminAccessProvider>
      </ClerkSiteAuth>
    </ClerkProvider>
  );
}

/** Inside ClerkProvider: exposes the session token so public forms can link a signed-in customer. */
function ClerkSiteAuth({ apiOrigin, children }: { apiOrigin: string; children: ReactNode }) {
  const { isLoaded, isSignedIn, getToken, userId } = useAuth();
  const signedIn = isLoaded && isSignedIn === true;
  const sessionToken = useCallback(
    async (fresh: boolean) => {
      if (!signedIn) return null;
      try {
        return await getToken(fresh ? { skipCache: true } : undefined);
      } catch {
        return null;
      }
    },
    [signedIn, getToken],
  );
  const value = useMemo(
    () => ({
      enabled: true,
      apiOrigin,
      sessionToken,
      ready: isLoaded,
      userId: signedIn ? (userId ?? null) : null,
    }),
    [apiOrigin, sessionToken, isLoaded, signedIn, userId],
  );
  return <SiteAuthProvider value={value}>{children}</SiteAuthProvider>;
}

/**
 * Header: "Inloggen" opens Clerk's sign-in modal over the current page (sign-up in the same modal);
 * when signed in, the account button opens the account popup (account-modal.tsx) over the page.
 */
export function AccountMenu() {
  if (!useAuthEnabled()) return null;
  return (
    <div className="aw-account">
      <Show when="signed-out">
        <AuthModalButton className="aw-btn aw-btn--outline aw-btn--sm" testId="sign-in-button">
          <LogIn size={16} aria-hidden="true" /> Inloggen
        </AuthModalButton>
      </Show>
      <Show when="signed-in">
        <AdminLink compact />
        <AccountButton />
      </Show>
    </div>
  );
}

/**
 * "Beheer" with the role, only after the API confirmed active owner or staff rights. Customers
 * never see it. Showing it is a convenience: /admin and the API check access again.
 */
function AdminLink({ compact = false }: { compact?: boolean }) {
  const state = useAdminAccess();
  if (state.phase !== "checked" || state.access.status !== "granted") return null;
  return (
    <Link
      to="/admin"
      className={`aw-btn aw-btn--outline aw-admin-link${compact ? " aw-btn--sm" : ""}`}
      data-testid="admin-link"
    >
      <ShieldCheck size={16} aria-hidden="true" /> Beheer
      <span className="aw-admin-link__role">{roleLabel(state.access.session.role)}</span>
    </Link>
  );
}

/** Mobile menu: the same state as text, the account popup and an explicit sign-out button. */
export function MobileAccountMenu({ onOpenAccount }: { onOpenAccount?: () => void } = {}) {
  const accountModal = useAccountModal();
  if (!useAuthEnabled()) return null;
  return (
    <div className="aw-account aw-account--mobile">
      <Show when="signed-out">
        <AuthModalButton className="aw-btn aw-btn--primary" testId="mobile-sign-in-button">
          Inloggen
        </AuthModalButton>
        <AuthModalButton
          mode="sign-up"
          className="aw-btn aw-btn--outline"
          testId="mobile-sign-up-button"
        >
          Registreren
        </AuthModalButton>
      </Show>
      <Show when="signed-in">
        <SignedInStatus />
        {accountModal && (
          <button
            type="button"
            className="aw-btn aw-btn--primary"
            aria-haspopup="dialog"
            data-testid="mobile-account-button"
            onClick={() => {
              onOpenAccount?.();
              accountModal.open("overzicht");
            }}
          >
            <UserRound size={17} aria-hidden="true" /> Mijn account
          </button>
        )}
        <AdminLink />
        <SignOutButton>
          <button type="button" className="aw-btn aw-btn--outline">
            Afmelden
          </button>
        </SignOutButton>
      </Show>
    </div>
  );
}

function SignedInStatus() {
  const { user } = useUser();
  const email = user?.primaryEmailAddress?.emailAddress;
  return <p className="aw-account__status">Aangemeld{email ? ` als ${email}` : ""}</p>;
}

/**
 * /sign-in and /sign-up: technical fallback pages with Clerk's own forms (direct links, Clerk's
 * redirect flows). The normal way in is the modal (auth-modal.tsx).
 */
export function AuthPage({
  mode,
  returnPath = null,
}: {
  mode: "sign-in" | "sign-up";
  /** Already checked with safeReturnPath() by the route. */
  returnPath?: string | null;
}) {
  const enabled = useAuthEnabled();
  const signIn = mode === "sign-in";
  // Kept from the first render: Clerk's sub-steps (/sign-in/factor-one, …) drop the query string.
  const [continueUrl] = useState(() => signInHref(returnPath));
  const [frozenReturn] = useState(returnPath);
  return (
    <>
      <PageIntro
        label="Account"
        title={signIn ? "Inloggen" : "Account aanmaken"}
        text={
          signIn
            ? "Meld je aan om later je aanvragen en gegevens te bekijken."
            : "Maak een account aan met je e-mailadres en bevestig het. Daarna vul je in Mijn account je gegevens aan: gsm-nummer en particulier of bedrijf. Eerdere aanvragen met hetzelfde bevestigde adres koppelen we automatisch."
        }
      />
      <section className="aw-section">
        <div className="aw-container aw-auth">
          {!enabled ? (
            <p className="aw-auth__notice" role="status">
              Inloggen is nog niet beschikbaar. Je kunt zonder account een aanvraag doen.
            </p>
          ) : (
            <>
              <ClerkLoading>
                <p className="aw-auth__notice" role="status">
                  Het formulier wordt geladen…
                </p>
              </ClerkLoading>
              <ClerkLoaded>
                <Show when="signed-out">
                  {/* Every completed sign-in or sign-up comes back here for the admin check. */}
                  {signIn ? (
                    <SignIn
                      path="/sign-in"
                      routing="path"
                      signUpUrl="/sign-up"
                      forceRedirectUrl={continueUrl}
                      signUpForceRedirectUrl={continueUrl}
                    />
                  ) : (
                    <SignUp
                      path="/sign-up"
                      routing="path"
                      signInUrl="/sign-in"
                      forceRedirectUrl={continueUrl}
                      signInForceRedirectUrl={continueUrl}
                    />
                  )}
                </Show>
                <Show when="signed-in">
                  <PostSignIn returnPath={frozenReturn} />
                </Show>
              </ClerkLoaded>
            </>
          )}
        </div>
      </section>
    </>
  );
}

/**
 * After sign-in: ask the API, then go to /admin for active owner or staff, else to /account (or a
 * safe non-admin return path). A refused token or an unreachable API stays here with a message:
 * no automatic redirect, so no loop between /sign-in and /admin.
 */
export function PostSignIn({ returnPath }: { returnPath: string | null }) {
  const state = useAdminAccess();
  const navigate = useNavigate();
  const target = state.phase === "checked" ? signInDestination(state.access, returnPath) : null;

  useEffect(() => {
    if (target) void navigate({ href: target, replace: true });
  }, [target, navigate]);

  if (state.phase === "checked" && state.access.status === "unauthenticated") {
    return (
      <div className="aw-auth__notice" role="alert">
        <p>Je aanmelding kon niet bevestigd worden. Meld je af en probeer opnieuw.</p>
        <AdminSignOutButton className="aw-btn aw-btn--primary" redirectUrl={signInHref(returnPath)}>
          Afmelden en opnieuw proberen
        </AdminSignOutButton>
      </div>
    );
  }
  if (state.phase === "checked" && state.access.status === "unavailable") {
    return (
      <div className="aw-auth__notice" role="alert">
        <p>Je bent aangemeld, maar de server is tijdelijk niet bereikbaar.</p>
        <div className="aw-actions">
          <button
            type="button"
            className="aw-btn aw-btn--primary"
            onClick={state.recheck}
            disabled={state.checking}
          >
            Opnieuw proberen
          </button>
          <Link to="/" className="aw-btn aw-btn--outline">
            Naar de homepagina
          </Link>
        </div>
      </div>
    );
  }
  return (
    <p className="aw-auth__notice" role="status">
      Je bent aangemeld. Je wordt doorgestuurd…
    </p>
  );
}
