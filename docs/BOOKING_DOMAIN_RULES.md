# Bedrijfsregels boekingsdomein — Autowascenter (F2.1)

Dit document legt vast wat de huidige code **werkelijk** doet: welke regels er gelden en
waar ze staan. Het beschrijft ook hoe de backend die regels overneemt. Bij elke regel staat
de bron. Er zijn geen diensten, prijzen of categorieën toegevoegd die niet in de code staan.

## 1. Afbakening

| Regel | Bron |
|---|---|
| Carwash is walk-in en wordt nergens online geboekt | `serviceRules.carwash.appointmentRequired = false` (`autowas.ts`); test `booking.test.ts` "has no standard carwash service" |
| De online wizard is uitsluitend voor exclusieve detailing | `booking.tsx` ("Een gewone wasbeurt? De carwash werkt zonder afspraak") |
| Alle prijzen zijn inclusief btw | `booking.tsx`, `formulas.tsx`, `site.ts`-footer |
| Geen betaling, geen voorschot | `booking.tsx` overzicht ("Geen online betaling en geen voorschot") |
| Geen fictieve beschikbaarheid, geen definitieve bevestiging zonder planning | `booking-request.ts` (voorkeur), AGENTS.md, `docs/ARCHITECTURE.md` |

## 2. Inventaris uit de huidige code

### 2.1 Voertuigcategorieën (`vehicles`, `vehicleHints` in `booking.ts`)

| slug | naam | toelichting |
|---|---|---|
| `compact` | Stadswagen / compact | Polo, Clio, Golf, A3 |
| `suv` | SUV / crossover | X1, X3, GLC, Tiguan, Q5 |
| `large` | Grote SUV / bestelwagen | X5, Q7, Range Rover, Transit Custom |
| `camper` | Caravan / mobilhome | alle detailingprijzen **op aanvraag** (`priceFor` → `null`) |

De carwash kent een **andere** indeling, in 7 rijen (`carwashPrices` in `autowas.ts`). Die
geldt niet voor detailing en blijft daarvan gescheiden.

### 2.2 Diensten en prijzen (euro incl. btw; Detailcenter / Op locatie)

| slug | naam | groep | rol | prijs DC | prijs OL | soort |
|---|---|---|---|---|---|---|
| `interior` | Diep clean interieur | interieur | main | compact 149 · suv 179 · large 209 | compact 165 · suv 199 · large 229 | exact |
| `exterior` | Diep clean exterieur | exterieur | main | 79 | 89 | exact |
| `seats` | Zetels dieptereiniging | extra | extra | 69 | 79 | exact |
| `engine` | Motorruimte reinigen | extra | extra | 55 | 59 | **vanaf** |
| `odour` | Interieur ontgeuren | extra | extra | 69 | 75 | exact |
| `residue` | Stickers, lijmresten en veel hondenharen verwijderen | extra | extra | — | — | **op aanvraag** |
| `polish-1` | 1 stap polijsten | polijsten | main | 299 | 329 | vanaf |
| `polish-2` | 2 stappen polijsten | polijsten | main | 499 | 549 | vanaf |
| `polish-3` | 3 stappen polijsten | polijsten | main | 699 | 769 | vanaf |
| `polish-1-coat` | 1 stap polijsten + coating | coating | main | 549 | 599 | vanaf |
| `polish-2-coat` | 2 stappen polijsten + coating | coating | main | 799 | 879 | vanaf |
| `polish-3-coat` | 3 stappen polijsten + coating | coating | main | 999 | 1099 | vanaf |
| `wheels` | Velgen coating | coating | main | 249 | 275 | exact |
| `glass` | Ruiten coating | coating | main | 59 | 65 | vanaf |

- Alleen `interior` verschilt per voertuigcategorie. Alle andere prijzen zijn gelijk voor
  `compact`, `suv` en `large`.
