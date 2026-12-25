import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useRouter,
  useRouterState,
  HeadContent,
  Scripts,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";

import { AuthProvider } from "@/components/autowas/auth";
import { Header, Footer } from "@/components/autowas/layout";
import { PublicSiteProvider } from "@/components/autowas/site-data";
import { getClerkPublicConfig } from "@/lib/clerk-config";
import { getPublicSiteData } from "@/lib/site-data";
import { brand } from "@/lib/autowas";
import appCss from "../styles.css?url";
import { reportLovableError } from "../lib/lovable-error-reporting";

function NotFoundComponent() {
  return (
    <section className="aw-notfound">
      <div className="aw-container">
        <span className="aw-label">Fout 404</span>
        <h1 className="aw-h1">Deze pagina bestaat niet.</h1>
        <p className="aw-lead">
          De pagina is verplaatst of het adres is niet juist. Hiermee kom je wel verder:
        </p>
        <div className="aw-actions">
          <Link to="/" className="aw-btn aw-btn--primary">
            Naar de homepagina
          </Link>
          <Link to="/carwash" className="aw-btn aw-btn--outline">
            Carwash
          </Link>
          <Link to="/exclusieve-detailing" className="aw-btn aw-btn--outline">
            Exclusieve detailing
          </Link>
          <Link to="/contact" className="aw-btn aw-btn--outline">
            Contact
          </Link>
        </div>
      </div>
    </section>
  );
}

function ErrorComponent({ error, reset }: ErrorComponentProps) {
  console.error(error);
  const router = useRouter();
  useEffect(() => {
    reportLovableError(error, { boundary: "tanstack_root_error_component" });
  }, [error]);

  return (
    <section className="aw-notfound">
      <div className="aw-container">
        <span className="aw-label">Er ging iets mis</span>
        <h1 className="aw-h1">Deze pagina kon niet laden.</h1>
        <p className="aw-lead">Probeer het opnieuw of ga terug naar de homepagina.</p>
        <div className="aw-actions">
          <button
            type="button"
            onClick={() => {
              router.invalidate();
              reset();
            }}
            className="aw-btn aw-btn--primary"
          >
            Opnieuw proberen
          </button>
          <Link to="/" className="aw-btn aw-btn--outline">
            Naar de homepagina
          </Link>
        </div>
      </div>
    </section>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    // Each content route sets its own title, description, canonical URL and Open Graph tags via
    // pageHead() in src/lib/autowas.ts. Never add og:image here: every page would inherit it.
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { name: "theme-color", content: "#0b1a33" },
      { title: "Autowascenter — Premium carwash & detailing in Sint-Niklaas" },
      {
        name: "description",
        content: "Carwash zonder afspraak en exclusieve detailing op afspraak in Sint-Niklaas.",
      },
      { name: "author", content: "Autowascenter" },
    ],
    links: [
      { rel: "preconnect", href: "https://fonts.googleapis.com" },
      { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" },
      {
        rel: "stylesheet",
        href: "https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@500;600;700;800&family=Manrope:wght@400;500;600;700;800&display=swap",
      },
      {
        rel: "stylesheet",
        href: appCss,
      },
      // Icons from the logo (src/assets/logo.png, `brand` in src/lib/autowas.ts).
      { rel: "icon", href: "/favicon.ico", sizes: "48x48" },
      { rel: "icon", href: brand.icon32, type: "image/png", sizes: "32x32" },
      { rel: "apple-touch-icon", href: brand.icon180, sizes: "180x180" },
      { rel: "manifest", href: "/site.webmanifest" },
    ],
  }),
  // Clerk's publishable key and the API origin, read on the server at runtime
  // (src/lib/clerk-config.ts), plus the live public catalogue, business details and opening hours
  // (F4.7, src/lib/site-data.ts). All public values. SSR renders with this data and hands it to the
  // browser, so hydration uses exactly the same data. After 15 s a navigation reloads it in the
  // background; "Opnieuw proberen" (router.invalidate) reloads it at once.
  loader: async () => {
    const [config, site] = await Promise.all([getClerkPublicConfig(), getPublicSiteData()]);
    return { ...config, site };
  },
  staleTime: 15_000,
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: ReactNode }) {
  return (
    <html lang="nl-BE">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  const { publishableKey, apiOrigin, site } = Route.useLoaderData();
  const adminLayout = useRouterState({ select: (s) => s.location.pathname === "/admin" });

  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider publishableKey={publishableKey} apiOrigin={apiOrigin}>
        <PublicSiteProvider value={site}>
          {/* Required: nested routes render here. Removing <Outlet /> breaks all child routes. */}
          {!adminLayout && <Header />}
          <main id="main">
            <Outlet />
          </main>
          {!adminLayout && <Footer />}
        </PublicSiteProvider>
      </AuthProvider>
    </QueryClientProvider>
  );
}
