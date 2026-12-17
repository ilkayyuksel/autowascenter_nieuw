# API-specificatie — Autowascenter REST API v1

Status: **publieke API geïmplementeerd in F2.3** (`backend/src/routes/public.ts`); klant- en
adminendpoints (§3, §4, §5.4, §5.5) zijn nog **ontwerp** en komen met Clerk in F3. Basis-URL:
`/api/v1`. In productie staat de API op hetzelfde origin als de site; de bestaande Caddy
routeert `/api/*` later naar de `api`-container (nog niet geactiveerd).

Implementatie: Fastify 5 (`backend/src/app.ts`), validatie met Zod, alle prijs-, zone- en
combinatieregels uit `packages/domain` (dezelfde functies als de website). Tests:
`backend/test/api.test.ts` tegen een echte, tijdelijke PostgreSQL-databank.

## 1. Conventies

| Onderwerp | Afspraak |
|---|---|
| Formaat | JSON (`Content-Type: application/json`), UTF-8. Body-limiet 32 kB (`413 PAYLOAD_TOO_LARGE`); een ander content-type geeft `415 UNSUPPORTED_MEDIA_TYPE`. Uploads (galerij, F3+) krijgen een apart endpoint |
| Succes | `{ "data": … }` |
| Fout | `{ "error": { "code": "VALIDATION_ERROR", "message": "…", "fields": { "customer.email": "…" }, "requestId": "…" } }` — nooit stacktraces, SQL, hostnamen of connectiestrings. Sommige codes voegen velden toe (`violations`, `reference`, `quote`, `retryAfterSeconds`) |
| Request-ID | elke response heeft `x-request-id`; een veilige inkomende `x-request-id` (bv. van Caddy, `[A-Za-z0-9._-]{8,64}`) wordt overgenomen, anders een nieuwe uuid. Dezelfde waarde staat in `error.requestId` en in de logregel |
| Geld | altijd `…Cents` (integer, eurocent, **inclusief btw**, `vatIncluded: true`) + `priceKind` (`exact`, `from`, `on_request`). Een prijs op aanvraag is `null`, nooit `0` |
| Datum/tijd | `YYYY-MM-DD` voor kalenderdagen (tijdzone `Europe/Brussels`), ISO 8601 voor momenten |
| Identifiers | publiek: slugs (`interior`, `suv`, `waasland`) en referenties (`AW-2026-00042` voor aanvragen, `AV-2026-00007` voor contactaanvragen) |
| Validatie | Zod `strict()`: onbekende velden zijn een fout (`400`). Zo kunnen `totalCents`, `customerId`, `status` of `role` niet worden meegesmokkeld |
| Idempotentie | `Idempotency-Key: <uuid>` verplicht op `POST /booking-requests` en `POST /enquiries/*` (§2.3) |
| Caching | catalogus-GET's: `Cache-Control: public, max-age=60` (openingsuren 300) + zwakke `ETag`, `If-None-Match` geeft `304`. Postcode-lookup, health en alle POST's: `no-store` |
| Auth | F3.1: zonder `Authorization`-header is een request een gast; de publieke API werkt zonder login. Met `Authorization: Bearer <Clerk-sessietoken>` verifieert de API het token zelf; een ongeldig of verlopen token geeft **altijd** `401` (nooit stil terug naar gast), ook op publieke routes. Rol en klant komen uit de databank, nooit uit het token of de body (§9) |
| Taal | `message` in het Nederlands (veilig om te tonen); `code` stabiel in het Engels |

### Foutcodes

