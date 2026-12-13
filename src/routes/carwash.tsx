import { createFileRoute } from '@tanstack/react-router';
import { Carwash } from '@/components/autowas/pages';
import { pageHead, media } from '@/lib/autowas';
export const Route = createFileRoute('/carwash')({ head:()=>pageHead('Carwash zonder afspraak','Exterieur, Compleet en Premium: bekijk alle carwashprijzen inclusief btw. Kom zonder afspraak naar Autowascenter in Sint-Niklaas.',media.wash),component:Carwash });