- Voor `camper` is elke dienst op aanvraag.
- De bron van de tabel is `services` + `priceFor` (`booking.ts`). De groepen komen uit
  `detailSections` (`detail-prices.tsx`), de beschrijvingen uit `serviceDescriptions`
  (`service-content.ts`).
- Tests die deze waarden vastleggen: `booking.test.ts` "preserves board prices", "uses exact
  interior board prices".

### 2.3 Combinatieregels

| # | Regel | Bron | Afdwingen in de backend |
|---|---|---|---|
| R1 | Minstens één dienst | `serviceErrors` | 422 `COMBINATION_NOT_ALLOWED` |
| R2 | Maximaal één dienst per `exclusive_group = 'polish'` (alle 6 polijstdiensten, ook met coating); een nieuwe keuze vervangt de vorige | `toggleService` | 422 bij > 1 |
| R3 | Op locatie: extra's alleen samen met minstens één `main`-dienst | `selectionBlock`, `serviceErrors` | 422 |
| R4 | Op locatie: diensten met `requires_covered_garage_on_site` alleen als `coveredGarage = true` | `selectionBlock`, `serviceErrors` | 422; bij `null` + coating volgt een veldfout "garage" |
| R5 | Op locatie: diensten ≥ €150 (exclusief verplaatsing), behalve als een item op aanvraag is | `ON_LOCATION_MINIMUM`, `serviceErrors`, `bookingQuote.minimum` | 422 `MINIMUM_NOT_MET` met `shortfallCents` |
| R6 | De gekozen dienst moet `available` zijn voor voertuig × locatie (adminmatrix) | `ManagedService.availability` (admin-demo) | 422 `SERVICE_UNAVAILABLE` |
| R7 | Onbekende of inactieve dienst of categorie wordt geweigerd | `allowedSelection` filtert onbekende id's | 400 |
| R8 | In het Detailcenter geldt geen minimum en geen garagevoorwaarde; extra's zijn alleen toegestaan | `selectionBlock` (`location !== 'Op locatie'` → null) | — |

De minimumcontrole gebruikt bij vanafprijzen het vanafbedrag. Dat is correct, want de
werkelijke prijs ligt nooit lager.

### 2.4 Verplaatsing en zones

| Zone | Toeslag | Postcoderegel (`suggestZone`) |
|---|---|---|
| Tot 10 km | €0 | 9100 |
| Waasland | €15 | 9100–9190 (behalve 9100) |
| Antwerpen, Gent, Aalst en Mechelen | €30 | 2000–2199, 2800–2899, 9000–9099, 9300–9399 + vaste gemeenten 9200, 9830, 9840, 2930, 2900, 2950, 3080, 1640, 1180 |
| Brussel en Leuven | €45 | 1000–1299, 3000–3099 (behalve 1180 Ukkel en 3080 Tervuren → €30 via de vaste gemeenten) |
| Kust, Brugge, Knokke-Heist en Oostende | €60 | 8000–8999 |
| Geen regel | — | **buiten het werkgebied**: geen aanvraag op locatie (`outsideServiceArea`), nooit €0 |

- Detailcenter: verplaatsing altijd €0.
- "Tot 10 km" is in de code **geen afstandsberekening**: het gaat alleen om postcode 9100. De
  admin-demo-instelling "Gratis kilometers: 10" (`portal.ts`) heeft geen effect op de
  berekening (beslissing B14).
- De 22 regiopagina's moeten dezelfde zone krijgen. Een test bewaakt dat
  (`booking-request.test.ts` "uses the same zone as every regional page").
- De admin-fixture `initialTravelZones` in `portal.ts` gebruikt andere namen ("Stadszone",
  "Kust") en mist de vaste gemeenten. `booking.ts` is leidend, de fixture wordt in de
  adminfase vervangen.

### 2.5 Gegevens die de wizard verzamelt (`BookingDraft` in `booking-request.ts`)

