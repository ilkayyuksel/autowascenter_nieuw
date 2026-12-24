# API-specificatie — Autowascenter REST API v1

Status: **publieke API geïmplementeerd in F2.3** (`backend/src/routes/public.ts`), klantendpoints
`/me` in F3.1 (§9) en de **admin-API in F3.2** (§4, §10). Wat in §3 nog als ontwerp staat
(voertuigen, annuleren door de klant) komt met het klantenportaal in F4. Basis-URL:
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
| Caching | catalogus-GET's: `Cache-Control: public, max-age=60`; `/catalog` 30 (prijzen), `/business` en `/opening-hours` 120 (F4.7) + zwakke `ETag`, `If-None-Match` geeft `304`. Postcode-lookup, health en alle POST's: `no-store` |
| Auth | F3.1: zonder `Authorization`-header is een request een gast; de publieke API werkt zonder login. Met `Authorization: Bearer <Clerk-sessietoken>` verifieert de API het token zelf; een ongeldig of verlopen token geeft **altijd** `401` (nooit stil terug naar gast), ook op publieke routes. Rol en klant komen uit de databank, nooit uit het token of de body (§9) |
| Taal | `message` in het Nederlands (veilig om te tonen); `code` stabiel in het Engels |

### Foutcodes

| HTTP | code | Wanneer |
|---|---|---|
| 400 | `VALIDATION_ERROR` | Zod- of contactvalidatie, onbekend veld, onbekend voertuig, ongeldige JSON, ontbrekende of ongeldige `Idempotency-Key`; met `fields` |
| 400 | `INVALID_POSTCODE` | postcode is geen Belgische postcode van vier cijfers (`^\d{4}$`), of ontbreekt bij `on_site` in een aanvraag; met `fields` |
| 404 | `NOT_FOUND` | onbekende route of onbekende ID. Onder `/api/v1/admin` krijgt alleen actieve staff een `404`; gasten krijgen eerst `401`, anderen `403` |
| 409 | `PRICE_CHANGED` | `expectedTotalCents` wijkt af van de serverberekening; niets opgeslagen, met `expectedTotalCents` en de nieuwe `quote` (§5.4b) |
| 409 | `IDEMPOTENCY_CONFLICT` | dezelfde `Idempotency-Key` met een andere inhoud, of voor een ander formulier |
| 409 | `DUPLICATE_REQUEST` | dezelfde aanvraag (zelfde e-mail, locatie, postcode, voertuig, diensten, data en periode) binnen 10 minuten met een andere key; met `reference` van de eerste |
| 401 | `UNAUTHENTICATED` | geen of ongeldig Clerk-token op `/me` of `/admin`, of een ongeldig token op eender welke route; met `WWW-Authenticate: Bearer` (§9) |
| 403 | `FORBIDDEN` · `EMAIL_NOT_VERIFIED` · `ACCOUNT_DISABLED` | onvoldoende rechten; e-mailadres niet bevestigd; Clerk-account geblokkeerd (§9) |
| 409 | `SLOT_UNAVAILABLE` | **F4.16.** Het gekozen startuur is intussen niet meer vrij; niets opgeslagen, geen details over andere boekingen (§14) |
| 422 | `PLANNING_UNAVAILABLE` | **F4.16.** Duur, startinterval of werkuren niet ingesteld; met `status` (§14) |
| 409 | `VERSION_CONFLICT` · `INVALID_TRANSITION` · `SCHEDULE_CONFLICT` · `RESOURCE_IN_USE` · `BLOCK_CONFLICT` · `WORK_HOURS_CONFLICT` | admin-API (§10.4). Alle levenscycluscodes staan in §8 |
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
| GET | `/catalog` | — | Alles voor de website en de wizard in één call: `catalogVersion`, `revision`, `vatIncluded`, `vehicleCategories`, `serviceCategories`, `services`, `prices`, `travelZones`, `zoneRules`, `locations`, `combinationRules`, `onSiteMinimumCents`, `maxPreferenceDaysAhead`, `timezone`. **F4.7:** `zoneRules` = `[{zone,postcodeFrom,postcodeTo,priority}]` (actieve regels van actieve zones, **zonder** interne notitie), zodat de website met dezelfde `resolveZone` dezelfde zone berekent als de backend. `revision` = inhoudshash van het antwoord: verandert bij elke zichtbare wijziging (prijs, dienst, zone, regel, minimum) |
| GET | `/business` | — | **F4.7.** Publieke bedrijfsgegevens, expliciete allowlist: `{phone, whatsapp, email, address:{street,postcode,city}, vatNumber, timezone}` (telefoon en WhatsApp in E.164). Geen interne instellingen (minimum, versies, wie wijzigde), geen SMTP- of databasegegevens. Beheerd via `PATCH /admin/settings` |
| GET | `/vehicle-categories` | — | `[{slug,name,description,examples}]`, alleen actieve |
| GET | `/service-categories` | — | `[{slug,name,description}]`, alleen actieve |
| GET | `/services` | `category?` (slug) | `[{slug,name,description,category,role,exclusiveGroup,requiresCoveredGarageOnSite,bookable}]`, alleen actief **en** zichtbaar |
| GET | `/prices` | `vehicle?`, `location?` (`detailcenter`/`on_site`) | `[{service,vehicle,location,available,priceKind,amountCents}]`; alleen zichtbare diensten × actieve voertuigen; 112 rijen in de beginsituatie |
| GET | `/combination-rules` | — | `exclusiveGroups`, `extrasRequireMainServiceOnSite`, `coveredGarageRequiredOnSite`, `onSiteMinimum{minimumCents,includesTravelFee:false}` (afgeleid uit de dienstvelden, geen tweede regelbron) |
| GET | `/locations` | — | Detailcenter (adres, `travelFeeCents: 0`, geen minimum) en op locatie (`requiresPostcode`, `minimumCents`, `minimumIncludesTravelFee: false`) |
| GET | `/travel-zones` | — | `[{slug,name,feeCents}]`, alleen actieve zones, zonder postcoderegels |
| GET | `/travel-zones/lookup` | `postcode` (`^\d{4}$`) | `{postcode, zone:{slug,name,feeCents}\|null, inServiceArea, locations:{detailcenter:{available:true,travelFeeCents:0}, onSite:{available,travelFeeCents\|null}}}`. Gebruikt de actieve `postcode_zone_rules` (hoogste prioriteit wint) van actieve `travel_zones` via `resolveZone` uit het domein. Onbekende postcode: `zone: null`, `200`. Ongeldig formaat: `400 INVALID_POSTCODE`. Limiet 60/min |
| GET | `/opening-hours` | — | `{timezone, weekly:[{weekday,day,closed,opensAt,closesAt}], detailingWorkHours:[…], closedDays:[{startsOn,endsOn}]}`. `closedDays` bevat alleen toekomstige blokkades over volledige dagen, **zonder** interne reden; uurblokkades worden niet getoond. Geen beschikbaarheid of tijdsloten |

