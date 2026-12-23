import { createFileRoute } from "@tanstack/react-router";
import { GalleryPage } from "@/components/autowas/gallery";
import { getPublicGallery } from "@/lib/gallery-data";
import { media, pageHead } from "@/lib/autowas";
import type { GalleryFilter } from "@/lib/public-gallery";

/** F4.11: the public gallery; photos and their order come from the API (admin → Galerij). */
export const Route = createFileRoute("/galerij")({
  validateSearch: (search: Record<string, unknown>): { categorie?: "detailing" | "carwash" } =>
    search["categorie"] === "detailing" || search["categorie"] === "carwash"
      ? { categorie: search["categorie"] }
      : {},
  loader: () => getPublicGallery(),
  head: () =>
    pageHead(
      "Galerij",
      "Foto's van de carwash en detailing van Autowascenter in Sint-Niklaas en op locatie.",
      { path: "/galerij", image: media.detail },
    ),
  component: GalleryRoute,
});

function GalleryRoute() {
  const result = Route.useLoaderData();
  const { categorie } = Route.useSearch();
  const filter: GalleryFilter = categorie ?? "alles";
  return <GalleryPage result={result} filter={filter} />;
}