| Stap | Velden | Validatie |
|---|---|---|
| Locatie | `location`; bij op locatie: `postcode` (verplicht, 4 cijfers, binnen een zone), `street` (≤ 120, optioneel), `city` (≤ 80, optioneel) | `stepErrors(0)` |
| Voertuig | `vehicle` (verplicht), `vehicleModel` (≤ 100, optioneel) | `stepErrors(1)` |
| Behandeling | `serviceIds`, `garage` (`null`/`true`/`false`) | `stepErrors(2)` = R1–R5 |
| Moment | `date` (verplicht, ≥ vandaag, ≤ +1 jaar), `alternativeDate` (optioneel, ≠ date), `period` (`voormiddag`/`namiddag`/`geen-voorkeur`) | `stepErrors(3)` |
| Gegevens | `firstName` (≤ 60), `lastName` (≤ 80), `email`, `phone` (≥ 8 cijfers), `notes` (≤ 1000) | `bookingCustomerSchema` |

Vandaag eindigt de wizard met een hand-off via e-mail of WhatsApp (`requestFields`). Er wordt
niets opgeslagen.

### 2.6 Wat het adminpaneel (demo) al kent (`admin.tsx`, `admin-management.tsx`)

Dashboard, Reservaties (zoeken, filter, sorteren), Agenda (dag/week), Diensten (catalogus,
categorieën, zichtbaar/boekbaar/actief, beschikbaarheid per voertuig × locatie), Prijzen
(prijsmatrix incl. btw, voertuigcategorieën), Behandelingsduren (per voertuig × locatie,
"niet ingesteld"), Verplaatsingszones (naam, gebieden, toeslag, actief, volgorde),
Blokkades (periode, optioneel tijdslot, reden), Promoties (korting %, periode, diensten,
referentieprijs van de laatste 30 dagen), Galerij (upload, categorie, type, na-foto),
Aanvragen (contact, offerte, cadeaubon; status Nieuw / In behandeling / Beantwoord) en
Instellingen (contact, adres, teksten, openingsuren, meldingen).

### 2.7 Later configureerbaar via de admin

Diensten (+ categorieën en vlaggen), prijsmatrix, beschikbaarheid, behandelingsduren,
voertuigcategorieën, zones + postcoderegels + toeslagen, minimum op locatie,
openingsuren, blokkades, promoties, galerij, bedrijfsgegevens en staffleden.
Carwashformules en -prijzen blijven voorlopig in de code (B10).

## 3. Prijsberekening (de enige definitie)

Invoer: locatie, postcode (bij op locatie), voertuig, diensten en garage-antwoord.
Catalogus: offers, zones en instellingen uit de databank.

```
lines        = voor elke gekozen dienst: offer(dienst, voertuig, locatie)
                 → ontbreekt of available=false ⇒ SERVICE_UNAVAILABLE
subtotal     = Σ amount_cents (on_request telt als 0, maar maakt het totaal onbekend)
zone         = op locatie: resolveZone(postcode) ⇒ geen ⇒ OUTSIDE_SERVICE_AREA; detailcenter: geen
travelFee    = op locatie: zone.fee_cents; detailcenter: 0
priceKind    = on_request als een lijn on_request is
               anders from als een lijn from is
               anders exact
total        = priceKind = on_request ? NULL : subtotal + travelFee
minimum      = op locatie en geen on_request: subtotal ≥ on_site_minimum_cents (travelFee telt NIET mee)
```

- Dit is exact `bookingQuote()` uit `booking.ts`, nu in cent. De frontendlabels blijven
  "€ 318", "Vanaf € 299" en "Op aanvraag".
- **De server berekent altijd opnieuw.** Een bedrag uit de client wordt nooit opgeslagen.
- **Snapshot:** bij het aanmaken worden de lijnen, zone, toeslag, het minimum en het totaal
  met de aanvraag opgeslagen. Latere prijswijzigingen veranderen een bestaande aanvraag niet.
- **Vanaf of op aanvraag concreet maken:** de admin vult `final_price_cents` in bij het
  aanvaarden of bevestigen. Het oorspronkelijke snapshot blijft bewaard.
