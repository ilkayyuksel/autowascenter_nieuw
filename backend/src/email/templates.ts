/**
 * Transactional e-mail templates (F4.5): Dutch, in the Autowascenter house style (dark navy, blue,
 * white), responsive HTML with a plain-text version. No external images, fonts or tracking.
 *
 * Every value from a form passes through `escapeHtml` before it reaches HTML; the plain-text
 * version needs no escaping. Subjects pass through `headerText`, which removes line breaks and
 * control characters, so no form value can add a mail header.
 */
import { business } from "../../../src/lib/site.ts";
import type { EmailTemplate } from "../db/schema/email.ts";

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

export interface EnquiryEmailData {
  type: "contact" | "business_quote" | "gift_card";
  reference: string;
  name: string;
  email: string;
  phone: string | null;
  subject: string;
  message: string | null;
  details: Record<string, unknown>;
  createdAt: Date;
}

export interface BookingEmailData {
  reference: string;
  createdAt: Date;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  notes: string | null;
  location: "detailcenter" | "on_site";
  postcode: string | null;
  street: string | null;
  city: string | null;
  coveredGarage: boolean | null;
  vehicleName: string;
  vehicleMakeModel: string | null;
  items: { name: string; role: "main" | "extra"; priceKind: string; amountCents: number | null }[];
  travelZone: string | null;
  travelFeeCents: number;
  priceKind: "exact" | "from" | "on_request";
  totalCents: number | null;
  preferredDate: string;
  alternativeDate: string | null;
  preferredPeriod: "morning" | "afternoon" | "no_preference";
  /** F4.16: the start time reserved at submission (null for a request without a slot). */
  reservedStartAt?: Date | null;
  reservedEndAt?: Date | null;
}

const htmlEscapes: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
  "`": "&#96;",
};

export function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"'`]/g, (c) => htmlEscapes[c] ?? c);
}

