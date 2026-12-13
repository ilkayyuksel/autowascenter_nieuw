export type BookingLocation = 'Detailcenter' | 'Op locatie';
export const vehicles = [
 {id:'compact',name:'Stadswagen / compact'},
 {id:'suv',name:'SUV / crossover'},
 {id:'large',name:'Grote SUV / bestelwagen'},
 {id:'camper',name:'Caravan / mobilhome'},
] as const;
export type VehicleId = typeof vehicles[number]['id'];
export type Service = {id:string;name:string;category:'Dieptereiniging'|'Extra behandelingen'|'Polijsten en coating';base:number;onLocation:number;from:boolean;coating:boolean;polish:boolean;onRequest?:boolean};
export const services:Service[] = [
 {id:'interior',name:'Diep clean interieur',category:'Dieptereiniging',base:149,onLocation:165,from:false,coating:false,polish:false},
 {id:'exterior',name:'Diep clean exterieur',category:'Dieptereiniging',base:79,onLocation:89,from:false,coating:false,polish:false},
 {id:'seats',name:'Zetels dieptereiniging',category:'Extra behandelingen',base:69,onLocation:79,from:false,coating:false,polish:false},
 {id:'engine',name:'Motorruimte reinigen',category:'Extra behandelingen',base:55,onLocation:59,from:true,coating:false,polish:false},
 {id:'odour',name:'Interieur ontgeuren',category:'Extra behandelingen',base:69,onLocation:75,from:false,coating:false,polish:false},
 {id:'residue',name:'Stickers, lijmresten en veel hondenharen verwijderen',category:'Extra behandelingen',base:0,onLocation:0,from:false,coating:false,polish:false,onRequest:true},
 {id:'polish-1',name:'1 stap polijsten',category:'Polijsten en coating',base:299,onLocation:329,from:true,coating:false,polish:true},
 {id:'polish-1-coat',name:'1 stap polijsten + coating',category:'Polijsten en coating',base:549,onLocation:599,from:true,coating:true,polish:true},
 {id:'polish-2',name:'2 stappen polijsten',category:'Polijsten en coating',base:499,onLocation:549,from:true,coating:false,polish:true},
 {id:'polish-2-coat',name:'2 stappen polijsten + coating',category:'Polijsten en coating',base:799,onLocation:879,from:true,coating:true,polish:true},
 {id:'polish-3',name:'3 stappen polijsten',category:'Polijsten en coating',base:699,onLocation:769,from:true,coating:false,polish:true},
 {id:'polish-3-coat',name:'3 stappen polijsten + coating',category:'Polijsten en coating',base:999,onLocation:1099,from:true,coating:true,polish:true},
 {id:'wheels',name:'Velgen coating',category:'Polijsten en coating',base:249,onLocation:275,from:false,coating:true,polish:false},
 {id:'glass',name:'Ruiten coating',category:'Polijsten en coating',base:59,onLocation:65,from:true,coating:true,polish:false},
];
export const zones = [
 {id:'local',name:'Tot 10 km',fee:0}, {id:'waasland',name:'Waasland',fee:15},
 {id:'cities',name:'Antwerpen, Gent, Aalst en Mechelen',fee:30},
 {id:'central',name:'Brussel en Leuven',fee:45},
 {id:'coast',name:'Kust, Brugge, Knokke-Heist en Oostende',fee:60},
] as const;
export type ZoneId = typeof zones[number]['id'];
/** Municipalities whose zone the owner set explicitly; they take precedence over the postcode ranges below. */
export const municipalityZones:Record<string,ZoneId>={
 '9200':'cities','9830':'cities','9840':'cities','2930':'cities','2900':'cities','2950':'cities','3080':'cities','1640':'cities','1180':'cities',
};
export function suggestZone(postcode:string):ZoneId|'' {
 if (!/^\d{4}$/.test(postcode)) return '';
 const fixed=municipalityZones[postcode]; if(fixed)return fixed;
 const n=Number(postcode);
 if(n===9100)return 'local';
 if(n>=9100&&n<=9190)return 'waasland';
 if((n>=2000&&n<2200)||(n>=2800&&n<2900)||(n>=9000&&n<9100)||(n>=9300&&n<9400))return 'cities';
 if((n>=1000&&n<1300)||(n>=3000&&n<3100))return 'central';
 if(n>=8000&&n<9000)return 'coast';
 return '';
}
export function priceFor(service:Service,vehicle:VehicleId,location:BookingLocation):number|null {
 if(service.onRequest||vehicle==='camper')return null;
 if(service.id==='interior'){
  const prices={compact:[149,165],suv:[179,199],large:[209,229]} as const;
  return prices[vehicle][location==='Detailcenter'?0:1];
 }
 return location==='Detailcenter'?service.base:service.onLocation;
}
export function toggleService(ids:string[],id:string):string[]{
 if(ids.includes(id))return ids.filter(i=>i!==id);
 const chosen=services.find(s=>s.id===id);
 return [...(chosen?.polish?ids.filter(i=>!services.find(s=>s.id===i)?.polish):ids),id];
}
export function quoteFor(ids:string[],vehicle:VehicleId,location:BookingLocation,zone:ZoneId|''){
 const lines=services.filter(s=>ids.includes(s.id)).map(s=>({service:s,price:priceFor(s,vehicle,location)}));
 const subtotal=lines.reduce((sum,l)=>sum+(l.price??0),0);
 const fee=location==='Op locatie'?(zones.find(z=>z.id===zone)?.fee??0):0;
 return {lines,subtotal,fee,total:subtotal+fee,onRequest:lines.some(l=>l.price===null),from:lines.some(l=>l.service.from)};
}
export function serviceErrors(ids:string[],vehicle:VehicleId,location:BookingLocation,garage:boolean){
 const q=quoteFor(ids,vehicle,location,''); const errors:string[]=[];
 if(!q.lines.length)errors.push('Kies minstens één exclusieve dienst.');
 if(location==='Op locatie'){
  if(q.lines.length&&q.lines.every(l=>l.service.category==='Extra behandelingen'))errors.push('Extra behandelingen op locatie kunnen alleen samen met een andere exclusieve dienst.');
  if(q.lines.some(l=>l.service.coating)&&!garage)errors.push('Coating op locatie vereist een overdekte, stofvrije garage. Bevestig dat deze beschikbaar is.');
  if(!q.onRequest&&q.lines.length&&q.subtotal<150)errors.push(`Minimumopdracht op locatie: €150 aan diensten, exclusief verplaatsing. Voeg nog €${150-q.subtotal} aan diensten toe.`);
 }
 return errors;
}
export function dateKey(date:Date){return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;}
export function availableSlots(date:string){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(date))return [];
 const day=new Date(date+'T12:00:00').getDate();
 if(day%7===0)return [];
 return day%2===0?['09:00','13:00','15:30']:['10:00','13:30','16:00'];
}
/** Euro amount in Belgian notation; whole amounts without cents (€ 20), others with two decimals (€ 72,50). */
export const euros=(n:number)=>new Intl.NumberFormat('nl-BE',{style:'currency',currency:'EUR',minimumFractionDigits:Number.isInteger(n)?0:2,maximumFractionDigits:2}).format(n);

