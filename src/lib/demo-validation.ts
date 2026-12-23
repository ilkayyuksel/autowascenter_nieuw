import { z } from 'zod';
const label=z.string().trim().min(1,'Vul alle verplichte velden in.').max(100,'Gebruik maximaal 100 tekens.');
const phone=z.string().trim().max(30).regex(/^[+\d\s()./-]+$/,'Vul een geldig telefoonnummer in.').refine(v=>v.replace(/\D/g,'').length>=8,'Vul een geldig telefoonnummer in.');
export const profileSchema=z.object({name:label,email:z.string().trim().email('Vul een geldig e-mailadres in.').max(255),phone,vehicle:label});
export const bookingDetailsSchema=profileSchema.omit({vehicle:true}).extend({car:label,notes:z.string().trim().max(2000)});
export const dateSchema=z.string().regex(/^\d{4}-\d{2}-\d{2}$/,'Vul een geldige datum in.').refine(v=>{const d=new Date(v+'T12:00:00');return Number.isFinite(d.getTime())&&d.getFullYear()===Number(v.slice(0,4))&&d.getMonth()+1===Number(v.slice(5,7))&&d.getDate()===Number(v.slice(8,10))},'Vul een geldige datum in.');
export const timeSchema=z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/,'Vul een geldig tijdstip in.');
export const priceValue=z.coerce.number().finite().min(0,'Een prijs kan niet negatief zijn.');
export function validMatrixValue(value:string){if(value.trim()==='Op aanvraag')return true;if(!value.trim())return false;return priceValue.safeParse(value.replace(',','.')).success;}
export const appointmentSchema=z.object({name:label,email:z.string().trim().email('Vul een geldig e-mailadres in.').max(255),phone,vehicle:label,vehicleId:label,date:dateSchema,time:timeSchema,price:priceValue,services:z.array(label).min(1,'Kies minstens één dienst.'),location:z.enum(['Detailcenter','Op locatie']),status:z.enum(['Aangevraagd','Bevestigd','In behandeling','Afgerond','Geannuleerd'])});
export const blockSchema=z.object({start:dateSchema,end:dateSchema,time:z.union([z.literal(''),timeSchema]),reason:label}).refine(b=>b.end>=b.start,'De einddatum moet op of na de startdatum liggen.');
export const serviceSchema=z.object({name:label,kind:z.enum(['Dienst','Pakket','Extra']),category:label,description:z.string().trim().min(1).max(2000),photo:z.union([z.literal(''),z.url().refine(v=>v.startsWith('https://'),'Gebruik een veilige https-link.')])});
export const durationInputSchema=z.string().trim().refine(value=>value===''||(/^\d+$/.test(value)&&Number(value)>0&&Number(value)<=1440),'Vul een duur in hele minuten in, tussen 1 en 1440.');
export function validDurationInputs(values:string[],bookable:boolean,required:boolean[]){
 if(values.some(value=>!durationInputSchema.safeParse(value).success))return false;
 return !bookable||required.every((isRequired,index)=>!isRequired||values[index]?.trim()!=='');
}
export const gallerySchema=z.object({name:label,category:label,kind:label,afterUrl:z.union([z.literal(''),z.url().refine(v=>v.startsWith('https://'),'Gebruik een veilige https-link.')])});
export const zoneSchema=z.object({name:label,areas:z.string().trim().min(1,'Vul postcodes of gemeenten in.').max(1000),fee:priceValue,order:z.coerce.number().int().min(1,'De sorteervolgorde begint bij 1.').max(999),active:z.boolean()});
export function normalizedPostcode(value:string){return value.replace(/\D/g,'').slice(0,4);}
export function validSettings(phoneValue:string,kilometers:string,zoneValues:string[]){return phone.safeParse(phoneValue).success&&/^\d+$/.test(kilometers)&&zoneValues.every(v=>v.trim()!==''&&priceValue.safeParse(v).success);}

