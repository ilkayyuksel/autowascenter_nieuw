import { createFileRoute } from '@tanstack/react-router';
import { Companies } from '@/components/autowas/commercial';
import { media, pageHead } from '@/lib/autowas';

export const Route = createFileRoute('/bedrijven')({
  head: () =>
    pageHead(
      'Wagenparkreiniging en autoverzorging voor bedrijven',
      'Wagenparkreiniging aan een vaste prijs per wagen, maandelijkse serviceformules, leasewagens en occasions verkoopklaar. Vraag een offerte op maat aan.',
      { path: '/bedrijven', image: media.hero },
    ),
  component: Companies,
});