| HTTP | code | Wanneer |
|---|---|---|
| 400 | `VALIDATION_ERROR` | Zod- of contactvalidatie, onbekend veld, onbekend voertuig, ongeldige JSON, ontbrekende of ongeldige `Idempotency-Key`; met `fields` |
| 400 | `INVALID_POSTCODE` | postcode is geen Belgische postcode van vier cijfers (`^\d{4}$`), of ontbreekt bij `on_site` in een aanvraag; met `fields` |
| 404 | `NOT_FOUND` | onbekende route; ook `/api/v1/admin/*` en `/api/v1/me/*` bestaan in F2.3 niet |
| 409 | `PRICE_CHANGED` | `expectedTotalCents` wijkt af van de serverberekening; niets opgeslagen, met `expectedTotalCents` en de nieuwe `quote` (§5.4b) |
| 409 | `IDEMPOTENCY_CONFLICT` | dezelfde `Idempotency-Key` met een andere inhoud, of voor een ander formulier |
| 409 | `DUPLICATE_REQUEST` | dezelfde aanvraag (zelfde e-mail, locatie, postcode, voertuig, diensten, data en periode) binnen 10 minuten met een andere key; met `reference` van de eerste |
| 401 | `UNAUTHENTICATED` | geen of ongeldig Clerk-token op `/me` of `/admin`, of een ongeldig token op eender welke route; met `WWW-Authenticate: Bearer` (§9) |
| 403 | `FORBIDDEN` · `EMAIL_NOT_VERIFIED` · `ACCOUNT_DISABLED` | onvoldoende rechten; e-mailadres niet bevestigd; Clerk-account geblokkeerd (§9) |
| 409 | `VERSION_CONFLICT` · `INVALID_TRANSITION` · `SCHEDULE_CONFLICT` · `RESOURCE_IN_USE` | gereserveerd voor admin (F3); de foutafhandeling kent ze al. Alle levenscycluscodes staan in §8 |
| 413 | `PAYLOAD_TOO_LARGE` | body > 32 kB |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | geen `application/json` |
| 422 | `INVALID_SERVICE_COMBINATION` | meer dan één polijstbehandeling, extra zonder hoofdbehandeling op locatie, of coating op locatie zonder overdekte garage; met `violations` |
| 422 | `MINIMUM_NOT_MET` | op locatie minder dan €150 aan diensten (exclusief verplaatsing); met `violations[].shortfallCents` |
| 422 | `SERVICE_NOT_OFFERED` | dienst bestaat niet, is niet boekbaar, of heeft geen beschikbare prijs voor dit voertuig en deze locatie |
| 422 | `OUTSIDE_SERVICE_AREA` | geldige postcode, maar geen actieve zone: op locatie niet mogelijk, het Detailcenter wel |
| 422 | `DATE_OUT_OF_RANGE` · `DATE_CLOSED` · `DATE_BLOCKED` | voorkeursdatum in het verleden of verder dan `maxPreferenceDaysAhead`, op een gesloten dag, of in een volledige-dagblokkade |
| 422 | `FORM_CHECK_FAILED` | alleen als `FORM_TIMING_ACTION=reject`: formuliertoken ontbreekt, is ongeldig, verlopen, voor een ander formulier, of het formulier is sneller dan `FORM_MIN_FILL_SECONDS` ingediend; met `reason` (§2.4) |
| 422 | `DURATION_NOT_CONFIGURED` | alleen bij **bevestigen/inplannen** (admin, F3) zonder ingestelde duur. Een publieke aanvraag wordt hierdoor **nooit** geweigerd: ontbrekende duur wordt `NULL` opgeslagen |
| 429 | `RATE_LIMITED` | met header `Retry-After` en `retryAfterSeconds` |
| 429 | `DAILY_LIMIT_REACHED` | meer dan `BOOKING_REQUESTS_PER_IP_PER_DAY` (standaard 20) opgeslagen aanvragen vandaag vanaf dit IP; met `Retry-After` tot middernacht (Europe/Brussels) en `retryAfterSeconds` (§2.4) |
| 500 | `INTERNAL_ERROR` | onverwachte fout; details alleen in de serverlog |
| 503 | `SERVICE_UNAVAILABLE` | databank onbereikbaar; met `Retry-After: 30` |
| 503 | `IDENTITY_UNAVAILABLE` | Clerk Backend API onbereikbaar of geen `CLERK_SECRET_KEY`, alleen bij de eerste koppeling; met `Retry-After: 30` |

Volgorde bij meerdere schendingen in een aanvraag: de hoofd-`code` is de ernstigste
(`OUTSIDE_SERVICE_AREA` > `SERVICE_NOT_OFFERED` > `INVALID_SERVICE_COMBINATION` >
`MINIMUM_NOT_MET`); `violations` bevat ze allemaal, elk met `code`, `rule` (domeincode) en
`message`.

## 2. Publieke endpoints (geïmplementeerd)

### 2.1 Health (zonder `/api/v1`, geen rate limit)

| Methode | Endpoint | Response |
|---|---|---|
| GET | `/health/live` | `200 {"status":"ok"}` — het proces leeft; raakt de databank niet |
| GET | `/health/ready` | `200 {"status":"ok","checks":{"database":"ok"}}` of `503 {"status":"unavailable","checks":{"database":"unavailable"}}`. Leest één rij met de applicatierol, dus ook ontbrekende rechten worden gezien. Geen foutdetails |

### 2.2 Catalogus en postcodes (alleen lezen)