- **Promoties** worden niet toegepast tot B9 beslist is.

## 4. Statusmodel

| Status (DB) | Label | Betekenis | Klant ziet |
|---|---|---|---|
| `requested` | Ontvangen | aanvraag opgeslagen, nog niet bekeken | "Ontvangen, we nemen contact op" |
| `under_review` | In behandeling | Autowascenter bekijkt de aanvraag en neemt contact op | "In behandeling" |
| `accepted` | Aanvaard | we willen het werk doen; datum en uur zijn nog niet definitief | "Aanvaard, we plannen met je in" |
| `confirmed` | Bevestigd | datum, uur en duur liggen vast | "Bevestigd: <datum, uur>" |
| `completed` | Afgewerkt | behandeling uitgevoerd | "Afgewerkt" |
| `cancelled` | Geannuleerd | door de klant of door Autowascenter (met reden) | "Geannuleerd" |

Let op: de huidige portal-demo (`portal.ts` `statuses`) gebruikt "In behandeling" voor "werk
bezig" en kent geen "Aanvaard". In het nieuwe model betekent "In behandeling" **de
aanvraag wordt behandeld**. De UI-labels worden in de adminfase aangepast.

## 5. Statusovergangen

```mermaid
stateDiagram-v2
  [*] --> requested: POST /booking-requests
  requested --> under_review: staff
  requested --> accepted: staff
  under_review --> accepted: staff
  accepted --> confirmed: staff · PUT schedule (vereist duur + vrij tijdvak)
  confirmed --> accepted: staff · herplannen (tijdslot vrijgeven)
  confirmed --> completed: staff (na aanvang)
  requested --> cancelled: klant / staff
  under_review --> cancelled: klant / staff
  accepted --> cancelled: klant / staff
  confirmed --> cancelled: staff (klant: zie B7)
  completed --> [*]
  cancelled --> [*]
```

| Van → naar | Actor | Voorwaarden (server) |
|---|---|---|
| — → `requested` | gast, klant | volledige validatie §2.3–2.5, quote zonder violations |
| `requested` → `under_review` | staff | — |
| `requested`/`under_review` → `accepted` | staff | bij `on_request` of `from` mag `final_price_cents` al ingevuld worden (niet verplicht) |
| `accepted` → `confirmed` | staff | `scheduled_start_at` gezet; **alle items hebben een opgeloste duur** (anders 422 `DURATION_NOT_CONFIGURED`); eind = start + totale duur; geen overlap (exclusie) en geen blokkade; niet in het verleden; `final_price_cents` verplicht als `price_kind ≠ exact` (B16) |
| `confirmed` → `accepted` | staff | herplannen: wist `scheduled_*` in dezelfde transactie |
| `confirmed` → `completed` | staff | `now() ≥ scheduled_start_at` |
| `*` → `cancelled` | klant: alleen eigen aanvraag in `requested`/`under_review`/`accepted` (= huidige `cancelOwn`: niet na afronding); staff: alles behalve `completed` | reden verplicht bij staff |
| `completed`/`cancelled` → iets anders | — | **niet toegestaan** (eindstatussen) |

Elke overgang gebeurt in één transactie: `UPDATE … WHERE id = $1 AND version = $2 AND status = ANY($allowedFrom)`,
daarna een `INSERT booking_status_events`. Raakt de update 0 rijen, dan volgt `409`
(`VERSION_CONFLICT` of `INVALID_TRANSITION`).

## 6. Annuleren

- **Klant:** online alleen voor eigen aanvragen in `requested`, `under_review` of
  `accepted` (`POST /me/booking-requests/:ref/cancel`). Er zijn geen kosten en geen
  betalingslogica.
- **Bevestigde afspraak:** voorstel (B7): annuleren door de klant gebeurt via contact, of
  online tot X uur vooraf als de eigenaar die regel vastlegt. De oude wizardtekst "Gratis
  annuleren tot 24 uur vooraf" was alleen informatief en is geen goedgekeurde regel.