| GET | `/availability` | `services` (csv-slugs), `vehicle`, `location`, `postcode` (verplicht bij `on_site`), `coveredGarage?` (`true`/`false`), `from`, `to` (ISO-data, max. 62 dagen) | **F4.16.** Vrije starturen van het detailingteam, zie §14. Limiet 60/min, `Cache-Control: no-store` |

Er bestaat **geen** endpoint voor carwashreservaties (de carwash blijft walk-in) of een publieke agenda.

### 2.3 Berekenen en indienen

| Methode | Endpoint | Body | Response | Limiet per IP |
|---|---|---|---|---|
| POST | `/form-tokens` | `{form: "booking-request"\|"contact"\|"business-quote"\|"gift-card"}` | `200 {data:{form, formToken, issuedAt, expiresAt}}` (`no-store`); slaat niets op | 60/min |
| POST | `/quotes` | `QuoteInput` (§5.2) | `200 {data: Quote}`; regels die niet kloppen staan in `violations`, de status blijft `200`. Onbekend voertuig: `400`. Niets wordt opgeslagen | 60/min |
| POST | `/booking-requests` | `BookingRequestInput` (§5.1) + `Idempotency-Key`, optioneel `Authorization: Bearer <Clerk-sessietoken>` (§13) | `201 {data: BookingRequest}` · `200` bij een herhaalde key met dezelfde inhoud · `400`/`409`/`422` · aangemeld ook `409 PROFILE_INCOMPLETE`, `403 EMAIL_NOT_VERIFIED`/`ACCOUNT_DISABLED`, `503 IDENTITY_UNAVAILABLE` | 5 per 10 min |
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
- Geen betaling. Opgeslagen formulieren krijgen status `new` in `enquiries`.
- **E-mail (F4.5):** in dezelfde transactie als de opslag komen twee rijen in
  `app.email_outbox` (interne melding + bevestiging aan de klant). De response wacht niet op
  SMTP; de aparte e-mailworker verstuurt ze. Geen mail bij honeypot, validatiefout,
  `FORM_CHECK_FAILED`, `PRICE_CHANGED`, `DUPLICATE_REQUEST` of een replay. Zie
  `docs/EMAIL_CONFIGURATION.md`.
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

Met `FORM_TIMING_ACTION=log` (standaard in `env.ts`, voor lokale scripts zonder token) wordt
een afwijking alleen gelogd (`spam.form_timing`) en gaat de aanvraag door. Met `reject` volgt
`422 FORM_CHECK_FAILED`. Sinds F4.5 vraagt de website bij elk formulier een token aan en stuurt
het mee, en staat `deploy/compose.yaml` standaard op `reject`.

**CSRF.** De publieke POST's gebruiken geen cookies of andere ambient credentials (de website
stuurt `credentials: "omit"`), vereisen `Content-Type: application/json` (dus een
CORS-preflight vanuit een vreemde origin, die alleen de toegestane origins doorlaat), een
`Idempotency-Key`-header en een ondertekend formuliertoken. Een andere site kan zo geen
formulier namens een bezoeker indienen.

## 3. Klantendpoints (`/me`, Clerk-token verplicht)

> **F3.1 geïmplementeerd:** `GET /me`, `PATCH /me`, `GET /me/booking-requests` en
> `GET /me/booking-requests/:reference` (details in §9); **F4.9:** `POST
> /me/booking-requests/:reference/cancel` (§9.2). De rest van deze tabel is nog ontwerp
> (F4). Het koppelen van gastaanvragen gebeurt automatisch bij de eerste `GET /me`; een apart
> `claim`-endpoint is niet nodig.

De klant-ID komt **altijd** uit het token (`sub` → `customers.clerk_user_id`). Er bestaat geen
`customerId` in paden of bodies.

| Methode | Endpoint | Beschrijving | Validatie | Response |
|---|---|---|---|---|
| GET | `/me` | Eigen profiel; maakt het `customers`-record aan bij het eerste gebruik (profiel uit Clerk) en synchroniseert het geverifieerde e-mailadres (F4.10, §11.1) | — | `200 {firstName,lastName,email,phone,accountType,company,billingAddress,serviceAddress,missing,…}` |
| POST | `/me/onboarding` | Registratie voltooien, één keer (F4.10, §11.2) | `{firstName,lastName,phone,accountType,company?,billingAddress?,serviceAddress?}` | `200` / `409 ONBOARDING_COMPLETED` |
| PATCH | `/me` | Eigen gegevens bijwerken (F4.10, §11.3) | alle velden van de onboarding optioneel + `expectedVersion`; het e-mailadres wijzigt via Clerk, niet hier | `200` / `409 VERSION_CONFLICT` |
| GET | `/me/vehicles` | Eigen voertuigen | — | `200 [Vehicle]` |
| POST | `/me/vehicles` | Voertuig toevoegen | `{vehicleCategory: slug, makeModel?, label?}` | `201` |
| PATCH | `/me/vehicles/:id` | Wijzigen | idem + `version`; `:id` moet van de klant zijn, anders `404` | `200` |
| DELETE | `/me/vehicles/:id` | Deactiveren (soft) | — | `204` |
| GET | `/me/booking-requests` | Eigen aanvragen | query `status?`, `cursor?` | `200 [BookingRequestSummary]` |
| GET | `/me/booking-requests/:reference` | Detail van één eigen aanvraag | — | `200` / `404` |
| POST | `/me/booking-requests/:reference/cancel` | Annuleren volgens de regels (domeinregels §6) | `{reason?: string ≤ 500, version}` | `200` / `409 INVALID_TRANSITION` |
| POST | `/me/booking-requests/claim` | Gastaanvragen met hetzelfde **geverifieerde** e-mailadres koppelen | — (e-mail uit Clerk, niet uit de body) | `200 {claimed: n}` |

## 4. Adminendpoints (`/admin`, Clerk-token + actieve `staff_members`-rij)

> **Geïmplementeerd in F3.2** (`backend/src/routes/admin.ts`, `routes/admin/*`). De conventies
> staan in §10. Rechten per endpoint komen uit één tabel in de code (`adminRoutePermissions`);
> een route zonder recht in die tabel laat de server niet starten. Rechten per rol:
> `AUTHENTICATION_AND_SECURITY.md` §17.

Rol `owner` mag alles. `staff` mag alleen de routes met "staff" in de kolom Rol. Elke wijziging
vraagt `expectedVersion` (of `revision` voor de uren) en schrijft een regel in `audit_log`.

### 4.1 Boekingsaanvragen

Elke actie gebruikt `services/booking-lifecycle.service.ts`; geen route schrijft zelf een
status, prijs of tijdvak. Een actie antwoordt met het verse detail (`200`).

