# Acceptatietestrapport — Autowascenter (F4.13)

Datum: 23 december 2026 · Basis: `main` op commit `a054aae` · Uitgevoerd in een geïsoleerde
lokale omgeving. Productie, de oude repository, DNS en mail zijn niet aangeraakt.

## 1. Omgeving en werkwijze

| Onderdeel | Waarde |
|---|---|
| Compose-project | `autowascenter-acceptance` (`deploy/compose.yaml` + `deploy/compose.acceptance.yaml`, env-bestand `deploy/.env.acceptance`, door Git genegeerd) |
| Poorten | website `127.0.0.1:3200`, API `127.0.0.1:3201`, PostgreSQL `127.0.0.1:55433` |
| Volumes | `autowascenter-acceptance_postgres_data`, `autowascenter-acceptance_media_data` (nieuw, leeg gestart) |
| Images | `autowascenter-acceptance-{web,api}:local`, gebouwd uit `a054aae` |
| Database | eigen wachtwoorden en signing secret; `migrate` + catalogusseed (18 postcoderegels, 112 aanbiedingen); eigenaar via `bootstrap-owner` |
| Identiteit | Clerk Development-instance; nieuwe testgebruikers met `+clerk_test@example.com`-adressen (verificatiecode `424242`) |
| E-mail | `email-worker` niet gestart (profiel `disabled`), geen SMTP-instellingen; outboxrijen blijven `pending` |
| Ontwikkelstack | `autowascenter-new` en zijn volumes bleven ongewijzigd en draaiend; de oude `autowascenter_*`-volumes zijn niet gebruikt |

Browsertests liepen in Chrome (Playwright, desktop 1400 px en mobiel 390 px). Aanmelden gebeurde
via de echte Clerk-registratie (scenario A) of via eenmalige Clerk-testsessies. Clerk-botbescherming
blokkeert registratie in headless Chrome, daarom gebeurde de registratie in een zichtbaar venster.
Elke stap is in de databank gecontroleerd met `psql` in de acceptatiecontainer.

Testgegevens (allemaal herkenbaar als test, geen echte klantgegevens):

| Rol | Gebruiker | Profiel |
|---|---|---|
| Eigenaar | bestaande Clerk-eigenaar, in de acceptatie-DB `Owner (acceptatietest)` | — |
| Particulier | `aw-acc-particulier+clerk_test@example.com` (Piet Acceptatie-particulier) | facturatie Kerkstraat 1, 9100; service Werfstraat 8, 9000 Gent |
| Bedrijf | `aw-acc-bedrijf+clerk_test@example.com` (Bea Acceptatie-bedrijf) | Acceptatie Test BV, BE0123456749 (fictief, geldig controlegetal) |
| Medewerker | `aw-acc-staff+clerk_test@example.com` (Stef), door de eigenaar toegevoegd als staff | — |
| Gast | geen account | — |

Statuswaarden: **PASS** (echte browserflow + backend + databank gecontroleerd), **FAIL**,
**BLOCKED**, **NOT TESTED**. Een onderdeel dat alleen door een unit- of integratietest gedekt is,
staat op NOT TESTED.

## 2. Resultaten per workflow