| Methode | Endpoint | Query | Response (`data`) |
|---|---|---|---|
| GET | `/catalog` | — | Alles voor de wizard in één call: `catalogVersion`, `vatIncluded`, `vehicleCategories`, `serviceCategories`, `services`, `prices`, `travelZones`, `locations`, `combinationRules`, `onSiteMinimumCents`, `maxPreferenceDaysAhead` |
| GET | `/vehicle-categories` | — | `[{slug,name,description,examples}]`, alleen actieve |
| GET | `/service-categories` | — | `[{slug,name,description}]`, alleen actieve |
| GET | `/services` | `category?` (slug) | `[{slug,name,description,category,role,exclusiveGroup,requiresCoveredGarageOnSite,bookable}]`, alleen actief **en** zichtbaar |
| GET | `/prices` | `vehicle?`, `location?` (`detailcenter`/`on_site`) | `[{service,vehicle,location,available,priceKind,amountCents}]`; alleen zichtbare diensten × actieve voertuigen; 112 rijen in de beginsituatie |
| GET | `/combination-rules` | — | `exclusiveGroups`, `extrasRequireMainServiceOnSite`, `coveredGarageRequiredOnSite`, `onSiteMinimum{minimumCents,includesTravelFee:false}` (afgeleid uit de dienstvelden, geen tweede regelbron) |
| GET | `/locations` | — | Detailcenter (adres, `travelFeeCents: 0`, geen minimum) en op locatie (`requiresPostcode`, `minimumCents`, `minimumIncludesTravelFee: false`) |
| GET | `/travel-zones` | — | `[{slug,name,feeCents}]`, alleen actieve zones, zonder postcoderegels |
| GET | `/travel-zones/lookup` | `postcode` (`^\d{4}$`) | `{postcode, zone:{slug,name,feeCents}\|null, inServiceArea, locations:{detailcenter:{available:true,travelFeeCents:0}, onSite:{available,travelFeeCents\|null}}}`. Gebruikt de actieve `postcode_zone_rules` (hoogste prioriteit wint) van actieve `travel_zones` via `resolveZone` uit het domein. Onbekende postcode: `zone: null`, `200`. Ongeldig formaat: `400 INVALID_POSTCODE`. Limiet 60/min |
| GET | `/opening-hours` | — | `{timezone, weekly:[{weekday,day,closed,opensAt,closesAt}], detailingWorkHours:[…], closedDays:[{startsOn,endsOn}]}`. `closedDays` bevat alleen toekomstige blokkades over volledige dagen, **zonder** interne reden; uurblokkades worden niet getoond. Geen beschikbaarheid of tijdsloten |

Er bestaat **geen** endpoint voor carwashreservaties, beschikbare tijdsloten of een agenda.

### 2.3 Berekenen en indienen

| Methode | Endpoint | Body | Response | Limiet per IP |
|---|---|---|---|---|
| POST | `/form-tokens` | `{form: "booking-request"\|"contact"\|"business-quote"\|"gift-card"}` | `200 {data:{form, formToken, issuedAt, expiresAt}}` (`no-store`); slaat niets op | 60/min |
| POST | `/quotes` | `QuoteInput` (§5.2) | `200 {data: Quote}`; regels die niet kloppen staan in `violations`, de status blijft `200`. Onbekend voertuig: `400`. Niets wordt opgeslagen | 60/min |
| POST | `/booking-requests` | `BookingRequestInput` (§5.1) + `Idempotency-Key` | `201 {data: BookingRequest}` · `200` bij een herhaalde key met dezelfde inhoud · `400`/`409`/`422` | 5 per 10 min |
| POST | `/enquiries/contact` | `contactSchema` (`src/lib/commercial.ts`): `{name,email,phone,subject,message}` | `201 {data:{reference,type,status,createdAt,message}}` · `200` bij replay | 5 per 10 min (gedeeld door de drie formulieren) |
| POST | `/enquiries/business-quote` | `quoteSchema` (`commercial.ts`): `{company,contact,email,phone,count,vehicle,services[],frequency,information}` | idem | idem |
| POST | `/enquiries/gift-card` | `{amountCents (integer, 1..100000), recipient, sender, email, message?, phone?}`; daarna `giftSchema` (`commercial.ts`) op `amountCents/100` | idem (geen betaling, geen code) | idem |

Gemeenschappelijk voor alle POST's die iets opslaan:
- **Honeypot** `website`: niet leeg geeft stil `201 {data:{reference:null,message}}`, zonder
  opslag en zonder validatie (een bot leert niets). Het telt wel mee voor de rate limit.
- **Idempotency-Key** (uuid) verplicht, anders `400 VALIDATION_ERROR` met
  `fields["Idempotency-Key"]`. Dezelfde key + dezelfde inhoud geeft `200` met de oorspronkelijke
  referentie (ook bij gelijktijdige requests: één rij). Dezelfde key + andere inhoud, of een
  ander formulier, geeft `409 IDEMPOTENCY_CONFLICT`. Aanvragen bewaren de key in
  `booking_requests.idempotency_key`, formulieren in `idempotency_keys` (scope
  `enquiry:<type>`, sha-256 van de inhoud, opgeslagen response).
- Geen e-mail, geen betaling. Opgeslagen formulieren krijgen status `new` in `enquiries`.
- Optioneel veld `formToken` (string, max. 512) in de body: zie §2.4.
- Algemene limiet voor alle andere routes: 120/min per IP. Limieten zijn in-memory (één
  API-proces); achter Caddy telt het echte client-IP pas als `TRUST_PROXY` op het Caddy-netwerk
  staat.

### 2.4 Misbruikbeveiliging (F2.4)

**Daglimiet.** Bovenop de limiet van 5 per 10 minuten mag één IP per kalenderdag
(Europe/Brussels) hoogstens `BOOKING_REQUESTS_PER_IP_PER_DAY` (standaard 20) aanvragen
**opslaan**. De teller staat in PostgreSQL (`app.request_quotas`) en wordt in dezelfde
transactie als de aanvraag verhoogd: gelijktijdige requests kunnen de limiet niet overschrijden,
en een geweigerde of ongeldige aanvraag telt niet mee. Een honeypot-treffer, een replay met
dezelfde `Idempotency-Key` of een validatiefout tellen niet. Het IP komt uit de socket (of uit
Caddy als `TRUST_PROXY` correct staat), nooit uit een header die de client kiest; een IPv6-adres
telt per /64. Bewaard wordt alleen een HMAC van het adres, geen IP.

