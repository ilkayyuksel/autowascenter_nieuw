// Self-hosted WebP copies of the original Lovable uploads (src/assets/*.asset.json), served from
// public/media. The short hash (first 8 hex of the file's SHA-256) lets them be cached as
// immutable (nitro.config.ts): replacing an image means a new file name, never overwriting one.
export const media = {
  hero: '/media/autowas-hero.9b04a305.webp',
  detail: '/media/autowas-detail.e738b2da.webp',
  wash: '/media/autowas-wash.8e85e69d.webp',
  interior: '/media/autowas-interior.c58bb57f.webp',
  coating: '/media/autowas-coating.768b8208.webp',
};
export const formulas = [
 {name:'Exterieur',subtitle:'Een verzorgde buitenkant.',items:['Voorwas met inwerktijd','Handwas met shampoo','Velgen met aparte spons','Deurstijlen gereinigd','Wax en met de hand gedroogd','Banden geblonken']},
 {name:'Compleet',subtitle:'Binnen en buiten verzorgd.',items:['Alles van Exterieur','Stofzuigen, ook de koffer','Zetels, panelen en dashboard','Ruiten binnenzijde en B-stijlen','Matten uitgeblazen en gewassen']},
 {name:'Premium',subtitle:'Extra aandacht voor het interieur.',items:['Alles van Compleet','Perslucht en borstels in alle naden','Roosters, console en zetelrails','Matten grondig gereinigd','Kunststof UV-verzorgd','Gratis geurtje naar keuze']},
];
export const carwashPrices = [
 {name:'Stadswagen / compact',example:'Polo, Clio, Yaris, Golf, A3, 1-reeks',prices:[20,30,40],from:false},
 {name:'SUV / crossover',example:'X1, X3, GLC, Tiguan, Q3, Q5',prices:[22,35,45],from:false},
 {name:'Grote SUV / premium',example:'X5, X7, Q7, Q8, Range Rover Sport',prices:[25,38,48],from:false},
 {name:'Kleine bestelwagen',example:'Caddy, Berlingo, Partner',prices:[20,30,null],from:false},
 {name:'Middelgrote bestelwagen',example:'Transit Custom, Vito, Trafic',prices:[25,35,null],from:false},
 {name:'Grote bestelwagen',example:'Sprinter, Crafter, Master · Compleet = cockpit',prices:[35,55,null],from:false},
 {name:'Caravan / camper',example:'Buitenzijde',prices:[49,null,null],from:true},
];
export const serviceRules = {
  carwash: { appointmentRequired: false, locations: ['Vestiging'] },
  detailing: { appointmentRequired: true, locations: ['Detailcenter', 'Op locatie'] },
};
export function validBookingDate(value: string, today: string) { return Boolean(value) && value >= today; }
export function pageHead(title: string, description: string, image?: string) {
  return { meta: [
    { title: `${title} | Autowascenter` }, { name: 'description', content: description },
    { property: 'og:title', content: `${title} | Autowascenter` }, { property: 'og:description', content: description },
    { property: 'og:type', content: 'website' }, { name: 'twitter:card', content: 'summary_large_image' },
    ...(image?.startsWith('https://') ? [{ property: 'og:image', content: image }, { name: 'twitter:image', content: image }] : []),
  ] };
}