| # | Scenario | Rol | Resultaat | Backendrespons | Databankcontrole | Fout / opmerking |
|---|---|---|---|---|---|---|
| A1 | Registratie particulier: `/sign-up`, e-mailcode, onboarding | nieuwe klant | **PASS** | `200 POST /me/onboarding`; `/admin/session` → 403 | `account_type=individual`, onboarding voltooid, 0 `staff_members` | Onboarding toont geen rolkeuze; `/admin` toont "Geen toegang" |
| A2 | Registratie bedrijf: bedrijfsnaam, btw, ondernemingsnummer, facturatie | nieuwe klant | **PASS** | idem | `business`, `customer_companies` met naam en btw `BE0123456749`, 0 staff | Registratie in de browser, onboarding afgerond via testsessie |
| B1 | Boeking detailcenter: prefill, voertuig, diensten, prijs, voorkeur, versturen | particulier | **PASS** | `201 POST /booking-requests` → `AW-2026-00001` | `requested`, klant gekoppeld, items 179 + 69 = €248 exact, `customer` als actor van het eerste event | Prefill naam/gsm/e-mail correct, e-mail alleen-lezen |
| B2 | Handmatige waarde overleeft herladen | particulier | **PASS** | — | snapshot `contact_phone = 0499 12 34 56` (handmatig) | Na herladen hervat de wizard op "Controleer je aanvraag" met de handmatige gsm, niet die uit het profiel |
| B3 | Boeking als bedrijf | bedrijf | **PASS** | `201` → `AW-2026-00003` | `customer_account_type=business`, bedrijfsnaam, btw, facturatie-e-mail en -adres als snapshot | Overzicht: "Aanvraag als Bedrijf · Acceptatie Test BV" |
| C1 | Op locatie: standaard serviceadres voorgesteld, aanpasbaar | particulier | **PASS** | `201` → `AW-2026-00002` | `street = Acceptatiestraat 99`, `postcode 9000`, facturatie blijft Kerkstraat | Werfstraat 8 voorgesteld, factuuradres nooit als serviceadres; na aanpassen verschijnt "Mijn standaard serviceadres gebruiken" |
| C2 | Zone, verplaatsing, minimum | particulier | **PASS** | zie C4 | zone "Antwerpen, Gent, Aalst en Mechelen", `travel_fee_cents 3000`, `on_site_minimum_cents 15000`, totaal 168 + 30 = €198 | Alleen exterieur (€89): melding "Nog € 61 … minimum van € 150" |
| C3 | Combinatieregels in de wizard | particulier | **PASS** | — | — | Extra zonder hoofdbehandeling uitgeschakeld; coating bij "Nee" (geen garage) uitgeschakeld met verwijzing naar het detailcenter |
| C4 | Dezelfde regels in de API (gast, met formuliertoken) | gast | **PASS** | extra alleen → 422 `INVALID_SERVICE_COMBINATION`; minimum → 422 `MINIMUM_NOT_MET`; coating zonder garage → 422; twee polijstbehandelingen → 422; vervalst totaal → 409 `PRICE_CHANGED`; `customerId`, `status`, `scheduledStartAt` → 400 `VALIDATION_ERROR`; vals token → 401 | niets opgeslagen bij weigering | Zonder formuliertoken: 422 `FORM_CHECK_FAILED`; daarna 429 na 5 pogingen per 10 minuten |
| C5 | Geen verzonnen tijdsloten | alle | **PASS** | — | `scheduled_start_at` leeg tot inplannen | Stap 4 toont "voorkeur, geen vast tijdslot", geen uurknoppen |
| C6 | Profielwijziging na een aanvraag | particulier | **PASS** | `200 PATCH /me` | profiel nu "Nieuwe Facturatiestraat/Nieuwe Servicestraat", gsm 0470 77 88 99; `AW-2026-00001/00002` ongewijzigd; directe `UPDATE` op `billing_street` → trigger-fout "part of the request snapshot" | — |
| D1 | Adminworkflow: in behandeling → aanvaarden → eindprijs → klantakkoord → inplannen | eigenaar | **PASS** | elke stap `200`; inplannen → "ingepland en bevestigd door de server" | `AW-2026-00001`: `confirmed`, eindprijs en akkoord €248, `total_duration_minutes 260`, 12/01/2027 09:00–13:20, versie 6; events requested → under_review → accepted → confirmed | Detail toont prijs bij aanvraag, duur (snapshot en huidig) en status "Ingepland (bevestigd)" |
| D2 | Inplannen zonder duur | eigenaar | **PASS** | 422 "De behandelingsduur is nog niet ingesteld" | status blijft `accepted` | Ook voor `AW-2026-00002` (exterieur zonder duur) |
| D3 | Overlap | eigenaar | **PASS** | 409 "Dit tijdvak overlapt met een andere afspraak." | ongewijzigd; directe SQL-update → `booking_requests_no_overlap`-exclusieconstraint | — |
| D4 | Buiten werkuren / gesloten dag | eigenaar | **PASS** | 422 "past niet binnen de detailingwerkuren"; zaterdag → 422 "Op die dag wordt er niet gedetaild." | ongewijzigd | `AW-2026-00003` daarna geldig op 13/01 09:00 |
| D5 | Auditlog en geschiedenis | eigenaar | **PASS** | — | `audit_log`: transitions, updates, duur, werkuren, staff; geen klant-e-mail of -telefoon; profielwijziging logt alleen veldnamen | De klantakkoordnotitie van de medewerker staat er wel (eigen tekst van de medewerker) |
| E1 | Mijn afspraken, details en geschiedenis | particulier | **PASS** | `/me/booking-requests` | alleen eigen aanvragen (4) | Bevestigde afspraak toont "Definitieve afspraak 09:00–13:20" apart van de voorkeursdatum, eindprijs en akkoord, volledig verloop |
| E2 | Annuleren: requested, under_review, accepted | particulier | **PASS** | elk `200 POST /me/booking-requests/:ref/cancel` | `→ cancelled (customer)` voor `00006`, `00005`, `00002` | Knop verdwijnt na annulering |
| E3 | Annuleren geweigerd: confirmed, cancelled | particulier | **PASS** | confirmed → 409 `CONFIRMED_NOT_CANCELLABLE`; cancelled → 409 `INVALID_TRANSITION` | status ongewijzigd | Geen knop bij een bevestigde afspraak, wel de uitleg |
| E4 | Annuleren geweigerd: completed | — | **NOT TESTED** | — | — | "Afwerken" kan pas vanaf het starttijdstip (alle testafspraken liggen in 2027); alleen gedekt door backendtests |
| E5 | Aanvraag van een andere klant of gast | particulier | **PASS** | `GET`/`cancel` van Bea's of een gastaanvraag → 404 | ongewijzigd | Portaal toont "niet gevonden", geen bedrijfsgegevens |
| F1 | Beschrijving wijzigen | eigenaar | **PASS** (categorie) | `PATCH` 200 | API toont de nieuwe teksten | Categoriebeschrijving binnen ~11 s op de website. Een **dienst**beschrijving staat alleen in de API: de website toont ze nergens (open punt 3) |
| F2 | Prijswijziging en `PRICE_CHANGED` | eigenaar + particulier | **PASS** | eerste verzending 409 `PRICE_CHANGED` (€250), na akkoord `201` → `AW-2026-00005` | `service_offers` 7100; nieuw item 7100; oud `AW-2026-00001` behoudt 6900 / totaal 24800 | Het prijsbord toont de compactkolom (staat op de pagina); de SUV-prijs verschijnt in de wizard |
| F3 | Dienst deactiveren | eigenaar | **PASS** | `200` | API en website tonen de dienst niet meer | Nadien heractiveerd; prijs en teksten hersteld |
| G1 | Duur: algemeen, per voertuig + locatie, effectieve bron | eigenaar | **PASS** | `PUT /service-durations` 200 | interieur algemeen 180, SUV + detailcenter 200 ("Voertuig + locatie"), zetels 60; teller "zonder duur" daalt van 104 naar 96 | Testwaarden, alleen in de acceptatie-DB |
| G2 | Werkuren detailing en agenda | eigenaar | **PASS** | `PUT /detailing-work-hours` 200 | ma–vr 08:00–17:00, weekend gesloten (testwaarden) | Agenda toont werkuren per dag, beide bevestigde afspraken en een open voorkeur apart |
| H1 | Foto kiezen, voorbeeld, titel, categorie, upload, publiceren | eigenaar | **PASS** | nepbestand → 415; upload `201 /admin/media` + `201 /admin/gallery` | `media_assets` WebP; variant zonder EXIF | Voorbeeld is een `blob:`-URL; foto op `/galerij` |
| H2 | Vervangen | eigenaar | **PASS** met opmerking | `201` + `PATCH` 200 | oude asset `archived`, nieuwe `active` | Tot ~30 s (cache van de webserver) wijst `/galerij` nog naar de oude URL, die al 404 geeft (open punt 1) |
| H3 | Verbergen | eigenaar | **PASS** | `PATCH` 200 | API-galerij leeg, media-URL 404, bestanden blijven tot `media-cleanup` | SSR liet de foto meteen vallen |
| H4 | API-container opnieuw aanmaken | — | **PASS** | `--force-recreate` (nieuw container-ID), health `healthy` | 6 bestanden nog aanwezig, foto `200 image/webp` | De webcontainer heeft geen mounts en geen `/data/media` |
| I1 | Contact, offerte en cadeaubon | gast | **PASS** | `201` → `AV-2026-00001..00003` | `enquiries` met referentie; 2 outboxrijen per formulier (`pending`, 0 pogingen); niets verzonden | Leeg verzenden: veldmeldingen, geen API-call; dubbelklik → één aanvraag |
| I2 | Onveilige invoer | gast, staff | **PASS** | opgeslagen als tekst | HTML staat letterlijk in de databank | Niet uitgevoerd op de website of in de admininbox; mailtemplates escapen HTML (`escapeHtml`) |
| I3 | Echte e-mail via SMTP | — | **NOT TESTED** | — | — | Bewust: geen SMTP-wachtwoord, geen echte mails (opdracht) |
| S1 | Medewerker: alleen toegestane secties | staff | **PASS** | eigen-taken 200; `/services`, `/prices`, `/service-durations`, `/detailing-work-hours`, `/settings`, `/staff`, `/audit-log`, `/gallery`, `/media` → 403 | — | Menu: Dashboard, Boekingen, Agenda, Blokkades, Inbox, Klanten; eigenaarsecties via URL tonen niets en roepen de API niet aan |
| S2 | Medewerker promoveert zichzelf | staff | **PASS** | `PATCH /staff/:eigenId {role: owner}` → 403; `POST /staff` → 403 | rol blijft `staff` | De eigenaar kan de eigen rol in de UI ook niet wijzigen |
| X1 | Alle publieke pagina's, directe URL en herladen | gast | **PASS** | — | — | 15 routes × desktop/390 px: geen horizontale overflow, geen hydration- of scriptfouten; onbekende regio → 404 |
| X2 | Mobiel menu | gast | **PASS** | — | — | Menuknop opent, links zichtbaar |
| X3 | Geen admindata voor onbevoegden | gast | **PASS** | `/admin/*` en `/me*` zonder of met vals token → 401 | — | SSR-HTML van `/admin`, `/account` en publieke pagina's bevat geen referenties, test-e-mails, staffgegevens of geheimen |
| X4 | API-storing | gast, eigenaar | **PASS** | — | — | Geen detailingprijs (3 en 2 "niet laden"-blokken), galerij "tijdelijk niet beschikbaar", contactformulier "niet verstuurd en niet opgeslagen", admin "Niet bereikbaar" en blijft dicht. Carwashprijzen blijven zichtbaar (vaste code, zie J) |
| X5 | Aanmelden en afmelden | particulier | **PASS** | — | — | Na afmelden vraagt `/account` opnieuw om in te loggen. Een al uitgegeven Clerk-sessietoken blijft tot ~60 s geldig (normale Clerk-levensduur) |
| X6 | Consolefouten | alle | **PASS** met opmerking | — | — | Alleen bedoelde 4xx-netwerkmeldingen. Een aangemelde klant ziet in de console 403 van de admin-sessiecheck in de header (cosmetisch, open punt 2) |

