import { createFileRoute } from '@tanstack/react-router';
import { Detailing } from '@/components/autowas/pages';
import { media, pageHead } from '@/lib/autowas';

export const Route = createFileRoute('/exclusieve-detailing')({
  head: () =>
    pageHead(
      'Exclusieve detailing op afspraak',
      'Dieptereiniging van interieur en exterieur, polijsten en coating. In het detailcenter in Sint-Niklaas of bij jou op locatie. Alle prijzen inclusief btw.',
      { path: '/exclusieve-detailing', image: media.detail },
    ),
  component: Detailing,
});