/** Contact details of a detailing request. A later Clerk session may prefill these fields. */
export const bookingCustomerSchema = z.object({
  firstName: z.string().trim().min(1, "Vul je voornaam in.").max(60, "Gebruik maximaal 60 tekens."),
  lastName: z.string().trim().min(1, "Vul je familienaam in.").max(80, "Gebruik maximaal 80 tekens."),
  email: z.string().trim().min(1, "Vul je e-mailadres in.").email("Vul een geldig e-mailadres in.").max(255),
  phone: z.string().trim().min(1, "Vul je telefoonnummer in.").pipe(phone),
  notes: z.string().trim().max(1000, "Gebruik maximaal 1000 tekens."),
});
export type BookingCustomer = z.infer<typeof bookingCustomerSchema>;

/** First error message per field, for inline form errors. */
export function fieldErrors(result: { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } }) {
  const errors: Record<string, string> = {};
  if (result.success || !result.error) return errors;
  for (const issue of result.error.issues) {
    const key = String(issue.path[0] ?? "");
    if (key && !errors[key]) errors[key] = issue.message;
  }
  return errors;
}

// ---- Customer profile (F4.10) -------------------------------------------------------------------
// Shared by /account (onboarding and profile) and the API (backend/src/schemas/me.ts), so both
// apply the same rules. Syntax checks only: a VAT number is never checked against VIES here.

export const accountTypes = ["individual", "business"] as const;
export type AccountType = (typeof accountTypes)[number];

/** Countries accepted for billing and service addresses, with their Dutch names. */
export const addressCountries = { BE: "België", NL: "Nederland", LU: "Luxemburg", FR: "Frankrijk", DE: "Duitsland" } as const;
export type AddressCountry = keyof typeof addressCountries;
const countryCodes = Object.keys(addressCountries) as [AddressCountry, ...AddressCountry[]];

const compact = (value: string) => value.trim().toUpperCase().replace(/[\s.\-/]/g, "");

/**
 * The 10 digits of a Belgian enterprise or VAT number ("0123.456.749", "BE 0123 456 749",
 * old 9-digit form), or null. Checks the structure and the mod-97 check digits only.
 */
export function belgianCompanyDigits(value: string): string | null {
  const cleaned = compact(value);
  const body = cleaned.startsWith("BE") ? cleaned.slice(2) : cleaned;
  if (!/^\d{9,10}$/.test(body)) return null;
  const ten = body.length === 9 ? `0${body}` : body;
  if (!/^[01]/.test(ten)) return null;
  return 97 - (Number(ten.slice(0, 8)) % 97) === Number(ten.slice(8)) ? ten : null;
}

/** "BE0123456749" for a Belgian number; other EU numbers on format only; null when invalid. */
export function normalizeVatNumber(value: string): string | null {
  const cleaned = compact(value);
  if (cleaned.startsWith("BE") || /^\d+$/.test(cleaned)) {
    const digits = belgianCompanyDigits(cleaned);
    return digits ? `BE${digits}` : null;
  }
  return /^(AT|BG|CY|CZ|DE|DK|EE|EL|ES|FI|FR|HR|HU|IE|IT|LT|LU|LV|MT|NL|PL|PT|RO|SE|SI|SK|XI)[0-9A-Z]{2,12}$/.test(cleaned) ? cleaned : null;
}

const required = (message: string, max: number) =>
  z.string().trim().min(1, message).max(max, `Gebruik maximaal ${max} tekens.`);
/** Optional text: "" and null both mean "not given" (stored as null). */
const optional = (max: number) =>
  z.union([z.string().trim().max(max, `Gebruik maximaal ${max} tekens.`), z.null()]).optional().transform((v) => (v ? v : null));

const postcodeRules: Record<AddressCountry, { pattern: RegExp; message: string }> = {
  BE: { pattern: /^[1-9]\d{3}$/, message: "Vul een Belgische postcode van 4 cijfers in." },
  LU: { pattern: /^\d{4}$/, message: "Vul een postcode van 4 cijfers in." },
  NL: { pattern: /^[1-9]\d{3} ?[A-Z]{2}$/, message: "Vul een Nederlandse postcode in, bv. 1234 AB." },
  FR: { pattern: /^\d{5}$/, message: "Vul een postcode van 5 cijfers in." },
  DE: { pattern: /^\d{5}$/, message: "Vul een postcode van 5 cijfers in." },
};

