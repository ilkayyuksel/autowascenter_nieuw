import { createFileRoute } from '@tanstack/react-router';
import { Home } from '@/components/autowas/home';
import { media, pageHead } from '@/lib/autowas';
export const Route = createFileRoute('/')({ head:()=>pageHead('Premium Carwash & Detailing in Sint-Niklaas','Carwash zonder afspraak en exclusieve detailing op afspraak. Ontdek Autowascenter aan de Raapstraat 34 in Sint-Niklaas.',media.hero),component:Home });
