import { createFileRoute } from '@tanstack/react-router';
import { Home } from '@/components/autowas/home';
import { media, pageHead } from '@/lib/autowas';
import { localBusinessJsonLd } from '@/lib/site';

export const Route = createFileRoute('/')({
  head: () =>
    pageHead(
      'Premium carwash & detailing in Sint-Niklaas',
      'Carwash zonder afspraak en exclusieve detailing op afspraak in Sint-Niklaas: handwas met wax, dieptereiniging, polijsten en coating. Ook bij jou op locatie.',
      { path: '/', image: media.hero, jsonLd: [localBusinessJsonLd(media.hero)] },
    ),
  component: Home,
});
