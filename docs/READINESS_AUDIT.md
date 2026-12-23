# Readiness-audit — Autowascenter (F4.0)

Datum: 21 december 2026 · Basis: lokale `main` op commit `60805cb` (6 commits vóór `origin/main`)
· Werkmap: `F:\repo_autowascenter_nieuw` (het pad `C:\Users\ilkay\Documents\repo_autowascenter_nieuw`
bestaat niet; `Documents\autowascenter_nieuw` is een lege repository zonder commits, `Documents\autowascenter`
is de oude repository en is niet gebruikt of gewijzigd).

Deze audit wijzigt geen code. Gecontroleerd is de actuele broncode, de lokale PostgreSQL-databank
(alleen `BEGIN READ ONLY` … `ROLLBACK`, geen persoonsgegevens opgevraagd), de configuratie van de
Clerk Development-instance (alleen lezen) en de testsuites (die draaien in tijdelijke databanken
`aw_test_<random>` en raken bestaande gegevens niet).

## Update F4.7 — publieke website leest de live catalogus

Sinds F4.7 (commit `feat: connect public website to live backend catalog`) leest de publieke
website **catalogus, prijzen, voertuigcategorieën, combinatieregels, zones, postcoderegels, het
minimum op locatie, bedrijfsgegevens en openingsuren** uit PostgreSQL via de publieke API
(`GET /api/v1/catalog`, nieuw `GET /api/v1/business`, `GET /api/v1/opening-hours`). Een wijziging
via de admin-API is zonder redeploy binnen ongeveer 30 seconden zichtbaar. Bij een API-storing
toont de website geen enkele prijs maar een melding met “Opnieuw proberen”; contactgegevens en
openingsuren vallen dan terug op de gepubliceerde waarden. Ingelogde klanten sturen bij het
indienen hun Clerk-sessietoken mee, zodat de aanvraag aan hun klantrecord gekoppeld wordt (punt D
hieronder). Details: `docs/BACKEND_ARCHITECTURE.md` §17.

Nog **niet** gekoppeld: het klantportaal en annuleren (F4.9), het zakelijk profiel (F4.10, intussen gebouwd), foto-upload (F4.11, intussen gebouwd). Bewust statisch:
carwashformules en -prijzen (niet in de databank), bedrijfsnaam/tagline/Instagram, de redactionele
teksten van de 22 regio's (bedragen erin worden live ingevuld) en het adres in de e-mailsjablonen.
De SMTP-test (F4.6) is uitgesteld en de SMTP-configuratie is niet gewijzigd.

## Update F4.8 — adminpaneel op de admin-API

Sinds F4.8 (commit `feat: connect admin dashboard to backend management API`) werkt het volledige
adminpaneel met de bestaande admin-API en dus met PostgreSQL: boekingen (zoeken, filteren,
detail, alle statusacties), agenda (dag/week/lijst) en blokkades, diensten en categorieën,
prijzen (bulk, in centen, daarna controle via de publieke catalogus), behandelingsduur,
openings- en werkuren, zones en postcoderegels, bedrijfsgegevens, klanten, inbox, medewerkers,
promoties (niet toegepast op prijzen), galerij (metadata) en het auditlog. Er wordt niets meer
lokaal bewaard; elke wijziging wordt na het API-antwoord opnieuw geladen. De kolom “Frontend” in
tabel 3 is daarmee voor al die rijen ✅. Details: `docs/BACKEND_ARCHITECTURE.md` §18.

## Update F4.9 — klantenportaal en eigen annulering

Sinds F4.9 (commit `feat: implement customer portal and secure booking cancellation`) is
`/account` geen demo meer: het vraagt een Clerk-sessie (gast → `/sign-in?redirect=…`) en leest
alleen `/api/v1/me` (profiel, eigen aanvragen, detail met verloop). Klanten annuleren zelf een
aanvraag die ontvangen, in behandeling of aanvaard is (`POST /me/booking-requests/:reference/cancel`,
via de bestaande lifecycle met historiek en audit); een bevestigde afspraak alleen via contact.
`src/lib/portal.ts` en `portal-ui.tsx` zijn verwijderd. Secties 5, 8 en 9 zijn daarmee voor de
klantzijde `COMPLEET`; zakelijke profielvelden volgen in F4.10. Details:
`docs/BACKEND_ARCHITECTURE.md` §19.

## Update F4.10 — klanten- en bedrijfsprofiel, registratie in twee stappen

Sinds F4.10 (commit `feat: implement customer and business profiles`) heeft een klant een
volledig profiel in PostgreSQL. Clerk blijft de enige bron voor aanmelden, wachtwoord, het
primaire e-mailadres en de verificatie ervan.

- **Registratie.** `/sign-up` (Clerk: naam, e-mail, verificatie) → `/account` toont zolang
  `onboardingCompleted` false is alleen het onboardingformulier: gsm, Particulier of Bedrijf,
  voor een bedrijf de bedrijfsnaam (btw, ondernemingsnummer, facturatie-e-mail optioneel) en
  optioneel een facturatie- en een standaard serviceadres → `POST /api/v1/me/onboarding`.
  Pas daarna verschijnen de tabbladen. Een tweede onboarding geeft `409 ONBOARDING_COMPLETED`.
- **Profiel.** `PATCH /me` wijzigt namen, gsm, accounttype, bedrijfsgegevens en beide adressen
  (gestructureerd: straat, huisnummer, bus, postcode, gemeente, land). Het e-mailadres is
  alleen-lezen en wijzigt via Clerk.
- **Accounttype.** Naar Bedrijf vraagt bedrijfsgegevens. Naar Particulier vraagt een bevestiging; de
  bedrijfsgegevens blijven bewaard maar zijn inactief (`companyActive: false`).
- **Snapshots.** Een nieuwe aanvraag van een ingelogde klant bewaart accounttype, bedrijf, btw,
  ondernemingsnummer, facturatie-e-mail en facturatieadres. Een databanktrigger verbiedt
  latere wijzigingen.
- **Rollen.** Publieke registratie maakt alleen klanten. Rollen komen uitsluitend uit actieve
  `staff_members`-rijen (ongewijzigd sinds F3.1).

Secties 5, 6 en 10 zijn daarmee `COMPLEET`. Open: privacybeslissingen over bewaartermijnen van
inactieve bedrijfsgegevens en snapshots, VIES-controle (bewust niet), facturatie (latere fase).
Details: `docs/DATABASE_DESIGN.md` §15, `docs/API_SPECIFICATION.md` §11,
`docs/AUTHENTICATION_AND_SECURITY.md` §19.

## Update F4.11 — echte foto-upload, permanente opslag en dynamische galerij

Sinds F4.11 (commit `feat: implement persistent gallery image uploads`) uploadt de eigenaar foto's
in het adminpaneel (tab Galerij). De publieke pagina `/galerij` toont ze zonder codewijziging of
deployment.

- **Upload.** `POST /api/v1/admin/media` (multipart, gestreamd, max. 15 MB, eigenaar via
  `gallery:manage`, rate limit, audit). Alleen JPEG, PNG en WebP: de bestandssignatuur en de
  decoder (sharp) moeten overeenkomen. SVG, HTML, JS, PDF, uitvoerbare bestanden en andere data
  worden met een foutcode geweigerd. Afmetingen 200–12 000 px en max. 50 MP, gecontroleerd vóór
  het decoderen; beschadigde bestanden worden geweigerd.
- **Verwerking.** Herencodering naar drie WebP-varianten (480/1280/2048 px, nooit vergroot). EXIF
  en GPS worden verwijderd en het origineel wordt niet bewaard. Ontdubbeling gebeurt op SHA-256.