| Methode | Endpoint | Recht | Rol | Body / query |
|---|---|---|---|---|
| GET | `/admin/booking-requests` | `bookings:read` | staff | `page`, `pageSize` (≤ 100), `status` (komma-lijst), `q` (referentie, naam, e-mail), `location`, `customerId`, `dateField` (`preferred`·`scheduled`·`created`), `from`, `to`, `sort` (`created`·`preferred`·`scheduled`·`reference`), `order` |
| GET | `/admin/booking-requests/:id` | `bookings:read` | staff | detail: snapshot, items met `currentDuration` (`configured`/`not_configured` + `source`), `durationsMissing`, `currentTotalDurationMinutes`, `history` |
| PATCH | `/admin/booking-requests/:id` | `bookings:manage` | staff | `{adminNotes: string ≤ 2000 \| null, expectedVersion}`: alleen de interne notitie |
| POST | `/admin/booking-requests/:id/review` | `bookings:manage` | staff | `{expectedVersion, note?}`: `requested → under_review` |
| POST | `/admin/booking-requests/:id/accept` | `bookings:manage` | staff | `{expectedVersion, note?}`: `requested`/`under_review → accepted`; nooit vanuit `confirmed` |
| POST | `/admin/booking-requests/:id/final-price` | `bookings:manage` | staff | `{finalPriceCents, expectedVersion, note?}`: vastleggen of aanpassen |
| POST | `/admin/booking-requests/:id/customer-agreement` | `bookings:manage` | staff | `{agreedPriceCents, note (verplicht: hoe), expectedVersion}` |
| POST | `/admin/booking-requests/:id/schedule` | `bookings:manage` | staff | `{startAt (ISO 8601 met tijdzone), expectedVersion, note?}`: `accepted → confirmed` |
| POST | `/admin/booking-requests/:id/reschedule` | `bookings:manage` | staff | idem: bevestigde afspraak naar een nieuw tijdvak, atomair |
| POST | `/admin/booking-requests/:id/release` | `bookings:manage` | staff | `{expectedVersion, note?}`: `confirmed → accepted`, tijdvak vrij |
| POST | `/admin/booking-requests/:id/complete` | `bookings:manage` | staff | `{expectedVersion, note?}`: vanaf de starttijd |
| POST | `/admin/booking-requests/:id/cancel` | `bookings:manage` | staff | `{reason (verplicht), expectedVersion}` |

### 4.2 Agenda, blokkades en uren

| Methode | Endpoint | Recht | Rol | Body / query |
|---|---|---|---|---|
| GET | `/admin/schedule` | `schedule:read` | staff | `from`, `to` (max. 62 dagen): `appointments` (met `kind` en `blocksCapacity`), `requests` (voorkeuren, nooit capaciteit), `blockedPeriods`, `detailingWorkHours` |
| GET | `/admin/blocked-periods` | `schedule:read` | staff | `from?`, `to?`, `page`, `pageSize` |
| POST | `/admin/blocked-periods` | `schedule:blocks:manage` | staff | `{startsOn, endsOn, startTime?, endTime?, reason ≤ 100}` → `201`; over een bevestigde afspraak `409 BLOCK_CONFLICT` |
| PATCH | `/admin/blocked-periods/:id` | `schedule:blocks:manage` | staff | velden optioneel + `expectedVersion` |
| DELETE | `/admin/blocked-periods/:id?expectedVersion=n` | `schedule:blocks:manage` | staff | `204`; een voorbije blokkade blijft (`409 INVALID_STATE`) |
| GET · PUT | `/admin/opening-hours` | `work_hours:manage` | owner | PUT `{days: [{weekday, status: "open", opensAt, closesAt} \| {weekday, status: "closed"}], revision}` |
| GET · PUT | `/admin/detailing-work-hours` | `work_hours:manage` | owner | idem, plus `{weekday, status: "not_configured"}`. Moet elke toekomstige bevestigde afspraak blijven bevatten (`409 WORK_HOURS_CONFLICT`) |

### 4.3 Catalogus, prijzen en duur (owner)

| Methode | Endpoint | Recht | Body / query |
|---|---|---|---|
| GET · POST | `/admin/service-categories` | `catalog:manage` | `{slug, name, description?, sortOrder?, active?}` |
| PATCH · DELETE | `/admin/service-categories/:id` | `catalog:manage` | DELETE alleen als de categorie leeg is (`409 RESOURCE_IN_USE`) |
| GET · POST | `/admin/vehicle-categories` | `catalog:manage` | `{slug, name, description?, examples?, sortOrder?, active? (standaard false)}` |
| PATCH · DELETE | `/admin/vehicle-categories/:id` | `catalog:manage` | DELETE alleen zonder aanvragen of klantvoertuigen |
| GET · POST | `/admin/services` | `catalog:manage` | GET `category?`, `active?`; POST `{slug, categoryId, name, role, description?, exclusiveGroup?, requiresCoveredGarageOnSite?, bookable?, visible?, active? (standaard false), sortOrder?, imagePath?}` |
| PATCH · DELETE | `/admin/services/:id` | `catalog:manage` | DELETE alleen als de dienst nooit in een aanvraag of promotie stond; anders deactiveren |
| GET | `/admin/combination-rules` | `catalog:manage` | de regels zoals de API ze toepast, en welk veld ze bepaalt |
| GET | `/admin/prices` | `catalog:manage` | `service?`, `vehicle?`, `location?`: volledige matrix, ook inactieve diensten |
| PUT | `/admin/prices` | `catalog:manage` | `{changes: [{service, vehicle, location, available, priceKind, amountCents \| null, expectedVersion \| null}]}` (≤ 500, één transactie; `null` = ontbrekende rij aanmaken) |
| PATCH | `/admin/prices/:id` | `catalog:manage` | `{available?, priceKind?, amountCents?, expectedVersion}` |
| GET | `/admin/service-durations` | `durations:manage` | `service?`: `settings` (ingestelde rijen) en `effective` per dienst × voertuig × locatie met `status`, `minutes`, `source`, `offered` |
| PUT | `/admin/service-durations` | `durations:manage` | `{changes: [{service, vehicle \| null, location \| null, durationMinutes 1..1440 \| null, expectedVersion \| null}]}`; `null` minuten = instelling verwijderen |

Slugs liggen vast na het aanmaken (snapshots en duurinstellingen verwijzen ernaar).

### 4.4 Zones en instellingen (owner)

| Methode | Endpoint | Recht | Body / query |
|---|---|---|---|
| GET · POST | `/admin/travel-zones` | `zones:manage` | GET met de regels per zone; POST `{slug, name, feeCents, sortOrder?, active?}` |
| PATCH | `/admin/travel-zones/:id` | `zones:manage` | `{name?, feeCents?, sortOrder?, active?, expectedVersion}`; een zone wordt nooit verwijderd |
| GET | `/admin/travel-zones/lookup` | `zones:manage` | `postcode`: winnende regel, zone en aantal overlappende actieve regels (domeinfunctie) |
| GET · POST | `/admin/postcode-rules` | `zones:manage` | GET `zoneId?`; POST `{zoneId, postcodeFrom, postcodeTo, priority, note?, active?}` |
| PATCH · DELETE | `/admin/postcode-rules/:id` | `zones:manage` | (de)activeren met `active` |
| GET · PATCH | `/admin/settings` | `settings:manage` | `{onSiteMinimumCents?, maxPreferenceDaysAhead?, phone?, whatsapp?, email?, street?, postcode?, city?, vatNumber?, expectedVersion}`; de tijdzone is niet wijzigbaar |

