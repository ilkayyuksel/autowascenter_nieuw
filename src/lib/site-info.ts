/**
 * Public business details and opening hours for the website (F4.7), built from the API answers
 * (`GET /api/v1/business`, `GET /api/v1/opening-hours`, managed in the admin via
 * `business_settings` and `opening_hours`).
 *
 * Contact details and opening hours are not prices: when the API is briefly unreachable the
 * website keeps working with the published values in src/lib/site.ts, so a visitor can still call
 * or find the address. `live` says which source was used. Prices, services and zones have no such
 * fallback (src/lib/booking.ts).
 */
import {
  SITE_URL,
  absoluteUrl,
  business as publishedBusiness,
  openingHours as publishedHours,
} from "./site.ts";
import {
  siteDataFromMatches,
  type PublicBusiness,
  type PublicOpeningHours,
} from "./public-site.ts";
import { brand } from "./autowas.ts";

export type PhoneNumber = { display: string; e164: string };
export type BusinessInfo = {
  name: string;
  tagline: string;
  street: string;
  postcode: string;
  city: string;
  country: string;
  countryCode: string;
  vat: string;
  phone: PhoneNumber;
  whatsapp: PhoneNumber;
  email: string;
  instagram: { handle: string; url: string };
};
export type OpeningHoursGroup = {
  label: string;
  opens: string;
  closes: string;
  closed: boolean;
  /** schema.org day names for structured data. */
  days: string[];
};
export type SiteLinks = {
  tel: string;
  whatsapp: string;
  mail: string;
  maps: string;
  mapsEmbed: string;
  reviews: string;
};
export type SiteInfo = {
  business: BusinessInfo;
  addressLine: string;
  links: SiteLinks;
  openingHours: OpeningHoursGroup[];
  live: { business: boolean; openingHours: boolean };
};

/**
 * Display form of a Belgian number in E.164 (+32…): mobile "0484 46 11 66", otherwise grouped in
 * twos after the zone. Anything else (an admin typed it differently) is shown as entered.
 */
export function phoneNumber(value: string): PhoneNumber {
  const compact = value.replace(/[\s./()-]/g, "");
  const e164 = /^\+\d{8,15}$/.test(compact)
    ? compact
    : /^0\d{8,9}$/.test(compact)
      ? `+32${compact.slice(1)}`
      : null;
  if (!e164) return { display: value.trim(), e164: compact.replace(/[^\d+]/g, "") };
  if (!e164.startsWith("+32")) return { display: e164, e164 };
  const national = `0${e164.slice(3)}`;
  const pairs = (digits: string) => digits.match(/.{1,2}/g)?.join(" ") ?? digits;
  const display =
    national.length === 10
      ? `${national.slice(0, 4)} ${pairs(national.slice(4))}`
      : /^0[2349]/.test(national)
        ? `${national.slice(0, 2)} ${national.slice(2, 5)} ${pairs(national.slice(5))}`
        : `${national.slice(0, 3)} ${national.slice(3, 5)} ${pairs(national.slice(5))}`;
  return { display, e164 };
}

