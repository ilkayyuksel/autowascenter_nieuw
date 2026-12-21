import { createFileRoute, notFound, Link } from "@tanstack/react-router";
import { RegionPage } from "@/components/autowas/regions";
import { useBookingModel } from "@/components/autowas/site-data";
import { toDomainCatalog } from "@/lib/public-site";
import { getRegionContent, regionFor, regionHead } from "@/lib/regions";

export const Route = createFileRoute("/detailing/$stad")({
  // Unknown cities are not found. The zone (title, description, fee) comes from the live postcode
  // rules that the root route loaded (F4.7); while they are unavailable nothing is claimed.
  loader: async ({ params, parentMatchPromise }) => {
    const content = getRegionContent(params.stad);
    if (!content) throw notFound();
    const site = (await parentMatchPromise).loaderData?.site;
    const catalog = site?.catalog.status === "ok" ? toDomainCatalog(site.catalog.data) : null;
    return regionFor(content, catalog);
  },
  head: ({ loaderData }) =>
    loaderData
      ? regionHead(loaderData)
      : {
          meta: [
            { title: "Regio niet gevonden | Autowascenter" },
            { name: "robots", content: "noindex" },
          ],
        },
  component: CityPage,
  notFoundComponent: () => (
    <section className="aw-notfound">
      <div className="aw-container">
        <span className="aw-label">Regio niet gevonden</span>
        <h1 className="aw-h1">Deze regio bestaat niet.</h1>
        <p className="aw-lead">
          Bekijk de regio’s waar we exclusieve detailing op locatie uitvoeren.
        </p>
        <div className="aw-actions">
          <Link to="/detailing" className="aw-btn aw-btn--primary">
            Bekijk alle regio’s
          </Link>
          <Link to="/contact" className="aw-btn aw-btn--outline">
            Vraag het ons
          </Link>
        </div>
      </div>
    </section>
  ),
  errorComponent: () => (
    <section className="aw-notfound">
      <div className="aw-container">
        <h1 className="aw-h1">De regio kon niet worden geladen.</h1>
        <div className="aw-actions">
          <Link to="/detailing" className="aw-btn aw-btn--primary">
            Terug naar de regio’s
          </Link>
        </div>
      </div>
    </section>
  ),
});
function CityPage() {
  const loaded = Route.useLoaderData();
  const model = useBookingModel();
  // Same content, zone from the data the page currently has (also after a background refresh).
  return <RegionPage region={regionFor(loaded, model?.catalog ?? null)} />;
}
