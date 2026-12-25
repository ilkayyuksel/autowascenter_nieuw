import { absoluteUrl } from './site';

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

// The logo and icons, derived from src/assets/logo.png (trimmed; the light variant has white
// lettering; small icons show only the polisher, which stays legible at 16-48 px). Hashed like
// `media`; /favicon.ico at the site root is the same 16/32/48 px icon for browsers that ask for it.
export const brand = {
  /** Logo from src/assets/logo.png, trimmed, 640×322: dark lettering for light backgrounds. */
  logo: '/media/autowascenter-logo.dc0fac01.webp',
  /** Same logo with white lettering, for dark backgrounds (footer, admin sidebar, gift card). */
  logoLight: '/media/autowascenter-logo-light.31ed6af9.webp',
  /** Raster PNG of the logo for structured data (schema.org `logo`). */
  logoPng: '/media/autowascenter-logo.cde3072a.png',
  /** Square icons: 32 px favicon (the polisher from the logo), 180 apple-touch, 192/512 manifest. */
  icon32: '/media/autowascenter-icon-32.3be4babd.png',
  icon180: '/media/autowascenter-icon-180.4e45eb5b.png',
  icon192: '/media/autowascenter-icon-192.61d8b8da.png',
  icon512: '/media/autowascenter-icon-512.a0655255.png',
};
/** Intrinsic size of `brand.logo` and `brand.logoLight` (for width/height, no layout shift). */
export const logoSize = { width: 640, height: 322 } as const;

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
/** Carwash conditions from the owner's price board. Amounts are euro, including VAT. */
export const carwashTerms = {
  sevenSeatSurcharge: 5,
  heavySoilingFrom: 25,
  freeExteriorWash: 11,
};
export const carwashIncluded = ['Wax bij elke wasbeurt', 'Deurstijlen gereinigd', 'Zonder reservatie', 'Prijzen inclusief btw'] as const;
export function validBookingDate(value: string, today: string) { return Boolean(value) && value >= today; }

export type HeadOptions = {
  /** Site-relative path of the page; becomes the canonical URL and og:url. */
  path: string;
  /** Site-relative image path for social previews. Defaults to the hero image. */
  image?: string;
  noindex?: boolean;
  jsonLd?: object[];
};
export function pageHead(title: string, description: string, options: HeadOptions) {
  const fullTitle = `${title} | Autowascenter`;
  const url = absoluteUrl(options.path);
  const image = absoluteUrl(options.image ?? media.hero);
  return {
    meta: [
      { title: fullTitle },
      { name: 'description', content: description },
      ...(options.noindex ? [{ name: 'robots', content: 'noindex,nofollow' }] : []),
      { property: 'og:title', content: fullTitle },
      { property: 'og:description', content: description },
      { property: 'og:type', content: 'website' },
      { property: 'og:url', content: url },
      { property: 'og:image', content: image },
      { property: 'og:locale', content: 'nl_BE' },
      { property: 'og:site_name', content: 'Autowascenter' },
      { name: 'twitter:card', content: 'summary_large_image' },
      { name: 'twitter:image', content: image },
    ],
    links: [{ rel: 'canonical', href: url }],
    scripts: (options.jsonLd ?? []).map((data) => ({ type: 'application/ld+json', children: JSON.stringify(data) })),
  };
}
