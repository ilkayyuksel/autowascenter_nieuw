import { createContext, useContext, useMemo, type ReactNode } from "react";
import { useRouter } from "@tanstack/react-router";
import { RotateCcw } from "lucide-react";
import { createBookingModel, type BookingModel } from "@/lib/booking";
import { unavailableSiteData, type PublicSiteData } from "@/lib/public-site";
import { buildSiteInfo, type SiteInfo } from "@/lib/site-info";

/**
 * Live public data for every page (F4.7). The root route loads it on the server
 * (src/lib/site-data.ts) and puts it here; components read it with the hooks below. The model and
 * the site info are built once per data change, not per component.
 */
type SiteData = {
  data: PublicSiteData;
  /** null while the catalogue is unavailable: no prices are shown then. */
  model: BookingModel | null;
  info: SiteInfo;
};

const unavailable = unavailableSiteData("not_configured");
const SiteDataContext = createContext<SiteData>({
  data: unavailable,
  model: null,
  info: buildSiteInfo(null, null),
});

export function PublicSiteProvider({
  value,
  children,
}: {
  value: PublicSiteData | undefined;
  children: ReactNode;
}) {
  const data = value ?? unavailable;
  const catalog = data.catalog.status === "ok" ? data.catalog.data : null;
  const business = data.business.status === "ok" ? data.business.data : null;
  const hours = data.openingHours.status === "ok" ? data.openingHours.data : null;
  // Rebuilt only when the content changes (revision = content hash of the catalogue).
  const model = useMemo(
    () => (catalog ? createBookingModel(catalog) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [catalog?.revision],
  );
  const info = useMemo(() => buildSiteInfo(business, hours), [business, hours]);
  const context = useMemo(() => ({ data, model, info }), [data, model, info]);
  return <SiteDataContext.Provider value={context}>{children}</SiteDataContext.Provider>;
}

/** Catalogue, prices, zones and rules; null while the catalogue cannot be loaded. */
export function useBookingModel(): BookingModel | null {
  return useContext(SiteDataContext).model;
}

/** Business details, links and opening hours (live, or the published values as fallback). */
export function useSiteInfo(): SiteInfo {
  return useContext(SiteDataContext).info;
}

export function usePublicSiteData(): PublicSiteData {
  return useContext(SiteDataContext).data;
}

/**
 * Shown instead of prices when the catalogue is unavailable. Never an old price: the visitor can
 * retry (the loaders run again; anything typed in a form stays, the form is not unmounted).
 */
export function CatalogUnavailable({
  children = "De actuele prijzen en behandelingen kunnen we op dit moment niet laden.",
  compact = false,
}: {
  children?: ReactNode;
  compact?: boolean;
}) {
  const router = useRouter();
  return (
    <div
      className={`aw-unavailable${compact ? " aw-unavailable--compact" : ""}`}
      role="status"
      data-testid="catalog-unavailable"
    >
      <p>
        {children} We tonen daarom geen prijzen, zodat je nooit een verouderd bedrag ziet. Bel of
        stuur ons gerust een bericht.
      </p>
      <button
        type="button"
        className="aw-btn aw-btn--outline"
        onClick={() => void router.invalidate()}
      >
        <RotateCcw size={16} aria-hidden="true" /> Opnieuw proberen
      </button>
    </div>
  );
}
