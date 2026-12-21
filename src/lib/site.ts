// Central business information for the public website. Every page, the footer, structured data
// and the contact links and the e-mail templates (backend) read from here, so a later API or CMS only has to replace this module.

export const SITE_URL = "https://autowascenter.be";

export const business = {
  name: "Autowascenter",
  tagline: "Premium carwash & detailing",
  street: "Raapstraat 34",
  postcode: "9100",
  city: "Sint-Niklaas",
  country: "België",
  countryCode: "BE",
  vat: "BE 1012.380.981",
  phone: { display: "0484 46 11 66", e164: "+32484461166" },
  whatsapp: { display: "0470 56 40 63", e164: "+32470564063" },
  email: "info@autowascenter.be",
  instagram: { handle: "@autowascenter", url: "https://www.instagram.com/autowascenter/" },
} as const;

export const addressLine = `${business.street}, ${business.postcode} ${business.city}`;

/** Opening hours as published by the owner. `days` uses schema.org day names for structured data. */
export const openingHours = [
  {
    label: "Maandag – zaterdag",
    opens: "09:00",
    closes: "19:00",
    days: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
  },
  { label: "Zondag", opens: "09:00", closes: "18:00", days: ["Sunday"] },
] as const;

const mapsQuery = encodeURIComponent(`${business.name} ${addressLine}`);
export const links = {
  tel: `tel:${business.phone.e164}`,
  whatsapp: `https://wa.me/${business.whatsapp.e164.slice(1)}`,
  mail: `mailto:${business.email}`,
  maps: `https://www.google.com/maps/search/?api=1&query=${mapsQuery}`,
  mapsEmbed: `https://maps.google.com/maps?q=${encodeURIComponent(addressLine)}&output=embed`,
  // The Google Maps listing shows the public reviews and the "write a review" action.
  reviews: `https://www.google.com/maps/search/?api=1&query=${mapsQuery}`,
} as const;

export const navigation = [
  { to: "/carwash", label: "Carwash" },
  { to: "/exclusieve-detailing", label: "Exclusieve detailing" },
  { to: "/detailing", label: "Op locatie" },
  { to: "/bedrijven", label: "Bedrijven" },
  { to: "/cadeaubon", label: "Cadeaubon" },
  { to: "/over-ons", label: "Over ons" },
  { to: "/contact", label: "Contact" },
] as const;

export function absoluteUrl(path: string) {
  return new URL(path, SITE_URL).toString();
}

export type MessageField = readonly [label: string, value: string];

/**
 * WhatsApp contact link with a prefilled text; the visitor sends it themselves. Forms never use
 * it to submit: since F4.5 they post to the API (src/lib/public-api.ts).
 */
export function whatsappUrl(text: string) {
  return `${links.whatsapp}?text=${encodeURIComponent(text)}`;
}

/** schema.org AutoWash description of the business, for the home and contact pages. */
export function localBusinessJsonLd(imagePath: string) {
  return {
    "@context": "https://schema.org",
    "@type": "AutoWash",
    "@id": `${SITE_URL}/#business`,
    name: business.name,
    url: SITE_URL,
    telephone: business.phone.e164,
    email: business.email,
    image: absoluteUrl(imagePath),
    vatID: business.vat,
    address: {
      "@type": "PostalAddress",
      streetAddress: business.street,
      postalCode: business.postcode,
      addressLocality: business.city,
      addressCountry: business.countryCode,
    },
    openingHoursSpecification: openingHours.map((h) => ({
      "@type": "OpeningHoursSpecification",
      dayOfWeek: h.days,
      opens: h.opens,
      closes: h.closes,
    })),
    sameAs: [business.instagram.url],
  };
}
