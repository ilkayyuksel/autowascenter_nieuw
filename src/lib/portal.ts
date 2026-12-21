import { dateSchema } from './demo-validation';
import { media } from './autowas';
import { dateKey } from './booking';
import { demoBooking } from './demo-catalog';
const quoteFor = demoBooking.quoteFor;
export const demoCustomer='customer-demo';
export const statuses=['Aangevraagd','Bevestigd','In behandeling','Afgerond','Geannuleerd'] as const;
export type Status=typeof statuses[number];
export type Appointment={id:string;owner:string;name:string;email:string;phone:string;vehicle:string;vehicleId:string;services:string[];date:string;time:string;location:'Detailcenter'|'Op locatie';price:number;status:Status};
export function mockAppointments(today:string):Appointment[]{
 const shifted=(days:number)=>{const d=new Date(today+'T12:00:00');d.setDate(d.getDate()+days);return dateKey(d)};
 return [
 {id:'AW-1042',owner:demoCustomer,name:'Alex Demo',email:'alex@example.be',phone:'0400 00 00 00',vehicle:'Voorbeeld SUV',vehicleId:'suv',services:['Diep clean interieur','1 stap polijsten'],date:shifted(2),time:'09:00',location:'Detailcenter',price:quoteFor(['interior','polish-1'],'suv','Detailcenter','').total,status:'Bevestigd'},
 {id:'AW-1043',owner:'other-demo',name:'Robin Voorbeeld',email:'robin@example.be',phone:'0400 00 00 01',vehicle:'Compact',vehicleId:'compact',services:['Diep clean interieur'],date:today,time:'13:00',location:'Op locatie',price:quoteFor(['interior'],'compact','Op locatie','cities').total,status:'Aangevraagd'},
 {id:'AW-1039',owner:demoCustomer,name:'Alex Demo',email:'alex@example.be',phone:'0400 00 00 00',vehicle:'Voorbeeld SUV',vehicleId:'suv',services:['Diep clean interieur'],date:shifted(-3),time:'10:00',location:'Detailcenter',price:quoteFor(['interior'],'suv','Detailcenter','').total,status:'Afgerond'},
 {id:'AW-1044',owner:'other-demo',name:'Sam Voorbeeld',email:'sam@example.be',phone:'0400 00 00 02',vehicle:'Bestelwagen',vehicleId:'large',services:['2 stappen polijsten'],date:today,time:'09:00',location:'Detailcenter',price:quoteFor(['polish-2'],'large','Detailcenter','').total,status:'In behandeling'},
 {id:'AW-1045',owner:demoCustomer,name:'Alex Demo',email:'alex@example.be',phone:'0400 00 00 00',vehicle:'Voorbeeld SUV',vehicleId:'suv',services:['Ruiten coating'],date:shifted(5),time:'14:00',location:'Detailcenter',price:quoteFor(['glass'],'suv','Detailcenter','').total,status:'Aangevraagd'},
 ];
}
export function ownAppointments(rows:Appointment[],owner:string){return rows.filter(r=>r.owner===owner)}
export function cancelOwn(rows:Appointment[],owner:string,id:string){return rows.map(r=>r.id===id&&r.owner===owner&&r.status!=='Afgerond'?{...r,status:'Geannuleerd' as const}:r)}
export type Promotion={id:string;name:string;discount:number;start:string;end:string;services:string[];active:boolean;reference:number};
export function promotionState(p:Promotion,today:string){return today>p.end?'Verlopen':!p.active?'Inactief':today<p.start?'Gepland':'Actief'}
export function validPromotion(p:Promotion){return p.name.trim()!==''&&p.discount>0&&p.discount<=100&&dateSchema.safeParse(p.start).success&&dateSchema.safeParse(p.end).success&&p.end>=p.start&&p.services.length>0&&!p.services.some(s=>['Essential','Comfort','Exterieur','Compleet','Premium'].includes(s))&&p.reference>=0}
export type Block={id:string;start:string;end:string;time:string;reason:string};
export function isBlocked(blocks:Block[],date:string,time:string){return blocks.some(b=>date>=b.start&&date<=b.end&&(!b.time||b.time===time))}
export type GalleryItem={id:string;url:string;title:string;category:string;kind:string;afterUrl?:string};
export const initialGallery:GalleryItem[]=[{id:'g1',url:media.wash,title:'Handwas',category:'Carwash',kind:'Sfeerbeeld'},{id:'g2',url:media.detail,title:'Lakcorrectie',category:'Detailing',kind:'Sfeerbeeld'},{id:'g3',url:media.hero,title:'Glans',category:'Detailing',kind:'Sfeerbeeld'}];