## 3. Scenario J — vaste gegevens

| Gegeven | Waar | Beheerd via admin? | Beoordeling |
|---|---|---|---|
| Carwashformules en -prijzen (7 voertuigrijen × Exterieur/Compleet/Premium), toeslag 7-zitter €5, zware vervuiling vanaf €25 | `src/lib/autowas.ts` (`formulas`, `carwashPrices`, `carwashTerms`) | **Nee** | Ongewijzigd sinds de eerste export van het prijsbord (zelfde bedragen in commit `dde3f68`). Bewust in de code (beslissing B10, carwash blijft walk-in). Niet naar de databank verplaatst. Een prijswijziging vraagt een codewijziging en een deploy |
| Bedrijfsnaam, tagline, Instagram, navigatie | `src/lib/site.ts` | Nee | Redactioneel/merk; zelden gewijzigd. Kandidaat voor `business_settings` als de eigenaar ze zelf wil beheren |
| Adres, telefoon, WhatsApp, e-mail, btw, openingsuren | databank (`business_settings`, `opening_hours`); `site.ts` alleen als seed en tijdelijke terugval voor contactgegevens | Ja | Configureerbaar, werkt live |
| SEO-teksten en regiopagina's | `src/lib/regions.ts`, `pageHead` | Nee | Bewust redactioneel; bedragen erin komen live uit de catalogus |
| Mailtemplates (afzender, voettekst) | `backend/src/email/templates.ts` met `site.ts` | Nee | Afzender en ontvangers via env (`AW_SMTP_*`); voettekst uit `site.ts` |
| Afbeeldingen van de vaste pagina's | `public/media/` | Nee | Bewust (hash in de bestandsnaam); de galerij zelf is wel beheerbaar |

## 4. Gevonden problemen en fixes

Er is in deze fase **geen codefout** gevonden die een fix vereiste. Alle bedrijfsregels, rollen
en snapshots gedroegen zich in de browser, de API en de databank zoals bedoeld. Er zijn daarom
geen code- of testwijzigingen. De opmerkingen hieronder zijn open punten.

| # | Punt | Soort | Ernst |
|---|---|---|---|
| 1 | Na het vervangen van een galerijfoto verwijst `/galerij` tot ~30 s (webcache) naar de oude, al gearchiveerde URL, die 404 geeft: kort een ontbrekende afbeelding | functioneel probleem | laag |
| 2 | Een aangemelde klant veroorzaakt bij elke pagina een 403 op `/api/v1/admin/session` (header-adminlink); alleen consoleruis | functioneel (cosmetisch) | laag |
| 3 | Dienstbeschrijvingen zijn beheerbaar maar worden nergens op de website getoond (alleen categoriebeschrijvingen) | niet geïmplementeerd | laag |
| 4 | Bevestigingsscherm zegt "Je ontvangt ook een ontvangstbevestiging per e-mail" ook als SMTP niet geconfigureerd is; de mail wacht dan in de outbox | functioneel risico bij go-live | middel |

### 4.1 Opgelost in F4.14 (vóór staging)

| # | Oplossing | Regressietests |
|---|---|---|
| 1 | De webserver revalideert de galerij bij elke pagina met de ETag (geen 30-s-cache meer); `/gallery` antwoordt `public, no-cache`, een media-404 `no-store`; een afbeelding die op een open pagina 404 geeft, laadt de galerij één keer opnieuw. Mediaopslag en -autorisatie zijn ongewijzigd (alleen actieve assets van gepubliceerde items) | `backend/test/media.test.ts` (vervangen: oude URL 404 + `no-store`, nieuwe 200, lijst meteen nieuw, ETag 304/200), `src/test/public-gallery.test.tsx` |
| 2 | Nieuwe `GET /api/v1/me/access` (zonder bijwerkingen, geeft geen rechten) zegt of de gebruiker actieve staff is. De website vraagt `/admin/session` pas daarna, dus een klant krijgt geen verwachte 403 meer. `/admin/session` en alle adminroutes blijven 403 voor niet-staff; een echte verboden actie geeft nog altijd 403 en wordt getoond | `backend/test/customer-profile.test.ts` (rollen), `src/test/admin-access.test.ts`, `admin-guard.test.tsx` |
| 3 | Dienstbeschrijvingen uit de databank op de prijslijst (`/exclusieve-detailing`), de regiopagina's en bij de keuze van de behandeling in de wizard; een lege beschrijving toont niets. Redactionele SEO-teksten blijven. Wijzigingen volgen het bestaande cachebeleid (API 30 s, webserver 10 s) | `src/test/live-catalog.test.tsx` |
| 4 | Bevestiging zegt alleen dat de aanvraag **opgeslagen** is, met de referentie; geen belofte dat een mail verstuurd is, nooit SMTP-fouten. Outbox en retry ongewijzigd | `src/test/public-forms.test.tsx`, `booking-submit.test.tsx` |