/** One structured address: never a single free text field. */
export const addressSchema = z
  .object({
    street: required("Vul de straat in.", 120),
    houseNumber: required("Vul het huisnummer in.", 10).regex(/^\d+[A-Za-z]?([-/]\d+[A-Za-z]?)?$/, "Vul een geldig huisnummer in, bv. 12 of 12A."),
    box: optional(10),
    postcode: z.string().trim().toUpperCase().min(1, "Vul de postcode in.").max(10),
    city: required("Vul de gemeente in.", 80),
    country: z.enum(countryCodes, "Kies een land.").default("BE"),
  })
  .strict()
  .superRefine((a, ctx) => {
    const rule = postcodeRules[a.country];
    if (!rule.pattern.test(a.postcode)) ctx.addIssue({ code: "custom", path: ["postcode"], message: rule.message });
  })
  .transform((a) => ({ ...a, postcode: a.country === "NL" ? a.postcode.replace(/^(\d{4}) ?([A-Z]{2})$/, "$1 $2") : a.postcode }));
export type Address = z.output<typeof addressSchema>;

/** Company details of a business account; only the company name is required. */
export const companySchema = z
  .object({
    companyName: required("Vul de bedrijfsnaam in.", 120),
    vatNumber: optional(30).transform((v, ctx) => {
      if (v === null) return null;
      const normalized = normalizeVatNumber(v);
      if (!normalized) {
        ctx.addIssue({ code: "custom", message: "Vul een geldig btw-nummer in, bv. BE0123.456.749." });
        return z.NEVER;
      }
      return normalized;
    }),
    enterpriseNumber: optional(20).transform((v, ctx) => {
      if (v === null) return null;
      const digits = belgianCompanyDigits(v);
      if (!digits) {
        ctx.addIssue({ code: "custom", message: "Vul een geldig ondernemingsnummer in, bv. 0123.456.749." });
        return z.NEVER;
      }
      return digits;
    }),
    billingEmail: optional(254).transform((v, ctx) => {
      if (v === null) return null;
      const email = v.toLowerCase();
      if (!z.email().safeParse(email).success) {
        ctx.addIssue({ code: "custom", message: "Vul een geldig e-mailadres in." });
        return z.NEVER;
      }
      return email;
    }),
  })
  .strict();
export type Company = z.output<typeof companySchema>;

const personFields = {
  firstName: bookingCustomerSchema.shape.firstName,
  lastName: bookingCustomerSchema.shape.lastName,
  phone: z.string().trim().min(1, "Vul je gsm-nummer in.").pipe(phone),
};

/**
 * Onboarding after Clerk sign-up. Names, gsm and account type are required; a business also gives
 * its company name. Addresses are optional, so an address never blocks creating an account.
 * The e-mail address is not part of it: it comes from Clerk, verified.
 */
export const onboardingSchema = z
  .object({
    ...personFields,
    accountType: z.enum(accountTypes, "Kies particulier of bedrijf."),
    company: companySchema.optional(),
    billingAddress: addressSchema.nullable().optional(),
    serviceAddress: addressSchema.nullable().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.accountType === "business" && !value.company)
      ctx.addIssue({ code: "custom", path: ["company", "companyName"], message: "Vul de bedrijfsnaam in." });
  });
export type Onboarding = z.output<typeof onboardingSchema>;

/**
 * A profile change. Every part is optional; `null` removes an address. A switch to business needs
 * company details (here or already stored); the server checks that against the stored profile.
 */
export const profileUpdateSchema = z
  .object({
    firstName: personFields.firstName.optional(),
    lastName: personFields.lastName.optional(),
    phone: personFields.phone.optional(),
    accountType: z.enum(accountTypes, "Kies particulier of bedrijf.").optional(),
    company: companySchema.optional(),
    billingAddress: addressSchema.nullable().optional(),
    serviceAddress: addressSchema.nullable().optional(),
  })
  .strict();
export type ProfileUpdate = z.output<typeof profileUpdateSchema>;
