import { createFileRoute } from '@tanstack/react-router';
import { Carwash } from '@/components/autowas/pages';
import { media, pageHead } from '@/lib/autowas';

export const Route = createFileRoute('/carwash')({
  head: () =>
    pageHead(
      'Carwash zonder afspraak in Sint-Niklaas',
      'Handwas met wax in drie formules: Exterieur, Compleet en Premium. Bekijk de prijzen per voertuig inclusief btw en kom zonder afspraak langs aan de Raapstraat 34.',
      { path: '/carwash', image: media.wash },
    ),
  component: Carwash,
});
