import { createFileRoute } from '@tanstack/react-router';
import { About } from '@/components/autowas/pages';
import { pageHead, media } from '@/lib/autowas';
export const Route = createFileRoute('/over-ons')({ head:()=>pageHead('Over Autowascenter','Autowascenter aan Raapstraat 34 in Sint-Niklaas. Elke dag open voor carwash zonder afspraak en exclusieve detailing op afspraak.',media.detail),component:About });