Carwashprijzen blijven bewust vast in de code (`src/lib/autowas.ts`, prijsbord) en zijn nog
**niet** via de admin te beheren; ze zijn niet naar de databank verplaatst en niet gewijzigd.

Controles na F4.14: backend 294/294, Vitest 23 bestanden 367/367, beide TypeScript-checks en
`drizzle-kit check` foutloos, build `node-server` geslaagd, `docker compose config` (basis, local,
acceptance) geldig, secret scan alleen bekende placeholders. SSR op de herbouwde acceptatiestack:
publieke pagina's 200, onbekende regio 404, `/gallery` `public, no-cache` + ETag, media-404
`no-store`, `/me/access` zonder sessie 401, dienstbeschrijvingen in de HTML van de prijslijst en de
regiopagina.

## 5. Openstaande beperkingen (inventaris)

| Beperking | Classificatie | Toelichting |
|---|---|---|
| Carwashprijzen staan vast in de code | bewust uitgesteld | B10; niet admin-beheerd (bevestigd in F4.14) |
| Contact-, offerte- en cadeaubonformulier koppelen eigenaar/medewerker niet aan hun klantrecord | niet geïmplementeerd | Klanten worden wel gekoppeld; boekingen sinds F4.12 ook voor eigenaar en medewerkers |
| Ontbrekende bedrijfsgegevens per aanvraag aanvullen | bewust uitgesteld | Aanvullen gebeurt in Mijn account |
| E-mailworker / Hostinger SMTP | bewust uitgesteld (configuratie door eigenaar) | Code en outbox werken. Zonder SMTP-wachtwoord gaan er geen mails uit en is de worker `unhealthy` |
| Automatische media-opruiming | niet geïmplementeerd | `media-cleanup` bestaat, maar zonder planning |
| Back-up van het mediavolume | niet geïmplementeerd | Operationeel risico: foto's bestaan alleen in `media_data` |
| PostgreSQL back-up en hersteltest | niet geïmplementeerd | B11: bestemming te kiezen door de eigenaar |
| Monitoring en alarmering | niet geïmplementeerd | Alleen healthchecks |
| Privacy en bewaartermijnen | niet geïmplementeerd | Geen automatische verwijdering of anonimisering |
| Nummerplaten en personen op foto's vervagen | niet geïmplementeerd | Klantresultaten vragen wel een toestemmingsvink |
| Afspraken over meerdere dagen | niet geïmplementeerd | Een afspraak moet binnen de werkuren van één dag passen (D4) |
| Browsercheck van de medewerkerrol | **opgelost in F4.13** | Zie S1/S2 |
| Status `completed` in de browser | niet getest | Pas mogelijk na het starttijdstip van een afspraak |

Geen van deze punten is een beveiligingsprobleem. Er is geen beveiligingsprobleem gevonden.

## 6. Automatische controles (23 december 2026)

| Controle | Resultaat |
|---|---|
| Backendtests (`npm test`, tijdelijke databanken) | 293/293 geslaagd |
| Backend TypeScript (`tsc --noEmit`) | geen fouten |
| `drizzle-kit check` | "Everything's fine" |
| Frontend Vitest | 23 bestanden, 360/360 geslaagd |
| Frontend TypeScript | geen fouten |
| Build `NITRO_PRESET=node-server` | geslaagd |
| `docker compose config` basis, basis+local, basis+acceptance | geldig; basis zonder hostpoorten |
| Docker build web en API | geslaagd (acceptatie-images uit `a054aae`) |
| Secret scan (getrackte bestanden, overlay, build-output) | alleen placeholders in `.env.example` en testfixtures |
| SSR-controle | publieke pagina's 200, onbekende regio 404, geen admindata in de HTML voor gasten |

## 7. Opruimen

De acceptatiestack bevat alleen testgegevens. Verwijderen gebeurt uitsluitend met de exacte
projectnaam, na een controle met `config`:

```powershell
docker compose -p autowascenter-acceptance --env-file deploy/.env.acceptance -f deploy/compose.yaml -f deploy/compose.acceptance.yaml config
docker compose -p autowascenter-acceptance -f deploy/compose.yaml -f deploy/compose.acceptance.yaml down -v
```

Nooit `down -v` op `autowascenter-new` of `autowascenter`. De Clerk-testgebruikers
(`aw-acc-*+clerk_test@example.com`) staan in de Development-instance en kunnen daar verwijderd
worden.

## 8. F4.15 — Verificatie van F4.14 en teststabiliteit (23–24 december 2026)

Doel: de twee open verificatiepunten van F4.14 sluiten. Er is geen functionaliteit toegevoegd en
geen code of test gewijzigd; alleen dit rapport is bijgewerkt.

### 8.1 Backendtests: eerdere 7 fouten

**Uitgangspunt.** Tijdens F4.14 gaf de eerste volledige run (`npm test`, ±22:11–22:13 UTC op
23 december) `294 tests, 287 pass, 7 fail`. Die uitvoer werd toen alleen op de totalen
gefilterd; welke tests faalden en met welke melding is **niet bewaard**. De drie runs direct daarna
(22:13, 22:15 en 22:16 UTC) slaagden.

**Testopzet.** `node --test --test-concurrency=1`: bestanden lopen na elkaar. Elk testbestand maakt
een eigen tijdelijke databank `aw_test_<random>` (gemigreerd en geseed) en verwijdert die weer;
mediatests krijgen een eigen tijdelijke map, en servers luisteren op poort 0. Er is geen gedeelde
databank, map of vaste poort tussen bestanden.

**Onderzoek.**

| Hypothese | Werkwijze | Resultaat |
|---|---|---|
| Databankfout of -toestand in de mislukte run | PostgreSQL-log van de dev-server (`autowascenter-new-postgres-1`) per run vergeleken, op basis van een vaste markering per run | De mislukte run gaf exact dezelfde databankfouten (verwachte negatieve tests) als de geslaagde runs. Geen extra fout, time-out of verbindingsprobleem. De 7 fouten waren dus asserties in de applicatie, zonder spoor in de databank |
| Gedeelde state, volgorde, parallelle uitvoering | Code van `test/helpers.ts` en `test/clerk-fixtures.ts` nagelezen | Per bestand een eigen databank, mediamap en poort; uitvoering sequentieel. Geen gedeelde state gevonden |
| Timing onder belasting | Volledige run terwijl alle CPU-kernen 100 % belast waren | 294/294 (duur ±5 min in plaats van ±1,7 min) |
| Datumgrens UTC ↔ Europe/Brussels | De tests rekenen datums in UTC (`toISOString().slice(0, 10)`), de server in Europe/Brussels. Volledige run binnen het venster 00:00–01:00 Brussel (23:01 UTC), waar beide datums verschillen | 294/294 |