/** Duration in minutes per service, vehicle category and optionally location. Empty until the owner supplies real durations. */
export type LocationDurations=Partial<Record<BookingLocation,number>>;
export type DurationTable=Partial<Record<string,Partial<Record<VehicleId,number|LocationDurations>>>>;
export const serviceDurations:DurationTable={};
export function durationFor(serviceId:string,vehicle:VehicleId,table:DurationTable=serviceDurations,location?:BookingLocation):number|null{
 const configured=table[serviceId]?.[vehicle];
 const value=typeof configured==='number'?configured:location?configured?.[location]:configured?.Detailcenter??configured?.['Op locatie'];
 return typeof value==='number'&&Number.isInteger(value)&&value>0&&value<=1440?value:null;
}
export function totalDuration(ids:string[],vehicle:VehicleId,table:DurationTable=serviceDurations,location?:BookingLocation):number|null{if(!ids.length)return null;let sum=0;for(const id of ids){const d=durationFor(id,vehicle,table,location);if(d===null)return null;sum+=d;}return sum;}
export function formatDuration(minutes:number|null):string{
 if(minutes===null)return 'Duur niet ingesteld';
 const hours=Math.floor(minutes/60);const rest=minutes%60;
 return hours?`${hours} u${rest?` ${rest} min`:''}`:`${rest} min`;
}
export function outsideServiceArea(postcode:string){return /^\d{4}$/.test(postcode)&&suggestZone(postcode)==='';}