**Minimale invultijd.** De browser vraagt bij het openen van een formulier `POST /form-tokens`
en stuurt de `formToken` mee bij het indienen. Het token is door de server ondertekend
(HMAC-SHA256 met `REQUEST_SIGNING_SECRET`) en bevat het formulier en het uitgiftemoment; een
door de browser gemeten `startedAt` wordt niet vertrouwd. Bij het indienen controleert de
server:

| `reason` | Betekenis |
|---|---|
| `missing` | geen token |
| `invalid` | handtekening of formaat klopt niet |
| `wrong_form` | token voor een ander formulier |
| `expired` | ouder dan `FORM_TOKEN_MAX_AGE_HOURS` (24 uur) |
| `too_fast` | sneller ingediend dan `FORM_MIN_FILL_SECONDS` (3 s, F2.1 §5.2) |

Standaard (`FORM_TIMING_ACTION=log`) wordt een afwijking alleen gelogd (`spam.form_timing`)
en gaat de aanvraag door, zodat de huidige website zonder token blijft werken. Met `reject`
volgt `422 FORM_CHECK_FAILED`. Overschakelen naar `reject` is een beslissing voor wanneer de
website het token meestuurt (F3).

## 3. Klantendpoints (`/me`, Clerk-token verplicht)

> **F3.1 geïmplementeerd:** `GET /me`, `PATCH /me`, `GET /me/booking-requests` en
> `GET /me/booking-requests/:reference` (details in §9). De rest van deze tabel is nog ontwerp
> (F4). Het koppelen van gastaanvragen gebeurt automatisch bij de eerste `GET /me`; een apart
> `claim`-endpoint is niet nodig.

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

> **F3.1:** alleen de guard op het hele prefix en `GET /admin/session` bestaan (§9). De
> CRUD-endpoints hieronder zijn ontwerp voor F3.2; ze geven tot dan `404`. Rechten per rol staan
> in `AUTHENTICATION_AND_SECURITY.md` §10 en in `backend/src/auth/permissions.ts`.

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

Alle bedragen komen uit het huidige prijsbord (`packages/domain/src/initial-catalog.ts`).
Voorbeelden 5.1–5.3 en 5.6–5.7 zijn echte responses van de F2.3-implementatie (ingekort waar
aangegeven).

### 5.1 Boekingsaanvraag: `POST /api/v1/booking-requests`

```http
POST /api/v1/booking-requests
Content-Type: application/json
Idempotency-Key: 3f6c1f0e-2a51-4f7e-9b3a-0c8a4f2d9e11
```

