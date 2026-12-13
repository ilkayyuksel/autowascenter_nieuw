import { createFileRoute } from '@tanstack/react-router';
import { Gift } from '@/components/autowas/commercial';
import { pageHead } from '@/lib/autowas';
export const Route = createFileRoute('/cadeaubon')({ head:()=>({...pageHead('Cadeaubon','Stel een persoonlijke Autowascenter cadeaubon samen met een gekozen of eigen bedrag. Bekijk het digitale voorbeeld; aankoop en verzending zijn demonstraties.'),links:[{rel:'canonical',href:'/cadeaubon'}]}),component:Gift });
