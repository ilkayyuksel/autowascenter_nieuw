import {
  ClerkLoaded,
  ClerkLoading,
  ClerkProvider,
  Show,
  SignIn,
  SignOutButton,
  SignUp,
  UserButton,
  useUser,
} from "@clerk/tanstack-react-start";
import { Link } from "@tanstack/react-router";
import { createContext, useContext, type ReactNode } from "react";
import { LogIn } from "lucide-react";

import { PageIntro } from "@/components/autowas/page-intro";

/**
 * Clerk in the website (F3.1): ClerkProvider only, without Clerk's global server middleware, so
 * every public page renders without Clerk and without a secret. Signed-in state is known in the
 * browser only. Showing or hiding UI here is never authorisation: the API checks every token and
 * every role itself.
 */
const AuthEnabled = createContext(false);
const useAuthEnabled = () => useContext(AuthEnabled);

const appearance = {
  variables: {
    colorPrimary: "oklch(0.53 0.24 262)",
    colorForeground: "oklch(0.22 0.034 257)",
    fontFamily: "Manrope, sans-serif",
    borderRadius: "4px",
  },
};

export function AuthProvider({
  publishableKey,
  children,
}: {
  publishableKey: string | null;
  children: ReactNode;
}) {
  if (!publishableKey) return <AuthEnabled.Provider value={false}>{children}</AuthEnabled.Provider>;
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
    >
      <AuthEnabled.Provider value={true}>{children}</AuthEnabled.Provider>
    </ClerkProvider>
  );
}

/** Header: "Inloggen" when signed out, Clerk's user menu (profile, sign out) when signed in. */
export function AccountMenu() {
  if (!useAuthEnabled()) return null;
  return (
    <div className="aw-account">
      <Show when="signed-out">
        <Link to="/sign-in/$" params={{ _splat: "" }} className="aw-btn aw-btn--outline aw-btn--sm">
          <LogIn size={16} aria-hidden="true" /> Inloggen
        </Link>
      </Show>
      <Show when="signed-in">
        <UserButton />
      </Show>
    </div>
  );
}

/** Mobile menu: the same state as text, with an explicit sign-out button. */
export function MobileAccountMenu() {
  if (!useAuthEnabled()) return null;
  return (
    <div className="aw-account aw-account--mobile">
      <Show when="signed-out">
        <Link to="/sign-in/$" params={{ _splat: "" }} className="aw-btn aw-btn--primary">
          Inloggen
        </Link>
        <Link to="/sign-up/$" params={{ _splat: "" }} className="aw-btn aw-btn--outline">
          Account aanmaken
        </Link>
      </Show>
      <Show when="signed-in">
        <SignedInStatus />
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

/** /sign-in and /sign-up: Clerk's own forms inside the site layout. */
export function AuthPage({ mode }: { mode: "sign-in" | "sign-up" }) {
  const enabled = useAuthEnabled();
  const signIn = mode === "sign-in";
  return (
    <>
      <PageIntro
        label="Account"
        title={signIn ? "Inloggen" : "Account aanmaken"}
        text={
          signIn
            ? "Meld je aan om later je aanvragen en gegevens te bekijken."
            : "Maak een account aan met je e-mailadres. Na bevestiging van je e-mailadres koppelen we je eerdere aanvragen met hetzelfde adres."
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
                {signIn ? (
                  <SignIn path="/sign-in" routing="path" signUpUrl="/sign-up" />
                ) : (
                  <SignUp path="/sign-up" routing="path" signInUrl="/sign-in" />
                )}
              </ClerkLoaded>
            </>
          )}
        </div>
      </section>
    </>
  );
}