**Conclusie.** De oorzaak van de 7 fouten **kon niet worden vastgesteld en niet worden
gereproduceerd**. De instabiliteit wordt daarom **niet** als opgelost beschouwd. Er is geen
codewijziging gedaan, omdat er geen aangetoonde oorzaak is. Om een volgende keer de oorzaak wel
te kunnen vinden: altijd de volledige uitvoer van `npm test` bewaren, niet alleen de totalen.

**Resultaten F4.15 (volledige backendsuite, telkens 294 tests):**

| Run | Tijd (Brussel) | Omstandigheid | Resultaat |
|---|---|---|---|
| 1 | 23:37–23:38 | normaal | 294/294 geslaagd |
| 2 | 23:38–23:40 | normaal | 294/294 geslaagd |
| 3 | 23:40–23:42 | normaal | 294/294 geslaagd |
| 4 | 23:43–23:48 | alle CPU-kernen belast | 294/294 geslaagd |
| 5 | 00:01–00:02 | middernachtvenster (UTC-datum ≠ Brusselse datum) | 294/294 geslaagd |

### 8.2 Admintoegang in een echte browser

Omgeving: acceptatiestack `autowascenter-acceptance` (web 3200, API 3201) met images uit de
F4.14-code, Chrome headless via Playwright, aanmelding via Clerk-testsessies (Development-instance).
Gemeten: alle API-antwoorden van poort 3201 (status, methode, pad, inhoud van `/me/access`) en alle
consolefouten. Daarna dezelfde API-aanroepen met het eigen Clerk-token van de gebruiker.

| Scenario | Rol | Resultaat | Netwerk | Console |
|---|---|---|---|---|
| A | klant (`aw-acc-particulier`) | **PASS** | Op `/`, `/exclusieve-detailing`, `/galerij`, `/account` en `/admin`: `200 GET /me/access {"staffRole":null}` en **geen** aanroep van `/admin/session`. `/admin` toont "Je hebt geen toegang tot deze pagina."; geen adminlink in de header. Met het klanttoken: `/admin/session`, `/admin/booking-requests`, `/admin/staff` en `PUT /admin/prices` → **403 FORBIDDEN** | geen fouten (ook geen 403) |
| B | eigenaar | **PASS** | `200 /me/access {"staffRole":"owner"}` gevolgd door `200 /admin/session`. `/admin` laadt het dashboard met alle secties (incl. Prijzen, Galerij, Beheer); `?tab=prijzen` laadt diensten en prijzen (200). Rechten behouden: `/admin/staff` 200; `PUT /admin/prices` met lege lijst → 400 `VALIDATION_ERROR` (geautoriseerd, niets gewijzigd) | geen fouten |
| C | medewerker (Stef) | **PASS** | `200 /me/access {"staffRole":"staff"}` gevolgd door `200 /admin/session`. Dashboard en `?tab=reservaties` laden (200); menu alleen Dashboard, Boekingen, Agenda, Blokkades, Inbox, Klanten. `?tab=medewerkers` toont niets en doet geen admin-aanroep (zoals S1). Echte verboden acties server-side: `GET /admin/staff` en `PUT /admin/prices` → **403 FORBIDDEN** | geen fouten |
| D | gast (geen sessie) | **PASS** | `/admin` en `/admin?tab=prijzen` sturen door naar `/sign-in?redirect=…` met het Clerk-loginformulier; geen API-aanroep. Zonder token: `/me/access`, `/admin/session`, `/admin/booking-requests` → **401 UNAUTHENTICATED** | geen fouten |

De server-side autorisatie is ongewijzigd: `/admin/session` en alle adminroutes weigeren
niet-medewerkers met 403, en een echte verboden actie geeft nog steeds 403.

### 8.3 Overige controles (24 december 2026)

| Controle | Resultaat |
|---|---|
| Frontend Vitest | 23 bestanden, 367/367 geslaagd |
| TypeScript frontend en backend | geen fouten |
| `drizzle-kit check` | "Everything's fine" |
| Build `NITRO_PRESET=node-server` | geslaagd |
| `docker compose config` basis, basis+local, basis+acceptance | geldig |

### 8.4 Niet geverifieerd

| Punt | Status |
|---|---|
| Oorzaak van de 7 backendfouten in de eerste F4.14-run | **NOT TESTED / onbekend**: niet reproduceerbaar in 5 runs, uitvoer niet bewaard |
| Browsers anders dan Chrome (Firefox, Safari, mobiel) | NOT TESTED |
| Een medewerker die tijdens een open sessie wordt gedeactiveerd, in de browser | NOT TESTED (wel gedekt door backendtests: inactieve staff → `staffRole: null`, 403) |

## 9. F5.1 — Back-up en hersteltest (24 december 2026, acceptatiestack)

Hulpmiddel en procedure: `docs/OPERATIONS_BACKUP_RESTORE.md`. Uitgevoerd op project
`autowascenter-acceptance` (PostgreSQL 18.6, volume `autowascenter-acceptance_media_data`).