```json
{
  "location": "on_site",
  "address": { "postcode": "9000", "street": "Voorbeeldstraat 1", "city": "Gent" },
  "coveredGarage": null,
  "vehicle": { "category": "suv", "makeModel": "Voorbeeldmerk X3" },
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

Volgorde van de server (`booking-requests.service.ts` → `repositories/booking-requests.ts`):

1. honeypot → `Idempotency-Key` → Zod-schema (strict) → contactgegevens met
   `bookingCustomerSchema` van de website (`400`);
2. in **één transactie**: advisory lock op de vingerafdruk; idempotency-replay; duplicaatcheck
   (10 min);
3. catalogus laden, voertuig, zone (`resolveZone`), combinaties en minimum
   (`selectionViolations`) en prijs (`quote`) uit `packages/domain` (`400`/`422`);
4. `expectedTotalCents` vergelijken met de eigen berekening (`409 PRICE_CHANGED`);
5. voorkeursdata controleren (vandaag in `Europe/Brussels` … `maxPreferenceDaysAhead`,
   `detailing_work_hours`, volledige-dagblokkades) (`422`);
6. duur per item volgens de vier rangen; ontbreekt er één, dan `total_duration_minutes = NULL`
   (nooit een standaardwaarde);
7. referentie `AW-<jaar>-<nnnnn>` uit een sequence, insert van aanvraag, items (snapshot van
   naam, rol, prijs, duur) en het eerste statusevent `null → requested` (actor `guest`).

Een fout in eender welke stap rolt alles terug; er blijft geen halve aanvraag achter.

- `expectedTotalCents` is **verplicht** (integer ≥ 0, of `null` wanneer de indicatie geen
  totaal had, zoals bij een prijs op aanvraag). Het wordt alleen vergeleken, nooit gebruikt.
- `address` (met `postcode`) is verplicht bij `on_site`; bij `detailcenter` wordt het genegeerd.
- `coveredGarage: true` is nodig voor coatings op locatie.
- `customerId`, `totalCents`, `status` en elk ander onbekend veld geven `400`.

### 5.2 Prijsberekening: `POST /api/v1/quotes`

```json
{ "location": "on_site", "postcode": "9120", "vehicle": "compact", "services": ["exterior"] }
```

`coveredGarage` is optioneel (standaard `null`). Response `200`:

```json
{
  "data": {
    "catalogVersion": "2026-12-13T22:15:05.260Z",
    "location": "on_site",
    "postcode": "9120",
    "vehicle": { "slug": "compact", "name": "Stadswagen / compact" },
    "lines": [
      { "service": "exterior", "name": "Diep clean exterieur", "role": "main", "priceKind": "exact", "amountCents": 8900 }
    ],
    "notOffered": [],
    "servicesSubtotalCents": 8900,
    "zone": { "slug": "waasland", "name": "Waasland", "feeCents": 1500 },
    "travelFeeCents": 1500,
    "minimum": { "applies": true, "minimumCents": 15000, "met": false, "shortfallCents": 6100 },
    "priceKind": "exact",
    "totalCents": 10400,
    "vatIncluded": true,
    "duration": { "totalMinutes": null, "configured": false, "missingServices": ["exterior"] },
    "violations": [
      {
        "code": "MINIMUM_NOT_MET",
        "rule": "on_site_minimum_not_met",
        "message": "Minimumopdracht op locatie: €150 aan diensten, exclusief verplaatsing. Voeg nog €61 aan diensten toe.",
        "minimumCents": 15000,
        "shortfallCents": 6100
      }
    ]
  }
}
```

Varianten:
- SUV, `interior` + `exterior` + `seats`, postcode 9000: subtotaal 36700, zone `cities`
  3000, `totalCents: 39700`, `priceKind: "exact"`, `violations: []`.
- Detailcenter, compact, `polish-1`: `priceKind: "from"`, `totalCents: 29900` (UI: "Vanaf
  € 299"), geen verplaatsing, `minimum.applies: false`.
- Met `residue` of voertuig `camper`: `priceKind: "on_request"`, `totalCents: null`,
  `minimum.met: null` (niet te beoordelen).
- `polish-1` + `polish-2`: violation `INVALID_SERVICE_COMBINATION` (rule
  `exclusive_group_conflict`, `services: ["polish-1","polish-2"]`).
- Postcode 4000: `zone: null`, violation `OUTSIDE_SERVICE_AREA`; `on_site` zonder postcode:
  `POSTCODE_REQUIRED`.
- De verplaatsingskosten per zone: `local` 0, `waasland` 1500, `cities` 3000, `central` 4500,
  `coast` 6000. Bij het Detailcenter wordt een postcode genegeerd (`zone: null`, 0).

### 5.3 Boekingsresponse: `201 Created`

```json
{
  "data": {
    "reference": "AW-2026-00001",
    "status": "requested",
    "statusLabel": "Ontvangen",
    "createdAt": "2026-12-13T22:15:05.643Z",
    "location": "on_site",
    "address": { "postcode": "9000", "street": "Voorbeeldstraat 1", "city": "Gent" },
    "vehicle": { "name": "SUV / crossover", "makeModel": "Voorbeeldmerk X3" },
    "items": [
      { "service": "interior", "name": "Diep clean interieur", "role": "main", "priceKind": "exact", "amountCents": 19900 },
      { "service": "exterior", "name": "Diep clean exterieur", "role": "main", "priceKind": "exact", "amountCents": 8900 },
      { "service": "seats", "name": "Zetels dieptereiniging", "role": "extra", "priceKind": "exact", "amountCents": 7900 }
    ],
    "pricing": {
      "servicesSubtotalCents": 36700,
      "travelZone": "Antwerpen, Gent, Aalst en Mechelen",
      "travelFeeCents": 3000,
      "priceKind": "exact",
      "totalCents": 39700,
      "vatIncluded": true
    },
    "preference": { "date": "2026-12-14", "alternativeDate": null, "period": "morning" },
    "scheduled": null,
    "message": "Je aanvraag is ontvangen. Dit is nog geen afspraak: we nemen contact met je op om de prijs, de datum en het uur samen vast te leggen."
  }
}
```

De eerste status is `requested`, met het label **"Ontvangen"** (de statusenum uit F2.2 blijft
ongewijzigd; "ontvangen" is de weergave). De response bevat geen woord als "bevestigd" of
"geboekt"; `scheduled` blijft `null` tot een medewerker datum en uur vastlegt en bevestigt
(F3, vereist ingestelde duur, een eindprijs en akkoord van de klant). Een replay met dezelfde
key geeft exact deze body met status `200`.

### 5.4 Foutvoorbeelden

**a. Ongeldige combinatie** (`422`, op locatie alleen een extra):

```json
{
  "error": {
    "code": "INVALID_SERVICE_COMBINATION",
    "message": "Extra behandelingen op locatie kunnen alleen samen met een andere exclusieve dienst.",
    "violations": [
      { "code": "INVALID_SERVICE_COMBINATION", "rule": "extra_requires_main_on_site", "message": "Extra behandelingen op locatie kunnen alleen samen met een andere exclusieve dienst." },
      { "code": "MINIMUM_NOT_MET", "rule": "on_site_minimum_not_met", "message": "Minimumopdracht op locatie: €150 aan diensten, exclusief verplaatsing. Voeg nog €71 aan diensten toe.", "minimumCents": 15000, "shortfallCents": 7100 }
    ],
    "requestId": "fa9432e5-f892-43e0-9806-cf00aebe22f4"
  }
}
```

**b. Prijs gewijzigd** (`409`, niets opgeslagen; de klant moet de nieuwe prijs zien en
opnieuw indienen met `expectedTotalCents` = `quote.totalCents`, mag met dezelfde key):

```json
{
  "error": {
    "code": "PRICE_CHANGED",
    "message": "De prijs is gewijzigd sinds je de indicatie bekeek. Controleer de nieuwe prijs en bevestig opnieuw.",
    "expectedTotalCents": 30000,
    "quote": {
      "lines": ["… zoals in 5.2 …"],
      "notOffered": [],
      "servicesSubtotalCents": 36700,
      "zone": { "slug": "cities", "name": "Antwerpen, Gent, Aalst en Mechelen", "feeCents": 3000 },
      "travelFeeCents": 3000,
      "minimum": { "applies": true, "minimumCents": 15000, "met": true, "shortfallCents": 0 },
      "priceKind": "exact",
      "totalCents": 39700,
      "vatIncluded": true
    },
    "requestId": "507a6d9e-5ca4-4d1a-9b73-244804bdcdc4"
  }
}
```

**c. Ongeldige postcode** (`400`):

```json
{
  "error": {
    "code": "INVALID_POSTCODE",
    "message": "Vul een geldige Belgische postcode van vier cijfers in.",
    "fields": { "postcode": "Vul een Belgische postcode van vier cijfers in." },
    "requestId": "8d421a89-0cd2-456c-b3e5-799fb6bc65a3"
  }
}
```

In een aanvraag heet het veld `address.postcode`.

**d. Duplicaat** (`409`, andere key, zelfde aanvraag binnen 10 minuten):

```json
{
  "error": {
    "code": "DUPLICATE_REQUEST",
    "message": "Deze aanvraag hebben we enkele minuten geleden al ontvangen.",
    "reference": "AW-2026-00001",
    "requestId": "aecdf59e-2986-46a7-9981-2cca06819ff9"
  }
}
```

**e. Idempotency-conflict** (`409`): `{"error":{"code":"IDEMPOTENCY_CONFLICT","message":"…","requestId":"…"}}`.

**f. Duur niet ingesteld** (`422`, alleen admin-bevestiging in F3):
`{"error":{"code":"DURATION_NOT_CONFIGURED","message":"…","requestId":"…"}}`. Een publieke
aanvraag krijgt deze fout nooit.

**g. Rate limit** (`429`, header `Retry-After: 600`):
`{"error":{"code":"RATE_LIMITED","message":"Te veel aanvragen. Probeer het later opnieuw.","retryAfterSeconds":600,"requestId":"…"}}`.

### 5.5 Administratieve prijswijziging (ontwerp F3): `PUT /api/v1/admin/prices`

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

### 5.5b Wijziging van behandelingsduur (ontwerp F3): `PUT /api/v1/admin/durations`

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

### 5.6 Contactformulier: `POST /api/v1/enquiries/contact`

```json
{ "name": "Sam Voorbeeld", "email": "sam@example.be", "phone": "", "subject": "Vraag over polijsten", "message": "Hoe lang duurt een polijstbehandeling?" }
```

Response `201`:

```json
{
  "data": {
    "reference": "AV-2026-00001",
    "type": "contact",
    "status": "new",
    "createdAt": "2026-12-13T22:15:05.764Z",
    "message": "Bedankt, we hebben je bericht ontvangen. We antwoorden zo snel mogelijk."
  }
}
```

### 5.7 Cadeaubon: `POST /api/v1/enquiries/gift-card`

```json
{ "amountCents": 5000, "recipient": "Jo", "sender": "Kim", "email": "kim@example.be", "message": "Proficiat!" }
```

`201` zoals 5.6 met `"type": "gift_card"`. Geen betaling en geen boncode: de aanvraag komt
in de inbox.

## 6. Validatie (implementatie)

De API-schema's staan in `backend/src/schemas/public.ts` (alle objecten `strict()`); de
inhoud van contact- en formuliervelden wordt **daarna** gevalideerd met de schema's van de
website, zodat client en server dezelfde regels gebruiken:

| Invoer | Schema |
|---|---|
| Vorm van een aanvraag | `bookingRequestInput` (API) |
| Contactgegevens van een aanvraag | `bookingCustomerSchema` (`src/lib/demo-validation.ts`), fouten als `customer.<veld>` |
| Contact / bedrijfsofferte / cadeaubon | `contactSchema`, `quoteSchema`, `giftSchema` (`src/lib/commercial.ts`), `strict()` |
| Prijzen, zones, combinaties, minimum, duur, data | functies uit `packages/domain` |

```ts
export const bookingRequestInput = z.object({
  location: z.enum(["detailcenter", "on_site"]),
  address: z.object({
    postcode: z.string().regex(/^\d{4}$/),
    street: z.string().trim().max(120).optional(),
    city: z.string().trim().max(80).optional(),
  }).strict().optional(),
  coveredGarage: z.boolean().nullable().default(null),
  vehicle: z.object({ category: slug, makeModel: z.string().trim().max(100).optional() }).strict(),
  services: z.array(slug).min(1).max(20),
  preference: z.object({
    date: isoDate,
    alternativeDate: isoDate.nullable().optional(),
    period: z.enum(["morning", "afternoon", "no_preference"]),
  }).strict(),
  customer: z.object({ firstName: z.string(), lastName: z.string(), email: z.string(), phone: z.string() }).strict(),
  notes: z.string().max(1000).optional(),
  expectedTotalCents: z.number().int().nonnegative().nullable(),   // verplicht
  website: z.string().max(0).optional(),                           // honeypot
}).strict(); // + on_site vereist address.postcode
```

## 7. Afwijkingen van het F2.1-ontwerp

| F2.1-ontwerp | F2.3-implementatie | Reden |
|---|---|---|
| `GET /health`, `GET /ready` | `GET /health/live`, `GET /health/ready` | duidelijke liveness/readiness, buiten `/api/v1` |
| `COMBINATION_NOT_ALLOWED` | `INVALID_SERVICE_COMBINATION` | naam uit de F2.3-opdracht |
| `IDEMPOTENCY_MISMATCH` | `IDEMPOTENCY_CONFLICT` | idem |
| `SERVICE_UNAVAILABLE` (422, dienst niet aangeboden) | `SERVICE_NOT_OFFERED` (422) | `SERVICE_UNAVAILABLE` blijft uitsluitend `503` |
| `expectedTotalCents` optioneel | verplicht (mag `null`) | een klant kan nooit een prijs aanvaarden die hij niet zag |
| lookup met `municipality` | zonder `municipality`, met `locations` | er is geen gemeentetabel; geen verzonnen data |
| `vehicle.customerVehicleId` | niet aanwezig | klantvoertuigen komen met de klantlogin (F3) |
| — | extra: `GET /service-categories`, `GET /combination-rules`, `INVALID_POSTCODE`, `POSTCODE_REQUIRED` (violation) | nodig voor de wizard en voor duidelijke foutmeldingen |
| daglimiet 20 aanvragen per IP | F2.4: geïmplementeerd in PostgreSQL (§2.4), naast 5 per 10 min | — |
| `startedAt` uit de browser | F2.4: door de server ondertekend `formToken` (§2.4) | een tijdstip van de browser is niet te vertrouwen |
| statuslabel "ontvangen" als status | status `requested`, label `Ontvangen` | statusenum en overgangen uit F2.2 blijven de bron |

## 8. Levenscyclus van een aanvraag (F2.4, servicelaag, nog geen HTTP)

F2.4 bouwt de statusovergangen, eindprijs, akkoord, inplanning en annulering als domeinservice
(`backend/src/services/booking-lifecycle.service.ts`). Er is **geen** HTTP-endpoint dat ze
aanroept; de `/me`- en `/admin`-routes van §3 en §4 komen met Clerk in F3 en gebruiken dan
deze service en deze foutcodes:

| HTTP | code | Wanneer |
|---|---|---|
| 401 | `UNAUTHENTICATED` | gast probeert een levenscyclusactie |
| 403 | `FORBIDDEN` | klant op een staffactie, of staff zonder actieve `staff_members`-rij |
| 404 | `NOT_FOUND` | aanvraag bestaat niet of is van een andere klant |
| 400 | `VALIDATION_ERROR` | staffannulering zonder `reason`, door staff geregistreerd akkoord zonder `note`, ongeldige starttijd; met `fields` |
| 409 | `VERSION_CONFLICT` | `expectedVersion` klopt niet meer (gelijktijdige wijziging, dubbele klik) |
| 409 | `INVALID_TRANSITION` | overgang niet toegestaan voor deze actor; `confirmed` kan alleen via inplannen |
| 409 | `INVALID_STATE` | eindprijs of akkoord wijzigen na bevestiging |
| 409 | `NOT_STARTED` | afwerken vóór de starttijd |
| 409 | `FINAL_PRICE_CHANGED` | klant gaat akkoord met een bedrag dat niet (meer) de eindprijs is; met `finalPriceCents` |
| 409 | `PRICE_REVIEW_REQUIRED` | de catalogusprijs is gewijzigd sinds de eindprijs werd vastgelegd; met `currentBasis` |
| 409 | `SCHEDULE_CONFLICT` | overlap met een andere bevestigde afspraak; met `reference` |
| 422 | `FINAL_PRICE_MISSING` | akkoord zonder eindprijs |
| 422 | `SELECTION_INVALID` | een behandeling wordt niet meer aangeboden of de combinatie is niet meer geldig |
| 422 | `DURATION_NOT_CONFIGURED` | minstens één behandeling zonder duur |
| 422 | `CONFIRMATION_BLOCKED` | eindprijs of akkoord ontbreekt, akkoord op een ander bedrag, of start in het verleden; met `problems` |
| 422 | `WORK_HOURS_NOT_CONFIGURED` · `SCHEDULE_CLOSED_DAY` · `SCHEDULE_OUTSIDE_WORK_HOURS` · `SCHEDULE_BLOCKED` | werkuren voor die weekdag niet ingesteld, gesloten, buiten de uren, of in een blokkade |

De volgorde van de controles en de regels staan in `BOOKING_DOMAIN_RULES.md` §13.

## 9. Authenticatie en klantidentiteit (F3.1)

### 9.1 Tokens

`Authorization: Bearer <Clerk-sessietoken>` (uit `getToken()` van Clerk in de browser). De API
verifieert netwerkloos met `CLERK_JWT_KEY` via `verifyToken` van `@clerk/backend` en eist:
geldige RS256-handtekening, `exp`/`nbf`/`iat` (5 s speling), `iss` = `CLERK_ISSUER`, `azp` in
`CLERK_AUTHORIZED_PARTIES`, `aud` als `CLERK_AUDIENCE` is ingesteld, een sessietoken (geen
JWT-template), `sid` en `sub` = `user_…`. Elk probleem geeft `401 UNAUTHENTICATED` zonder
reden in de response; de reden (bv. `token-expired`) staat als korte code in de log.

| Situatie | Resultaat |
|---|---|
| Geen `Authorization`-header | gast; publieke routes werken, `/me` en `/admin` geven `401` |
| Header die geen `Bearer <token>` is, of meerdere tokens | `401` |
| Token ongeldig, verlopen, andere issuer, andere `azp`, andere sleutel | `401` |
| Clerk niet geconfigureerd (geen `CLERK_JWT_KEY`) | elk token `401`; gasten werken |
| Geldig token | principal uit de databank: actieve `staff_members`-rij → staff/owner; anders gekoppelde klant; anders "user" (nog geen klantrecord) |

### 9.2 Endpoints

| Methode | Endpoint | Body | Response |
|---|---|---|---|
| GET | `/me` | — | `200 {data:{firstName,lastName,email,emailVerified,phone,version,createdAt,staffRole,account:{outcome,claimedRequests}}}`. Eerste aanroep koppelt of maakt het klantrecord (§9.3) |
| PATCH | `/me` | `{firstName?, lastName?, phone? (null wist), expectedVersion}` strict | `200` nieuw profiel · `400 VALIDATION_ERROR` (met `fields`; zelfde regels als de website) · `409 VERSION_CONFLICT`. E-mail wijzigt alleen in Clerk |
| GET | `/me/booking-requests` | — | `200 [{reference,status,location,vehicleCategoryName,preferredDate,alternativeDate,preferredPeriod,priceKind,totalCents,travelFeeCents,finalPriceCents,customerAgreedAt,scheduledStartAt,scheduledEndAt,version,createdAt}]`, nieuwste eerst, max. 100 |
| GET | `/me/booking-requests/:reference` | — | `200` zelfde velden + `items` · `404 NOT_FOUND` voor een onbekende **of andermans** referentie · `400` bij een ongeldige referentie |
| GET | `/admin/session` | — | `200 {data:{role,permissions[]}}` voor actieve staff · `401` gast · `403` andere gebruikers |

Alle `/me`- en `/admin`-responses: `Cache-Control: no-store`, `Vary: authorization`. Geen
interne ID's, Clerk-ID's of klant-ID's in responses; geen ID in URL of query bepaalt wiens data
terugkomt.

### 9.3 Koppelen van klantrecords (`account.outcome`)

| `outcome` | Wanneer |
|---|---|
| `existing` | het klantrecord van deze Clerk-gebruiker bestaat al |
| `linked` | precies één niet-gekoppeld klantrecord heeft het **door Clerk geverifieerde** primaire e-mailadres; dat record wordt gekoppeld |
| `created` | geen enkel niet-gekoppeld record met dat adres; nieuw record |
| `created_unlinked` | meerdere niet-gekoppelde records met dat adres: niets automatisch gekoppeld, nieuw record, staff beslist |

`claimedRequests`: gastaanvragen (zonder klant) met hetzelfde adres die bij `linked`/`created`
aan de klant gekoppeld werden. Een primair adres dat niet geverifieerd is geeft `403
EMAIL_NOT_VERIFIED` en er wordt niets aangemaakt of gekoppeld. Naam en telefoon worden nooit
gebruikt om te koppelen.

### 9.4 Foutcodes (F3.1)

| HTTP | code | Wanneer |
|---|---|---|
| 401 | `UNAUTHENTICATED` | zie §9.1; ook een geldig token van een gebruiker die Clerk niet meer kent |
| 403 | `FORBIDDEN` | geen actieve staff op `/admin`; rol zonder het recht; eigen rol of toegang wijzigen |
| 403 | `EMAIL_NOT_VERIFIED` | primair e-mailadres niet bevestigd in Clerk |
| 403 | `ACCOUNT_DISABLED` | Clerk-account geblokkeerd of vergrendeld |
| 409 | `VERSION_CONFLICT` | `expectedVersion` verouderd |
| 409 | `LAST_OWNER` · `OWNER_EXISTS` · `STAFF_EXISTS` | staffbeheer (service, F3.2-API) en owner-bootstrap |
| 422 | `UNKNOWN_CLERK_USER` | staff toevoegen of bootstrap voor een onbekende Clerk-gebruiker |
| 503 | `IDENTITY_UNAVAILABLE` | Clerk onbereikbaar of geen secret key, alleen bij de eerste koppeling |