- **Gasten:** annuleren via telefoon, WhatsApp of e-mail. Staff zet de status, met
  `actor = staff` en een notitie.
- Een geannuleerde aanvraag geeft haar tijdvak vrij (de exclusieconstraint geldt alleen voor
  `confirmed`/`completed`).

## 7. Behandelingsduur

1. **Niets verzinnen:** geen seed, geen default, geen fallback in code. Een ontbrekende
   configuratie is `NULL`.
2. **Resolutie** (eerste die bestaat): voertuig + locatie → voertuig → locatie → dienststandaard
   → **niet ingesteld**. Zie `DATABASE_DESIGN.md` §5.
3. **Totaal** = de som van de diensten. Is één dienst niet ingesteld, dan is het totaal
   niet ingesteld. Dat de diensten na elkaar door één team worden uitgevoerd, is een
   aanname (B17).
4. **Bij aanvragen:** een ontbrekende duur blokkeert de aanvraag **niet**. Het is een
   aanvraag met voorkeur, en de duur wordt per item als NULL gesnapshot. De klant ziet
   "Behandelingsduur stemmen we persoonlijk met je af".
5. **Bij bevestigen (`accepted → confirmed`):** de server lost elke duur opnieuw op uit de
   actuele configuratie. Is er één NULL, dan volgt **422 `DURATION_NOT_CONFIGURED`** met de
   ontbrekende combinaties. De afspraak kan dan niet definitief ingepland worden. De admin
   stelt eerst de duur in (`PUT /admin/durations`) en bevestigt daarna opnieuw.
6. **Afwijkende duur voor één klant:** de admin past de duur van één item in de aanvraag aan
   (PATCH, met audit). Dat verandert de globale configuratie niet. Het geldt alleen als de
   globale duur bestaat **of** de admin ze voor deze aanvraag expliciet invult.
7. **Admin-UI:** een matrix dienst × voertuig × locatie met de effectieve waarde, de bron
   (rang) en een duidelijke markering "niet ingesteld". Lege cellen zijn nooit 0.

## 8. Boekingsflow

```mermaid
sequenceDiagram
  actor K as Klant (gast of ingelogd)
  participant W as Wizard (web)
  participant A as API
  participant D as PostgreSQL
  actor S as Staff
  W->>A: GET /catalog
  A-->>W: catalogus + catalogVersion
  K->>W: locatie, postcode, voertuig, diensten, voorkeur, gegevens
  W->>A: POST /quotes (live indicatie)
  A-->>W: quote (+ violations)
  K->>W: "Aanvraag versturen"
  W->>A: POST /booking-requests + Idempotency-Key (+ token)
  A->>A: Zod → domeinregels → quote opnieuw → vergelijk expectedTotalCents
  A->>D: BEGIN; idempotency/fingerprint-check; INSERT request + items + event; COMMIT
  A-->>W: 201 {reference, status: requested}
  W-->>K: "Aanvraag ontvangen — nog geen bevestigde afspraak"
  S->>A: transitions → under_review → accepted (+ final price)
  S->>A: PUT /schedule {startAt}
  A->>D: BEGIN; lock; duur oplossen; blokkades + exclusie; UPDATE confirmed; event; COMMIT
  alt duur ontbreekt
    A-->>S: 422 DURATION_NOT_CONFIGURED
  else overlap
    A-->>S: 409 SCHEDULE_CONFLICT
  else ok
    A-->>S: 200 confirmed
  end
```

Klantberichten (e-mail of sms) vallen buiten deze fasen. Tot er transactionele e-mail is,
neemt staff zelf contact op.

## 9. Concurrency en transacties

