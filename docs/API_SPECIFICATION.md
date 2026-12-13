# API-specificatie — Autowascenter REST API v1 (F2.1 ontwerp)

Status: **ontwerp**. Basis-URL: `/api/v1`. In productie staat de API op hetzelfde origin als
de site, en de bestaande Caddy routeert `/api/*` naar de `api`-container.

## 1. Conventies

| Onderwerp | Afspraak |
|---|---|
| Formaat | JSON (`Content-Type: application/json`), UTF-8. Body-limiet 32 kB; uploads alleen via het galerij-endpoint (multipart, 8 MB) |
| Succes | `{ "data": … }`; lijsten `{ "data": [...], "page": { "cursor": "…", "hasMore": true } }` |
| Fout | `{ "error": { "code": "VALIDATION_ERROR", "message": "…", "fields": { "customer.email": "…" } } }` — nooit stacktraces of SQL |
| Geld | altijd `…Cents` (integer, eurocent, **inclusief btw**) + `priceKind` |
| Datum/tijd | `YYYY-MM-DD` voor kalenderdagen, ISO 8601 met offset voor momenten |
| Identifiers | publiek: slugs (`interior`, `suv`, `waasland`) en referenties (`AW-2027-00042`); admin mag ook uuid's gebruiken |
| Validatie | Zod `strict()`: onbekende velden zijn een fout (voorkomt dat `totalCents`, `customerId`, `role` of `status` worden "meegesmokkeld") |
| Idempotentie | `Idempotency-Key: <uuid v4>` verplicht op `POST /booking-requests` en `POST /enquiries/*` |
| Concurrency | admin-PATCH/PUT vereist `version` (body) of `If-Match: "<version>"`; mismatch → `409 VERSION_CONFLICT` |
| Auth | `Authorization: Bearer <Clerk session token>` voor `/me/*` en `/admin/*`; publiek zonder token |
| Taal | `message` in het Nederlands (voor eindgebruikers); `code` stabiel in het Engels |

### Foutcodes

| HTTP | code | Wanneer |
|---|---|---|
| 400 | `VALIDATION_ERROR` | Zod- of domeinvalidatie, met `fields` |
| 401 | `UNAUTHENTICATED` | geen of ongeldig token op een beschermde route |
| 403 | `FORBIDDEN` | wel ingelogd, maar geen recht (bv. een klant op `/admin`) |
| 404 | `NOT_FOUND` | ook wanneer de resource bestaat maar van iemand anders is (geen lek) |
| 409 | `VERSION_CONFLICT` · `INVALID_TRANSITION` · `SCHEDULE_CONFLICT` · `DUPLICATE_REQUEST` · `PRICE_CHANGED` · `IDEMPOTENCY_MISMATCH` | |
| 422 | `OUTSIDE_SERVICE_AREA` · `COMBINATION_NOT_ALLOWED` · `MINIMUM_NOT_MET` · `DURATION_NOT_CONFIGURED` · `SERVICE_UNAVAILABLE` | bedrijfsregel geschonden |
| 429 | `RATE_LIMITED` | met `Retry-After` |
| 503 | `SERVICE_UNAVAILABLE` | databank onbereikbaar |

## 2. Publieke endpoints