- **Opslag.** Docker named volume `autowascenter-new_media_data` op `/data/media`, alleen in de
  API-container (non-root, read-only rootfs, `cap_drop: ALL`). Gegenereerde UUID-sleutels; de
  databank bevat geen paden. Lokaal getest: de foto overleeft het opnieuw aanmaken van de container
  en een herstart van het project.
- **Databank.** Migratie `0009`: `media_assets`, `media_asset_variants`, en
  `gallery_items.image_asset_id` + `description`. Bestaande items met een vast
  `/media/`-pad blijven werken.
- **Beheer.** Uploaden met drag-and-drop, voortgang en annuleren; titel, beschrijving, categorie
  en alt-tekst; volgorde (`PUT /api/v1/admin/gallery/order`); verbergen; vervangen en verwijderen.
  Vervangen en verwijderen archiveren eerst. De fysieke verwijdering doet de opruimtaak
  `media-cleanup` na 30 dagen.
- **Publiek.** `GET /api/v1/gallery` (alleen gepubliceerd) en
  `GET /api/v1/media/:assetId/:variant`. Dat levert alleen actieve, gepubliceerde foto's, met
  nosniff, een vaste `image/webp`, cache-headers en ETag.

Sectie 4 is daarmee `COMPLEET`. Een databankback-up alleen is niet voldoende: het media-volume
moet samen met de databank geback-upt worden. Details: `docs/MEDIA_STORAGE.md`,
`docs/BACKEND_ARCHITECTURE.md` §21, `docs/API_SPECIFICATION.md` §12 en
`docs/DATABASE_DESIGN.md` §16.

## Update F4.12 — boekingswizard op het klantenprofiel

Sinds F4.12 (commit `feat: integrate customer profiles with booking wizard`) werkt de
boekingswizard met het klantenprofiel uit F4.10.