| Risico | Aanpak | Laag |
|---|---|---|
| Dubbel indienen (dubbelklik, retry) | `Idempotency-Key` UNIQUE + hetzelfde antwoord teruggeven | DB + backend |
| Dezelfde aanvraag twee keer met een andere key | fingerprint binnen 10 min → `409 DUPLICATE_REQUEST` | backend |
| Unieke referentie | `nextval('booking_reference_seq')` in de INSERT-transactie; `reference` UNIQUE | DB |
| Prijs wijzigt terwijl de klant de wizard invult | quote opnieuw in de transactie; `expectedTotalCents` ≠ ⇒ `409 PRICE_CHANGED` | backend |
| Twee admins wijzigen dezelfde aanvraag of prijs | `version`-kolom, conditionele UPDATE, 409 | DB + backend |
| Twee bevestigingen op hetzelfde tijdvak | `EXCLUDE USING gist (tstzrange(...)) WHERE status IN ('confirmed','completed')` → `23P01` → `409 SCHEDULE_CONFLICT` | **DB (laatste verdediging)** |
| Bevestiging tijdens een nieuw aangemaakte blokkade | `pg_advisory_xact_lock(hashtext('schedule'))` in "bevestigen" en in "blokkade aanmaken", plus een check binnen de lock (laag volume, eenvoudig en correct) | backend + DB-lock |
| Ongeldige statusovergang | conditionele UPDATE op `status = ANY(allowed)` + `booking_status_events` | backend + DB |
| Snapshot inconsistent met de items | request, items en event in **één** transactie | DB-transactie |
| Annuleren tegelijk met bevestigen | beide zijn conditionele UPDATEs op `version`; één wint, de andere krijgt 409 | DB |

**In de databank afgedwongen:** FK's, UNIQUE (referentie, idempotency, slugs, offer-combinatie,
duurcombinatie), CHECKs (bedragen ≥ 0, prijssoort ↔ bedrag, duur 1..1440, postcode bij on-site,
planning vereist bij confirmed/completed, datums), exclusie (geen overlap) en enums.

**In de backend afgedwongen:** de combinatieregels R1–R8, de zoneresolutie, het minimum,
de datumgrenzen in de bedrijfstijdzone, het eigenaarschap, rollen, de overgangstabel met
actor, idempotency/fingerprint, prijsherberekening, blokkades en duurvereisten bij het
bevestigen.

**Uitbreidbaarheid:** `btree_gist` laat later een kolom `resource_id` toe (bv. team of
werkplek) in de exclusieconstraint (`resource_id WITH =`), zonder het model te herzien. Een
beschikbaarheidsendpoint (`GET /availability`) kan pas gebouwd worden wanneer de duren
ingevuld zijn en de werkuren (B6) beslist zijn. Tot dan bestaat het niet, en worden er
geen tijdsloten gegenereerd.

## 10. Overige formulieren (enquiries)

| Type | Bron | Velden |
|---|---|---|
| Contact | `contactSchema` | name, email, phone (optioneel), subject, message ≤ 2000 |
| Bedrijfsofferte | `quoteSchema` | company, contact, email, phone, count 1..100000, vehicle, services ⊂ {Wagenparkreiniging aan vaste prijs per wagen, Maandelijkse serviceformule, Voorbereiding van leasewagens, Tweedehandswagens verkoopklaar maken}, frequency ∈ {Eenmalig, Wekelijks, Maandelijks, In overleg}, information ≤ 2000 |
| Cadeaubon | `giftSchema` + `commercial.tsx` | bedrag (25/50/75/100/150 of vrij, max. 2 decimalen), recipient, sender, message ≤ 500. Een contact-e-mail is nodig voor de opvolging (nu loopt dat via de mail- of WhatsApp-hand-off) |

Ze worden allemaal opgeslagen als `enquiries` met de status `new → in_progress → answered`
(→ `archived`). Er wordt niets verkocht, betaald of gegenereerd: geen cadeauboncodes.

## 11. Regels die nooit verloren mogen gaan (checklist voor elke fase)