### 4.5 Klanten, aanvragen, staff en audit

| Methode | Endpoint | Recht | Rol | Body / query |
|---|---|---|---|---|
| GET | `/admin/customers` | `customers:read` | staff | `q?` (≥ 2 tekens: e-mail, naam, telefoon), `page`, `pageSize`; zonder Clerk-ID |
| GET | `/admin/customers/:id` | `customers:read` | staff | klant, voertuigen, aanvraagoverzicht; `hasAccount` in plaats van de Clerk-ID |
| GET | `/admin/enquiries` | `enquiries:read` | staff | `type?`, `status?` (komma-lijst), `q?`, `page`, `pageSize`; zonder bericht en telefoon |
| GET | `/admin/enquiries/:id` | `enquiries:read` | staff | volledige aanvraag met behandelaar |
| PATCH | `/admin/enquiries/:id` | `enquiries:manage` | staff | `{status? (in_progress·answered·archived), handledBy? (actieve staff-ID \| null), expectedVersion}` |
| GET · POST | `/admin/staff` | `staff:manage` | owner | POST `{clerkUserId, displayName, role}`: Clerk-gebruiker moet bestaan en een geverifieerd adres hebben |
| PATCH | `/admin/staff/:id` | `staff:manage` | owner | `{role?, active?, expectedVersion}`; nooit zichzelf |
| GET | `/admin/audit-log` | `audit:read` | owner | `entity?`, `entityId?`, `from?`, `to?`, `page`, `pageSize` |

Er bestaat geen endpoint om klanten, aanvragen of auditregels te verwijderen.

### 4.6 Promoties en galerij (owner)

| Methode | Endpoint | Recht | Body |
|---|---|---|---|
| GET · POST | `/admin/promotions` | `promotions:manage` | `{name, discountPercent 1..100, startsOn, endsOn, active?, referencePriceCents, services: [slug]}`; `appliedToPrices: false` |
| PATCH · DELETE | `/admin/promotions/:id` | `promotions:manage` | velden optioneel + `expectedVersion` |
| GET · POST | `/admin/gallery` | `gallery:manage` | `{title, description?, category, kind, imageAssetId? \| imagePath?, afterImagePath?, alt, resultConsent?, published?, sortOrder?}`: precies één beeldbron (**F4.11**: `imageAssetId` van een actieve upload, of een vast pad `/media/<naam>.<hash>.<webp\|avif\|jpg\|png>`) |
| PUT | `/admin/gallery/order` | `gallery:manage` | **F4.11.** `{items:[{id, expectedVersion}…]}`: alle items in de nieuwe volgorde, zie §12 |
| POST | `/admin/media` | `gallery:manage` | **F4.11.** Multipart-upload, zie §12 |
| GET | `/admin/media/:assetId/:variant` | `gallery:manage` | **F4.11.** Admin-preview, zie §12 |
| PATCH · DELETE | `/admin/gallery/:id` | `gallery:manage` | velden optioneel + `expectedVersion` |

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
  "slot": { "startAt": "2027-03-16T08:00:00.000Z" },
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
    "preference": { "date": "2027-03-16", "alternativeDate": null, "period": "no_preference" },
    "reservedSlot": { "startAt": "2027-03-16T08:00:00.000Z", "endAt": "2027-03-16T11:00:00.000Z", "durationMinutes": 180 },
    "scheduled": null,
    "message": "Je aanvraag is ontvangen en het gekozen tijdstip is voor je gereserveerd. Dit is nog geen definitief bevestigde afspraak: we bevestigen de prijs en het tijdstip persoonlijk."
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

### 5.5 Administratieve prijswijziging: `PUT /api/v1/admin/prices`

> F2.1-ontwerp. **Geïmplementeerd in F3.2** met `expectedVersion` in plaats van `version`
> (`null` maakt een ontbrekende combinatie aan); zie §4.3 en §10.1.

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

### 5.5b Wijziging van behandelingsduur: `PUT /api/v1/admin/service-durations`

> F2.1-ontwerp onder de naam `/admin/durations`. **Geïmplementeerd in F3.2** als
> `/admin/service-durations` met `expectedVersion`; zie §4.3 en §10.2.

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
  slot: z.object({ startAt: z.iso.datetime({ offset: true }) }).strict(),   // F4.16; vervangt `preference`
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

## 8. Levenscyclus van een aanvraag (F2.4 servicelaag, F3.2 HTTP)

