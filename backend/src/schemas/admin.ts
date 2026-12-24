/**
 * Request schemas of /api/v1/admin (F3.2). Every object is strict: an unknown field (a status, a
 * role, a total, a customer id, a staff id that is not part of the action) is rejected with 400,
 * never ignored. Amounts are whole euro cents including VAT; durations whole minutes. Slugs are
 * fixed at creation: requests and durations refer to them.
 */
import { z } from "zod";
import { bookingStatuses, locationTypes, priceKinds } from "../../../packages/domain/src/index.ts";
import { postcode, slug } from "./public.ts";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const uuid = z.string().regex(uuidPattern, "Ongeldige id.");
export const idParams = z.object({ id: uuid }).strict();
export const expectedVersion = z.number().int().min(1);

export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Gebruik JJJJ-MM-DD.")
  .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)), "Ongeldige datum.")
  .refine(
    (value) => new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value,
    "Ongeldige datum.",
  );
export const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Gebruik UU:MM.");
/** Whole euro cents incl. VAT: no decimals, never negative, at most € 100 000. */
export const cents = z.number().int("Gebruik gehele centen.").min(0).max(10_000_000);
const text = (max: number) => z.string().trim().max(max, `Gebruik maximaal ${max} tekens.`);
const name = (max: number) => text(max).min(1, "Verplicht.");
const sortOrder = z.number().int().min(0).max(10_000);
/** A hashed site image below /media/ (F1.5); uploads to object storage do not exist yet. */
export const mediaPath = z
  .string()
  .regex(
    /^\/media\/[a-z0-9][a-z0-9-]{0,80}\.[a-f0-9]{8,64}\.(webp|avif|jpg|jpeg|png)$/,
    "Gebruik een bestaand pad onder /media/ met contenthash, bv. /media/naam.1a2b3c4d.webp.",
  );

const csv = <T extends z.ZodType<unknown, string>>(item: T) =>
  z
    .string()
    .max(200)
    .transform((value) => value.split(",").filter(Boolean))
    .pipe(z.array(item).min(1).max(10));

export const pageQuery = {
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
};

const ordered = (from: string | undefined, to: string | undefined) => !from || !to || from <= to;

// ---- Booking requests --------------------------------------------------------------------------

export const bookingListQuery = z
  .object({
    ...pageQuery,
    status: csv(z.enum(bookingStatuses)).optional(),
    /** Reference (exact or prefix) or part of the contact name or e-mail address. */
    q: text(100).min(1).optional(),
    location: z.enum(locationTypes).optional(),
    customerId: uuid.optional(),
    dateField: z.enum(["preferred", "scheduled", "created"]).default("preferred"),
    from: isoDate.optional(),
    to: isoDate.optional(),
    sort: z.enum(["created", "preferred", "scheduled", "reference"]).default("created"),
    order: z.enum(["asc", "desc"]).default("desc"),
  })
  .strict()
  .refine((q) => ordered(q.from, q.to), { message: "from ligt na to.", path: ["to"] });

const note = text(500).optional();
export const versionedAction = z.object({ expectedVersion, note }).strict();
export const cancelAction = z.object({ expectedVersion, reason: name(500) }).strict();
export const finalPriceAction = z
  .object({ expectedVersion, finalPriceCents: cents, note })
  .strict();
export const agreementAction = z
  .object({
    expectedVersion,
    agreedPriceCents: cents,
    /** How the customer agreed (phone, e-mail, …): required for staff. */
    note: name(500),
  })
  .strict();
export const scheduleAction = z
  .object({
    expectedVersion,
    /** ISO 8601 with an offset, e.g. 2027-03-15T09:00:00+01:00. */
    startAt: z.iso.datetime({ offset: true, message: "Gebruik ISO 8601 met tijdzone." }),
    note,
  })
  .strict();
export const notesPatch = z.object({ expectedVersion, adminNotes: text(2000).nullable() }).strict();

// ---- Schedule, blocked periods, hours ----------------------------------------------------------

