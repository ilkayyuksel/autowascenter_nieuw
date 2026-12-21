// Published business information (F1) and the static site structure. Since F4.7 the website shows
// the live values from PostgreSQL (`business_settings`, `opening_hours`) through
// src/lib/site-info.ts; the values below are the catalogue seed (backend/src/db/seed-catalog.ts),
// the e-mail templates' footer, and the website's fallback for contact details when the API is
// briefly unreachable. Name, tagline and Instagram are not in the database.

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