- [ ] Alle prijzen inclusief btw, in cent, exact zoals het prijsbord.
- [ ] Geen betaling of voorschot.
- [ ] Carwash niet boekbaar; de wizard alleen voor exclusieve detailing.
- [ ] Minimum €150 op locatie, exclusief verplaatsing.
- [ ] Extra's op locatie alleen met een andere exclusieve behandeling.
- [ ] Coating op locatie alleen in een overdekte, stofvrije garage.
- [ ] Zones en toeslagen identiek aan de frontend (contracttest op alle postcodes).
- [ ] Duur alleen door de eigenaar ingesteld; NULL = niet ingesteld.
- [ ] Geen fictieve beschikbaarheid, geen bevestiging zonder duur en planning.

## 12. Beslissingen die goedkeuring vragen

| # | Beslissing | Advies |
|---|---|---|
| B1 | Gastaanvragen toestaan? | **Ja**, met koppeling via een geverifieerd e-mailadres bij login (security-doc §3) |
| B2 | Backend in `backend/` met een eigen `package.json` en lockfile (niet `src/server/`) | **Ja**: botst niet met `src/server.ts`, Nitro of Lovable |
| B3 | Clerk-tokens zonder netwerk verifiëren (`verifyToken` + `CLERK_JWT_KEY` + `authorizedParties`) | **Ja** |
| B4 | Adminrechten uit de tabel `staff_members` (rollen owner/staff), niet uit Clerk-metadata | **Ja** |
| B5 | Capaciteit 1: bevestigde afspraken mogen nooit overlappen, ook niet op locatie. Reistijd telt voorlopig niet mee | Ja voor nu; uitbreidbaar met `resource_id` |
| B6 | Binnen welke uren mag een detailingafspraak ingepland worden: de openingsuren of aparte werkuren? | Aparte werkuren-tabel zodra de eigenaar ze kent; tot dan controleert staff manueel |
| B7 | Mag een klant een **bevestigde** afspraak online annuleren, en tot hoeveel uur vooraf? | Voorlopig niet online (via contact); de regel later instellen in `business_settings` |
| B8 | Eén tabel `enquiries` voor contact, offerte en cadeaubon | **Ja** (één inbox, zoals de admin-demo) |
| B9 | Promoties toepassen in quotes? Hoe, en op welke prijs (DC/OL, vanaf)? | Pas na een aparte uitwerking; tot dan alleen tonen |
| B10 | Carwashprijzen naar de databank? | Later; voorlopig in de code (niet boekbaar) |
| B11 | Bestemming offsite back-up (Contabo Object Storage, een andere provider of een NAS) | Keuze van de eigenaar |
| B12 | Bewaartermijnen voor persoonsgegevens (enquiries 24 maanden, aanvragen 7 jaar) | Bevestigen met de boekhouder |
| B13 | CAPTCHA (Turnstile) | Niet bij de start; alleen bij spam |
| B14 | Zones op basis van configureerbare postcoderegels (geen afstandsberekening); de zone "Tot 10 km" krijgt nu postcode 9100 via een regel, zonder bewering dat 9100 binnen 10 km ligt | **Ja**, zoals nu; de demo-instelling "Gratis kilometers" verdwijnt |
| B15 | Voorkeursdatum op een volledig geblokkeerde dag (vakantie): weigeren of toestaan met een waarschuwing? | Weigeren met een veldfout ("we zijn gesloten op …"); daarvoor geeft `/opening-hours` de gesloten dagen terug |
| B16 | Bevestigen vereist een concrete eindprijs als de aanvraag "vanaf" of "op aanvraag" is | **Ja** (`final_price_cents`) |
| B17 | Totale duur = som van de diensten (één team, na elkaar) | Ja; anders een duurmodel per pakket |
| B18 | Open punten uit F1.5: het e-mailadres `info@autowascenter.be` bevestigen; formule Compleet "Stofzuigen, ook de koffer" tegenover "Kofferruimte op aanvraag" | Eigenaar |
