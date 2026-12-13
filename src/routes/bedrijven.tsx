import { createFileRoute } from '@tanstack/react-router';
import { Companies } from '@/components/autowas/commercial';
import { pageHead, media } from '@/lib/autowas';
export const Route = createFileRoute('/bedrijven')({ head:()=>({...pageHead('Autoverzorging voor bedrijven','Een representatief wagenpark met carwash en exclusieve detailing bij Autowascenter in Sint-Niklaas.',media.hero),links:[{rel:'canonical',href:'/bedrijven'}]}),component:Companies });