export const scheduleQuery = z
  .object({ from: isoDate, to: isoDate })
  .strict()
  .refine((q) => ordered(q.from, q.to), { message: "from ligt na to.", path: ["to"] })
  .refine((q) => (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 <= 62, {
    message: "Maximaal 62 dagen per opvraging.",
    path: ["to"],
  });

export const blockedListQuery = z
  .object({ ...pageQuery, from: isoDate.optional(), to: isoDate.optional() })
  .strict()
  .refine((q) => ordered(q.from, q.to), { message: "from ligt na to.", path: ["to"] });

const blockedFields = {
  startsOn: isoDate,
  endsOn: isoDate,
  /** Both absent or null: whole days. */
  startTime: clockTime.nullable().optional(),
  endTime: clockTime.nullable().optional(),
  reason: name(100),
};
export const blockedCreate = z.object(blockedFields).strict();
export const blockedPatch = z.object(blockedFields).partial().extend({ expectedVersion }).strict();
/** DELETE carries the version as a query parameter: `?expectedVersion=3`. */
export const deleteQuery = z.object({ expectedVersion: z.coerce.number().int().min(1) }).strict();

const openDay = z
  .object({
    weekday: z.number().int().min(1).max(7),
    status: z.literal("open"),
    opensAt: clockTime,
    closesAt: clockTime,
  })
  .strict()
  .refine((d) => d.opensAt < d.closesAt, {
    message: "Opening ligt na sluiting.",
    path: ["closesAt"],
  });
const closedDay = z
  .object({ weekday: z.number().int().min(1).max(7), status: z.literal("closed") })
  .strict();
const unsetDay = z
  .object({ weekday: z.number().int().min(1).max(7), status: z.literal("not_configured") })
  .strict();
const uniqueWeekdays = (days: { weekday: number }[]) =>
  new Set(days.map((d) => d.weekday)).size === days.length;

/** Detailing work hours: a day may also be cleared to "not configured" (no defaults exist). */
export const workHoursPut = z
  .object({
    days: z
      .array(z.union([openDay, closedDay, unsetDay]))
      .min(1)
      .max(7)
      .refine(uniqueWeekdays, "Elke weekdag maximaal één keer."),
    /** The `revision` from GET: a stale week gets 409 VERSION_CONFLICT. */
    revision: z.string().min(1).max(64),
  })
  .strict();
/** Carwash opening hours, as published on the website: open or closed. */
export const openingHoursPut = z
  .object({
    days: z
      .array(z.union([openDay, closedDay]))
      .min(1)
      .max(7)
      .refine(uniqueWeekdays, "Elke weekdag maximaal één keer."),
    revision: z.string().min(1).max(64),
  })
  .strict();

// ---- Catalogue ---------------------------------------------------------------------------------

/** PATCH body: every field optional, `expectedVersion` required. */
const withVersion = <T extends z.ZodRawShape>(shape: T) =>
  z.object(shape).partial().extend({ expectedVersion }).strict();

const serviceCategoryFields = {
  name: name(80),
  description: text(1000),
  sortOrder,
  active: z.boolean(),
};
export const serviceCategoryCreate = z
  .object({
    slug,
    ...serviceCategoryFields,
    description: serviceCategoryFields.description.default(""),
    sortOrder: sortOrder.default(0),
    active: z.boolean().default(true),
  })
  .strict();
export const serviceCategoryPatch = withVersion(serviceCategoryFields);

const vehicleFields = {
  name: name(80),
  description: text(1000),
  examples: text(300),
  sortOrder,
  active: z.boolean(),
};
export const vehicleCreate = z
  .object({
    slug,
    name: vehicleFields.name,
    description: vehicleFields.description.default(""),
    examples: vehicleFields.examples.default(""),
    sortOrder: sortOrder.default(0),
    /** A new category starts inactive by default: fill in its prices first. */
    active: z.boolean().default(false),
  })
  .strict();
export const vehiclePatch = withVersion(vehicleFields);

const serviceFields = {
  categoryId: uuid,
  name: name(120),
  description: text(2000),
  role: z.enum(["main", "extra"]),
  /** Services sharing a group exclude each other in one request (combination rule). */
  exclusiveGroup: slug.nullable(),
  requiresCoveredGarageOnSite: z.boolean(),
  bookable: z.boolean(),
  visible: z.boolean(),
  active: z.boolean(),
  sortOrder,
  imagePath: mediaPath.nullable(),
};
export const serviceCreate = z
  .object({
    slug,
    categoryId: serviceFields.categoryId,
    name: serviceFields.name,
    description: serviceFields.description.default(""),
    role: serviceFields.role,
    exclusiveGroup: serviceFields.exclusiveGroup.default(null),
    requiresCoveredGarageOnSite: z.boolean().default(false),
    bookable: z.boolean().default(true),
    visible: z.boolean().default(true),
    /** A new service starts inactive by default: fill in its prices and durations first. */
    active: z.boolean().default(false),
    sortOrder: sortOrder.default(0),
    imagePath: serviceFields.imagePath.default(null),
  })
  .strict();
export const servicePatch = withVersion(serviceFields);
export const serviceListQuery = z
  .object({ category: slug.optional(), active: z.enum(["true", "false"]).optional() })
  .strict();

const kindMatchesAmount = (p: {
  priceKind?: string | undefined;
  amountCents?: number | null | undefined;
}) =>
  p.priceKind === undefined ||
  p.amountCents === undefined ||
  (p.priceKind === "on_request") === (p.amountCents === null);
const kindMessage = {
  message: "Een prijs op aanvraag heeft geen bedrag; een exacte of vanaf-prijs wel.",
  path: ["amountCents"],
};

export const priceListQuery = z
  .object({
    service: slug.optional(),
    vehicle: slug.optional(),
    location: z.enum(locationTypes).optional(),
  })
  .strict();
export const priceChange = z
  .object({
    service: slug,
    vehicle: slug,
    location: z.enum(locationTypes),
    /** false = not offered (the combination is refused, never € 0). */
    available: z.boolean(),
    priceKind: z.enum(priceKinds),
    amountCents: cents.nullable(),
    /** The version from GET for an existing row; null to create a missing row. */
    expectedVersion: expectedVersion.nullable(),
  })
  .strict()
  .refine(kindMatchesAmount, kindMessage);
export const pricesPut = z.object({ changes: z.array(priceChange).min(1).max(500) }).strict();
export const pricePatch = z
  .object({
    available: z.boolean().optional(),
    priceKind: z.enum(priceKinds).optional(),
    amountCents: cents.nullable().optional(),
    expectedVersion,
  })
  .strict()
  .refine(kindMatchesAmount, kindMessage);

export const durationChange = z
  .object({
    service: slug,
    /** null = every vehicle category. */
    vehicle: slug.nullable(),
    /** null = both locations. */
    location: z.enum(locationTypes).nullable(),
    /** Whole minutes; null removes this setting (it becomes "not configured" again). */
    durationMinutes: z.number().int("Gebruik gehele minuten.").min(1).max(1440).nullable(),
    /** Version of the existing setting; null when none exists yet. */
    expectedVersion: expectedVersion.nullable(),
  })
  .strict();
export const durationsPut = z.object({ changes: z.array(durationChange).min(1).max(500) }).strict();
export const durationListQuery = z.object({ service: slug.optional() }).strict();

// ---- Zones and settings ------------------------------------------------------------------------

const zoneFields = { name: name(80), feeCents: cents, sortOrder, active: z.boolean() };
export const zoneCreate = z
  .object({
    slug,
    ...zoneFields,
    sortOrder: sortOrder.default(0),
    active: z.boolean().default(true),
  })
  .strict();
export const zonePatch = withVersion(zoneFields);

const postcodeNumber = z.number().int().min(1000).max(9999);
const ruleFields = {
  zoneId: uuid,
  postcodeFrom: postcodeNumber,
  postcodeTo: postcodeNumber,
  /** Lowest priority wins, then the narrowest range (packages/domain/src/zones.ts). */
  priority: z.number().int().min(0).max(10_000),
  note: text(200),
  active: z.boolean(),
};
export const ruleCreate = z
  .object({ ...ruleFields, note: ruleFields.note.default(""), active: z.boolean().default(true) })
  .strict()
  .refine((r) => r.postcodeFrom <= r.postcodeTo, {
    message: "Het bereik is omgekeerd.",
    path: ["postcodeTo"],
  });
export const rulePatch = withVersion(ruleFields);
export const ruleListQuery = z.object({ zoneId: uuid.optional() }).strict();
export const lookupQuery = z.object({ postcode }).strict();

export const settingsPatch = z
  .object({
    onSiteMinimumCents: cents.optional(),
    maxPreferenceDaysAhead: z.number().int().min(1).max(730).optional(),
    /** F4.16: minutes between bookable start times; null = not configured (no online slots). */
    slotIntervalMinutes: z
      .number()
      .int("Gebruik een geheel aantal minuten.")
      .min(5, "Minstens 5 minuten.")
      .max(240, "Hoogstens 240 minuten.")
      .multipleOf(5, "Gebruik een veelvoud van 5 minuten.")
      .nullable()
      .optional(),
    /**
     * F4.17: travel buffer between consecutive appointments at different places; 0 = explicitly
     * none, null = not configured (no on-site start times online). No default.
     */
    travelBufferMinutes: z
      .number()
      .int("Gebruik een geheel aantal minuten.")
      .min(0, "Minstens 0 minuten.")
      .max(240, "Hoogstens 240 minuten.")
      .multipleOf(5, "Gebruik een veelvoud van 5 minuten.")
      .nullable()
      .optional(),
    phone: name(30).optional(),
    whatsapp: name(30).optional(),
    email: z.email("Ongeldig e-mailadres.").max(254).optional(),
    street: name(120).optional(),
    postcode: postcode.optional(),
    city: name(80).optional(),
    vatNumber: name(20).optional(),
    expectedVersion,
  })
  .strict();

// ---- Customers, enquiries, staff, audit --------------------------------------------------------

export const customerListQuery = z
  .object({ ...pageQuery, q: text(100).min(2, "Minstens 2 tekens.").optional() })
  .strict();

export const enquiryListQuery = z
  .object({
    ...pageQuery,
    type: z.enum(["contact", "business_quote", "gift_card"]).optional(),
    status: csv(z.enum(["new", "in_progress", "answered", "archived"])).optional(),
    q: text(100).min(1).optional(),
  })
  .strict();
export const enquiryPatch = z
  .object({
    /** Back to "new" is not possible: a handled enquiry stays handled. */
    status: z.enum(["in_progress", "answered", "archived"]).optional(),
    /** An active staff member who handles the enquiry, or null for nobody. */
    handledBy: uuid.nullable().optional(),
    expectedVersion,
  })
  .strict();

export const staffCreate = z
  .object({
    clerkUserId: z.string().regex(/^user_[A-Za-z0-9]{10,64}$/, "Ongeldige Clerk-user-ID."),
    displayName: name(80),
    role: z.enum(["owner", "staff"]),
  })
  .strict();
export const staffPatch = z
  .object({
    role: z.enum(["owner", "staff"]).optional(),
    active: z.boolean().optional(),
    expectedVersion,
  })
  .strict();

export const auditListQuery = z
  .object({
    ...pageQuery,
    entity: z
      .string()
      .regex(/^[a-z_]{2,40}$/)
      .optional(),
    entityId: z.string().min(1).max(100).optional(),
    from: isoDate.optional(),
    to: isoDate.optional(),
  })
  .strict()
  .refine((q) => ordered(q.from, q.to), { message: "from ligt na to.", path: ["to"] });

// ---- Promotions and gallery --------------------------------------------------------------------

const promotionFields = {
  name: name(80),
  discountPercent: z.number().int().min(1).max(100),
  startsOn: isoDate,
  endsOn: isoDate,
  active: z.boolean(),
  /** Lowest price of the previous 30 days (price indication rules), cents incl. VAT. */
  referencePriceCents: cents,
  /** Detailing services only; carwash formulas are not in the catalogue. */
  services: z
    .array(slug)
    .min(1)
    .max(50)
    .refine((list) => new Set(list).size === list.length, "Elke dienst maximaal één keer."),
};
export const promotionCreate = z
  .object({ ...promotionFields, active: z.boolean().default(false) })
  .strict()
  .refine((p) => p.startsOn <= p.endsOn, {
    message: "Einde ligt voor de start.",
    path: ["endsOn"],
  });
export const promotionPatch = withVersion(promotionFields);

const galleryFields = {
  title: name(80),
  /** F4.11: optional public description. */
  description: text(500)
    .nullable()
    .transform((value) => (value ? value : null)),
  category: z.enum(["carwash", "detailing"]),
  /** "atmosphere" = mood image; "result" = real customer result, only with consent. */
  kind: z.enum(["atmosphere", "result"]),
  /** A built-in image of the website build; or `imageAssetId` (F4.11 upload), never both. */
  imagePath: mediaPath.nullable(),
  imageAssetId: uuid.nullable(),
  afterImagePath: mediaPath.nullable(),
  alt: name(200),
  resultConsent: z.boolean(),
  published: z.boolean(),
  sortOrder,
};
const oneImage = {
  message: "Kies een geüploade foto of een bestaand beeld onder /media/, niet beide.",
  path: ["imageAssetId"],
};
export const galleryCreate = z
  .object({
    ...galleryFields,
    description: galleryFields.description.default(null),
    imagePath: galleryFields.imagePath.default(null),
    imageAssetId: galleryFields.imageAssetId.default(null),
    afterImagePath: galleryFields.afterImagePath.default(null),
    resultConsent: z.boolean().default(false),
    published: z.boolean().default(false),
    sortOrder: sortOrder.default(0),
  })
  .strict()
  .refine((item) => (item.imagePath === null) !== (item.imageAssetId === null), oneImage);
export const galleryPatch = withVersion(galleryFields);
/** F4.11: the complete new order; every gallery item exactly once, with the version last seen. */
export const galleryOrder = z
  .object({
    items: z
      .array(z.object({ id: uuid, expectedVersion }).strict())
      .min(1)
      .max(500)
      .refine((list) => new Set(list.map((i) => i.id)).size === list.length, "Dubbele id."),
  })
  .strict();
/** F4.11: GET /media/:assetId/:variant (public and admin). */
export const mediaParams = z
  .object({ assetId: uuid, variant: z.enum(["thumb", "standard", "large"]) })
  .strict();
