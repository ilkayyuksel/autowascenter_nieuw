import { useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { initialCatalog, type Catalog } from "../../packages/domain/src/index.ts";
import { PublicSiteProvider } from "@/components/autowas/site-data";
import {
  catalogFromDomain,
  unavailableSiteData,
  type PublicCatalog,
  type PublicSiteData,
} from "@/lib/public-site";

/**
 * Test stand-in for what the root loader gets from the API: the seeded catalogue in the shape of
 * `GET /api/v1/catalog`. Contact data and hours are "unavailable" (the published values are used).
 */
export function siteData(catalog: PublicCatalog | Catalog | null = initialCatalog): PublicSiteData {
  const base = unavailableSiteData("network");
  if (!catalog) return base;
  const data = "revision" in catalog ? catalog : catalogFromDomain(catalog, "test-1");
  return { ...base, catalog: { status: "ok", data } };
}

export function WithSite({
  site = siteData(),
  children,
}: {
  site?: PublicSiteData;
  children: ReactNode;
}) {
  // Like the app root: react-query is available everywhere (the wizard reads the profile, F4.12).
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <PublicSiteProvider value={site}>{children}</PublicSiteProvider>
    </QueryClientProvider>
  );
}