- **Prefill.** Een aangemelde gebruiker krijgt voornaam, familienaam, gsm en het e-mailadres van
  het account ingevuld uit `GET /api/v1/me`. Een bedrijf ziet ook bedrijfsnaam, btw-nummer,
  ondernemingsnummer, facturatie-e-mail en facturatieadres. Bij "op locatie" wordt het standaard
  serviceadres voorgesteld. Alleen lege velden worden ingevuld; getypte en herstelde waarden
  blijven. Een later gewijzigd profiel wordt alleen op verzoek overgenomen ("Nieuwe gegevens
  overnemen").
- **Identiteit.** De API bepaalt de klant van elke aangemelde boeker (klant, eigenaar,
  medewerker of nieuwe gebruiker) uit de Clerk-sessie, via dezelfde koppelregel als het portaal
  (`resolveCustomerAccount`). De bekende beperking uit F4.9 is daarmee opgelost: eigenaar en
  medewerkers boeken als hun eigen klantrecord. Hun staffrol verandert niet en de aanvraag
  verleent geen rechten. Zonder voltooide registratie: `409 PROFILE_INCOMPLETE`, en de wizard
  leidt naar Mijn account en terug.
- **Snapshot.** Contactnaam en gsm mogen per aanvraag afwijken. Het e-mailadres is altijd dat van
  het account. Accounttype, bedrijf, btw, facturatie en het gekozen serviceadres komen uit de
  databank of de aanvraag zelf, nooit uit meegestuurde bedrijfsvelden. De trigger uit F4.10 houdt
  ze onveranderlijk.
- **Drafts.** De draft in sessionStorage vermeldt van wie ze is (een gast of één Clerk-gebruiker).
  Een ander account of een afgemelde gebruiker krijgt ze nooit. Een gastdraft blijft bewaard
  wanneer de gast zich aanmeldt.

Open: aanvragen via de andere publieke formulieren (contact, offerte, cadeaubon) koppelen
eigenaar en medewerkers nog niet aan hun klantrecord. Ontbrekende bedrijfsgegevens worden in Mijn
account aangevuld, niet per aanvraag. Details: `docs/BOOKING_DOMAIN_RULES.md` §15,
`docs/API_SPECIFICATION.md` §13, `docs/DATABASE_DESIGN.md` §17.

## Update F4.13 — end-to-end acceptatietest

Op 23 december 2026 is de volledige applicatie getest in een geïsoleerde lokale stack
(`autowascenter-acceptance`, overlay `deploy/compose.acceptance.yaml`) met eigen databank,
mediavolume en Clerk-testgebruikers, zonder echte mails. Rapport:
`docs/ACCEPTANCE_TEST_REPORT.md`.

- **PASS in de echte browser:** registratie particulier en bedrijf; boekingen met prefill en
  snapshots; op locatie met zone, minimum, combinatieregels en garage; volledige adminworkflow tot
  "Ingepland (bevestigd)" met weigering bij overlap (API 409 en DB-exclusieconstraint), ontbrekende
  duur en buiten werkuren; duur per bereik en werkuren; klantenportaal en annulering per status;
  prijswijziging met `PRICE_CHANGED` en behouden snapshots; foto-upload, vervangen, verbergen en
  bewaren na het opnieuw aanmaken van de API-container; contact-, offerte- en
  cadeaubonformulier met outboxrijen; medewerkerrol (alleen eigen secties, geen eigenaarsrechten,
  geen zelfpromotie); mobiel 390 px; API-storing.
- **NOT TESTED:** verzending via SMTP (bewust), annulering van een `completed` afspraak (pas na
  het starttijdstip mogelijk; gedekt door backendtests).
- **Geen codefouten** gevonden; geen beveiligingsprobleem. Open punten met lage ernst: kort een
  404-afbeelding na het vervangen van een galerijfoto (webcache ~30 s), 403-consoleruis van de
  adminlink voor klanten, dienstbeschrijvingen niet zichtbaar op de website, en de belofte van
  een bevestigingsmail zolang SMTP niet geconfigureerd is.
- **Nog te doen vóór productie:** SMTP configureren, back-up van PostgreSQL en het mediavolume
  (met hersteltest), monitoring, bewaartermijnen. Carwashprijzen blijven bewust in de code (B10).

De tabellen hieronder beschrijven de stand van F4.0; rijen die F4.7 veranderde, zijn aangepast.

## Statussen

| Status | Betekenis |
|---|---|
| `COMPLEET` | database, API en noodzakelijke frontendwerking aanwezig en getest |
| `BACKEND COMPLEET` | backend/API aanwezig en getest, frontend nog niet gekoppeld |
| `GEDEELTELIJK` | een deel van de functionaliteit bestaat |
| `ONTBREEKT` | niet geïmplementeerd |
| `ONBEWEZEN` | code aanwezig maar werking niet aangetoond |

## 0. Samenvatting

**Het belangrijkste inzicht:** de backend is veel verder dan de website. De database en de API
dekken catalogus, prijzen, duur, werkuren, zones, instellingen, boekingslevenscyclus, rollen,
klantprofiel (basis) en formulieren. Maar de website gebruikt de API alleen voor **vier
formulieren** en de **admin-toegangscontrole**. Alles wat een bezoeker ziet (diensten, prijzen,
zones, openingsuren, stadspagina's) komt uit vaste code, en het klantenportaal en alle
adminschermen werken op lokale demo-state. Een wijziging in het adminpaneel wordt vandaag dus
**nergens** opgeslagen, en een wijziging via de admin-API verschijnt **niet** op de website.

| Klaar (`COMPLEET`) | Alleen backend (`BACKEND COMPLEET`) | Gedeeltelijk | Ontbreekt |
|---|---|---|---|
| Contact-, offerte-, cadeaubon- en boekingsformulier → API → PostgreSQL → outbox · admin-toegang (`/admin` achter Clerk + `staff_members`) · rolbeveiliging · registratie als gewone klant | catalogusbeheer, prijzen, duur, openings- en werkuren, blokkades, zones en postcodes, instellingen, staffbeheer, aanvragen- en agendabeheer, inbox, promoties, audit · `GET/PATCH /me`, eigen aanvragen bekijken | klantprofiel (alleen naam + GSM) · galerij (alleen metadata) · e-mail (code + tests, SMTP zelf niet getest) · e-mailadres-sync met Clerk | foto-upload en opslag · klant annuleert via API · bedrijfs-/facturatie-/adresprofiel · publieke website leest catalogus uit API · klantportaal en adminpaneel gekoppeld · back-ups · bewaartermijnen · monitoring |

## 1. Database readiness — `GEDEELTELIJK` (sterk fundament)

**Wat er is (`backend/src/db/schema/*`, `backend/drizzle/0000–0006`):**

- 25 tabellen in schema `app` (niets in `public`), UUID-primary keys (audit: identity), overal
  foreign keys met bewuste `RESTRICT`/`CASCADE`/`SET NULL`.
- Integriteit in de databank, niet alleen in code:
  - **exclusion constraint** `booking_requests_no_overlap` (GiST op `tstzrange`): bevestigde of
    voltooide afspraken kunnen elkaar nooit overlappen (0001);
  - ruim 30 check constraints (prijs-soort ↔ bedrag, adres verplicht op locatie, bevestigd ⇒
    planning + eindprijs + akkoord, akkoordbedrag = eindprijs, referentieformaten, lengtes);
  - **snapshot-triggers** `booking_requests_snapshot_immutable` en
    `booking_request_items_snapshot_immutable`: wat de klant zag (diensten, prijzen, zone,
    voertuig, data) kan na indienen niet meer wijzigen (0003);
  - `booking_status_events` en `audit_log` zijn append-only (trigger op UPDATE/DELETE);
  - `updated_at` via trigger, optimistic locking via `version` op alle beheerbare tabellen;
  - unieke sleutels: referenties, `idempotency_key`, prijsmatrix (dienst × voertuig × locatie),
    duurscope (`NULLS NOT DISTINCT`), postcoderegels, outbox (bron × sjabloon) en Message-ID.
- Rollen: `aw_new_owner` (bootstrap), `aw_new_migrator` (DDL), `aw_new_app` (alleen
  SELECT/INSERT/UPDATE/DELETE). De API en de e-mailworker gebruiken `aw_new_app`. Migraties
  lopen nooit bij het opstarten (`compose run --rm migrate`).
- Seed: 14 diensten, 112 prijsregels, 7 dagen openingsuren, 5 zones, 18 postcoderegels,
  1 instellingenrij; de seed voegt alleen ontbrekende rijen toe en overschrijft niets.
  Behandelingsduur en detailing-werkuren worden bewust **niet** geseed (lokaal: 0 rijen).
- Lokale stand (read-only): 7 migraties toegepast, 1 actieve owner, 1 klant, 0 aanvragen.

**Tekortkomingen:**

| Punt | Risico | Aanbeveling |
|---|---|---|
| Geen back-up/restore in Compose (alleen een commentaar "later: backup") | dataverlies bij schijf- of operatorfout | service `backup` met `pg_dump -Fc`, versleuteld, volume `backup_data`, offsite (beslissing B11), hersteltest in CI of handmatig per kwartaal |
| Geen bewaartermijnen (beslissing B12 open); `idempotency_keys` en `request_quotas` worden niet opgeruimd | AVG, groeiende tabellen | onderhoudsjob (zie §12), na beslissing van eigenaar en boekhouder |
| `customers` mist accounttype, bedrijf, btw, adressen (§5) | bedrijfsklanten niet te bedienen | migratie 0007 (§15) |
| Galerij bewaart alleen een pad naar een bestand dat met de website wordt meegebouwd | geen beheer van foto's | tabel `media_assets` + volume (§4) |
| `contact_*`, `street`, `city` van een aanvraag staan niet in de snapshot-trigger | een toekomstige adminfunctie zou contactgegevens van een historische aanvraag kunnen overschrijven | expliciet beslissen: contactcorrectie toelaten mét audit, of toevoegen aan de trigger |
| `customers.email` wordt alleen bij de eerste koppeling uit Clerk overgenomen | e-mailadres raakt verouderd na wijziging in Clerk (§5) | sync bij elke `GET /me` of via Clerk-webhook |

**Dubbele opslag / inconsistentie (belangrijkste risico):**

| Gegeven | Bron 1 (website) | Bron 2 (backend) | Gevolg vandaag |
|---|---|---|---|
| Diensten, prijzen, prijs-soort | `packages/domain/src/initial-catalog.ts` via `src/lib/booking.ts` (statisch in de bundle) | `app.services`, `app.service_offers` | admin wijzigt een prijs → website toont de oude prijs; de wizard krijgt dan `409 PRICE_CHANGED` (veilig opgevangen, maar verwarrend) |
| Zones en toeslagen | `initial-catalog.ts` (`zones`), `src/lib/regions.ts` | `app.travel_zones`, `app.postcode_zone_rules` | zelfde divergentie bij een zonewijziging |
| Openingsuren | `src/lib/site.ts` (`openingHours`, ook in JSON-LD) | `app.opening_hours` | gewijzigde uren verschijnen niet |
| Bedrijfsgegevens (telefoon, adres, btw) | `src/lib/site.ts` (`business`) | `app.business_settings` | idem |
| Behandelingsduur | `serviceDurations = {}` in `booking.ts` | `app.service_durations` | website kan nooit duur tonen |

Eén centrale **berekening** bestaat wel (`packages/domain`: `quote`, zones, combinaties, duur):
website en backend gebruiken dezelfde functies. Alleen de **gegevens** waarop ze rekenen zijn
dubbel. De backend blijft leidend (`POST /quotes`, `POST /booking-requests` rekenen altijd
opnieuw), dus er ontstaat geen verkeerde prijs in de databank, wel een verkeerde weergave.

## 2. Backend readiness — `BACKEND COMPLEET` met gaten

Fastify 5 (`backend/src/app.ts`), Zod-validatie (strict), uniforme foutvorm
`{error:{code,message,fields?}}`, geen stacktraces, Pino-logs met redactie, helmet
(`default-src 'none'`), CORS-allowlist, alleen JSON (`text/plain`-parser verwijderd),
rate limiting, idempotency, `/health/live` en `/health/ready`.

| Domein | Tabellen | Endpoints | Werkt (getest) | Ontbreekt | Aanbeveling |
|---|---|---|---|---|---|
| Catalogus (publiek) | services, service_categories, vehicle_categories, service_offers | `GET /catalog`, `/services`, `/prices`, `/vehicle-categories`, `/service-categories`, `/combination-rules`, `/locations` (ETag, 60 s cache) | ja (`api.test.ts`) | website gebruikt ze niet | website koppelen (§13) |
| Prijsberekening | idem + travel_zones, business_settings | `POST /quotes`, `GET /travel-zones/lookup` | ja, incl. vanaf-prijs, op aanvraag, minimum op locatie | — | — |
| Boekingsaanvraag | booking_requests, _items, _status_events, request_quotas | `POST /booking-requests` | ja (idempotency, fingerprint, daglimiet, snapshot, `PRICE_CHANGED`) | ingelogde klant wordt niet gekoppeld (§8); **opgelost in F4.7/F4.12** (ook eigenaar en medewerkers) | token meesturen |
| Levenscyclus | idem | 11 admin-acties (`review`, `accept`, `final-price`, `customer-agreement`, `schedule`, `reschedule`, `release`, `complete`, `cancel`, `PATCH`) | ja (`lifecycle.test.ts`, `admin.test.ts`) | klantannulering via HTTP | `POST /me/booking-requests/:reference/cancel` |
| Planning | detailing_work_hours, blocked_periods, opening_hours | `GET /admin/schedule`, blokkades CRUD, uren `GET/PUT` | ja; werkuren gebruikt bij voorkeursdatum en bevestiging; `WORK_HOURS_CONFLICT` bij botsing met bevestigde afspraken | geen echte beschikbaarheid voor klanten (bewust) | — |
| Formulieren | enquiries, idempotency_keys, email_outbox | `POST /form-tokens`, `/enquiries/{contact,business-quote,gift-card}` | ja | — | — |
| E-mail | email_outbox | (worker, geen HTTP) | ja met nep-SMTP | echte Hostinger-verbinding niet getest | §11 |
| Identiteit | customers, staff_members | `GET/PATCH /me`, `GET /me/booking-requests[/:reference]`, `GET /admin/session` | ja (`auth.test.ts`) | profielvelden, annuleren, e-mailsync | §5–§9 |
| Admin bedrijfsbeheer | alle | ±60 routes onder `/admin` | ja (`admin.test.ts`) | geen UI-koppeling | §3 |
| Galerij | gallery_items | `/admin/gallery` CRUD (metadata) | ja | upload, opslag, publiek endpoint | §4 |
| Promoties | promotions, promotion_services | `/admin/promotions` CRUD | ja; nooit automatisch toegepast | publiek tonen | later |
| Audit | audit_log | `GET /admin/audit-log` | ja; zonder persoonsgegevens | — | — |

## 3. Admin functionaliteit en persistentie — `BACKEND COMPLEET`

`/admin` is echt beveiligd (`AdminGuard`, F4.1), maar de **inhoud** van elk tabblad is demo:
`src/components/autowas/admin.tsx` en `admin-management.tsx` lezen `src/lib/portal.ts`,
`service-content.ts` en `booking.ts` en bewaren wijzigingen in `useState`. Er staat geen enkele
`fetch` naar `/api/v1/admin/*` in de frontend, behalve `/admin/session`.

### Matrix `DATABASE → ADMIN API → ADMIN UI → PUBLIEKE WEBSITE`

| Functie | Database | Admin-API | Admin-UI | Publieke website | Status |
|---|---|---|---|---|---|
| Dienst aanmaken | ✅ `services` | ✅ `POST /admin/services` (owner, `catalog:manage`) | ❌ React-state | ✅ F4.7: `/catalog` (actief + zichtbaar) | `BACKEND COMPLEET` (admin-UI F4.8) |
| Dienst aanpassen | ✅ | ✅ `PATCH /admin/services/:id` (slug vast) | ❌ | ✅ F4.7 | `BACKEND COMPLEET` (admin-UI F4.8) |
| Dienst uitschakelen | ✅ `active`/`bookable`/`visible` | ✅ PATCH; `DELETE` alleen zonder historiek, anders deactiveren | ❌ | ✅ F4.7: verdwijnt; niet-`bookable` blijft op het bord, niet in de wizard | `BACKEND COMPLEET` (admin-UI F4.8) |
| Prijzen per voertuig en locatie | ✅ `service_offers` (dienst × voertuig × locatie, `exact`/`from`/`on_request`) | ✅ `PUT /admin/prices` (bulk), `PATCH /admin/prices/:id` | ❌ | ✅ F4.7: prijsbord, vergelijking, regio's, wizard | `BACKEND COMPLEET` (admin-UI F4.8) |
| Snapshots blijven ongewijzigd | ✅ trigger | ✅ getest | — | — | `COMPLEET` (backend-garantie) |
| Backend rekent prijzen | ✅ | ✅ `POST /quotes`, bij indienen en opnieuw bij bevestigen (`finalPriceBasis`) | — | ✅ wizard laat de server rekenen, toont `PRICE_CHANGED` | `COMPLEET` |
| Duur per dienst / voertuig / locatie | ✅ `service_durations`, NULL-scope = "alle", geen default | ✅ `GET/PUT /admin/service-durations` (`durations:manage`) | ❌ | ❌ `serviceDurations = {}` | `BACKEND COMPLEET` |
| Duur gebruikt bij planning | ✅ items krijgen opgeloste duur; ontbrekende duur blokkeert bevestiging | ✅ getest | — | — | `BACKEND COMPLEET` |
| Bevestigde afspraak verandert niet mee | ✅ `total_duration_minutes` + `scheduled_*` vast na bevestigen | ✅ | — | — | `COMPLEET` |
| Openingsuren (publiek) | ✅ `opening_hours` | ✅ `GET/PUT /admin/opening-hours` | ❌ | ✅ F4.7: header, footer, contact, home, JSON-LD | `BACKEND COMPLEET` (admin-UI F4.8) |
| Detailing-werkuren | ✅ `detailing_work_hours` (leeg = niet ingesteld) | ✅ `GET/PUT /admin/detailing-work-hours`, conflictcontrole | ❌ | n.v.t. | `BACKEND COMPLEET` |
| Blokkades | ✅ `blocked_periods` | ✅ CRUD | ❌ | ❌ | `BACKEND COMPLEET` |
| Zones beheren | ✅ `travel_zones` | ✅ `GET/POST/PATCH /admin/travel-zones`, `lookup` | ❌ (`TravelZoneManager` lokaal) | ✅ F4.7 | `BACKEND COMPLEET` (admin-UI F4.8) |
| Postcodes toevoegen/aanpassen/uitschakelen | ✅ `postcode_zone_rules` (`active`, prioriteit) | ✅ CRUD | ❌ | ✅ F4.7: `zoneRules` in `/catalog` (zonder notitie) | `BACKEND COMPLEET` (admin-UI F4.8) |
| Eén centrale zoneberekening | ✅ `packages/domain/src/zones.ts` | ✅ | — | ✅ zelfde functie op dezelfde gegevens (getest voor alle postcodes 1000–9999) | `COMPLEET` |
| Instellingen (minimum op locatie, termijn, contact, adres, btw) | ✅ `business_settings` | ✅ `GET/PATCH /admin/settings` | ❌ | ✅ F4.7: `/business` (allowlist) en minimum via `/catalog` | `BACKEND COMPLEET` (admin-UI F4.8) |
| Staffbeheer | ✅ | ✅ `/admin/staff` (owner) | ❌ | — | `BACKEND COMPLEET` |
| Aanvragen en agenda | ✅ | ✅ | ❌ (`mockAppointments`) | — | `BACKEND COMPLEET` |
| Inbox formulieren | ✅ `enquiries` | ✅ `GET/PATCH /admin/enquiries` | ❌ (`initialEnquiries`) | — | `BACKEND COMPLEET` |
| Galerij | ⚠️ alleen metadata | ⚠️ metadata-CRUD | ❌ (FileReader-preview in state) | ❌ geen galerijpagina, geen publiek endpoint | `GEDEELTELIJK` |

**Nog hardcoded in de frontend:** catalogus, prijzen, zones (`initial-catalog.ts`, `booking.ts`),
stadspagina's en hun teksten (`regions.ts`, bewust redactioneel), bedrijfsgegevens en
openingsuren (`site.ts`), carwashformules en -prijzen (`autowas.ts`, buiten de databank: walk-in),
dienstteksten en beelden (`service-content.ts`, `autowas.ts` `media`).

**Ontbreekt in de admin (ook in de API):** carwashformules (bewust buiten scope), teksten van
stadspagina's, beheer van bedrijfslogo/sociale links, e-mailinstellingen (bewust: env).

## 4. Foto-upload en opslag — `COMPLEET` (F4.11; stand F4.0 hieronder: `ONTBREEKT`)

| Controle | Resultaat |
|---|---|
| Binaire opslag / bestandssysteem | ❌ geen; `gallery_items.image_path` moet een bestaand pad `/media/<naam>.<hash>.<ext>` zijn (`schemas/admin.ts` `mediaPath`), dus een bestand dat met de website-image wordt meegebouwd |
| Docker-volume | ❌ geen `uploads_data` (alleen genoemd als "later") |
| Object storage | ❌ geen |
| Upload-endpoint / multipart | ❌ geen `@fastify/multipart`, geen route |
| Bestandstype, grootte, MIME, signatuur, SVG, bestandsnamen, path traversal | n.v.t. (geen upload); het pad-regex weigert wel `..`, SVG en vreemde tekens |
| Opruimen ongebruikte bestanden | ❌ |
| Na containerherstart beschikbaar | alleen de meegebouwde `/media/`-bestanden |
| Admin-UI | preview met `FileReader` in React-state, niets wordt verzonden (zoals AGENTS.md voorschrijft) |
| Publieke website | geen galerijpagina; de homepage gebruikt vaste beelden uit `media` |

### Voorstel: veilige opslagarchitectuur

Strikte scheiding tussen **metadata** (PostgreSQL) en **bestanden** (volume):

```
app.media_assets            (nieuw)  id, sha256 (uniek), mime, width, height, bytes,
                                     original_name (alleen weergave), created_by, created_at,
                                     status (processing|ready|rejected), deleted_at
app.media_variants          (nieuw)  asset_id, variant (thumb|w800|w1600), format (webp|avif),
                                     storage_key, width, height, bytes
app.gallery_items           (wijzig) + image_asset_id, after_asset_id, description, published_at
                                     (image_path blijft tijdelijk voor de huidige /media-beelden)
app.gallery_categories      (optioneel) in plaats van de vaste check ('carwash','detailing')
```

- **Opslag:** volume `autowascenter-new_uploads_data` gemount op `/data/media` in de API
  (alleen daar schrijfbaar; rootfs blijft read-only). Sleutels zijn
  `ab/cd/<sha256>-<variant>.webp`, door de server gekozen; de originele bestandsnaam komt nooit in
  een pad (geen path traversal mogelijk).
- **Upload** `POST /api/v1/admin/media` (owner, `gallery:manage`), `@fastify/multipart` met
  limiet 10 MB en 1 bestand. Controle op **magische bytes** (JPEG, PNG, WebP, AVIF/HEIC), niet op
  extensie of `Content-Type`; SVG, GIF en alles anders geweigerd. Daarna **herencoderen** met
  `sharp` (EXIF/GPS verwijderd, max. 40 MP tegen decompressiebommen) naar WebP/AVIF-varianten.
  Alleen de herencodeerde varianten worden bewaard, nooit het origineel.
- **Uitlevering:** `GET /media/u/<key>` via Caddy `file_server` of een read-only mount in `web`,
  met `Content-Type` uit de databank, `X-Content-Type-Options: nosniff`,
  `Content-Disposition: inline`, `cache-control: immutable` (inhoud-adresseerbaar).
- **Beheer:** vervangen = nieuw asset koppelen (oud blijft tot opruimen); deactiveren =
  `published=false`; verwijderen = soft delete; volgorde via `sort_order` (bestaat), titel/alt
  (bestaan), omschrijving (nieuw). Een onderhoudsjob verwijdert assets zonder verwijzing ouder dan
  7 dagen.
- **Back-up:** het volume gaat mee in dezelfde back-up als de databank (§12).
- **Publiek:** `GET /api/v1/gallery` (alleen `published`, met varianten), cachebaar met ETag.

## 5. Klantaccounts — `COMPLEET` (F4.9/F4.10; stand F4.0 hieronder: `GEDEELTELIJK`)

`app.customers` (`backend/src/db/schema/people.ts`):

| Gegeven | Aanwezig | Waar |
|---|---|---|
| Clerk-user-ID | ✅ `clerk_user_id` (uniek) | PostgreSQL, alleen uit geverifieerd token |
| Voornaam / familienaam | ✅ (optioneel) | PostgreSQL, bij koppeling uit Clerk overgenomen |
| E-mailadres + verificatie | ✅ `email`, `email_verified_at` | Clerk is bron; kopie in PostgreSQL |
| GSM-nummer | ✅ `phone` (optioneel) | PostgreSQL; Clerk vraagt geen telefoon (instance-config: `auth_phone` uit) |
| Accounttype particulier/bedrijf | ❌ | — |
| Bedrijfsnaam, btw-nummer, ondernemingsnummer | ❌ | — |
| Facturatieadres, facturatie-e-mail | ❌ | — |
| Standaard serviceadres | ❌ | — |
| Aanmaak- en wijzigingsdatum | ✅ `created_at`, `updated_at` (trigger) | PostgreSQL |
| Voertuigen | ✅ tabel `customer_vehicles`, maar geen endpoint | PostgreSQL |
| Anonimisering | ✅ kolom `anonymized_at`, geen procedure | PostgreSQL |

- `GET /me` geeft `firstName, lastName, email, emailVerified, phone, version, createdAt,
  staffRole, account{outcome, claimedRequests}`; geen interne of Clerk-ID's.
- `PATCH /me` wijzigt alleen `firstName`, `lastName`, `phone` (strict schema: een e-mail, rol of
  ID in de body geeft `400`), met `expectedVersion`.
- **E-mailwijziging** gebeurt alleen in Clerk (correct), maar `customers.email` wordt daarna
  **niet bijgewerkt**: `resolveCustomerAccount` geeft een bestaand record terug zonder Clerk te
  raadplegen. → `GEDEELTELIJK`.
- Koppeling van gastrecords: alleen op het **door Clerk geverifieerde** primaire adres, nooit op
  naam of telefoon; bij meerdere kandidaten niets automatisch (getest in `auth.test.ts`).
- Isolatie: `/me/booking-requests` filtert op de server-side `customerId`; een andere referentie
  geeft `404` (getest).
- **Frontend:** `src/components/autowas/account.tsx` is een demo met `demoCustomer`,
  `initialProfile` en `mockAppointments` uit `portal.ts`; `/account` vraagt geen aanmelding en
  roept `/me` niet aan. → Klantportaal `ONTBREEKT` als werkende functie.

### Aanbevolen opslag (Clerk = identiteit, PostgreSQL = zakelijk profiel)

| Gegeven | Bron | Opmerking |
|---|---|---|
| Inloggen, wachtwoord, MFA, e-mail + verificatie | Clerk | e-mail gespiegeld naar `customers.email` bij elke `/me`-aanroep of via webhook `user.updated` |
| Voor- en familienaam | PostgreSQL (eerste waarde uit Clerk) | bewerkbaar via `PATCH /me` |
| GSM, accounttype, bedrijf, btw, KBO, facturatie, serviceadres | **alleen PostgreSQL** | nooit in Clerk-metadata; metadata wordt nergens voor autorisatie of profiel gebruikt |

Nieuwe kolommen/tabellen (migratie 0007, zie §15): `customers.account_type`
(`private|business`, default `private`), tabel `customer_companies` (1:1, `company_name`,
`vat_number` met Belgische formaat-check `BE0\d{9}` of buitenlands, `enterprise_number`,
`billing_email`), tabel `customer_addresses` (`kind` = `billing|service`, `is_default`, straat,
nummer, postcode, gemeente, land; partial unique index op één default per soort).

## 6. Registratie — `COMPLEET` (veilig) / profielvelden `COMPLEET` sinds F4.10

- `/sign-up/$` (`src/routes/sign-up.$.tsx`) toont Clerk's `<SignUp>` via `AuthPage`. Geen
  rolkeuze, geen extra velden, geen `unsafeMetadata`.
- Clerk Development-instance (alleen gelezen): e-mail verplicht en geverifieerd bij registratie
  (`email_code`), wachtwoord min. 15 tekens met HIBP-controle, telefoon niet gebruikt.
- Er wordt **geen** klantrecord gemaakt bij registratie: dat gebeurt pas bij de eerste
  `GET /me` (lazy, met koppeling op geverifieerd e-mailadres). Omdat de website `/me` nog niet
  aanroept, ontstaat het record vandaag pas wanneer een API-client het opvraagt.
- Accounttype, GSM, bedrijfsgegevens worden bij registratie **niet** gevraagd. Aanbevolen: niet
  in Clerk toevoegen, maar een onboardingstap na de eerste aanmelding (`/account/profiel`) die
  `PATCH /me` met de nieuwe velden gebruikt.

## 7. Rolbeveiliging — `COMPLEET`

| Eis | Bewijs |
|---|---|
| Publieke registratie = gewone klant | geen staff-insert in `customer-account.service.ts`; principal zonder `staff_members`-rij is `user`/`customer` (`plugins/auth.ts`) |
| Geen rolkeuze bij registratie | geen selector in `auth.tsx`/`sign-up.$.tsx`; `/me`-schema strict |
| Nooit automatisch adminrechten | rol alleen uit actieve `staff_members`-rij (`plugins/auth.ts` r. 26–30), nooit uit token, metadata, header of body (`auth/permissions.ts`) |
| Clerk-user zonder actieve rij = klant | idem; gedeactiveerde rij geeft geen toegang (getest) |
| Alleen owner voegt staff toe | `POST/PATCH /admin/staff` → `staff:manage` (owner), herhaalde controle in transactie met advisory lock, geen zelfpromotie, laatste owner blijft (`staff.service.ts`, getest) |
| Eerste owner alleen via bootstrap | `scripts/bootstrap-owner.ts`: lokaal CLI, `--confirm`, werkt alleen zonder actieve owner, Clerk-user moet bestaan, niet geblokkeerd en geverifieerd zijn; geen HTTP-route |
| Elke adminrequest gecontroleerd | guard op `/api/v1/admin`; elke route moet in `adminRoutePermissions` staan, anders start de server niet (`routes/admin.ts`) |
| Frontend | `/admin` alleen onder `AdminGuard` na `GET /admin/session`; tabbladen gefilterd met `adminTabPermissions` (spiegel van de API), maar de API blijft de grens |
| Databank | de app-rol kan technisch `staff_members` wijzigen (DML); de grens is de servicelaag. Aanvaardbaar; optioneel kolomprivileges of een trigger die alleen via een `SECURITY DEFINER`-functie rolwijzigingen toelaat |

## 8. Klantenafspraken — `BACKEND COMPLEET` (bekijken) / `ONTBREEKT` (frontend)

`GET /api/v1/me/booking-requests` en `/:reference` (`backend/src/routes/me.ts`,
`repositories/customers.ts` `ownRequestColumns`):

| Gegeven | In API |
|---|---|
| Eigen aanvragen, status, referentie | ✅ |
| Gekozen behandelingen | ✅ alleen in detail (`items`: slug, naam, prijs-soort, bedrag) |
| Voorkeursdatum, alternatief, periode | ✅ |
| Geplande start/einde zodra bevestigd | ✅ `scheduledStartAt`, `scheduledEndAt` |
| Prijs: indicatie, toeslag, eindprijs, akkoord | ✅ `totalCents`, `travelFeeCents`, `finalPriceCents`, `customerAgreedAt` |
| Prijswijziging zichtbaar als historiek | ❌ geen statushistoriek of prijsgeschiedenis voor de klant |
| Locatieadres en voertuigmodel | ⚠️ alleen `location` en `vehicleCategoryName`; geen adres, geen merk/model, geen notities |
| Klant gaat akkoord met eindprijs | ❌ alleen staff registreert akkoord (`/admin/.../customer-agreement`) |

**Belangrijke koppelingsfout:** de website stuurt formulieren met `credentials: "omit"` en
**zonder** `Authorization`-header (`src/lib/public-api.ts`). Een ingelogde klant dient dus in als
gast (`customer_id = NULL`). Gastaanvragen worden alleen bij de **eerste** koppeling
(`linked`/`created`) overgenomen; daarna niet meer, en het in de documentatie genoemde
`POST /me/booking-requests/claim` bestaat niet. Gevolg: aanvragen van een bestaande klant
verschijnen nooit in "Mijn afspraken". Oplossing: Clerk-token meesturen bij formulieren wanneer
aangemeld (de API ondersteunt dat al: `principal.kind === "customer"` → `customerId`), en/of een
claim-endpoint.

## 9. Annuleringen — `GEDEELTELIJK`

- Regels (`packages/domain/src/booking-status.ts`): klant annuleert alleen eigen aanvraag in
  `requested`, `under_review`, `accepted`; staff volgens `staffTransitions`; elke wijziging maakt
  een `booking_status_events`-rij in dezelfde transactie; een geannuleerde bevestigde afspraak
  valt buiten de exclusion constraint en maakt de capaciteit vrij. Alles getest
  (`lifecycle.test.ts`, o.a. vreemde klant → `NOT_FOUND`, bevestigd → geweigerd).
- Service `cancelBookingRequest` ondersteunt de klant-actor.
- **Er is geen klant-HTTP-endpoint** dat deze service aanroept: alleen
  `POST /admin/booking-requests/:id/cancel`. → klantannulering `ONTBREEKT` via API.
- Nodig: `POST /api/v1/me/booking-requests/:reference/cancel` met `{expectedVersion, reason?}`;
  referentie → id op `customer_id` van de principal (nooit een id uit de URL zonder
  eigendomscontrole), `409` bij bevestigd, interne e-mail aan de zaak via de outbox.

## 10. Profiel- en bedrijfsgegevens — `COMPLEET` (F4.10; stand F4.0 hieronder: `GEDEELTELIJK`)

| Wijziging | Bron | API vandaag |
|---|---|---|
| Naam | PostgreSQL | ✅ `PATCH /me` |
| GSM | PostgreSQL | ✅ `PATCH /me` (`null` wist) |
| E-mailadres | Clerk (`<UserProfile>`) | ✅ in Clerk; ❌ sync naar PostgreSQL |
| Accounttype, bedrijf, btw, facturatie, serviceadres | PostgreSQL | ❌ |

**Historiek blijft correct:** een aanvraag bewaart naam, e-mail, telefoon, adres, zone, voertuig,
diensten en prijzen als eigen kolommen (`contact_*`, `street`, `city`, `postcode`, `*_name`,
`booking_request_items`); een profielwijziging raakt die niet. De prijs- en
keuzekolommen zijn door een trigger onveranderlijk.

**Bij uitbreiding als snapshot bewaren** (op `booking_requests`, ingevuld bij indienen):
`customer_type`, `company_name`, `vat_number`, `billing_address` (json of kolommen),
`billing_email`. Facturen (later) moeten hun eigen onveranderlijke kopie hebben. Aanbevolen: ook
`contact_*`, `street`, `city` aan de snapshot-trigger toevoegen of correcties alleen via een
geaudite adminactie toelaten.

## 11. Formulieren en Hostinger SMTP

| Formulier | Opgeslagen | Outbox | Interne mail | Bevestiging | Frontend gekoppeld | Status |
|---|---|---|---|---|---|---|
| Contact (`/contact`) | ✅ `enquiries` | ✅ 2 rijen in dezelfde transactie | ✅ naar vast `SMTP_NOTIFICATION_TO`, Reply-To klant | ✅ | ✅ | `COMPLEET` (behalve echte SMTP) |
| Offerte bedrijven (`/bedrijven`) | ✅ | ✅ | ✅ | ✅ | ✅ | idem |
| Cadeaubon (`/cadeaubon`) | ✅ (geen betaling, geen code) | ✅ | ✅ | ✅ "nog geen betaalde of aangemaakte cadeaubon" | ✅ | idem |
| Detailing-boeking (wizard) | ✅ | ✅ | ✅ | ✅ "geen definitief bevestigde afspraak" | ✅ incl. `PRICE_CHANGED` | idem |
| Profielformulier (`/account`) | ❌ demo | — | — | — | ❌ | `ONTBREEKT` |
| Adminformulieren | ❌ demo | — | — | — | ❌ | `BACKEND COMPLEET` |
| Clerk sign-in/up | Clerk | — | Clerk zelf | — | ✅ | `COMPLEET` |

SMTP (`backend/src/email/*`): Nodemailer, 465 impliciete TLS of 587 met verplichte STARTTLS,
certificaatcontrole aan, retries met exponentiële back-off (60 s × 2ⁿ, max 6 u, 10 pogingen),
`FOR UPDATE SKIP LOCKED`, vaste Message-ID (dubbele verzending na crash is dezelfde mail), aparte
service `email-worker` (non-root, read-only, geen poort, healthcheck), logs zonder adressen,
inhoud of credentials. Getest met nep-SMTP en nep-transport (`backend/test/email.test.ts`, 23
tests).

Configuratie (alleen aanwezigheid gecontroleerd, geen waarden gelezen):
`backend/.env` en `deploy/.env` bevatten alle `SMTP_*`/`AW_SMTP_*`-sleutels; `npm run
email:verify` meldt **`missing SMTP_PASS`**. Het wachtwoord staat nergens in broncode, frontend,
build-output of Git. → **Hostinger-verbinding: `ONBEWEZEN`** tot het wachtwoord lokaal is
ingevuld en `email:verify` slaagt. DNS (alleen opgevraagd): MX Hostinger, SPF
`include:_spf.mail.hostinger.com`, DKIM-record aanwezig, DMARC `p=none`.

## 12. Frontend/API-integratie

| Functionaliteit | Database | API | Frontend gekoppeld | Volledig werkend |
|---|---|---|---|---|
| Boekingswizard indienen | ✅ | ✅ | ✅ `form-submit.tsx` | ✅ F4.7: ingelogd met Clerk-token (klantkoppeling), gast zonder |
| Prijsindicatie in wizard | ✅ | ✅ `/catalog` + `POST /booking-requests` | ✅ F4.7: rekent met de domeinfuncties op de live catalogus; server controleert bij indienen (`PRICE_CHANGED`) | ✅ |
| Publieke prijsweergave (`detail-prices.tsx`) | ✅ | ✅ `/catalog` | ✅ F4.7 | ✅ (geen prijs bij storing) |
| Diensten en categorieën | ✅ | ✅ `/catalog` | ✅ F4.7 | ✅ |
| Zones / postcode-opzoeking | ✅ | ✅ `/catalog` (`travelZones`, `zoneRules`) | ✅ F4.7: `suggestZone` op live regels | ✅ |
| Openingsuren | ✅ | ✅ `/opening-hours` | ✅ F4.7 | ✅ (terugval op gepubliceerde uren) |
| Stadspagina's (`/detailing/$stad`) | ⚠️ zones in DB, teksten niet | ✅ `/catalog` | ✅ F4.7: zone, toeslag, minimum en prijzen live; teksten redactioneel | ✅ |
| Galerij | ⚠️ metadata | ⚠️ alleen admin | ❌ | ❌ |
| Contact / bedrijven / cadeaubon | ✅ | ✅ | ✅ | ✅ (SMTP `ONBEWEZEN`) |
| Klantenaccount | ⚠️ basis | ✅ `/me` | ❌ demo | ❌ |
| Mijn afspraken | ✅ | ✅ lezen, ❌ annuleren | ❌ demo | ❌ |
| Admin-toegang | ✅ | ✅ `/admin/session` | ✅ `AdminGuard` | ✅ (browserlogin in F4.1 niet handmatig getest) |
| Adminpaneel inhoud | ✅ | ✅ | ❌ demo | ❌ |

## 13. Beveiliging

| Onderdeel | Status | Opmerking |
|---|---|---|
| Authenticatie (Clerk, netwerkloze JWT-verificatie, `azp`, `iss`) | `COMPLEET` | `auth/clerk-verifier.ts` |
| Autorisatie (rollen uit DB, permissiematrix, herhaald in transactie) | `COMPLEET` | |
| Inputvalidatie (Zod strict, gedeeld met website) | `COMPLEET` | |
| Rate limiting | `GEDEELTELIJK` | in-memory per proces; daglimiet wel in PostgreSQL. `TRUST_PROXY` moet achter Caddy juist staan, anders telt het Caddy-IP |
| CSRF | `COMPLEET` | geen cookies, JSON-only, CORS-allowlist, ondertekende formuliertokens |
| Security headers API | `COMPLEET` | helmet, `default-src 'none'` |
| Security headers website | `ONTBREEKT` | `nitro.config.ts` zet alleen cache-headers; geen CSP, HSTS, `X-Content-Type-Options`, `Referrer-Policy`, `frame-ancestors` (kan ook in Caddy) |
| Secrets | `GEDEELTELIJK` | alleen runtime-env, nooit in build of Git; postgres krijgt alleen eigen wachtwoorden; geen Docker secrets/bestand-gebaseerde secrets, geen rotatieprocedure |
| Logging | `COMPLEET` | Pino JSON, redactie van persoonsgegevens, `reqId` |
| Monitoring / alerting | `ONTBREEKT` | alleen healthchecks; geen uptime-check, geen meldingen bij `failed` mails of mislukte back-ups |
| API-versiebeheer | `COMPLEET` | `/api/v1` |
| Migraties | `COMPLEET` | expliciet, aparte DDL-rol, `drizzle-kit check` |
| Healthchecks | `COMPLEET` | web, api, postgres, email-worker |
| Herstel na herstart | `COMPLEET` | `restart: unless-stopped`; outbox overleeft herstart; enige state in volume `postgres_data` |
| Back-ups | `ONTBREEKT` | §1 |
| Privacy / bewaartermijnen | `ONTBREEKT` | B12 open; geen anonimiseringsprocedure ondanks kolom |

## 14. Ontbrekende migraties

| Migratie | Inhoud | Voor |
|---|---|---|
| 0007 klantprofiel | `customers.account_type` enum; `customer_companies`; `customer_addresses` (billing/service, één default per soort) | §5, §10 |
| 0008 boekingssnapshot zakelijk | `booking_requests.customer_type`, `company_name`, `vat_number`, `billing_*`; snapshot-trigger uitbreiden (incl. `contact_*`, `street`, `city` na beslissing) | §10 |
| 0009 media | `media_assets`, `media_variants`; `gallery_items` + `image_asset_id`, `after_asset_id`, `description`; optioneel `gallery_categories` | §4 |
| 0010 onderhoud | index/kolommen voor opruimen (`idempotency_keys.created_at`-index), eventueel `privacy_requests` | §12 |
| (geen) | annuleren door klant, claim, publieke catalogus en websitekoppeling vragen **geen** migratie | |

## 15. Ontbrekende endpoints

| Endpoint | Doel | Recht |
|---|---|---|
| `POST /api/v1/me/booking-requests/:reference/cancel` | klant annuleert eigen onbevestigde aanvraag | klant |
| `POST /api/v1/me/booking-requests/claim` | gastaanvragen van vóór de eerste aanmelding koppelen (token meesturen bij indienen: gedaan in F4.7) | klant |
| `GET /api/v1/me/booking-requests/:reference` uitbreiden | statushistoriek, adres, voertuigmodel, notities | klant |
| `PATCH /api/v1/me` uitbreiden, `GET/PUT /api/v1/me/company`, `GET/POST/PATCH/DELETE /api/v1/me/addresses` | zakelijk profiel en adressen | klant |
| `GET/POST/PATCH/DELETE /api/v1/me/vehicles` | eigen voertuigen (tabel bestaat) | klant (optioneel) |
| `POST /api/v1/admin/media`, `DELETE /api/v1/admin/media/:id` | upload en verwijderen | owner (`gallery:manage`) |
| `GET /api/v1/gallery` | publieke galerij | publiek |
| ~~`GET /api/v1/business`~~ | gebouwd in F4.7 | publiek |
| Clerk-webhook `POST /api/v1/webhooks/clerk` (svix-handtekening) | e-mail/naam-sync, verwijderde accounts | systeem (optioneel; alternatief: sync bij `/me`) |

## 16. Per ontbrekend onderdeel

| Onderdeel | Wat ontbreekt | Waarom | Bestanden | Tabellen/migraties | Endpoints | Tests |
|---|---|---|---|---|---|---|
| A. Website leest catalogus uit API — **gedaan in F4.7** (zonder statische fallback) | dynamische prijzen, diensten, zones, uren, bedrijfsgegevens | admin-wijzigingen moeten zichtbaar zijn; één bron | `src/lib/booking.ts` (adapter op API-data), `detail-prices.tsx`, `booking.tsx`, `regions.tsx`, `layout.tsx`, `site.ts`, routes met loaders (SSR + TanStack Query), fallback op `initial-catalog.ts` alleen bij API-storing | geen | bestaande `GET /catalog` e.a., eventueel `GET /business` | vitest met gemockte API; e2e: prijs wijzigen via admin-API → zichtbaar na cache (60 s) |
| B. Adminpaneel op API | alle tabbladen | permanente opslag | `admin.tsx`, `admin-management.tsx` opsplitsen per tab; API-client `src/lib/admin-api.ts` met Clerk-token, `expectedVersion`, foutcodes; `portal.ts` demo-data verwijderen | geen | bestaande ±60 | per tab: laden, opslaan, `VERSION_CONFLICT`, `403` voor staff |
| C. Klantportaal op API | profiel, afspraken, annuleren | eigen beheer | `account.tsx`, route `/account` achter Clerk, `src/lib/me-api.ts` | geen (fase 1) | cancel, claim | backend: cancel-regels via HTTP, vreemde referentie `404`; frontend: lijst, detail, annuleren |
| D. Klantkoppeling bij indienen — **gedaan in F4.7** | token meesturen | aanvragen in "Mijn afspraken" | `public-api.ts`, `form-submit.tsx` | geen | — | ingelogde indiening krijgt `customer_id` |
| E. Zakelijk profiel | accounttype, bedrijf, btw, adressen, onboarding | bedrijfsklanten, facturatie | `schema/people.ts`, `schemas/me.ts`, `customer-account.service.ts`, `demo-validation.ts`, `account.tsx`, wizard-prefill | 0007, 0008 | `/me`, `/me/company`, `/me/addresses` | btw-validatie, snapshot bij boeking ongewijzigd na profielwijziging |
| F. Foto-upload | opslag, upload, publieke galerij | eigen beelden beheren | nieuw `backend/src/media/*`, `routes/admin/media.ts`, `admin.tsx` galerijtab, publieke galerijsectie, `compose.yaml` volume, Caddy-pad | 0009 | §15 | magic bytes, SVG/HTML/polyglot geweigerd, te groot, path traversal, EXIF verwijderd, herstart behoudt bestanden |
| G. E-mailsync Clerk | e-mail actueel | bevestigingen naar juist adres | `customer-account.service.ts`, `repositories/customers.ts` | geen | — (of webhook) | gewijzigd adres in Clerk → `customers.email` volgt |
| H. SMTP in gebruik nemen | wachtwoord, test | echte mails | alleen `.env` (door eigenaar) | — | — | `email:verify`, één `--send-test` |
| I. Back-ups | dump, offsite, hersteltest | dataverlies | `deploy/compose.yaml` (service `backup`), script, `deploy/README.md` | — | — | herstel in tijdelijke databank |
| J. Website-headers | CSP e.d. | XSS/clickjacking | `nitro.config.ts` of Caddy (ingress-fase) | — | — | headers aanwezig in response |
| K. Bewaartermijnen | beleid + job | AVG | onderhoudsscript, `docs/DATABASE_DESIGN.md` | 0010 | — | anonimisering laat historiek intact |
| L. Monitoring | uptime, falende mails/back-ups | storingen opmerken | `email-worker` metrics/log-alerts, externe uptime-check | — | eventueel `/health/ready` uitbreiden | — |

## 17. Aanbevolen implementatievolgorde (roadmap)

| Fase | Inhoud | Waarom eerst | Afhankelijk van |
|---|---|---|---|
| **F4.6 — SMTP in gebruik** (klein, door eigenaar) | `SMTP_PASS` invullen, `email:verify`, één testmail | formulieren werken al, alleen mails wachten | — |
| **F4.7 — Website leest catalogus uit API** (A, D) ✅ | prijzen, diensten, zones, openingsuren, bedrijfsgegevens via de root-loader; **geen** statische prijsfallback (melding + opnieuw proberen); Clerk-token bij indienen | zonder dit heeft adminbeheer geen effect op de website | — |
| **F4.8 — Adminpaneel op API** (B) | eerst catalogus/prijzen/duur/uren/zones/instellingen, dan aanvragen/agenda/inbox, dan staff/audit/promoties | maakt adminwijzigingen permanent | F4.7 (om het resultaat te zien) |
| **F4.9 — Klantportaal op API + annuleren + koppeling** (C, D, G) | `/account` achter Clerk, `/me`, Mijn afspraken, annuleer-endpoint, token bij indienen, e-mailsync | klant beheert eigen aanvragen | — |
| **F4.10 — Zakelijk klantprofiel** (E) | migraties 0007/0008, API, onboarding, wizard-prefill, snapshot | bedrijfsklanten en facturatie | F4.9 |
| **F4.11 — Foto-upload en galerij** (F) | migratie 0009, volume, upload met herencodering, admin-galerij, publieke galerij | eigen beeldbeheer | F4.8 |
| **F5 — Productieklaar** (I, J, K, L) | back-ups + hersteltest, website-headers, bewaartermijnen, monitoring, Caddy-ingress, `TRUST_PROXY`, deployment op de VPS (met aparte toestemming) | vereist voor livegang | alle vorige |

Betalingen, cadeauboncodes en echte online beschikbaarheid blijven buiten deze roadmap tot een
aparte beslissing; de carwash blijft walk-in.

## Bijlage — bewijs

- Tests op 21-12-2026: backend `npm test` 200/200 geslaagd (tijdelijke PostgreSQL-databanken, minimale app-rol); frontend Vitest 235/235 geslaagd (15 bestanden). Er zijn geen end-to-end-tests in een echte browser; de Clerk-browserlogin is niet handmatig getest.
- Belangrijkste bestanden: `backend/src/routes/{public,me,admin}.ts`, `backend/src/routes/admin/*`,
  `backend/src/services/*`, `backend/src/auth/permissions.ts`, `backend/src/plugins/auth.ts`,
  `backend/drizzle/0000–0006`, `packages/domain/src/*`, `src/lib/{booking,site,portal,public-api}.ts`,
  `src/components/autowas/{admin,admin-management,account,booking,commercial,form-submit}.tsx`,
  `deploy/compose.yaml`.