F2.4 bouwt de statusovergangen, eindprijs, akkoord, inplanning en annulering als domeinservice
(`backend/src/services/booking-lifecycle.service.ts`). Sinds F3.2 roepen de admin-routes van
§4.1 alleen deze service aan, met deze foutcodes (aanvullingen in §10.4):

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
| 409 | `SCHEDULE_CONFLICT` | overlap met een andere bevestigde afspraak of een gereserveerde aanvraag (F4.16); met `reference` |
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
| GET | `/me/access` | — | **F4.14.** `200 {data:{staffRole: "owner"\|"staff"\|null}}` · `401` gast. Zonder bijwerkingen (maakt of koppelt geen klantrecord) en zonder invoer; geeft geen rechten. De website vraagt dit vóór `/admin/session`, zodat een klant geen verwachte 403 in de console krijgt. `/admin/session` en alle adminroutes blijven `403` voor niet-staff. `Cache-Control: no-store` |
| GET | `/me` | — | `200 {data:{firstName,lastName,email,emailVerified,phone,version,createdAt,staffRole,account:{outcome,claimedRequests}}}`. Eerste aanroep koppelt of maakt het klantrecord (§9.3) |
| PATCH | `/me` | sinds F4.10 het volledige profiel, zie §11.3 (`phone` kan niet meer gewist worden) | `200` nieuw profiel · `400 VALIDATION_ERROR` (met `fields`; zelfde regels als de website) · `409 VERSION_CONFLICT`. E-mail wijzigt alleen in Clerk |
| GET | `/me/booking-requests` | — | `200 [{reference,status,location,vehicleCategoryName,vehicleMakeModel,postcode,street,city,travelZoneName,preferredDate,alternativeDate,preferredPeriod,priceKind,servicesSubtotalCents,totalCents,travelFeeCents,finalPriceCents,customerAgreedAt,customerAgreedPriceCents,cancelledAt,scheduledStartAt,scheduledEndAt,version,createdAt,services[],extras[]}]` (F4.9: adres, merk/model, akkoordprijs, annulatiedatum en de namen van behandelingen en extra's), nieuwste eerst, max. 100 |
| GET | `/me/appointments` | query strict: `group=upcoming\|past` (verplicht), `page` ≥ 1 (standaard 1), `pageSize` 1–50 (standaard 10); een `customerId` of ander veld geeft `400 VALIDATION_ERROR` | Accountvenster. `200 {data:[…zelfde velden als de lijst + totalDurationMinutes], page:{page,pageSize,total}}`. `upcoming` = `requested`, `under_review`, `accepted`, `confirmed`, oplopend; `past` = `completed`, `cancelled`, aflopend. Moment = `scheduledStartAt`, anders het begin van `preferredDate` in Europe/Brussels; bij gelijke stand `createdAt` en id, zodat pagina's niets overslaan of herhalen. Gefilterd, gesorteerd en geteld in PostgreSQL, alleen op het klant-ID uit de Clerk-sessie; geen limiet van 100 zoals de oude lijst · `401` gast |
| GET | `/me/booking-requests/:reference` | — | `200` zelfde velden + `items[{service,name,priceKind,amountCents,role}]` + `history[{fromStatus,toStatus,actor,createdAt}]` (zonder notities of medewerkersnamen) · `404 NOT_FOUND` voor een onbekende **of andermans** referentie · `400` bij een ongeldige referentie |
| POST | `/me/booking-requests/:reference/cancel` | `{expectedVersion, reason? ≤ 500}` strict (een `customerId`, status of ander veld geeft `400`) | F4.9. `200` de bijgewerkte eigen aanvraag (status `cancelled`) · `404` onbekende of andermans referentie · `409 CONFIRMED_NOT_CANCELLABLE` voor een bevestigde afspraak (“Deze afspraak is definitief bevestigd. Neem contact met ons op om een annulering te bespreken.”) · `409 INVALID_TRANSITION` voor afgewerkt of al geannuleerd · `409 VERSION_CONFLICT` bij een verouderde versie. Alleen `requested`, `under_review` en `accepted`; loopt via `booking-lifecycle.service.ts` (rij-lock, statusgebeurtenis, audit, één transactie). Ook eigenaar en medewerkers handelen hier als klant, nooit met beheerrechten |
| GET | `/admin/session` | — | `200 {data:{role,permissions[],staffMemberId,displayName}}` voor actieve staff (F4.8: eigen `staff_members`-ID en weergavenaam, zodat het paneel de naam toont en een bericht “aan mij” kan toewijzen; geen Clerk-ID) · `401` gast · `403` andere gebruikers |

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

## 10. Admin-API (F3.2)

### 10.1 Conventies

| Onderwerp | Afspraak |
|---|---|
| Toegang | Clerk-token van een actieve `staff_members`-rij. Volgorde: gast `401` → geen staff `403` → recht van de route ontbreekt `403` → pas dan validatie (`400`). Staff krijgt dus `403` op een owner-route, wat de body ook bevat |
| Versies | elke bewerkbare rij heeft `version`. PATCH en acties sturen `expectedVersion`; verouderd → `409 VERSION_CONFLICT` met `currentVersion`, en er verandert niets. DELETE: `?expectedVersion=n`. Uren gebruiken `revision` (hash van de week) |
| Batches | `PUT /prices` en `PUT /service-durations` zijn één transactie: één fout (validatie, versie) en er wordt niets opgeslagen. Een conflict noemt `service`, `vehicle`, `location` |
| Paginering | lijsten met `page` (vanaf 1) en `pageSize` (1–100, standaard 25); response `{data, page: {page, pageSize, total}}`. Configuratiematrices (prijzen, duur, zones) komen volledig terug |
| Onbekende velden | altijd `400 VALIDATION_ERROR` (Zod `strict`), ook in query's |
| Bedragen | gehele centen incl. btw, `0 … 10 000 000`; `priceKind = on_request` ⇔ `amountCents = null` |
| Duur | gehele minuten `1 … 1440`; `null` = niet ingesteld. Er bestaat geen standaardduur |
| Caching | `Cache-Control: no-store`, `Vary: authorization` |
| Audit | elke geslaagde wijziging: één `audit_log`-regel in dezelfde transactie met actor, actie, entiteit, ID, tijdstip, request-ID en alleen de gewijzigde velden. Een geweigerde wijziging laat geen auditregel achter; ze staat als `admin.rejected` in de log (route, status, staff-ID; geen body) |

### 10.2 Voorbeeld: duur instellen

`PUT /api/v1/admin/service-durations`

```json
{
  "changes": [
    { "service": "interior", "vehicle": null, "location": null, "durationMinutes": 120, "expectedVersion": null },
    { "service": "interior", "vehicle": "suv", "location": "on_site", "durationMinutes": 165, "expectedVersion": null }
  ]
}
```

*(De minuten zijn een voorbeeld van invoer door de eigenaar, geen voorgestelde waarden.)*

Response `200`: `settings` (de ingestelde rijen van de gewijzigde diensten met `version`) en
`effective`, bv. `{"service":"interior","vehicle":"suv","location":"on_site","status":"configured","minutes":165,"source":"vehicle_location","offered":true}`
en voor een dienst zonder instelling `{"status":"not_configured","minutes":null,"source":null}`.

### 10.3 Voorbeeld: herplannen

`POST /api/v1/admin/booking-requests/<id>/reschedule` met
`{"startAt":"2027-03-16T14:00:00+01:00","expectedVersion":7,"note":"Klant vroeg later"}`.

- Gelukt: de historiek toont `confirmed → accepted → confirmed`.
- Geweigerd (overlap, blokkade, werkuren, duur): de afspraak behoudt haar oude tijdvak en
  versie.

### 10.4 Foutcodes (F3.2)

| HTTP | code | Wanneer |
|---|---|---|
| 400 | `VALIDATION_ERROR` | ook: onbekende referentie (categorie, zone, dienst, behandelaar) met `fields` |
| 403 | `FORBIDDEN` | geen staff; recht ontbreekt; inactieve staff (ook als de rol net in de databank werd ingetrokken) |
| 409 | `VERSION_CONFLICT` | met `currentVersion` of `currentRevision` |
| 409 | `INVALID_TRANSITION` | ook `accept` op een bevestigde afspraak (gebruik `release` of `reschedule`) |
| 409 | `RESOURCE_IN_USE` | verwijderen terwijl boekingshistoriek of andere gegevens ernaar verwijzen; met `usage` |
| 409 | `BLOCK_CONFLICT` | blokkade over bevestigde afspraken; met `appointments [{reference, scheduledStartAt}]` |
| 409 | `WORK_HOURS_CONFLICT` | werkuren die een toekomstige bevestigde afspraak uitsluiten; met `appointments` |
| 409 | `CONFLICT` | slug bestaat al |
| 409 | `INVALID_STATE` | voorbije blokkade verwijderen; eindprijs na bevestiging |
| 422 | `DURATION_EXCEEDS_WORK_DAY` | de totale duur is langer dan de werkuren van die dag; met `totalDurationMinutes`. Meerdaagse afspraken bestaan niet |

## 11. Klantenprofiel en registratie (F4.10)

### 11.1 `GET /api/v1/me`

Maakt of koppelt het klantrecord zoals in §9.3 en controleert daarna het e-mailadres bij Clerk.

```json
{
  "data": {
    "firstName": "An", "lastName": "Peeters",
    "email": "an@example.com", "emailVerified": true,
    "phone": "+32470123456",
    "accountType": "business",
    "onboardingCompleted": true,
    "company": { "companyName": "Glans BV", "vatNumber": "BE0403170701",
                 "enterpriseNumber": null, "billingEmail": "boekhouding@example.com" },
    "companyActive": true,
    "billingAddress": { "street": "Raapstraat", "houseNumber": "34", "box": null,
                        "postcode": "9100", "city": "Sint-Niklaas", "country": "BE" },
    "serviceAddress": null,
    "missing": [],
    "version": 3, "createdAt": "…", "staffRole": null,
    "emailSync": "unchanged",
    "account": { "outcome": "existing", "claimedRequests": 0 }
  }
}
```

- `company` blijft zichtbaar na een wissel naar particulier, met `companyActive: false`.
- `missing`: velden voor een volledig profiel (`firstName`, `lastName`, `phone`, `accountType`;
  voor een bedrijf ook `companyName` of `vatNumber` en `billingAddress`).
- `emailSync`: `unchanged`, `synced` (kopie bijgewerkt naar het geverifieerde Clerk-adres),
  `unverified` (Clerk-adres niet geverifieerd, kopie behouden) of `unavailable` (Clerk
  onbereikbaar, kopie behouden).

### 11.2 `POST /api/v1/me/onboarding`

Eén keer per klant; vraagt een geverifieerd e-mailadres (anders `403 EMAIL_NOT_VERIFIED`).

| Veld | Regel |
|---|---|
| `firstName`, `lastName` | verplicht |
| `phone` | verplicht, Belgisch of internationaal formaat |
| `accountType` | `individual` of `business` |
| `company` | verplicht bij `business` (`companyName` verplicht; `vatNumber`, `enterpriseNumber`, `billingEmail` optioneel); verboden bij `individual` |
| `billingAddress`, `serviceAddress` | optioneel: `{street, houseNumber, box?, postcode, city, country?}` |

Antwoord `200 {data: profiel}` met dezelfde velden als §11.1 (zonder `emailSync` en `account`). Een tweede oproep geeft `409
ONBOARDING_COMPLETED`; ongeldige of onbekende velden (ook `role`, `staffRole`, `isAdmin`,
`customerId`, `email`, `clerkUserId`) geven `400 VALIDATION_ERROR` en er wordt niets bewaard.

### 11.3 `PATCH /api/v1/me`

Body: alle velden van §11.2 optioneel, plus `expectedVersion` (verplicht). `null` voor een
adres verwijdert dat standaardadres. Het e-mailadres kan hier niet gewijzigd worden.

- Wissel naar `business` zonder bewaard of meegestuurd bedrijf → `400` op `company.companyName`.
- `company` meesturen bij een particulier account → `400`.
- Verouderde versie → `409 VERSION_CONFLICT` met `currentVersion`.
- Een lege wijziging → `400`.

### 11.4 Btw-nummer

Alleen syntax: spaties, punten en streepjes worden verwijderd. Belgisch `BE` + 10 cijfers (een
9-cijferig nummer krijgt een voorloopnul), beginnend met 0 of 1 en met geldige modulo-97-controle;
andere EU-voorvoegsels alleen op vorm. Er is geen VIES-controle.

### 11.5 Foutcodes (F4.10)

| Code | HTTP | Wanneer |
|---|---|---|
| `ONBOARDING_COMPLETED` | 409 | tweede `POST /me/onboarding` |
| `VALIDATION_ERROR` | 400 | ongeldige of onbekende velden, ontbrekende bedrijfsnaam |
| `EMAIL_NOT_VERIFIED` | 403 | onboarding zonder geverifieerd e-mailadres |
| `VERSION_CONFLICT` | 409 | `PATCH /me` met verouderde `expectedVersion` |

## 12. Galerij en media-upload (F4.11)

Architectuur, limieten, opslag, retentie en back-up: `docs/MEDIA_STORAGE.md`.

### 12.1 Admin (eigenaar, `gallery:manage`)

| Methode | Endpoint | Request | Response |
|---|---|---|---|
| POST | `/admin/media` | `multipart/form-data` met precies één deel `file` (max. 15 MB). De bestandsnaam en het MIME-type van de client worden genegeerd | `201 {data: asset, duplicate: false}`, of `200 {data: asset, duplicate: true}` als dezelfde foto (SHA-256) al bestaat. `asset` = `{id, status, sourceFormat, sourceBytes, mimeType, width, height, createdAt, variants:[{variant,width,height,bytes}], previewPath}`, zonder opslagsleutel of pad |
| GET | `/admin/media/:assetId/:variant` | `variant` = `thumb\|standard\|large` | WebP-bestand, ook niet-gepubliceerd of gearchiveerd; `Cache-Control: private, no-store` |
| PUT | `/admin/gallery/order` | `{items:[{id, expectedVersion}…]}`, alle items precies één keer, in de nieuwe volgorde | `200` met de lijst. Een onvolledige of verouderde lijst geeft `409 VERSION_CONFLICT`. Posities worden 10, 20, 30… |
| POST · PATCH | `/admin/gallery`, `/admin/gallery/:id` | `imageAssetId` koppelt een upload; een nieuwe `imageAssetId` in PATCH = **vervangen** | Het vorige asset wordt gearchiveerd als geen ander item het gebruikt |
| DELETE | `/admin/gallery/:id` | `expectedVersion` | `{archivedMediaAssets:[id…]}`; de bestanden blijven tot de opruimtaak (standaard 30 dagen) |

Uploadflow in de UI: eerst `POST /admin/media`, daarna `POST /admin/gallery` (nieuw) of
`PATCH /admin/gallery/:id` (vervangen) met de teruggegeven `id`. Een asset dat binnen 24 uur
niet gekoppeld is, wordt door de opruimtaak gearchiveerd. Elke upload schrijft één auditregel
(`media_asset`, `media_asset_upload`: formaat, bytes, afmetingen, varianten, zonder
bestandsnaam).

### 12.2 Publiek

| Methode | Endpoint | Response |
|---|---|---|
| GET | `/gallery` | `[{id, title, description, category, kind, alt, position, image:{src, thumb, width, height, srcset:[{src,width}]}, afterImage}]`: alleen gepubliceerde items, in volgorde; een item met een gearchiveerd asset valt weg. Voor een vast beeld is `image.src` het `/media/`-pad en zijn `width`/`height` `null`. `Cache-Control: public, no-cache` + ETag (F4.14: altijd revalideren, `304` als ongewijzigd) |
| GET | `/media/:assetId/:variant` | WebP als het asset actief is **en** door een gepubliceerd item gebruikt wordt, anders `404` (ook bij een ongeldige id of variant). Headers: `Content-Type: image/webp`, `X-Content-Type-Options: nosniff`, `Content-Disposition: inline`, `Cache-Control: public, max-age=86400`, ETag (`304` bij `If-None-Match`), `Cross-Origin-Resource-Policy: cross-origin`. Een `404` krijgt `Cache-Control: no-store` (F4.14). Rate limit `mediaFiles` (600/min) |

URL's zijn relatief (`/api/v1/media/<uuid>/<variant>`). Een vervangen foto krijgt een nieuwe id
en dus een nieuwe URL.

### 12.3 Foutcodes (F4.11)

| Code | HTTP | Wanneer |
|---|---|---|
| `MEDIA_MISSING` | 400 | geen multipart, geen deel `file`, extra velden of een tweede bestand |
| `MEDIA_TOO_LARGE` | 413 | origineel groter dan 15 MB |
| `MEDIA_UNSUPPORTED_TYPE` | 415 | signatuur geen JPEG/PNG/WebP, of de decoder ziet een ander formaat (SVG, HTML, JS, PDF, exe, GIF, …) |
| `MEDIA_UNREADABLE` | 422 | beschadigd of afgebroken beeld |
| `MEDIA_DIMENSIONS` | 422 | kleiner dan 200 px, groter dan 12 000 px per zijde of meer dan 50 megapixel |
| `MEDIA_NOT_FOUND` | 422 | `imageAssetId` bestaat niet of is gearchiveerd |
| `MEDIA_STORAGE_FAILED` | 503 | het volume kon niet schrijven; er wordt niets opgeslagen |
| `MEDIA_UNAVAILABLE` | 503 | de API draait zonder `MEDIA_ROOT` |
| `RATE_LIMITED` | 429 | meer dan 30 uploads per 10 minuten |

## 13. Boeken met een klantenprofiel (F4.12)

`POST /api/v1/booking-requests` blijft één endpoint voor gasten en aangemelde gebruikers. Er is
geen tweede boekings-API. De body is ongewijzigd en strikt: `customerId`, `clerkUserId`,
`company`, `customerAccountType`, `role` of elk ander onbekend veld geeft `400 VALIDATION_ERROR`.

### 13.1 Klantidentiteit

| Aanvrager | Gevolg |
|---|---|
| Geen `Authorization` | Gast: geen klantkoppeling, geen profielsnapshot, contactgegevens uit de body |
| Ongeldig of verlopen token | `401 UNAUTHENTICATED`, nooit stil als gast. De website vraagt één vers token en stuurt opnieuw met dezelfde `Idempotency-Key` |
| Geldig token (klant, eigenaar, medewerker of nieuwe gebruiker) | `resolveCustomerAccount`: eigen klantrecord op Clerk-user-id, anders koppelen of aanmaken op het **geverifieerde** primaire e-mailadres (één ongekoppeld record → koppelen; geen → nieuw; meerdere → nieuw, niets samengevoegd). Advisory locks voorkomen dubbele records bij gelijktijdige aanvragen |
| Registratie niet voltooid | `409 PROFILE_INCOMPLETE`: niets opgeslagen. Het klantrecord kan wel aangemaakt zijn; de registratie gebeurt via `POST /me/onboarding` |
| E-mailadres niet geverifieerd / account geblokkeerd | `403 EMAIL_NOT_VERIFIED` / `403 ACCOUNT_DISABLED`: geen record, geen koppeling |
| Clerk onbereikbaar bij een eerste koppeling | `503 IDENTITY_UNAVAILABLE` |

Eigenaar en medewerkers handelen hier als klant. De statusgebeurtenis heeft actor `customer` met
hun `customer_id` en zonder `staff_member_id`. Er wordt geen `staff_members`-rij gelezen voor
rechten of geschreven, en `/admin` blijft afhangen van de bestaande staffrol.

### 13.2 Wat in de aanvraag komt

| Veld | Bron bij een aangemelde boeker |
|---|---|
| `contact_first_name`, `contact_last_name`, `contact_phone`, opmerkingen | body (de wizard vult ze uit het profiel; ze mogen voor deze aanvraag afwijken, het profiel verandert niet) |
| `contact_email` | altijd het e-mailadres van het klantrecord (kopie van het geverifieerde Clerk-adres), nooit de body |
| `customer_account_type`, `company_name`, `vat_number`, `enterprise_number`, `billing_email`, `billing_*` | het opgeslagen profiel op het moment van indienen (`bookingProfileSnapshot`) |
| `postcode`, `street`, `city` (serviceadres) | body, alleen bij `on_site`: het werkelijk gekozen adres. Bij `detailcenter` leeg. Het facturatieadres wordt hier nooit gebruikt |

Prijsvalidatie (`expectedTotalCents`, `409 PRICE_CHANGED`), idempotentie, het ondertekende
formuliertoken en de daglimiet blijven ongewijzigd.

### 13.3 Website

- De wizard leest het profiel met `GET /api/v1/me` via de bestaande client (`useBookingProfile`),
  één keer per Clerk-gebruiker, en vult alleen lege velden aan. Het e-mailveld is dan alleen-lezen.
- `409 PROFILE_INCOMPLETE` en een onvoltooide registratie tonen "Vervolledig eerst je profiel"
  met een link naar `/account?terug=boeken`. Na de registratie keert de gebruiker terug naar
  `/exclusieve-detailing#boeken`; de draft blijft bewaard.
- Bedrijven zien hun bedrijfs- en facturatiegegevens uit het account. Ontbrekende velden vullen
  ze aan in Mijn account (`?tab=profiel&terug=boeken`); een aanvraag wijzigt het profiel nooit.


## 14. Beschikbaarheid en tijdslotreservatie (F4.16)

De rekenregels staan in `docs/BOOKING_DOMAIN_RULES.md` §16.

### 14.1 `GET /api/v1/availability`

Voorbeeld:
`GET /api/v1/availability?services=interior,exterior&vehicle=suv&location=on_site&postcode=9000&from=2027-03-15&to=2027-03-28`

Validatie gebeurt aan de serverkant (strict, onbekende parameters geven `400`):
- dezelfde selectieregels als bij het boeken (`SELECTION_INVALID`, `INVALID_SERVICE_COMBINATION`,
  `INVALID_POSTCODE`, enzovoort);
- `from > to` of meer dan 62 dagen geeft `400 VALIDATION_ERROR`;
- het bereik wordt begrensd tot vandaag … `latestDate`.

Antwoord `200`:

```json
{
  "data": {
    "status": "available",
    "message": null,
    "timezone": "Europe/Brussels",
    "durationMinutes": 180,
    "slotIntervalMinutes": 30,
    "missingServices": [],
    "from": "2027-03-15",
    "to": "2027-03-28",
    "latestDate": "2028-03-15",
    "dates": [
      { "date": "2027-03-16", "slots": [ { "startAt": "2027-03-16T08:00:00.000Z", "time": "09:00" } ] }
    ]
  }
}
```

- `dates` bevat alleen dagen met minstens één vrij startuur.
- `status` is een van:
  - `available`;
  - `duration_not_configured` (met `missingServices`);
  - `slot_interval_not_configured`;
  - `work_hours_not_configured`.
- Bij elke status behalve `available` zijn `dates` leeg en bevat `message` een Nederlandse uitleg.
- Het antwoord bevat nooit een naam, referentie, adres of andere eigenschap van een andere boeking
  of blokkade.

### 14.2 Reserveren met `POST /api/v1/booking-requests`

- **Verzoek.** De body verlangt `slot: {startAt}` (ISO met offset). Het oude veld `preference` wordt
  geweigerd (`400`). Validatie, prijscontrole, honeypot, idempotency, dagquotum en het profiel
  (F4.12) blijven ongewijzigd.
- **Opslag.** De server berekent de duur zelf en controleert het startuur opnieuw onder een lock.
  Hij bewaart `scheduled_start_at` en `scheduled_end_at` in dezelfde transactie.
- **Antwoord.** Het antwoord heeft `reservedSlot: {startAt, endAt, durationMinutes}`. `scheduled`
  blijft `null` tot de aanvraag `confirmed` is.
- **Fouten.**

| HTTP | code | Wanneer |
|---|---|---|
| 409 | `SLOT_UNAVAILABLE` | het startuur is niet (meer) vrij: bezet, geblokkeerd, buiten de werkuren, buiten het raster, in het verleden of na de horizon |
| 422 | `PLANNING_UNAVAILABLE` | duur, interval of werkuren ontbreken; met `status` zoals in §14.1 |

### 14.3 Klant en admin

- `/me/booking-requests` toont het gekozen tijdstip als "gereserveerd, nog niet bevestigd" (de
  velden `scheduledStartAt` en `scheduledEndAt` bij een niet-bevestigde status).
- `GET /admin/schedule` geeft in `appointments` ook reservaties terug:
  - `kind: "reservation"` met `services[]` en `blocksCapacity: true`;
  - geannuleerde rijen als `cancelled_appointment` met `blocksCapacity: false`.
  `requests` bevat alleen nog aanvragen zonder tijdstip.
- `PATCH /admin/settings` accepteert `slotIntervalMinutes`: een veelvoud van 5, van 5 tot 240, of
  `null` voor niet ingesteld.

## 15. Reistijdbuffer (F4.17)

De rekenregels staan in `docs/BOOKING_DOMAIN_RULES.md` §17.

### 15.1 `POST /api/v1/availability`

Dit is dezelfde vraag als `GET /api/v1/availability` (§14.1), als JSON-body. Het adres op locatie
staat daardoor nooit in een URL. De website gebruikt alleen deze vorm; `GET` blijft bestaan, maar
zonder adres.

```json
{
  "services": ["interior", "exterior"],
  "vehicle": "suv",
  "location": "on_site",
  "postcode": "9000",
  "address": { "street": "Voorbeeldstraat 1", "city": "Gent" },
  "coveredGarage": null,
  "from": "2027-03-15",
  "to": "2027-04-11"
}
```

- **Validatie.** De body is strict: onbekende velden, zoals `customerId`, geven `400`. Dezelfde
  rate limit als `GET` geldt.
- **Sessie.** Met een geldig sessietoken vergelijkt de server het adres met de eigen afspraken van
  die klant. Afspraken van anderen gelden altijd als een andere plaats. Er wordt nooit een
  klantrecord aangemaakt of gekoppeld.
- **Statussen.** Er komt `travel_buffer_not_configured` bij, voor een aanvraag op locatie wanneer
  de eigenaar nog geen buffer instelde. `dates` is dan leeg en `message` legt het uit.

### 15.2 Fouten

| HTTP | code | Wanneer |
|---|---|---|
| 409 | `TRAVEL_BUFFER_CONFLICT` | `POST /booking-requests`: de verplaatsing van de vorige of naar de volgende afspraak laat te weinig tijd. Zonder details over de andere boeking |
| 409 | `TRAVEL_BUFFER_CONFLICT` | `POST /admin/booking-requests/:id/schedule` of `/reschedule`: dezelfde regel, met `reference`, `gapMinutes` en `requiredMinutes` van de buur |
| 422 | `PLANNING_UNAVAILABLE` | ook met `status: "travel_buffer_not_configured"` (op locatie, buffer niet ingesteld) |
| 409 | `TRAVEL_BUFFER_SETTING_CONFLICT` | `PATCH /admin/settings`: de nieuwe buffer zou bestaande afspraken onuitvoerbaar maken. Er wordt niets opgeslagen |

Voorbeeld `TRAVEL_BUFFER_SETTING_CONFLICT`:

```json
{
  "error": {
    "code": "TRAVEL_BUFFER_SETTING_CONFLICT",
    "message": "Deze reistijdbuffer past niet bij de bestaande planning: …",
    "conflicts": [
      {
        "earlier": { "reference": "AW-2027-00011", "endAt": "2027-03-15T08:30:00.000Z", "location": "detailcenter" },
        "later": { "reference": "AW-2027-00012", "startAt": "2027-03-15T08:30:00.000Z", "location": "on_site" },
        "date": "2027-03-15",
        "gapMinutes": 0,
        "requiredMinutes": 30,
        "missingMinutes": 30
      }
    ]
  }
}
```

### 15.3 Admin

- `GET/PATCH /admin/settings`: het veld `travelBufferMinutes` is een geheel getal van 0 tot 240 in
  stappen van 5, of `null` voor niet ingesteld. Alleen de bestaande permissie `settings:manage`
  (eigenaar) mag het wijzigen.
- `GET /admin/schedule` geeft ook:
  - `travelBufferMinutes`;
  - `travelConflicts[]` met `earlierReference`, `laterReference`, `gapMinutes` en
    `missingMinutes`. Dat zijn opeenvolgende actieve afspraken in de periode die te dicht bij
    elkaar liggen.
  Adressen worden niet teruggegeven.

## 16. Accountvenster (klantenportaal als popup)

- De accountknop in de header opent het accountvenster boven de huidige pagina. Er is geen
  navigatie naar `/account`; die route blijft als technische terugvaloptie bestaan.
- Het venster gebruikt alleen bestaande `/api/v1/me`-endpoints plus `GET /me/appointments`
  (§9-tabel):
  - **Overzicht:** `GET /me` en de eerste pagina van `upcoming`.
  - **Mijn afspraken:** `upcoming` en `past` per pagina van 10, met "Oudere afspraken laden".
  - **Details:** `GET /me/booking-requests/:reference`.
  - **Annuleren:** `POST /me/booking-requests/:reference/cancel`.
  - **Mijn gegevens:** `GET /me` en `PATCH /me`, of `POST /me/onboarding` zolang de registratie
    niet af is.
- Er komen geen nieuwe statussen bij. "Tijdstip gereserveerd, nog niet bevestigd" is een tweede
  label voor een open aanvraag (`requested`, `under_review` of `accepted`) met een gekozen
  starttijd (F4.16). Een geweigerde aanvraag heeft status `cancelled` en in de historiek
  "door Autowascenter".
- Na een geslaagde annulering worden alle `/me`-gegevens én de beschikbaarheid
  (`availability`-queries) opnieuw opgehaald. De server heeft de reservatie in dezelfde
  transactie al vrijgegeven.