const dutchDays = [
  "",
  "maandag",
  "dinsdag",
  "woensdag",
  "donderdag",
  "vrijdag",
  "zaterdag",
  "zondag",
];
const schemaDays = [
  "",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * Consecutive weekdays with the same hours become one line: "Maandag – zaterdag 09:00–19:00".
 * A weekday without a row is not shown (not configured is not "closed").
 */
export function groupOpeningHours(weekly: PublicOpeningHours["weekly"]): OpeningHoursGroup[] {
  const days = [...weekly].sort((a, b) => a.weekday - b.weekday);
  const groups: { from: number; to: number; closed: boolean; opens: string; closes: string }[] = [];
  for (const d of days) {
    const opens = d.closed ? "" : (d.opensAt ?? "");
    const closes = d.closed ? "" : (d.closesAt ?? "");
    const last = groups.at(-1);
    if (
      last &&
      last.to === d.weekday - 1 &&
      last.closed === d.closed &&
      last.opens === opens &&
      last.closes === closes
    ) {
      last.to = d.weekday;
    } else {
      groups.push({ from: d.weekday, to: d.weekday, closed: d.closed, opens, closes });
    }
  }
  return groups.map((g) => ({
    label:
      g.from === g.to
        ? capital(dutchDays[g.from]!)
        : `${capital(dutchDays[g.from]!)} – ${dutchDays[g.to]}`,
    opens: g.opens,
    closes: g.closes,
    closed: g.closed,
    days: schemaDays.slice(g.from, g.to + 1),
  }));
}

export function linksFor(business: BusinessInfo): SiteLinks {
  const addressLine = `${business.street}, ${business.postcode} ${business.city}`;
  const mapsQuery = encodeURIComponent(`${business.name} ${addressLine}`);
  return {
    tel: `tel:${business.phone.e164}`,
    whatsapp: `https://wa.me/${business.whatsapp.e164.replace(/^\+/, "")}`,
    mail: `mailto:${business.email}`,
    maps: `https://www.google.com/maps/search/?api=1&query=${mapsQuery}`,
    mapsEmbed: `https://maps.google.com/maps?q=${encodeURIComponent(addressLine)}&output=embed`,
    // The Google Maps listing shows the public reviews and the "write a review" action.
    reviews: `https://www.google.com/maps/search/?api=1&query=${mapsQuery}`,
  };
}

/** Business details and opening hours from the API, or the published values when unavailable. */
export function buildSiteInfo(
  business: PublicBusiness | null,
  hours: PublicOpeningHours | null,
): SiteInfo {
  const info: BusinessInfo = business
    ? {
        ...publishedBusiness,
        street: business.address.street,
        postcode: business.address.postcode,
        city: business.address.city,
        vat: business.vatNumber,
        phone: phoneNumber(business.phone),
        whatsapp: phoneNumber(business.whatsapp),
        email: business.email,
      }
    : { ...publishedBusiness };
  const liveHours = hours && hours.weekly.length > 0 ? groupOpeningHours(hours.weekly) : null;
  return {
    business: info,
    addressLine: `${info.street}, ${info.postcode} ${info.city}`,
    links: linksFor(info),
    openingHours:
      liveHours ?? publishedHours.map((h) => ({ ...h, closed: false, days: [...h.days] })),
    live: { business: business !== null, openingHours: liveHours !== null },
  };
}

/** The published values (src/lib/site.ts): fallback and the basis for tests. */
export const publishedSiteInfo: SiteInfo = buildSiteInfo(null, null);

/** WhatsApp contact link with a prefilled text; the visitor sends it themselves. */
export function whatsappLink(links: SiteLinks, text: string) {
  return `${links.whatsapp}?text=${encodeURIComponent(text)}`;
}

/** Text of one opening-hours line: "09:00–19:00" or "Gesloten". */
export const hoursText = (h: OpeningHoursGroup) =>
  h.closed ? "Gesloten" : `${h.opens}–${h.closes}`;

/** schema.org AutoWash description of the business, for the home and contact pages. */
export function localBusinessJsonLd(info: SiteInfo, imagePath: string) {
  const { business } = info;
  return {
    "@context": "https://schema.org",
    "@type": "AutoWash",
    "@id": `${SITE_URL}/#business`,
    name: business.name,
    url: SITE_URL,
    telephone: business.phone.e164,
    email: business.email,
    image: absoluteUrl(imagePath),
    logo: absoluteUrl(brand.logoPng),
    vatID: business.vat,
    address: {
      "@type": "PostalAddress",
      streetAddress: business.street,
      postalCode: business.postcode,
      addressLocality: business.city,
      addressCountry: business.countryCode,
    },
    openingHoursSpecification: info.openingHours
      .filter((h) => !h.closed)
      .map((h) => ({
        "@type": "OpeningHoursSpecification",
        dayOfWeek: h.days,
        opens: h.opens,
        closes: h.closes,
      })),
    sameAs: [business.instagram.url],
  };
}

/** Site info for a route `head` (JSON-LD): from the root match's data. */
export function siteInfoFromMatches(matches: readonly { loaderData?: unknown }[]): SiteInfo {
  const site = siteDataFromMatches(matches);
  return buildSiteInfo(
    site?.business.status === "ok" ? site.business.data : null,
    site?.openingHours.status === "ok" ? site.openingHours.data : null,
  );
}

const shortDays = ["", "ma", "di", "wo", "do", "vr", "za", "zo"];
const dayNumber = (schemaDay: string) => schemaDays.indexOf(schemaDay);

/** One-line summary for the top bar: "Ma – za 09:00 – 19:00 · Zo 09:00 – 18:00". */
export function shortHours(groups: readonly OpeningHoursGroup[]) {
  return groups
    .map((g) => {
      const first = shortDays[dayNumber(g.days[0] ?? "")] ?? "";
      const last = shortDays[dayNumber(g.days.at(-1) ?? "")] ?? "";
      const days = capital(first === last ? first : `${first} – ${last}`);
      return `${days} ${g.closed ? "gesloten" : `${g.opens} – ${g.closes}`}`;
    })
    .join(" · ");
}

/** True when every weekday has opening hours (the "Elke dag open" claim). */
export const openEveryDay = (groups: readonly OpeningHoursGroup[]) =>
  groups.filter((g) => !g.closed).reduce((n, g) => n + g.days.length, 0) === 7;