| Methode | Endpoint | Beschrijving | Toegang | Validatie | Response |
|---|---|---|---|---|---|
| GET | `/health` *(zonder /v1)* | Liveness | publiek | — | `200 {status:"ok"}` |
| GET | `/ready` *(zonder /v1)* | Readiness, `SELECT 1` | publiek (intern) | — | `200` / `503` |
| GET | `/catalog` | Volledige snapshot voor de wizard: voertuigcategorieën, dienstcategorieën, diensten, offers (prijzen per voertuig × locatie), zones (zonder regels), `onSiteMinimumCents`, `maxPreferenceDaysAhead`, `catalogVersion` | publiek | — | `200 {data: Catalog}` · `Cache-Control: public, max-age=60` · ETag |
| GET | `/vehicle-categories` | Actieve categorieën | publiek | — | `200 [{slug,name,description,examples}]` |
| GET | `/services` | Zichtbare, actieve diensten met categorie en regels (`role`, `exclusiveGroup`, `requiresCoveredGarageOnSite`) | publiek | query `category?` (slug) | `200 [Service]` |
| GET | `/prices` | Prijsmatrix (offers) | publiek | query `vehicle?`, `location?` (`detailcenter`/`on_site`) | `200 [{service,vehicle,location,available,priceKind,amountCents}]` |
| GET | `/locations` | De twee locatietypes + adres van het detailcenter + minimum op locatie | publiek | — | `200 [{type,label,address?,minimumCents?}]` |
| GET | `/travel-zones` | Zones met toeslag (voor de prijstabel en de stadspagina's) | publiek | — | `200 [{slug,name,feeCents}]` |
| GET | `/travel-zones/lookup` | Zone voor een postcode (de enige zoneberekening) | publiek | query `postcode` `^\d{4}$` | `200 {postcode, zone:{slug,name,feeCents}|null, municipality:string|null, inServiceArea:boolean}` |
| GET | `/opening-hours` | Openingsuren + toekomstige blokkades die volledige dagen beslaan (alleen datum en "gesloten", zonder interne reden) | publiek | — | `200 {weekly:[…], closedDays:[…]}` |
| POST | `/quotes` | Prijsindicatie berekenen (stateless, niets opgeslagen) | publiek | `QuoteInput` (§5.2) | `200 {data: Quote}` of `422` |
| POST | `/booking-requests` | Aanvraag voor exclusieve detailing indienen | publiek (gast) of klant (token optioneel) | `BookingRequestInput` (§5.1) + `Idempotency-Key` | `201 {data: BookingRequestCreated}` · `200` bij een herhaalde idempotency-key · `409`/`422` |
| POST | `/enquiries/contact` | Contactformulier | publiek | `contactSchema` (`commercial.ts`) + honeypot | `201 {reference}` |
| POST | `/enquiries/business-quote` | Offerteaanvraag bedrijven | publiek | `quoteSchema` (`commercial.ts`) | `201 {reference}` |
| POST | `/enquiries/gift-card` | Cadeaubonaanvraag (geen betaling, geen code) | publiek | `amountCents` > 0 (vaste bedragen 2500/5000/7500/10000/15000 of vrij), `recipient?`, `sender?`, `message ≤ 500`, contact `name`, `email`, `phone?` | `201 {reference}` |

Er bestaat **geen** endpoint voor carwashreservaties of voor beschikbare tijdsloten.

## 3. Klantendpoints (`/me`, Clerk-token verplicht)

De klant-ID komt **altijd** uit het token (`sub` → `customers.clerk_user_id`). Er bestaat geen
`customerId` in paden of bodies.

| Methode | Endpoint | Beschrijving | Validatie | Response |
|---|---|---|---|---|
| GET | `/me` | Eigen profiel; maakt het `customers`-record aan bij het eerste gebruik (profiel uit Clerk) | — | `200 {firstName,lastName,email,phone,emailVerified}` |
| PATCH | `/me` | Eigen gegevens bijwerken | `{firstName?,lastName?,phone?}` + `version`; het e-mailadres wijzigt via Clerk, niet hier | `200` / `409 VERSION_CONFLICT` |
| GET | `/me/vehicles` | Eigen voertuigen | — | `200 [Vehicle]` |
| POST | `/me/vehicles` | Voertuig toevoegen | `{vehicleCategory: slug, makeModel?, label?}` | `201` |
| PATCH | `/me/vehicles/:id` | Wijzigen | idem + `version`; `:id` moet van de klant zijn, anders `404` | `200` |
| DELETE | `/me/vehicles/:id` | Deactiveren (soft) | — | `204` |
| GET | `/me/booking-requests` | Eigen aanvragen | query `status?`, `cursor?` | `200 [BookingRequestSummary]` |
| GET | `/me/booking-requests/:reference` | Detail van één eigen aanvraag | — | `200` / `404` |
| POST | `/me/booking-requests/:reference/cancel` | Annuleren volgens de regels (domeinregels §6) | `{reason?: string ≤ 500, version}` | `200` / `409 INVALID_TRANSITION` |
| POST | `/me/booking-requests/claim` | Gastaanvragen met hetzelfde **geverifieerde** e-mailadres koppelen | — (e-mail uit Clerk, niet uit de body) | `200 {claimed: n}` |

## 4. Adminendpoints (`/admin`, Clerk-token + actieve `staff_members`-rij)

Rol `owner` mag alles; rol `staff` alleen wat in de kolom "Rol" `staff` vermeldt. Elke
schrijfactie gebruikt `version` en schrijft naar `audit_log`.

| Methode | Endpoint | Beschrijving | Rol | Validatie | Response |
|---|---|---|---|---|---|
| GET | `/admin/booking-requests` | Lijst met zoeken, filter en sortering (zoals `admin.tsx`: tabs, zoeken, status, sorteren) | staff | `status?`, `q?`, `from?`, `to?`, `sort?` (`created`,`preferred`,`scheduled`), `cursor?` | `200 [BookingRequestAdmin]` |
| GET | `/admin/booking-requests/:id` | Detail + items + statushistoriek + effectieve duur per item | staff | uuid | `200` |
| PATCH | `/admin/booking-requests/:id` | Interne notitie, `finalPriceCents`, contactcorrectie | staff | partial + `version` | `200` |
| POST | `/admin/booking-requests/:id/transitions` | Statusovergang | staff | `{to, note?, version}`; overgangstabel | `200` / `409 INVALID_TRANSITION` |
| PUT | `/admin/booking-requests/:id/schedule` | Datum en tijd vastleggen + bevestigen | staff | `{startAt, version}`; eind = start + totale duur (server berekent) | `200` / `422 DURATION_NOT_CONFIGURED` / `409 SCHEDULE_CONFLICT` |
| GET | `/admin/schedule` | Agenda: bevestigde afspraken + blokkades (dag/week) | staff | `from`, `to` (max 62 dagen) | `200` |
| GET | `/admin/customers` | Klanten zoeken | staff | `q?`, `cursor?` | `200` |
| GET | `/admin/customers/:id` | Klant + voertuigen + aanvragen | staff | uuid | `200` |
| GET/POST | `/admin/service-categories` | Lijst / toevoegen | owner | `{slug,name,description?,sortOrder}` | `200`/`201` |
| PATCH/DELETE | `/admin/service-categories/:id` | Wijzigen / verwijderen (alleen als leeg) | owner | + `version` | `200`/`204`/`409 RESOURCE_IN_USE` |
| GET/POST | `/admin/services` | Diensten en behandelingen (incl. extra's) | owner | `serviceSchema` (`demo-validation.ts`) uitgebreid met `slug`, `role`, `exclusiveGroup`, `requiresCoveredGarageOnSite`, `bookable`, `visible`, `active` | `200`/`201` |
| PATCH | `/admin/services/:id` | Wijzigen / (de)activeren | owner | partial + `version` | `200` |
| GET | `/admin/prices` | Volledige prijsmatrix | owner | — | `200` |
| PUT | `/admin/prices` | Prijsmatrix wijzigen (batch, één transactie) | owner | `{changes:[{service,vehicle,location,available,priceKind,amountCents|null,version}]}` | `200` / `409` (welke rij) |
| GET | `/admin/durations` | Duurconfiguratie + effectieve duur per dienst × voertuig × locatie, met bron-rang en "niet ingesteld" | owner, staff (lezen) | — | `200` |
| PUT | `/admin/durations` | Duren instellen of wissen (batch) | owner | `{changes:[{service, vehicle|null, location|null, durationMinutes: 1..1440 | null}]}` (`null` = rij verwijderen) | `200` |
| GET/POST | `/admin/vehicle-categories` | Lijst / toevoegen (nieuwe categorie ⇒ offers verplicht invullen vóór `active=true`) | owner | `{slug,name,description?,examples?,sortOrder}` | `200`/`201` |
| PATCH | `/admin/vehicle-categories/:id` | Wijzigen / (de)activeren | owner | + `version` | `200` / `422` (activeren zonder volledige matrix) |
| GET/PATCH | `/admin/locations` | Detailcenteradres en minimum op locatie (in `business_settings`) | owner | `{onSiteMinimumCents ≥ 0, …, version}` | `200` |
| GET/POST | `/admin/travel-zones` | Zones | owner | `zoneSchema` → `{slug,name,feeCents,sortOrder,active}` | `200`/`201` |
| PATCH | `/admin/travel-zones/:id` | Toeslag, naam, actief | owner | + `version` | `200` |
| GET/POST/DELETE | `/admin/travel-zones/:id/rules` | Postcoderegels | owner | `{postcodeFrom,postcodeTo,priority,note?}` | `200`/`201`/`204` |
| GET | `/admin/travel-zones/lookup` | Testtool: welke regel wint voor een postcode | owner | `postcode` | `200 {zone, matchedRule}` |
| GET/PATCH | `/admin/settings` | Bedrijfsgegevens en instellingen | owner | + `version` | `200` |
| GET/PUT | `/admin/opening-hours` | Week (7 rijen) | owner | per dag `{closed, opensAt, closesAt}` | `200` |
| GET/POST | `/admin/blocked-periods` | Blokkades | staff | `blockSchema` → `{startsOn,endsOn,startTime?,endTime?,reason}` | `200`/`201` |
| PATCH/DELETE | `/admin/blocked-periods/:id` | | staff | + `version` | `200`/`204` |
| GET/POST | `/admin/promotions` | Acties | owner | `validPromotion` → `{name,discountPercent 1..100,startsOn,endsOn,active,referencePriceCents,services:[slug]}` (geen carwashformules) | `200`/`201` |
| PATCH/DELETE | `/admin/promotions/:id` | | owner | + `version` | `200`/`204` |
| GET | `/admin/gallery` | Galerij | staff | — | `200` |
| POST | `/admin/gallery` | Upload (multipart): type- en grootte-check, contenthash-bestandsnaam | owner | `gallerySchema` + `kind`, `alt`, `resultConsent` | `201` |
| PATCH/DELETE | `/admin/gallery/:id` | | owner | + `version` | `200`/`204` |
| GET | `/admin/enquiries` | Inbox (filter type/status) | staff | `type?`, `status?`, `cursor?` | `200` |
| PATCH | `/admin/enquiries/:id` | Status (`in_progress`, `answered`, `archived`) | staff | `{status, version}` | `200` |
| GET | `/admin/audit-log` | Wijzigingshistoriek | owner | `entity?`, `from?`, `cursor?` | `200` |
| GET | `/admin/staff` · POST · PATCH `/:id` | Beheerders beheren | owner | `{clerkUserId, displayName, role, active}`; de laatste actieve owner kan niet gedeactiveerd worden | `200`/`201` |

## 5. JSON-voorbeelden

Alle bedragen komen uit het huidige prijsbord (`src/lib/booking.ts`).

### 5.1 Boekingsaanvraag: `POST /api/v1/booking-requests`

```http
POST /api/v1/booking-requests
Content-Type: application/json
Idempotency-Key: 3f6c1f0e-2a51-4f7e-9b3a-0c8a4f2d9e11
Authorization: Bearer <optioneel: Clerk-token van een ingelogde klant>
```

```json
{
  "location": "on_site",
  "address": { "postcode": "9000", "street": "Voorbeeldstraat 1", "city": "Gent" },
  "coveredGarage": null,
  "vehicle": { "category": "suv", "makeModel": "Voorbeeldmerk X3", "customerVehicleId": null },
  "services": ["interior", "exterior", "seats"],
  "preference": { "date": "2027-03-16", "alternativeDate": "2027-03-18", "period": "morning" },
  "customer": {
    "firstName": "Alex",
    "lastName": "Voorbeeld",
    "email": "alex@example.be",
    "phone": "0470 00 00 00"
  },
  "notes": "Hondenharen op de achterbank.",
  "expectedTotalCents": 39700,
  "website": ""
}
```

- `expectedTotalCents` is optioneel en wordt **alleen vergeleken, nooit gebruikt**. Wijkt
  de serverberekening af, dan volgt `409 PRICE_CHANGED` met de nieuwe quote, zodat de klant
  nooit een ander bedrag "aanvaardt" dan hij zag.
- `website` is een honeypot: niet leeg betekent stil `201` zonder opslag, en een logregel.
- Bij een ingelogde klant gebruikt de server `customer` als contactsnapshot, maar de
  koppeling (`customer_id`) komt uit het token.

### 5.2 Prijsberekening: `POST /api/v1/quotes`

Request (zelfde velden als de aanvraag, zonder klantgegevens):

```json
{
  "location": "on_site",
  "postcode": "9000",
  "vehicle": "suv",
  "services": ["interior", "exterior", "seats"],
  "coveredGarage": null
}
```

Response `200`:

```json
{
  "data": {
    "catalogVersion": "2027-03-01T10:12:00Z",
    "location": "on_site",
    "vehicle": { "slug": "suv", "name": "SUV / crossover" },
    "zone": { "slug": "cities", "name": "Antwerpen, Gent, Aalst en Mechelen", "feeCents": 3000 },
    "lines": [
      { "service": "interior", "name": "Diep clean interieur", "role": "main", "priceKind": "exact", "amountCents": 19900 },
      { "service": "exterior", "name": "Diep clean exterieur", "role": "main", "priceKind": "exact", "amountCents": 8900 },
      { "service": "seats", "name": "Zetels dieptereiniging", "role": "extra", "priceKind": "exact", "amountCents": 7900 }
    ],
    "servicesSubtotalCents": 36700,
    "travelFeeCents": 3000,
    "minimum": { "applies": true, "minimumCents": 15000, "met": true, "shortfallCents": 0 },
    "priceKind": "exact",
    "totalCents": 39700,
    "vatIncluded": true,
    "duration": { "totalMinutes": null, "configured": false },
    "violations": []
  }
}
```

Bij een ongeldige combinatie blijft de status `200`. `violations` bevat dan bijvoorbeeld
`[{ "code": "MINIMUM_NOT_MET", "message": "Minimumopdracht op locatie: €150 …", "shortfallCents": 6100 }]`
en `totalCents` blijft de indicatie. `POST /booking-requests` weigert dezelfde situatie met
`422`.

Variant met een vanafprijs (Detailcenter, compact, `polish-1`): `priceKind: "from"`,
`totalCents: 29900`, in de UI "Vanaf € 299". Variant met `residue` of voertuig `camper`:
`priceKind: "on_request"`, `totalCents: null`.

### 5.3 Boekingsresponse: `201 Created`

```json
{
  "data": {
    "reference": "AW-2027-00042",
    "status": "requested",
    "statusLabel": "Ontvangen",
    "createdAt": "2027-03-02T09:41:07+01:00",
    "location": "on_site",
    "address": { "postcode": "9000", "street": "Voorbeeldstraat 1", "city": "Gent" },
    "vehicle": { "category": "suv", "name": "SUV / crossover", "makeModel": "Voorbeeldmerk X3" },
    "items": [
      { "service": "interior", "name": "Diep clean interieur", "priceKind": "exact", "amountCents": 19900 },
      { "service": "exterior", "name": "Diep clean exterieur", "priceKind": "exact", "amountCents": 8900 },
      { "service": "seats", "name": "Zetels dieptereiniging", "priceKind": "exact", "amountCents": 7900 }
    ],
    "pricing": {
      "servicesSubtotalCents": 36700,
      "travelZone": "Antwerpen, Gent, Aalst en Mechelen",
      "travelFeeCents": 3000,
      "priceKind": "exact",
      "totalCents": 39700,
      "vatIncluded": true
    },
    "preference": { "date": "2027-03-16", "alternativeDate": "2027-03-18", "period": "morning" },
    "scheduled": null,
    "message": "Je aanvraag is ontvangen. Dit is nog geen bevestigde afspraak: we nemen contact met je op om datum en uur vast te leggen."
  }
}
```

De response bevat geen enkel woord als "bevestigd" of "geboekt". `scheduled` blijft `null`
tot de status `confirmed` is.

### 5.4 Administratieve prijswijziging: `PUT /api/v1/admin/prices`

```json
{
  "changes": [
    {
      "service": "interior",
      "vehicle": "large",
      "location": "on_site",
      "available": true,
      "priceKind": "exact",
      "amountCents": 23900,
      "version": 3
    },
    {
      "service": "residue",
      "vehicle": "compact",
      "location": "detailcenter",
      "available": true,
      "priceKind": "on_request",
      "amountCents": null,
      "version": 1
    }
  ]
}
```

*(Het bedrag 23900 is een voorbeeld van een wijziging, geen huidige prijs.)*

Response `200`:

```json
{
  "data": {
    "updated": [
      { "service": "interior", "vehicle": "large", "location": "on_site", "priceKind": "exact", "amountCents": 23900, "version": 4 },
      { "service": "residue", "vehicle": "compact", "location": "detailcenter", "priceKind": "on_request", "amountCents": null, "version": 1 }
    ],
    "catalogVersion": "2027-03-02T10:05:31Z",
    "note": "Bestaande aanvragen behouden hun prijs-snapshot."
  }
}
```

Validatie:
- `amountCents` is een integer ≥ 0, en `null` als en slechts als `priceKind = on_request`;
- een onbekende slug geeft `400`;
- een verouderde `version` geeft `409 VERSION_CONFLICT` en dan wordt **niets** opgeslagen
  (één transactie);
- elke rij komt in `audit_log` met de waarden vóór en na.

### 5.5 Wijziging van behandelingsduur: `PUT /api/v1/admin/durations`

```json
{
  "changes": [
    { "service": "interior", "vehicle": null, "location": null, "durationMinutes": 180 },
    { "service": "interior", "vehicle": "large", "location": null, "durationMinutes": 240 },
    { "service": "interior", "vehicle": "large", "location": "on_site", "durationMinutes": null }
  ]
}
```

*(De minuten zijn een voorbeeld van een invoer door de eigenaar, geen voorgestelde waarden.
`durationMinutes: null` betekent dat deze specifieke instelling verwijderd wordt.)*

Response `200`, met de effectieve duur voor de gewijzigde dienst:

```json
{
  "data": {
    "service": "interior",
    "effective": [
      { "vehicle": "compact", "location": "detailcenter", "minutes": 180, "source": "service_default" },
      { "vehicle": "compact", "location": "on_site",      "minutes": 180, "source": "service_default" },
      { "vehicle": "large",   "location": "detailcenter", "minutes": 240, "source": "vehicle" },
      { "vehicle": "large",   "location": "on_site",      "minutes": 240, "source": "vehicle" }
    ],
    "unconfigured": [
      { "service": "exterior", "vehicle": "compact", "location": "detailcenter" }
    ]
  }
}
```

De lijst `unconfigured` is volledig en wordt hier ingekort weergegeven. Het adminpaneel
gebruikt ze om alle ontbrekende combinaties te markeren.

## 6. Gedeelde Zod-schema's (`src/domain/schemas.ts`)

```ts
const slug = z.string().regex(/^[a-z0-9-]{2,40}$/);
const isoDate = dateSchema; // bestaande dateSchema uit demo-validation.ts

export const bookingRequestInput = z.object({
  location: z.enum(["detailcenter", "on_site"]),
  address: z.object({
    postcode: z.string().regex(/^\d{4}$/),
    street: z.string().trim().max(120).optional(),
    city: z.string().trim().max(80).optional(),
  }).strict().optional(),
  coveredGarage: z.boolean().nullable(),
  vehicle: z.object({
    category: slug,
    makeModel: z.string().trim().max(100).optional(),
    customerVehicleId: z.string().uuid().nullable().optional(),
  }).strict(),
  services: z.array(slug).min(1).max(20),
  preference: z.object({
    date: isoDate,
    alternativeDate: isoDate.nullable().optional(),
    period: z.enum(["morning", "afternoon", "no_preference"]),
  }).strict(),
  customer: bookingCustomerSchema.omit({ notes: true }).strict(), // bestaand schema
  notes: z.string().trim().max(1000).optional(),
  expectedTotalCents: z.number().int().nonnegative().nullable().optional(),
  website: z.string().max(0).optional(), // honeypot
}).strict()
  .refine((v) => v.location !== "on_site" || v.address, { path: ["address"], message: "Vul je postcode in." });
```

De domeinchecks (zone, combinaties, minimum, datum ≥ vandaag in `Europe/Brussels`, datum
≤ max) gebeuren **na** Zod, in `booking-requests.service.ts`, met dezelfde functies als de
frontend.