| Stap | Resultaat |
|---|---|
| Back-up (eindversie van de code, 23:28 UTC) | **PASS** — 30 tabellen, 310 rijen; 6 mediabestanden, 42 866 bytes; `api` gestopt en daarna weer `healthy`; `postgres` en `web` bleven draaien |
| Bundel | `db.dump` 132 916 bytes, `media.tar` 51 200 bytes, `media-files.txt`, `manifest.json`, `SHA256SUMS`, in `%USERPROFILE%\autowascenter-backups\autowascenter-acceptance\` (ACL: alleen de huidige gebruiker) |
| Verificatie (`backup:verify`) | **PASS** — 5 bestanden, manifest volledig, SHA-256 van 4 bestanden, `pg_restore --list` 255 items en 30 tabellen met data, tar = bestandslijst, verwijzingen 2 assets / 6 varianten zonder ontbrekend bestand |
| Hersteltest (`backup:restore-test`) | **PASS** — nieuwe PostgreSQL 18.6, lege doelen, `pg_restore --exit-on-error --single-transaction` zonder fouten, 30/30 tabellen met gelijke rijaantallen, 6/6 mediabestanden met gelijke SHA-256, eigenaar en modus, alle verwijzingen aanwezig |
| API tegen de herstelde omgeving | **PASS** — `/health/ready` 200; opslagmodule van de API leest 6 varianten byte-identiek; zoals hersteld 0 gepubliceerde items en 3 niet-gepubliceerde URL's → 404; na publiceren van 1 item **in de tijdelijke kopie** 3 media-URL's 200 `image/webp`, byte-identiek; onbekende id 404 |
| Opruimen | **PASS** — alleen de 5 eigen `awrt-*`-resources verwijderd (2 containers, 2 volumes, 1 netwerk) na labelcontrole; geen `awrt`-resten; alle bestaande volumes behouden; de brondata is ongewijzigd (het testitem blijft ongepubliceerd) |
| Eerdere runs | Eerste back-up-poging faalde op een fout in de manifestcontrole (`INCOMPLETE_MANIFEST`, bestandsnamen met punt); de `.partial`-map werd correct verwijderd. Na de fix: 2 back-ups en 3 hersteltests geslaagd |

Automatische tests: `backend/test/backup.test.ts`, 14 tests (ontbrekende databankcontainer en
mediavolume, mislukte dump en mislukt archief met herstart en opruiming, gewijzigde gegevens tijdens
de back-up, bestaande bestemming, andere schrijvende service, oude productieproject, map in de
repository, ongeldige checksum, onvolledig manifest, ontbrekend bestand, niet-leeg doel, bestaande
doelnamen, niet-verifieerbare bundel). Volledige suites: backend 308/308, Vitest 367/367, beide
TypeScript-checks en `drizzle-kit check` foutloos, build `node-server` geslaagd, `docker compose
config` (basis, local, acceptance) geldig.

NOT TESTED: back-up en herstel op de VPS of op Linux; herstel naar een volwaardige nieuwe
Compose-omgeving (§7 van het operationele document); versleuteling (niet aanwezig).

## 10. F5.2 — Versleutelde back-up en herstel (24 december 2026, acceptatiestack)

Procedure: `docs/OPERATIONS_BACKUP_RESTORE.md`. Getest met een **wegwerp-testsleutel** (ed25519 +
cv25519, aangemaakt in een tijdelijke GnuPG-map en daarna verwijderd). De echte eigenaarssleutel
is **niet** aangemaakt of geconfigureerd.

### 10.1 Geautomatiseerde tests (`backend/test/backup-encryption.test.ts`, echte GnuPG 2.4.7)

PASS: versleutelen (alleen `.tar.gpg` + `.sha256`, geen klare-tekstmarkeringen, geen tussenmap
over) · ontsleutelen met identieke inhoud en volledige bundelverificatie · verkeerde privésleutel
(`WRONG_PRIVATE_KEY`) · ontbrekende privésleutel (`MISSING_PRIVATE_KEY`) · verkeerde passphrase
(`WRONG_PASSPHRASE`) · beschadigd bestand (checksum én OpenPGP-integriteit, `CORRUPT_BACKUP`) ·
checksumfout en ongeldig manifest ná ontsleutelen · ontbrekende publieke sleutel en ongeldige
ontvangers, vóór enige Docker-actie · bestaand doelbestand (`DESTINATION_EXISTS`) · schrijffout
tijdens versleutelen (geen bestanden achtergelaten) · opruimen van tijdelijke bestanden en geen
klare tekst na een fout · strikte configuratie (geen passphrase-veld, geen terugval) · uitpakken
weigert paden buiten de bundel. Samen met de F5.1-tests: 24/24.

### 10.2 Praktijktest

| Stap | Resultaat |
|---|---|
| `backup:key-check` | OK, 1 versleutelsleutel |
| `backup --project autowascenter-acceptance` | OK: 192 702 bytes `.tar.gpg`; 30 tabellen / 310 rijen; 6 mediabestanden / 42 866 bytes; `api` gestopt en herstart; tussenmap verwijderd |
| Klare-tekstcontrole | map bevat alleen `.tar.gpg` + `.sha256`; `PGDMP`, `manifest.json`, `ustar`, `assets/`, `SHA256SUMS` 0× in het bestand; AEAD-pakket (AES-256, OCB) |
| `verify --encrypted` (zonder sleutel) | OK |
| `verify --encrypted --decrypt`, verkeerde passphrase | geweigerd: `WRONG_PASSPHRASE` |
| `verify --encrypted --decrypt` | 6/6 controles OK; ontsleutelde kopie verwijderd |
| `restore-test --encrypted` | PostgreSQL 18.6, lege doelen, `pg_restore` OK, 30 tabellen gelijk; 6 bestanden met gelijke SHA-256/eigenaar/modus; 6 varianten / 2 assets; API: health 200, opslag leest 6 varianten byte-identiek, 3 niet-gepubliceerde URL's 404, na publiceren in de tijdelijke kopie 3 URL's 200 en byte-identiek, onbekende id 404 |
| Opruimen | precies de 5 eigen `awrt-*`-resources verwijderd; 0 over. Testsleutel, passphrases, testuitvoer verwijderd; geen gpg-agent meer actief; acceptatiestack weer gestopt, volumes behouden |
| Bestaande F5.1-back-ups | ongewijzigd (13 bestanden, SHA-256 voor/na identiek) |

NOT TESTED: interactieve passphrase-invoer via pinentry-venster; de echte eigenaarssleutel;
Linux/VPS; externe opslag; planning.

## 11. F4.16 — Echte beschikbaarheid en tijdslotreservatie (24 december 2026, acceptatiestack)

**Omgeving.**
- Stack: `autowascenter-acceptance`. De images voor web en API zijn opnieuw gebouwd uit de
  F4.16-werkkopie.
- `migrate` paste `0010` toe; de databank telt nu 11 migraties.
- Browser: Chrome headless via Playwright, desktop 1400 px en mobiel 390 px.
- Aanmelden: Clerk-testsessies (Development-instance) voor de eigenaar en voor
  `aw-acc-particulier`.
- Er is geen e-mail verstuurd: de outbox bevat alleen `pending` rijen en de e-mailworker draait
  niet.

**Beginsituatie (echte configuratie, niets verzonnen).**
- Werkuren detailing: ma–vr 08:00–17:00, za–zo gesloten.
- Behandelingsduur:
  - `interior` 180 min standaard en 200 min voor SUV in het detailcenter;
  - `seats` 60 min;
  - `exterior` heeft geen duur.
- Startinterval: niet ingesteld.

| Scenario | Resultaat | Waarneming |
|---|---|---|
| Interval niet ingesteld | **PASS** | De wizard toont bij stap 3 "de planning is nog niet ingesteld" en geen enkel uur. De API geeft `slot_interval_not_configured` en `dates: []` |
| Eigenaar stelt interval in | **PASS** | Admin → Bedrijfsgegevens, veld "Startinterval afspraken (minuten)". De waarde 7 geeft meteen de foutmelding; 30 geeft `PATCH /admin/settings` 200, een auditrij `business_settings`, en het veld toont 30 na herladen |
| Behandeling zonder duur (`exterior`) | **PASS** | "Voor deze behandeling is de behandelingsduur nog niet ingesteld…" en geen uren |
| Datums en starturen | **PASS** | SUV, interieur, detailcenter: duur 200 min. Vandaag na 16:00 valt af. Per werkdag 12 starturen (08:00 … 13:30, elk "tot" eindtijd ≤ 17:00). Op 12 en 13 januari staan bevestigde afspraken (09:00–13:20), daarom is er alleen 13:30. Het weekend wordt niet getoond |
| Reserveren als klant | **PASS** | De profielvulling werkt nog (voornaam vooraf ingevuld). `201`, referentie `AW-2026-00007`, tekst "gekozen tijdstip voor je gereserveerd … nog niet definitief bevestigd". In de DB: `requested`, 25/12 08:00–11:20 (Brussel), 200 min |
| Verouderd slot (twee browsers) | **PASS** | Een gast had hetzelfde uur open. Bij de volgende stap werd het uur opnieuw opgehaald en geschrapt: "Je eerder gekozen startuur is niet meer beschikbaar". Daarna staat 08:00 niet meer in de lijst; de volgende start is 11:30 |
| Slot intussen bezet → 409 | **PASS** | De gast staat op het overzicht. Een andere aanvraag neemt hetzelfde uur via de echte API (`201`). Versturen van de gast geeft `409 SLOT_UNAVAILABLE`, de melding "Dit tijdstip is net niet meer beschikbaar…", een nieuwe `GET /availability` en terug naar stap 3. Naam en e-mail blijven behouden. De volle dag (28/12) wordt niet meer aangeboden. De gast werd niet opgeslagen |
| Rate limit | **PASS** (nevenbevinding) | De zesde `POST /booking-requests` binnen 10 minuten vanaf hetzelfde IP gaf `429`. Daarna is alleen de acceptatie-API herstart (de teller zit in het geheugen) |
| Admin-agenda | **PASS** | Dagweergave 25/12: "08:00–11:20 Aangevraagd · Gereserveerd · nog niet bevestigd · AW-2026-00007 · SUV / crossover · Detailcenter · duur 3 u 20 min · Diep clean interieur", plus de tweede reservatie 11:30–14:50 |
| Klantenportaal en annuleren | **PASS** | `/account` toont "vr 25 december 2026 om 08:00 – 11:20" als gereserveerd en niet bevestigd. Annuleren geeft `POST /me/…/cancel` 200. Daarna biedt de wizard 25/12 08:00 opnieuw aan |
| Layout | **PASS** na fix | Datum- en uurknoppen in een raster (desktop 6 kolommen, mobiel 2), zonder horizontale overflow |

**Gevonden en opgelost tijdens deze test:**
- het meervoud "startuuren" is nu "starturen" (met een testassertie);
- de datum- en uurknoppen hadden geen CSS; er zijn stijlen toegevoegd in `src/styles.css`.

**Niet in de browser getest** (wel gedekt door PostgreSQL-tests in
`backend/test/availability.test.ts`):
- weigeren door een medewerker geeft het tijdstip vrij;
- bevestigen op het gereserveerde tijdstip;
- de blokkade-conflictmelding;
- de gelijktijdigheid van 6 parallelle verzoeken.

**Nevenbevinding (al bestaand, niet gewijzigd).** Na Opslaan in Bedrijfsgegevens verdwijnt de
succesmelding, omdat het formulier hertekend wordt met de nieuwe versie. De waarde is wel
opgeslagen.

**Testgegevens.** In de acceptatie-DB blijven deze fictieve aanvragen staan, met
`+clerk_test@example.com`-adressen:
- `AW-2026-00007`, geannuleerd;
- `AW-2026-00008`, `00009` en `00010`, open reservaties van een gast of "Andere Acceptatietest".

## 12. F4.17 — Reistijdbuffer tussen afspraken (24 december 2026, acceptatiestack)

**Omgeving.**
- Stack: `autowascenter-acceptance`. De images voor web en API zijn opnieuw gebouwd uit de
  F4.17-werkkopie.
- `migrate` paste `0011` toe; de databank telt nu 12 migraties.
- Browser: Chrome headless via Playwright, desktop 1400 px en mobiel 390 px.
- Aanmelden: Clerk-testsessies (Development-instance) voor de eigenaar en voor
  `aw-acc-particulier` ("Piet").
- Alle adressen zijn fictief: Proefstraat 1, Proefstraat 7 en Testlaan 3, alle drie in 9000 Gent.
- Er is geen e-mail verstuurd: de outbox bevat alleen `pending` rijen en de e-mailworker draait
  niet.

**Beginsituatie.**
- Interval 30 minuten; werkuren ma–vr 08:00–17:00.
- `interior` SUV: 200 min in het Detailcenter, 180 min op locatie.
- Reistijdbuffer: niet ingesteld (NULL na de migratie).

| # | Scenario | Resultaat | Waarneming |
|---|---|---|---|
| — | Buffer niet ingesteld | **PASS** | Op locatie toont stap 3 "…de planning is nog niet volledig ingesteld. Kies het Detailcenter…" en geen uren. Het Detailcenter blijft 18 datums aanbieden |
| 1–2 | Eigenaar stelt in, herladen | **PASS** | Het veld is leeg met "Momenteel: nog niet ingesteld". 7 geeft "Een veelvoud van 5, van 0 tot 240 minuten, of leeg." en Opslaan is uitgeschakeld. 30 geeft een dialoog met uitleg, `PATCH` 200 en één auditrij. De succesmelding blijft zichtbaar nadat het formulier opnieuw geladen is (het F4.16-punt is opgelost). Na herladen staat er 30 |
| 3 | Detailcenter zonder buffer | **PASS** | 25/12, met AW-2026-00008 (Detailcenter, 11:30): het Detailcenter biedt 08:00–11:20 aan, 10 minuten ervoor |
| 4 | On-site krijgt de buffer | **PASS** | 25/12 op locatie: alleen 08:00 (08:00–11:00, precies 30 minuten vóór 11:30). 08:30 valt af |
| 5–6 | Twee adressen en hetzelfde adres | **PASS** | Piet reserveert op locatie Proefstraat 1 op 29/12 om 08:00 (`201`, AW-2026-00011). Hetzelfde adres, anders getypt ("  PROEFSTRAAT   1 ", "gent"), biedt 11:00 direct aan. Proefstraat 7 begint pas om 11:30. Piet reserveert daarna Proefstraat 1 om 11:00 (`201`, AW-2026-00012) |
| 7 | Te kleine tussentijd niet aangeboden | **PASS** | Een gast (mobiel) die Piets adres typt, krijgt op 29/12 niets: 14:00 telt voor hem als andere plaats, en 14:30 + 180 min past niet. Een adres van een andere klant wordt dus niet vergeleken (privacy) |
| 8 | Conflict bij indienen | **PASS** | Een gast kiest op locatie Testlaan 3 30/12 om 11:30 en staat op het overzicht. Intussen neemt een andere aanvraag via de echte API het Detailcenter 08:00–11:20 (`201`, AW-2026-00013). Versturen geeft `409`, de melding "Dit tijdstip is net niet meer beschikbaar…" en opnieuw opgehaalde uren (11:30 weg, vanaf 12:00). Naam en e-mail blijven staan. Rechtstreeks via de API geeft dezelfde vraag `409 TRAVEL_BUFFER_CONFLICT`, zonder referentie of andere details. 12:00 geeft `201` (AW-2026-00014) |
| 9 | Admin beoordeelt de planning | **PASS** | De agenda van 29/12 en 30/12 toont "Reistijdbuffer tussen verschillende locaties: 30 minuten. Die tijd zit tussen de afspraken, niet in de duur ervan." De duur blijft 3 u (op locatie) en 3 u 20 min (Detailcenter). Er zijn geen conflicten |
| 10 | Ongeldige configuratie | **PASS** | De eigenaar kiest 60: `409 TRAVEL_BUFFER_SETTING_CONFLICT`. De dialoog en daarna het paneel tonen "2026-12-30: AW-2026-00013 eindigt om 11:20, AW-2026-00014 begint om 12:00 (40 min ertussen, 20 min tekort)". Er is geen auditrij; na herladen staat er nog steeds 30 |

**Nevenbevinding.** De rate limit (5 boekingen per 10 minuten per IP) gaf `429` bij de laatste
browserinzending van scenario 8. Daarna is alleen de acceptatie-API herstart, net als in F4.16.
Scenario 8 werd via de API afgemaakt.

**Niet in de browser, wel gedekt door PostgreSQL-tests** (`backend/test/travel-buffer.test.ts`):
- bevestigen en verplaatsen door medewerkers met de buffer;
- weigeren en annuleren die de reistijd vrijgeven;
- gelijktijdige aanvragen.

**Testdata die blijft staan** (fictief):
- AW-2026-00011 en 00012 (Piet, op locatie);
- AW-2026-00013 (Detailcenter, gast via de API);
- AW-2026-00014 (gast, op locatie);
- de reistijdbuffer 30;
- de oudere F4.16-aanvragen.

De stack is gestopt met `compose stop`; de volumes zijn behouden.

## 13. Accountvenster en afsprakenhistoriek (25 december 2026, acceptatiestack)

**Omgeving.**
- Stack: `autowascenter-acceptance`. Web- en API-images opnieuw gebouwd uit de werkkopie; er was
  geen nieuwe migratie (12 migraties).
- Browser: Chrome headless via Playwright. Desktop 1400 px, daarna mobiel 390 × 844 in dezelfde
  sessie.
- Aanmelden: Clerk-testsessie (Development) voor `aw-acc-particulier` ("Piet").
- Er is geen e-mail verstuurd: de e-mailworker draaide niet en er zijn 0 outbox-rijen met een
  andere status dan `pending`.

**Voorbereiding van de testdata.**
- AW-2026-00011 (Piet) is door het testaccount `aw-acc-staff` aanvaard, geprijsd en akkoord
  bevonden via de admin-API.
- Inplannen in het verleden weigert de API (`start_in_past`). Daarom is de afspraak ingepland op
  25/12 08:00 (`scheduleAppointment`) en afgerond met `completeAppointment`. Dat is dezelfde
  lifecycle met statusgebeurtenis en audit, alleen met de klok voor het afronden op 08:01.
- AW-2026-00015 is een nieuwe Detailcenter-aanvraag van Piet voor 5/1/2027 08:00, ingediend via
  de publieke API met zijn eigen sessie, formuliertoken en idempotency-sleutel.

| # | Scenario | Resultaat | Waarneming |
|---|---|---|---|
| 1 | Login als klant | **PASS** | De header toont de knop "Account" met het `user-round`-icoon in navy en blauw, en geen Clerk-avatar |
| 2 | Accountvenster openen | **PASS** | Het venster is 1040 × 760 boven de pagina. De URL blijft `/` en `#main` is inert of verborgen voor hulptechnologie |
| 3 | Overzicht | **PASS** | Toont welkom, naam, e-mail, telefoon, "Particulier" en de eerstvolgende afspraak met status |
| 4 | Afsprakenhistoriek | **PASS** | Komend en lopend: 00015, 00001 (oplopend). Verleden: 00006, 00005, 00002, 00012, 00011, 00007 (aflopend) |
| 5 | Toekomstige afspraak openen | **PASS** | AW-2026-00001: "Bevestigd", definitieve afspraak di 12/1/2027 09:00–13:20, 4 u 20 min |
| 6 | Afgeronde afspraak openen | **PASS** | AW-2026-00011: "Afgewerkt", vr 25/12 08:00–11:00, behandelingsduur 3 u |
| 7 | Geannuleerde afspraak openen | **PASS** | AW-2026-00002: "Geannuleerd", zonder annuleerknop |
| 8 | Profielgegevens bekijken | **PASS** | Facturatieadres en standaard serviceadres staan apart; geen bedrijfsvelden bij een particulier |
| 9 | Profielgegevens aanpassen | **PASS** | Gsm-nummer gewijzigd, `PATCH /me` 200. Het e-mailadres is read-only. "Je gegevens zijn opgeslagen." blijft staan na het opnieuw laden van de gegevens |
| 10 | Toegestane annulering | **PASS** | AW-2026-00015: eerst "Annuleren" in de bevestiging (niets gebeurt, het venster blijft), daarna bevestigd. Status "Geannuleerd", verplaatst naar Verleden, en 5/1 08:00 wordt weer aangeboden |
| 11 | Verboden annulering | **PASS** | AW-2026-00001: geen annuleerknop, wel de melding. Rechtstreeks via de API met de juiste versie: `409 CONFIRMED_NOT_CANCELLABLE` |
| 12 | Verversen | **PASS** | Na het herladen komen de annulering en het nieuwe gsm-nummer uit PostgreSQL |
| 13 | Mobiel (390 px) | **PASS** | Compact accounticoon (44 px). Het venster is schermvullend (390 × 844) met tabs, zonder horizontale overloop; het detail opent in het venster |
| 14 | Geen accountpagina | **PASS** | 0 navigaties tijdens de hele flow; nooit `/account` |

Escape sluit het venster en zet de focus terug op de accountknop.

**Testdata die blijft staan** (fictief):
- AW-2026-00011: afgerond.
- AW-2026-00012 en AW-2026-00015: door de klant geannuleerd.
- Het gsm-nummer van Piet is nu 0470 00 00 22.

De stack is gestopt met `compose stop`; de volumes zijn behouden.