/** One header line: no CR/LF or other control characters, whitespace collapsed, bounded. */
export function headerText(value: string, max = 150): string {
  let clean = "";
  for (const char of value) {
    const code = char.charCodeAt(0);
    clean += code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029 ? " " : char;
  }
  clean = clean.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

const euroFormat = new Intl.NumberFormat("nl-BE", { style: "currency", currency: "EUR" });
export const euros = (cents: number) => euroFormat.format(cents / 100);

const dateFormat = new Intl.DateTimeFormat("nl-BE", {
  weekday: "long",
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
/** YYYY-MM-DD as "maandag 12 januari 2027" (a calendar date, no time zone shift). */
export const longDate = (iso: string) => dateFormat.format(new Date(`${iso}T00:00:00Z`));

const timestampFormat = new Intl.DateTimeFormat("nl-BE", {
  dateStyle: "long",
  timeStyle: "short",
  timeZone: "Europe/Brussels",
});
const sentAt = (moment: Date) => timestampFormat.format(moment);

const timeFormat = new Intl.DateTimeFormat("nl-BE", {
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Europe/Brussels",
});
const slotDateFormat = new Intl.DateTimeFormat("nl-BE", {
  weekday: "long",
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "Europe/Brussels",
});
/** "dinsdag 3 maart 2026, 09:00–11:00" in the business time zone. */
const slotText = (start: Date, end: Date) =>
  `${slotDateFormat.format(start)}, ${timeFormat.format(start)}–${timeFormat.format(end)}`;

const hasSlot = (b: BookingEmailData) => Boolean(b.reservedStartAt && b.reservedEndAt);

const periods = {
  morning: "Voormiddag",
  afternoon: "Namiddag",
  no_preference: "Geen voorkeur",
} as const;

const colors = {
  navy: "#0b1a33",
  blue: "#1f5eff",
  text: "#1b2536",
  muted: "#5b6575",
  line: "#e3e8f0",
  tint: "#f3f6fb",
};

type Row = readonly [label: string, value: string | null | undefined];

function rowsHtml(rows: readonly Row[]) {
  return rows
    .filter(([, value]) => value !== null && value !== undefined && value !== "")
    .map(
      ([label, value]) => `<tr>
<td style="padding:10px 12px 10px 0;border-bottom:1px solid ${colors.line};color:${colors.muted};font-size:14px;vertical-align:top;width:38%">${escapeHtml(label)}</td>
<td style="padding:10px 0;border-bottom:1px solid ${colors.line};color:${colors.text};font-size:14px;vertical-align:top;white-space:pre-wrap;word-break:break-word">${escapeHtml(value)}</td>
</tr>`,
    )
    .join("");
}

function rowsText(rows: readonly Row[]) {
  return rows
    .filter(([, value]) => value !== null && value !== undefined && value !== "")
    .map(([label, value]) => `${label}: ${value}`)
    .join("\n");
}

interface Layout {
  /** Short line above the title, e.g. "Interne melding". */
  label: string;
  title: string;
  /** Paragraphs of plain text (escaped here). */
  intro: string[];
  /** Highlighted notice, e.g. "not a confirmed appointment". */
  notice?: string;
  rows: readonly Row[];
  /** Free text block (message, notes), escaped and with preserved line breaks. */
  block?: { label: string; text: string } | null;
  outro?: string[];
}

function layoutHtml(l: Layout) {
  const paragraphs = (items: string[] = []) =>
    items
      .map(
        (p) =>
          `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:${colors.text};white-space:pre-line">${escapeHtml(p)}</p>`,
      )
      .join("");
  const notice = l.notice
    ? `<div style="margin:0 0 20px;padding:14px 16px;background:${colors.tint};border-left:4px solid ${colors.blue};font-size:15px;line-height:1.5;color:${colors.navy};font-weight:700">${escapeHtml(l.notice)}</div>`
    : "";
  const block = l.block
    ? `<p style="margin:22px 0 6px;font-size:13px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:${colors.muted}">${escapeHtml(l.block.label)}</p>
<div style="padding:14px 16px;background:${colors.tint};font-size:14px;line-height:1.6;color:${colors.text};white-space:pre-wrap;word-break:break-word">${escapeHtml(l.block.text)}</div>`
    : "";
  return `<!DOCTYPE html>
<html lang="nl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<title>${escapeHtml(l.title)}</title>
</head>
<body style="margin:0;padding:0;background:${colors.tint};font-family:Arial,Helvetica,sans-serif">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:${colors.tint}">
<tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background:#ffffff">
<tr><td style="background:${colors.navy};padding:22px 28px">
<span style="font-size:20px;font-weight:800;letter-spacing:.02em;color:#ffffff">AUTOWASCENTER</span><br>
<span style="font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:#a9b8d6">${escapeHtml(business.tagline)}</span>
</td></tr>
<tr><td style="height:4px;background:${colors.blue};font-size:0;line-height:0">&nbsp;</td></tr>
<tr><td style="padding:28px">
<p style="margin:0 0 8px;font-size:12px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:${colors.blue}">${escapeHtml(l.label)}</p>
<h1 style="margin:0 0 18px;font-size:24px;line-height:1.3;color:${colors.navy}">${escapeHtml(l.title)}</h1>
${notice}${paragraphs(l.intro)}
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-top:8px;border-collapse:collapse">${rowsHtml(l.rows)}</table>
${block}
<div style="margin-top:22px">${paragraphs(l.outro)}</div>
</td></tr>
<tr><td style="background:${colors.navy};padding:18px 28px;font-size:12px;line-height:1.6;color:#a9b8d6">
${escapeHtml(business.name)} · ${escapeHtml(business.street)}, ${escapeHtml(business.postcode)} ${escapeHtml(business.city)}<br>
${escapeHtml(business.phone.display)} · ${escapeHtml(business.email)} · btw ${escapeHtml(business.vat)}
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

function layoutText(l: Layout) {
  return [
    `AUTOWASCENTER · ${l.label}`,
    "",
    l.title,
    "",
    ...(l.notice ? [l.notice, ""] : []),
    ...l.intro.flatMap((p) => [p, ""]),
    rowsText(l.rows),
    ...(l.block ? ["", `${l.block.label}:`, l.block.text] : []),
    ...(l.outro?.length ? ["", ...l.outro.flatMap((p) => [p, ""])] : [""]),
    "--",
    `${business.name} · ${business.street}, ${business.postcode} ${business.city}`,
    `${business.phone.display} · ${business.email}`,
  ].join("\n");
}

function render(subject: string, layout: Layout): RenderedEmail {
  return { subject: headerText(subject), html: layoutHtml(layout), text: layoutText(layout) };
}

const customerOutro = [
  "Je hoeft niets meer te doen. Heb je nog een vraag? Antwoord gerust op deze e-mail of bel ons.",
  "Met vriendelijke groeten,\nAutowascenter",
];

function str(value: unknown): string {
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
}

// ---- Enquiries ---------------------------------------------------------------------------

export function renderEnquiry(
  template: Extract<
    EmailTemplate,
    `contact_${string}` | `business_quote_${string}` | `gift_card_${string}`
  >,
  e: EnquiryEmailData,
): RenderedEmail {
  const received = sentAt(e.createdAt);
  const d = e.details;
  switch (template) {
    case "contact_internal":
      return render(`Nieuwe contactaanvraag ${e.reference}: ${e.subject}`, {
        label: "Interne melding · contactformulier",
        title: "Nieuwe contactaanvraag",
        intro: [
          "Er kwam een nieuw bericht binnen via het contactformulier. Antwoord rechtstreeks op deze e-mail om de klant te bereiken.",
        ],
        rows: [
          ["Referentie", e.reference],
          ["Naam", e.name],
          ["E-mail", e.email],
          ["Telefoon", e.phone],
          ["Onderwerp", e.subject],
          ["Ontvangen", received],
        ],
        block: e.message ? { label: "Bericht", text: e.message } : null,
      });
    case "contact_confirmation":
      return render(`We hebben je bericht ontvangen (${e.reference})`, {
        label: "Ontvangstbevestiging",
        title: "Bedankt voor je bericht",
        intro: [
          `Beste ${e.name},`,
          "Wij hebben je bericht goed ontvangen en nemen contact met je op.",
        ],
        rows: [
          ["Referentie", e.reference],
          ["Onderwerp", e.subject],
          ["Ontvangen", received],
        ],
        block: e.message ? { label: "Je bericht", text: e.message } : null,
        outro: customerOutro,
      });
    case "business_quote_internal":
      return render(`Nieuwe offerteaanvraag ${e.reference}: ${str(d["company"])}`, {
        label: "Interne melding · bedrijven",
        title: "Nieuwe offerteaanvraag",
        intro: [
          "Een bedrijf vroeg een offerte aan via de website. Antwoord rechtstreeks op deze e-mail om de contactpersoon te bereiken.",
        ],
        rows: [
          ["Referentie", e.reference],
          ["Bedrijfsnaam", str(d["company"])],
          ["Contactpersoon", e.name],
          ["E-mail", e.email],
          ["Telefoon", e.phone],
          ["Aantal voertuigen", str(d["count"])],
          ["Type voertuigen", str(d["vehicle"])],
          [
            "Gewenste dienstverlening",
            Array.isArray(d["services"]) ? d["services"].map(str).join(", ") : "",
          ],
          ["Frequentie", str(d["frequency"])],
          ["Ontvangen", received],
        ],
        block: e.message ? { label: "Extra informatie", text: e.message } : null,
      });
    case "business_quote_confirmation":
      return render(`We hebben je offerteaanvraag ontvangen (${e.reference})`, {
        label: "Ontvangstbevestiging",
        title: "Bedankt voor je offerteaanvraag",
        intro: [
          `Beste ${e.name},`,
          "Wij hebben je offerteaanvraag ontvangen en bekijken je aanvraag. Je ontvangt een offerte op maat; daarvoor nemen we contact met je op.",
        ],
        rows: [
          ["Referentie", e.reference],
          ["Bedrijfsnaam", str(d["company"])],
          ["Aantal voertuigen", str(d["count"])],
          [
            "Gewenste dienstverlening",
            Array.isArray(d["services"]) ? d["services"].map(str).join(", ") : "",
          ],
          ["Frequentie", str(d["frequency"])],
          ["Ontvangen", received],
        ],
        outro: customerOutro,
      });
    case "gift_card_internal": {
      const amount = typeof d["amountCents"] === "number" ? euros(d["amountCents"]) : "";
      return render(`Nieuwe cadeaubonaanvraag ${e.reference}: ${amount}`, {
        label: "Interne melding · cadeaubon",
        title: "Nieuwe cadeaubonaanvraag",
        notice:
          "Aanvraag zonder betaling: er is niets betaald en er werd geen cadeauboncode aangemaakt.",
        intro: [
          "Neem contact op met de aanvrager voor betaling en levering. Antwoord rechtstreeks op deze e-mail.",
        ],
        rows: [
          ["Referentie", e.reference],
          ["Bedrag", amount],
          ["Voor (ontvanger)", str(d["recipient"])],
          ["Van (aanvrager)", e.name],
          ["E-mail", e.email],
          ["Telefoon", e.phone],
          ["Ontvangen", received],
        ],
        block: e.message ? { label: "Persoonlijke boodschap", text: e.message } : null,
      });
    }
    case "gift_card_confirmation": {
      const amount = typeof d["amountCents"] === "number" ? euros(d["amountCents"]) : "";
      return render(`We hebben je cadeaubonaanvraag ontvangen (${e.reference})`, {
        label: "Ontvangstbevestiging",
        title: "Je cadeaubonaanvraag is ontvangen",
        notice: "Dit is nog geen betaalde of aangemaakte cadeaubon.",
        intro: [
          `Beste ${e.name},`,
          "Wij hebben je aanvraag ontvangen. Dit is nog geen betaalde of aangemaakte cadeaubon. We nemen contact met je op om de betaling en de levering af te spreken; pas daarna is de cadeaubon geldig.",
        ],
        rows: [
          ["Referentie", e.reference],
          ["Gevraagd bedrag", amount],
          ["Voor", str(d["recipient"])],
          ["Ontvangen", received],
        ],
        block: e.message ? { label: "Persoonlijke boodschap", text: e.message } : null,
        outro: customerOutro,
      });
    }
  }
}

// ---- Booking requests --------------------------------------------------------------------

function bookingRows(b: BookingEmailData): Row[] {
  const main = b.items.filter((i) => i.role === "main");
  const extra = b.items.filter((i) => i.role === "extra");
  const line = (i: BookingEmailData["items"][number]) =>
    `${i.name} (${i.amountCents === null ? "op aanvraag" : `${i.priceKind === "from" ? "vanaf " : ""}${euros(i.amountCents)}`})`;
  const location =
    b.location === "detailcenter"
      ? "In ons detailcenter"
      : [
          "Op locatie",
          [b.street, [b.postcode, b.city].filter(Boolean).join(" ")].filter(Boolean).join(", "),
        ]
          .filter(Boolean)
          .join(": ");
  return [
    ["Referentie", b.reference],
    ["Locatie", location],
    [
      "Overdekte garage",
      b.location === "on_site" && b.coveredGarage !== null
        ? b.coveredGarage
          ? "Ja"
          : "Nee"
        : null,
    ],
    ["Voertuig", [b.vehicleName, b.vehicleMakeModel].filter(Boolean).join(" · ")],
    ["Behandelingen", main.map(line).join("\n") || "—"],
    ["Extra behandelingen", extra.map(line).join("\n") || null],
    [
      "Verplaatsing",
      b.location === "on_site"
        ? `${b.travelZone ?? "Zone volgt"} · ${euros(b.travelFeeCents)}`
        : null,
    ],
    ["Prijsindicatie (incl. btw)", totalText(b)],
    ...((hasSlot(b)
      ? [
          [
            "Gekozen tijdstip (gereserveerd, nog niet bevestigd)",
            slotText(b.reservedStartAt!, b.reservedEndAt!),
          ],
        ]
      : [
          ["Voorkeursdatum", longDate(b.preferredDate)],
          ["Alternatieve datum", b.alternativeDate ? longDate(b.alternativeDate) : null],
          ["Voorkeursperiode", periods[b.preferredPeriod]],
        ]) as Row[]),
  ];
}

function totalText(b: BookingEmailData) {
  if (b.totalCents === null || b.priceKind === "on_request") return "Op aanvraag";
  return `${b.priceKind === "from" ? "Vanaf " : ""}${euros(b.totalCents)}`;
}

const notConfirmed = "Dit is een boekingsaanvraag, geen definitief bevestigde afspraak.";

export function renderBooking(
  template: "booking_internal" | "booking_confirmation",
  b: BookingEmailData,
): RenderedEmail {
  const name = `${b.firstName} ${b.lastName}`.trim();
  if (template === "booking_internal") {
    return render(`Nieuwe detailingaanvraag ${b.reference}: ${name}`, {
      label: "Interne melding · exclusieve detailing",
      title: "Nieuwe boekingsaanvraag",
      notice: notConfirmed,
      intro: [
        hasSlot(b)
          ? "De klant koos een beschikbaar startuur; dat tijdstip is voor deze aanvraag gereserveerd in de agenda, maar nog niet bevestigd. Bevestig prijs en tijdstip met de klant, of annuleer de aanvraag om het tijdstip vrij te geven. Antwoord rechtstreeks op deze e-mail om de klant te bereiken."
          : "Datum en periode zijn voorkeuren van de klant; er is niets gereserveerd. Neem contact op om prijs, datum en uur vast te leggen. Antwoord rechtstreeks op deze e-mail om de klant te bereiken.",
      ],
      rows: [
        ...bookingRows(b),
        ["Klant", name],
        ["E-mail", b.email],
        ["Telefoon", b.phone],
        ["Ontvangen", sentAt(b.createdAt)],
      ],
      block: b.notes ? { label: "Opmerkingen van de klant", text: b.notes } : null,
    });
  }
  return render(`We hebben je boekingsaanvraag ontvangen (${b.reference})`, {
    label: "Ontvangstbevestiging",
    title: "Je boekingsaanvraag is ontvangen",
    notice: notConfirmed,
    intro: [
      `Beste ${b.firstName},`,
      hasSlot(b)
        ? "Wij hebben je boekingsaanvraag ontvangen en het gekozen tijdstip voor je gereserveerd. Je afspraak is nog niet definitief bevestigd: we nemen contact met je op om de prijs en het tijdstip samen te bevestigen."
        : "Wij hebben je boekingsaanvraag ontvangen. Je afspraak is nog niet definitief bevestigd. We nemen contact met je op om de prijs, de datum en het uur samen vast te leggen.",
    ],
    rows: [...bookingRows(b), ["Ontvangen", sentAt(b.createdAt)]],
    block: b.notes ? { label: "Je opmerkingen", text: b.notes } : null,
    outro: [
      "De prijs is een indicatie inclusief btw; de definitieve prijs bevestigen we samen met je afspraak. Er is geen betaling of voorschot nodig.",
      ...customerOutro,
    ],
  });
}
