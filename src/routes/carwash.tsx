import { createFileRoute } from "@tanstack/react-router";
import { Carwash } from "@/components/autowas/pages";
import { media, pageHead } from "@/lib/autowas";
import { siteInfoFromMatches } from "@/lib/site-info";

export const Route = createFileRoute("/carwash")({
  head: ({ matches }) =>
    pageHead(
      "Carwash zonder afspraak in Sint-Niklaas",
      `Handwas met wax in drie formules: Exterieur, Compleet en Premium. Bekijk de prijzen per voertuig inclusief btw en kom zonder afspraak langs aan de ${siteInfoFromMatches(matches).business.street}.`,
      { path: "/carwash", image: media.wash },
    ),
  component: Carwash,
});