export const initialProfile={name:'Alex Demo',email:'alex@example.be',phone:'0400 00 00 00',vehicle:'Voorbeeld SUV'};
export const initialSettings={phone:'0484 46 11 66',whatsapp:'0470 56 40 63',address:'Raapstraat 34, 9100 Sint-Niklaas',headline:'Carwash zonder afspraak. Detailing op maat.',intro:'Carwash in Sint-Niklaas en exclusieve detailing in het Detailcenter of op locatie.',kilometers:'10',notify:true,hours:{Maandag:'09:00–19:00',Dinsdag:'09:00–19:00',Woensdag:'09:00–19:00',Donderdag:'09:00–19:00',Vrijdag:'09:00–19:00',Zaterdag:'09:00–19:00',Zondag:'09:00–18:00'}};
export const demoRevenue=[{label:'jul',value:1800},{label:'aug',value:2300},{label:'sep',value:1950},{label:'okt',value:3100},{label:'nov',value:2600},{label:'dec',value:3500}];

export type TravelZone={id:string;name:string;areas:string;fee:number;active:boolean;order:number};
export const initialTravelZones:TravelZone[]=[
 {id:'local',name:'Tot 10 km',areas:'9100 Sint-Niklaas',fee:0,active:true,order:1},
 {id:'waasland',name:'Waasland',areas:'9100–9190',fee:15,active:true,order:2},
 {id:'cities',name:'Stadszone',areas:'2000–2199 Antwerpen · 9000–9099 Gent · 9300–9399 Aalst · 2800–2899 Mechelen',fee:30,active:true,order:3},
 {id:'central',name:'Brussel en Leuven',areas:'1000–1299 Brussel · 3000–3099 Leuven',fee:45,active:true,order:4},
 {id:'coast',name:'Kust',areas:'8000–8999 · Brugge · Knokke-Heist · Oostende',fee:60,active:true,order:5},
];

export type EnquiryType='Contactformulier'|'Bedrijfsofferte'|'Cadeaubonaanvraag';
export type Enquiry={id:string;type:EnquiryType;name:string;email:string;phone:string;subject:string;message:string;received:string;status:'Nieuw'|'In behandeling'|'Beantwoord'};
export const initialEnquiries:Enquiry[]=[
 {id:'AV-207',type:'Contactformulier',name:'Nora Voorbeeld',email:'nora@example.be',phone:'0400 10 00 00',subject:'Vraag over hondenharen',message:'Fictieve vraag over een dieptereiniging van de achterbank en koffer.',received:'2026-12-13 09:20',status:'Nieuw'},
 {id:'AV-206',type:'Bedrijfsofferte',name:'Atelier Demo',email:'offerte@example.be',phone:'0400 10 00 01',subject:'Vier bestelwagens',message:'Fictieve aanvraag voor een maandelijkse reiniging van vier bedrijfswagens.',received:'2026-12-12 16:45',status:'In behandeling'},
 {id:'AV-205',type:'Cadeaubonaanvraag',name:'Milan Test',email:'milan@example.be',phone:'0400 10 00 02',subject:'Cadeaubon van €75',message:'Fictieve aanvraag met een persoonlijke boodschap voor de ontvanger.',received:'2026-12-12 11:10',status:'Nieuw'},
];
