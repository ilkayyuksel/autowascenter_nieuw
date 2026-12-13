import { euros, priceFor, services, zones, type Service } from '@/lib/booking';
const interiorRows=[['Stadswagen / compact','compact'],['SUV / crossover','suv'],['Grote SUV / bestelwagen','large']] as const;
const groups:{title:string;note?:string;items:Service[]}[]=[
 {title:'Dieptereiniging exterieur',items:services.filter(s=>s.id==='exterior')},
 {title:'Extra behandelingen',note:'Op locatie alleen samen met een andere exclusieve dienst.',items:services.filter(s=>s.category==='Extra behandelingen')},
 {title:'Polijsten',note:'Vanafprijzen: grootte en staat van de lak bepalen de behandeling.',items:services.filter(s=>s.polish&&!s.coating)},
 {title:'Keramische coating',note:'Op locatie alleen in een overdekte, stofvrije garage.',items:services.filter(s=>s.coating)},
];
const show=(s:Service,loc:'Detailcenter'|'Op locatie')=>{const p=priceFor(s,'compact',loc);return p===null?'Op aanvraag':`${s.from?'Vanaf ':''}${euros(p)}`};
export function DetailPriceBoard(){return <section className="section detail-prices" id="prijzen"><div className="container"><div className="section-heading"><div><span className="eyebrow">TARIEVEN · INCLUSIEF BTW</span><h2>Exclusieve detailing.<br/>Twee manieren.</h2></div><p>Volgens ons prijsbord. Op locatie geldt een minimum<br/>van €150 aan diensten, exclusief verplaatsing.</p></div>
<div className="price-board"><div className="price-board-head"><span>Behandeling</span><span>In ons Detailcenter</span><span>Op locatie</span></div>
<div className="price-group"><h3>Dieptereiniging interieur</h3>{interiorRows.map(([label,id])=><div className="price-row" key={id}><span>{label}</span><strong>{euros(priceFor(services[0]!,id,'Detailcenter')??0)}</strong><strong>{euros(priceFor(services[0]!,id,'Op locatie')??0)}</strong></div>)}</div>
{groups.map(g=><div className="price-group" key={g.title}><h3>{g.title}</h3>{g.note&&<p>{g.note}</p>}{g.items.map(s=><div className="price-row" key={s.id}><span>{s.name}</span><strong>{show(s,'Detailcenter')}</strong><strong>{show(s,'Op locatie')}</strong></div>)}</div>)}</div>
<div className="zone-band"><div><span className="eyebrow">VERPLAATSING OP LOCATIE</span><p>Afzonderlijke toeslag. Telt niet mee voor het minimum van €150.</p></div><ul>{zones.map(z=><li key={z.id}><span>{z.name}</span><strong>{z.fee===0?'Gratis':euros(z.fee)}</strong></li>)}</ul></div>
<p className="example-note">Caravans en mobilhomes: op aanvraag. Geen voorschot en geen online betaling; je betaalt na de behandeling.</p></div></section>}
