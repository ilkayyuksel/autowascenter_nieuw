# Bedrijfsregels boekingsdomein — Autowascenter (F2.1, levenscyclus F2.4, admin-API F3.2)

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
- **Eindprijs (F2.4):** staff vult `final_price_cents` **altijd** expliciet in, ook bij een
  exacte prijs. Een vanafprijs of prijs op aanvraag wordt nooit automatisch de eindprijs. Bij het
  vastleggen bewaart de server de toen geldende catalogusprijs van de aanvraag
  (`final_price_basis`). Het oorspronkelijke snapshot blijft ongewijzigd (databanktrigger).
- **Akkoord (F2.4):** een akkoord geldt voor één bedrag (`customer_agreed_price_cents` =
  `final_price_cents`, afgedwongen door een CHECK). Wijzigt de eindprijs, dan vervalt het akkoord.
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
| `accepted` → `confirmed` | staff | de 8 voorwaarden van §13.3: geldige behandelingen, actuele prijs = basis van de eindprijs, eindprijs, akkoord op dat bedrag, alle duren ingesteld, starttijd in de toekomst, binnen de detailingwerkuren, geen blokkade en geen andere bevestigde afspraak |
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
| B6 | Binnen welke uren mag een detailingafspraak ingepland worden: de openingsuren of aparte werkuren? | **F2.4:** aparte `detailing_work_hours`; een weekdag zonder instelling is "niet ingesteld" en blokkeert bevestigen (`WORK_HOURS_NOT_CONFIGURED`). De eigenaar vult ze in via het adminpaneel (F3) |
| B7 | Mag een klant een **bevestigde** afspraak online annuleren, en tot hoeveel uur vooraf? | Voorlopig niet online (via contact); de regel later instellen in `business_settings` |
| B8 | Eén tabel `enquiries` voor contact, offerte en cadeaubon | **Ja** (één inbox, zoals de admin-demo) |
| B9 | Promoties toepassen in quotes? Hoe, en op welke prijs (DC/OL, vanaf)? | Pas na een aparte uitwerking; tot dan alleen tonen |
| B10 | Carwashprijzen naar de databank? | Later; voorlopig in de code (niet boekbaar) |
| B11 | Bestemming offsite back-up (Contabo Object Storage, een andere provider of een NAS) | Keuze van de eigenaar |
| B12 | Bewaartermijnen voor persoonsgegevens (enquiries 24 maanden, aanvragen 7 jaar) | Bevestigen met de boekhouder |
| B13 | CAPTCHA (Turnstile) | Niet bij de start; alleen bij spam |
| B14 | Zones op basis van configureerbare postcoderegels (geen afstandsberekening); de zone "Tot 10 km" krijgt nu postcode 9100 via een regel, zonder bewering dat 9100 binnen 10 km ligt | **Ja**, zoals nu; de demo-instelling "Gratis kilometers" verdwijnt |
| B15 | Voorkeursdatum op een volledig geblokkeerde dag (vakantie): weigeren of toestaan met een waarschuwing? | Weigeren met een veldfout ("we zijn gesloten op …"); daarvoor geeft `/opening-hours` de gesloten dagen terug |
| B16 | Bevestigen vereist een concrete eindprijs als de aanvraag "vanaf" of "op aanvraag" is | **F2.4: altijd** een expliciete eindprijs met akkoord van de klant, ook bij een exacte prijs |
| B17 | Totale duur = som van de diensten (één team, na elkaar) | Ja; anders een duurmodel per pakket |
| B18 | Open punten uit F1.5: het e-mailadres `info@autowascenter.be` bevestigen; formule Compleet "Stofzuigen, ook de koffer" tegenover "Kofferruimte op aanvraag" | Eigenaar |

## 13. Implementatie F2.4: levenscyclus en planning

### 13.1 Waar de regels staan

| Laag | Bestand | Taak |
|---|---|---|
| Domein (puur) | `packages/domain/src/booking-status.ts` | overgangstabel per actor (`canTransition`) |
| | `packages/domain/src/schedule.ts` | `confirmationProblems` (duur, eindprijs, akkoord op dat bedrag, start in de toekomst), `scheduleWindowProblem` (werkuren) |
| | `packages/domain/src/price-basis.ts` | `priceBasis`, `samePriceBasis`: is de catalogusprijs gewijzigd? |
| Service | `backend/src/services/booking-lifecycle.service.ts` | de enige ingang: `changeStatus`, `reschedule`, `setFinalPrice`, `agreeToFinalPrice`, `scheduleAppointment`, `completeAppointment`, `cancelBookingRequest`, `bookingHistory`. Vertaalt een principal naar een actor |
| Repository | `backend/src/repositories/booking-requests.ts` | één transactie per actie: lock, actor- en versiecontrole, regel, wijziging, statusevent en auditregel |
| Databank | migraties `0002`, `0003` | CHECKs op eindprijs en akkoord, append-only historiek, onveranderlijke snapshots, overlap-exclusie (sinds `0001`) |

HTTP-routes wijzigen nooit zelf een status. In F2.4 bestaat er geen route die de service aanroept;
F3 voegt de Clerk-beveiligde `/me`- en `/admin`-routes toe.

### 13.2 Statusovergangen (volledig, getest per paar)

| Van \ naar | under_review | accepted | confirmed | completed | cancelled |
|---|---|---|---|---|---|
| `requested` | staff | staff | — | — | staff (reden), klant (eigen) |
| `under_review` | — | staff | — | — | staff (reden), klant (eigen) |
| `accepted` | — | — | staff via inplannen | — | staff (reden), klant (eigen) |
| `confirmed` | — | staff (herplannen) | — | staff, na de start | staff (reden) |
| `completed`, `cancelled` | — | — | — | — | — |

- Gasten en `system` wijzigen nooit een status. Een overgang naar dezelfde status bestaat niet.
- Elke actie gebruikt `expectedVersion`: twee gelijktijdige identieke acties geven één wijziging
  en één `VERSION_CONFLICT`; een herhaling met de nieuwe versie is `INVALID_TRANSITION`.
- Elke wijziging schrijft in **dezelfde transactie** een `booking_status_events`-rij (van, naar,
  actor, staff- of klant-ID, notitie) en een `audit_log`-rij (`action` `transition` of
  `update`, `after.change`: `status`, `reschedule`, `cancel`, `schedule_confirm`,
  `final_price`, `customer_agreement`). Faalt de audit, dan wijzigt er niets (getest).
- Historiek is append-only: `booking_status_events` en `audit_log` weigeren UPDATE en DELETE,
  ook voor de eigenaarsrol. Een aanvraag kan daardoor niet verwijderd worden (de cascade raakt de
  historiek). De app-rol heeft bovendien geen DELETE-recht op aanvragen en items.

### 13.3 Definitief bevestigen (`accepted → confirmed`)

In één transactie, onder een advisory lock op de agenda, in deze volgorde:

| # | Voorwaarde | Fout |
|---|---|---|
| 1 | De behandelingen zijn met de **huidige** catalogus nog geldig (aangeboden, combinaties, zone; het minimum op locatie telt niet meer zodra een concrete eindprijs is afgesproken) | 422 `SELECTION_INVALID` |
| 2–6 | Alle duren ingesteld · eindprijs aanwezig · akkoord van de klant · akkoord op precies die eindprijs · start in de toekomst | 422 `DURATION_NOT_CONFIGURED` (met de ontbrekende diensten) of 422 `CONFIRMATION_BLOCKED` (met `problems`) |
| 7 | De huidige prijs wordt opnieuw berekend en moet gelijk zijn aan de basis van de eindprijs | 409 `PRICE_REVIEW_REQUIRED` |
| 8 | Weekdag heeft ingestelde werkuren · niet gesloten · begin én einde binnen de uren van **dezelfde** dag | 422 `WORK_HOURS_NOT_CONFIGURED` · `SCHEDULE_CLOSED_DAY` · `SCHEDULE_OUTSIDE_WORK_HOURS` |
| 9 | Geen overlap met een blokkade (hele dag of tijdvak) | 422 `SCHEDULE_BLOCKED` |
| 10 | Geen overlap met een andere bevestigde of afgewerkte afspraak, Detailcenter én op locatie samen (één team) | 409 `SCHEDULE_CONFLICT` (met referentie); de exclusieconstraint blijft de laatste verdediging |

Daarna: eind = start + Σ duur (voorrang voertuig + locatie → voertuig → locatie →
dienststandaard), de opgeloste duur per item wordt ingevuld, status `confirmed`.

### 13.4 Prijswijziging tussen aanvraag en afspraak

1. De aanvraag bewaart het snapshot van wat de klant zag; dat verandert nooit meer.
2. Staff legt de eindprijs vast; de server bewaart de toen geldende catalogusprijs als basis.
3. De klant gaat akkoord met **dat bedrag** (`agreedPriceCents`). Heeft staff de prijs intussen
   gewijzigd, dan volgt `409 FINAL_PRICE_CHANGED` en wordt niets opgeslagen.
4. Wijzigt de catalogus nog vóór het inplannen, dan blokkeert bevestigen met
   `PRICE_REVIEW_REQUIRED`. Staff legt de eindprijs opnieuw vast: hetzelfde bedrag behoudt het
   akkoord (expliciete beslissing, in de audit), een ander bedrag vraagt een nieuw akkoord.
5. Elke eindprijs staat met zijn basis in `audit_log`; de oude prijs wordt dus nooit stilzwijgend
   als actuele prijs bevestigd.

### 13.5 Annuleren, herplannen, afwerken

- Klant (na Clerk-verificatie, F3): eigen aanvraag in `requested`, `under_review` of
  `accepted`; reden optioneel. Een bevestigde afspraak niet (`INVALID_TRANSITION`, B7).
- Staff: alles behalve `completed`/`cancelled`, reden verplicht (`REASON_REQUIRED`).
- Een geannuleerde afspraak behoudt haar tijden voor de historiek, maar telt niet meer mee voor de
  capaciteit: het tijdvak is meteen opnieuw te gebruiken (getest). Herplannen
  (`confirmed → accepted`) wist het tijdvak en behoudt eindprijs en akkoord.
- Afwerken kan pas vanaf de starttijd (`NOT_STARTED`).

### 13.6 Foutcodes van de levenscyclus

`UNAUTHENTICATED` (gast) · `FORBIDDEN` (klant op een staffactie, inactieve of onbekende
staff) · `NOT_FOUND` (andermans aanvraag) · `VERSION_CONFLICT` · `INVALID_TRANSITION` ·
`INVALID_STATE` (prijs of akkoord na bevestiging) · `REASON_REQUIRED` · `NOTE_REQUIRED` (staff
registreert een akkoord zonder te noteren hoe) · `FINAL_PRICE_MISSING` · `FINAL_PRICE_CHANGED`
· `SELECTION_INVALID` · `DURATION_NOT_CONFIGURED` · `CONFIRMATION_BLOCKED` ·
`PRICE_REVIEW_REQUIRED` · `WORK_HOURS_NOT_CONFIGURED` · `SCHEDULE_CLOSED_DAY` ·
`SCHEDULE_OUTSIDE_WORK_HOURS` · `SCHEDULE_BLOCKED` · `SCHEDULE_CONFLICT` · `NOT_STARTED`.
De HTTP-statussen staan in `API_SPECIFICATION.md` §8.

### 13.7 Beperkingen en open beslissingen

- Een afspraak moet binnen één werkdag passen. Een behandeling die langer duurt dan één werkdag
  kan nu niet bevestigd worden; dat vraagt een beslissing (meerdaagse afspraken). Sinds F3.2
  met een eigen foutcode (§14.4).
- Zolang de eigenaar geen detailingwerkuren invult, kan niets bevestigd worden. Dat is bewust:
  geen verzonnen beschikbaarheid.
- Een blokkade neemt sinds F3.2 dezelfde agenda-lock als inplannen en wordt geweigerd over een
  bevestigde afspraak (§14.3).

## 14. Implementatie F3.2: beheer via de admin-API

### 14.1 Boekingsacties

De admin-routes (`backend/src/routes/admin/bookings.ts`) roepen alleen
`booking-lifecycle.service.ts` aan; de regels van §13 gelden ongewijzigd.

| Actie | Overgang / effect |
|---|---|
| `review` | `requested → under_review` |
| `accept` | `requested`/`under_review → accepted`. Nooit vanuit `confirmed`: een tijdvak vrijgeven is altijd een expliciete actie |
| `final-price` | eindprijs vastleggen of aanpassen zolang niet bevestigd; een ander bedrag wist een eerder akkoord |
| `customer-agreement` | staff registreert het akkoord van de klant voor precies de huidige eindprijs, met hoe (verplicht) |
| `schedule` | `accepted → confirmed` met alle controles van §13.3 |
| `reschedule` | nieuw in F3.2: `confirmed → accepted → confirmed` in **één transactie**. Weigert het nieuwe tijdvak (overlap, blokkade, werkuren, duur, prijs), dan blijft de afspraak exact zoals ze was |
| `release` | `confirmed → accepted`: tijdvak vrij, later opnieuw inplannen |
| `complete` | `confirmed → completed`, vanaf de starttijd |
| `cancel` | met reden; het tijdvak komt meteen vrij |
| interne notitie | `PATCH`: alleen `admin_notes`, met versie; de audit bewaart de lengte, niet de tekst |

Statusregels in de historiek krijgen het echte tijdstip (`clock_timestamp()`), zodat twee
stappen in één transactie (herplannen) in de juiste volgorde staan.

### 14.2 Agenda

- **Eén team** voor het Detailcenter en op locatie: elke bevestigde afspraak gebruikt dezelfde
  capaciteit. De exclusion constraint blijft de laatste verdediging.
- `GET /admin/schedule` toont per periode (max. 62 dagen):
  - `appointment`: bevestigd of afgewerkt, `blocksCapacity: true`;
  - `cancelled_appointment`: geannuleerd na bevestiging, met zijn tijden, `blocksCapacity: false`;
  - `request`: aanvraag, in behandeling of aanvaard, op de voorkeurs- of alternatieve datum, als
    voorkeur, nooit als reservatie, `blocksCapacity: false`;
  - blokkades en de ingestelde detailingwerkuren.
- Er worden **nooit vrije tijdsloten berekend of getoond**.

### 14.3 Blokkades en werkuren tegenover bevestigde afspraken

Beide nemen dezelfde agenda-lock als inplannen (`app.booking_schedule`), zodat ze niet tegelijk
met een bevestiging kunnen gebeuren.

- Een blokkade die een **bevestigde** afspraak raakt, wordt geweigerd (`409 BLOCK_CONFLICT`, met
  de referenties). Eerst herplannen of annuleren.
- Nieuwe detailingwerkuren moeten elke bevestigde afspraak die nog niet voorbij is blijven
  bevatten. Inkorten, sluiten of "niet ingesteld" maken over zo'n afspraak geeft
  `409 WORK_HOURS_CONFLICT` met de referenties. Er wordt niets gewijzigd.
- Een weekdag kan terug op "niet ingesteld" gezet worden. De API maakt nooit zelf werkuren aan.
- Een blokkade die al voorbij is, blijft als historiek (`409 INVALID_STATE` bij verwijderen).

### 14.4 Meerdaagse behandelingen

De regel blijft: één afspraak past binnen één werkdag. Duurt de totale behandeling langer dan
de werkuren van die dag, dan volgt `422 DURATION_EXCEEDS_WORK_DAY` (domein:
`scheduleWindowProblem(…, durationMinutes)` → `exceeds_work_day`). De API verdeelt een
behandeling nooit automatisch over meerdere dagen; dat vraagt een apart, goedgekeurd
planningsontwerp.

### 14.5 Behandelingsduur beheren

`GET/PUT /admin/service-durations` (owner):

- Een instelling geldt voor een dienst met optioneel een voertuigcategorie en/of locatie.
  Zonder beide is het de algemene duur van die dienst. De voorrang is ongewijzigd (§7):
  voertuig + locatie → voertuig → locatie → algemene duur → **niet ingesteld**.
- De matrix toont per dienst × actieve voertuigcategorie × locatie de actieve duur en de
  `source` (welke instelling wint), of `status: "not_configured"` met `minutes: null`.
  `offered` zegt of die combinatie te boeken is.
- `durationMinutes: null` verwijdert een instelling. Er bestaan geen standaardwaarden; de API vult
  nooit 30, 60 of 90 minuten in.
- Een wijziging geldt meteen voor de volgende inplanning. Een bevestigde afspraak behoudt haar
  `total_duration_minutes`, start, einde en de gesnapshotte duur per item. Getest.

### 14.6 Prijzen en catalogus

- Prijzen in gehele centen incl. btw. De prijssoort past bij het bedrag (`on_request` ⇔ geen
  bedrag), nooit negatief; gecontroleerd in Zod, in de service en in de databank.
- Een prijswijziging verandert geen enkel snapshot. Een aanvraag waarvan de eindprijs al
  vastlag, krijgt bij bevestigen `PRICE_REVIEW_REQUIRED` (§13.4). Getest via de API.
- `available: false` deactiveert een prijsrij: de combinatie wordt "niet aangeboden", nooit € 0.
- Diensten en voertuigcategorieën die in boekingshistoriek voorkomen, worden nooit verwijderd
  (`409 RESOURCE_IN_USE`), alleen gedeactiveerd. Nieuwe diensten en voertuigcategorieën
  starten inactief, zodat eerst prijzen en duur ingevuld kunnen worden.
- De combinatieregels zijn eigenschappen van diensten (`exclusiveGroup`, `role`,
  `requiresCoveredGarageOnSite`) plus het minimum op locatie in de instellingen. Ze worden daar
  beheerd en blijven in `packages/domain` uitgevoerd.
- Zones: de zone van een postcode bepaalt alleen `matchingZoneRule`/`resolveZone` uit
  `packages/domain`. De zonetest van de admin gebruikt dezelfde functie als de wizard. Een
  toeslag wijzigen verandert geen bestaande aanvraag.
- Promoties worden bewaard maar nooit in een prijs verrekend (B9, `appliedToPrices: false`).

## 15. F4.12: de wizard op het klantenprofiel

### 15.1 Particulier en bedrijf

- Wie aangemeld is, vraagt aan als het accounttype van het profiel. De wizard toont dat ("Je vraagt
  aan als Particulier/Bedrijf", in het overzicht "Aanvraag als Bedrijf · <naam>").
- Particulier: voornaam, familienaam, e-mail en gsm. Bedrijf: contactpersoon (voor- en
  familienaam), bedrijfsnaam, btw-nummer, ondernemingsnummer, facturatie-e-mail en
  facturatieadres. De bedrijfsvelden komen uitsluitend uit het opgeslagen profiel. De website
  stuurt ze niet mee en de API zou ze weigeren.
- Ontbrekende bedrijfsgegevens worden niet verzonnen. De wizard noemt ze en verwijst naar Mijn
  account. Een aanvraag past het vaste profiel nooit aan.
- Gasten boeken zoals voorheen, zonder account en zonder profielsnapshot.

### 15.2 Prefill en invoer

- Het profiel wordt één keer per Clerk-gebruiker geladen (`GET /api/v1/me`) en vult alleen lege
  velden: wat de klant typte of wat uit een herstelde draft komt, blijft staan. Een tokenrefresh of
  een nieuwe profielresponse wijzigt het formulier niet.
- Het e-mailadres is dat van het account (Clerk is de bron) en is in de wizard alleen-lezen.
- Wijzigt het profiel tijdens het boeken (bijvoorbeeld in Mijn account), dan verschijnt "Je
  accountgegevens zijn intussen gewijzigd" met de knop "Nieuwe gegevens overnemen". Alleen die
  keuze overschrijft contact en serviceadres.
- De wizard zegt duidelijk: "Deze wijzigingen gelden alleen voor deze aanvraag. Je vaste profiel
  wordt niet aangepast."

### 15.3 Serviceadres en facturatieadres

- Detailcenter: het vaste adres van het detailcenter, geen serviceadres gevraagd of opgeslagen.
- Op locatie: het standaard serviceadres van het profiel wordt voorgesteld (alleen een Belgisch
  adres, de zones werken op Belgische postcodes). Het is per aanvraag aan te passen of te
  vervangen; "Mijn standaard serviceadres gebruiken" zet het terug.
- Het facturatieadres wordt nooit als serviceadres gebruikt. Het werkelijk gekozen serviceadres is
  een snapshot van de aanvraag; een latere profielwijziging verandert het niet.

### 15.4 Registratie en klantidentiteit

- Een aangemelde gebruiker zonder voltooide registratie ziet "Vervolledig eerst je profiel" met
  een link naar `/account?terug=boeken`. Versturen kan dan niet; de API zou `409
  PROFILE_INCOMPLETE` geven. Na de registratie keert de gebruiker terug naar de wizard met de
  bewaarde behandelingen. De registratie vraagt geen adres, dus een particulier die naar het
  detailcenter komt, heeft er geen nodig.
- Eigenaar en medewerkers hebben twee gescheiden identiteiten: hun staffrol (beheer) en een eigen
  klantrecord (eigen aanvragen). Een boeking gebeurt altijd als klant: de historiek noemt de klant
  als actor, er worden geen rechten verleend en geen staffrol gewijzigd.

### 15.5 Drafts per gebruiker

- De draft staat alleen in sessionStorage (dit tabblad) als `{v: 2, owner, draft}`. `owner` is
  `null` voor een gast of de Clerk-user-id van wie hem samenstelde.
- Een draft van een ander account, of van een account dat zich afmeldde, wordt nooit getoond en
  meteen verwijderd. Afmelden of van account wisselen terwijl de wizard openstaat, maakt de
  wizard leeg.
- Een gastdraft blijft bewaard wanneer de gast zich aanmeldt (de aanmeldredirect mag de aanvraag
  niet verliezen). Het profiel vult dan alleen de lege velden aan.


## 16. F4.16: echte beschikbaarheid en tijdslotreservatie

Sinds F4.16 kiest de klant een echte datum en een echt startuur. De voorkeursdatum plus periode
verdwijnt uit de publieke wizard. Er is één beschikbaarheidsmotor, aan de serverkant:
`packages/domain/src/availability.ts` (pure rekenregels) en `backend/src/repositories/availability.ts`
(gegevens uit PostgreSQL). Website, publieke API en reservatie gebruiken dezelfde berekening.

### 16.1 Wat bepaalt een vrij startuur

1. **Totale duur.** Per gekozen behandeling (hoofdbehandeling en extra's) wordt de duur opgezocht
   met dezelfde resolutie als bij het boeken (§7): voertuig plus locatie, dan voertuig, dan
   locatie, dan de standaardduur van de behandeling. De duren worden opgeteld.
   - Ontbreekt er één, dan is de status `duration_not_configured` en worden er geen uren getoond.
   - `missingServices` noemt dan de behandelingen zonder duur, zodat de eigenaar ze kan instellen
     in het bestaande adminscherm Behandelingsduur.
2. **Werkuren.** Alleen `detailing_work_hours` telt. De openingsuren van de carwash worden nooit
   gebruikt (de carwash blijft walk-in). Ontbreken ze, dan is de status `work_hours_not_configured`.
3. **Startinterval.** `business_settings.slot_interval_minutes` bepaalt de afstand tussen de
   startmomenten.
   - Het is een veelvoud van 5, van 5 tot 240 minuten, en wordt ingesteld in Admin → Instellingen.
   - Het raster begint bij het openingsuur van de dag.
   - `NULL` betekent niet ingesteld: de status is dan `slot_interval_not_configured` en er zijn geen
     uren. Er is geen verborgen standaardwaarde.
4. **Binnen één dag.** Een start telt alleen als de hele duur eindigt vóór of op het sluituur van
   diezelfde dag. Er zijn geen afspraken over meerdere dagen.
5. **Bezet.** Een start valt af als `[start, start + duur)` overlapt met:
   - een niet-geannuleerde aanvraag met een gereserveerd tijdstip (`requested`, `under_review`,
     `accepted`, `confirmed` of `completed`);
   - een blokkade (`blocked_periods`).
   Intervallen zijn halfopen: eindigen precies op het begin van een andere afspraak mag.
6. **Eén team.** Er is één detailingteam. Detailcenter en op locatie delen dezelfde capaciteit: een
   afspraak op locatie blokkeert het detailcenter en omgekeerd.
7. **Tijd.**
   - Alles wordt gerekend in Europe/Brussels en opgeslagen in UTC.
   - Een uur dat door de zomertijd niet bestaat, wordt overgeslagen.
   - Een uur dat in de herfst twee keer voorkomt, krijgt de eerste keer.
   - De duur is altijd echte verstreken tijd.
   - Een startuur in het verleden of op dit moment wordt nooit getoond.
8. **Horizon.** Van vandaag tot `max_preference_days_ahead` (in de admin: "Afspraken boekbaar tot").
   Eén aanvraag van de wizard vraagt 28 dagen op; de API staat maximaal 62 dagen per verzoek toe.

### 16.2 Niet ingesteld en dus niet verzonnen

Deze punten zijn bewust niet ingevuld. Ze zijn open configuratiepunten voor de eigenaar:

- **Reistijd** naar een adres op locatie. Er wordt geen reistijd berekend; een afspraak op locatie
  neemt alleen de behandelingsduur in. Sinds F4.17 bestaat wel een vaste, door de eigenaar
  ingestelde reistijdbuffer tussen afspraken op verschillende locaties (§17).
- **Pauze tussen afspraken.** Er is geen andere buffer.
- **Minimale voorbereidingstijd** (bijvoorbeeld "niet vandaag" of "minstens 24 uur vooraf"). Elk
  startuur na het huidige moment kan gekozen worden.
- **Meerdere teams of parallelle capaciteit.** De capaciteit is altijd één.

Wil de eigenaar een van deze punten, dan komt er een expliciete instelling bij. Er komt geen
hardgecodeerde waarde.

### 16.3 Reserveren

- `POST /api/v1/booking-requests` verlangt `slot.startAt`. In één transactie gebeurt het volgende:
  1. De selectie, prijs, zone en duur worden gecontroleerd zoals voorheen.
  2. Een advisory lock (`app.booking_schedule`) wordt genomen. Dezelfde lock gebruiken
     `scheduleAndConfirm`, blokkades en werkurenwijzigingen.
  3. De beschikbaarheid wordt opnieuw berekend met de duur zoals de server die nu kent.
  4. De aanvraag wordt aangemaakt met `scheduled_start_at` en `scheduled_end_at`.
- Is het tijdstip intussen bezet, dan antwoordt de API `409 SLOT_UNAVAILABLE` zonder details over
  de andere boeking. De wizard haalt dan de uren opnieuw op; de klantgegevens blijven staan.
- PostgreSQL bewaakt hetzelfde. De exclusieconstraint `booking_requests_no_overlap` geldt voor
  elke niet-geannuleerde rij met een tijdstip. Twee gelijktijdige transacties kunnen dus nooit
  overlappen, ook niet buiten de applicatie om (fout 23P01, die als `SLOT_UNAVAILABLE` wordt
  teruggegeven).
- Een slotaanvraag bewaart ook `preferred_date` (de lokale datum van het slot) met
  `preferred_period = no_preference`. Zo blijven het dagquotum, de snapshots en de bestaande
  rapportage werken.

### 16.4 Levenscyclus

- **Gereserveerd is niet bevestigd.** De statussen blijven ongewijzigd. Een aanvraag met een
  gekozen tijdstip is `requested` tot medewerkers ze behandelen. Alleen `confirmed` is een
  definitieve afspraak, met dezelfde regels als voorheen: aanvaarde eindprijs, ingestelde duur en
  geen conflict.
- **Bevestigen** gebeurt met `POST /admin/booking-requests/:id/schedule`. Het voorgestelde tijdstip
  is het gereserveerde. Een ander tijdstip mag, als het niet overlapt met andere afspraken of
  reservaties. De eigen reservatie telt daarbij niet mee.
- **Capaciteit.** Een actieve aanvraag houdt haar tijdstip vast tot ze geannuleerd wordt: door de
  klant (`requested`, `under_review` of `accepted`, zoals in F4.9) of door een medewerker. Weigeren
  is annuleren met een reden. Er is geen automatische vervaltermijn.
- **Annuleren geeft het tijdstip meteen vrij.** De exclusieconstraint sluit `cancelled` uit; de rij
  behoudt haar tijdstip als historiek.
- **Verplaatsen** (`confirmed` → `accepted`) wist het tijdstip zoals voorheen. Het team kiest daarna
  een nieuw tijdstip met `schedule`.
- **Blokkades en werkuren.** Een blokkade of werkurenwijziging die een afspraak of een
  gereserveerde aanvraag zou raken, wordt geweigerd (`BLOCK_CONFLICT` of `WORK_HOURS_CONFLICT`).

### 16.5 Wizard

- **Volgorde.** Locatie → voertuig → behandelingen (zoals voorheen; de behandelingen hangen af van
  locatie en voertuig) → datum en startuur → gegevens → overzicht.
- **Wijzigen.** Wie locatie, postcode, voertuig, behandelingen of overdekte ruimte wijzigt, verliest
  de gekozen datum en het gekozen uur, en de uren worden opnieuw opgehaald.
- **Verouderde uren.** Uren worden nooit gecachet (`staleTime 0`, `no-store`). Een gekozen uur dat
  niet meer wordt aangeboden, wordt gewist met een melding.
- **Storing.** Is de API onbereikbaar, dan toont de wizard een foutmelding met "Opnieuw proberen".
  Er worden geen uren verzonnen en de ingevulde gegevens blijven staan.
- **Profiel.** De profielvulling (F4.12) blijft ongewijzigd.

## 17. F4.17: vaste reistijdbuffer tussen afspraken

Er is één detailingteam, in het Detailcenter en op locatie. Sinds F4.17 houdt de
beschikbaarheidsmotor rekening met de verplaatsing tussen twee opeenvolgende afspraken op
verschillende fysieke locaties. Het is een vaste tijd, ingesteld door de eigenaar: er is geen
route- of afstandsberekening, geen geocodering en geen buffer per postcode.

### 17.1 Instelling

`business_settings.travel_buffer_minutes`, in Admin → Bedrijfsgegevens ("Reistijdbuffer tussen
verschillende locaties (minuten)"):

| Waarde | Betekenis |
|---|---|
| `NULL` (veld leeg) | Niet ingesteld. On-site: geen online starturen (`travel_buffer_not_configured`). Detailcenter: alleen starturen die geen verplaatsing van of naar een afspraak op locatie vragen (zie §17.4) |
| `0` | De eigenaar koos bewust voor geen buffer: verschillende locaties mogen onmiddellijk aansluiten |
| 5–240, veelvoud van 5 | De vaste buffer tussen verschillende locaties |

Er is geen standaardwaarde, ook niet in de seed. `0` en `NULL` zijn nooit hetzelfde.

### 17.2 Fysieke locatie

- **Detailcenter.** Eén vaste plaats.
- **Op locatie.** Het serviceadres uit de snapshot van de boeking zelf (`street`, `postcode`,
  `city` op `booking_requests`). Nooit het facturatieadres en nooit het huidige klantprofiel: een
  latere profielwijziging verplaatst geen bestaande afspraak.
- **Vergelijken.** Het adres wordt server-side genormaliseerd: NFKC, kleine letters, punten,
  komma's en puntkomma's als spatie, meerdere spaties tot één. Twee adressen zijn dezelfde plaats
  als straat met huisnummer, postcode en gemeente na normalisering gelijk zijn.
- **Onvolledig adres.** Geen huisnummer, geen postcode van vier cijfers of geen gemeente: dan is
  de plaats onbekend en geldt ze conservatief als verschillend van elke andere plaats, ook van
  zichzelf.

| Vorige | Volgende | Buffer |
|---|---|---|
| Detailcenter | Detailcenter | nee |
| Detailcenter | op locatie | ja |
| op locatie | Detailcenter | ja |
| adres A | adres B | ja |
| adres A | adres A | nee |

### 17.3 Alleen directe buren

- Voor een kandidaat-startuur wordt de volledige duur berekend (zoals in §16). De buffer verandert
  die duur niet: `scheduled_start_at` en `scheduled_end_at` blijven de behandeltijd.
- De actieve afspraken (elke niet-geannuleerde rij met een tijdstip, ook reservaties) worden in
  tijdsvolgorde gezet. De directe vorige afspraak is die met het laatste einde vóór de kandidaat;
  de directe volgende die met het vroegste begin na de kandidaat.
- Beide nieuwe overgangen moeten kloppen: `volgendeStart >= vorigeEinde + buffer` wanneer de
  plaatsen verschillen. Precies op het einde van de buffer beginnen mag; één minuut minder niet.
- Verdere afspraken tellen niet: ze liggen achter een directe buur, wiens eigen overgang al
  gecontroleerd werd. Een tussenliggende afspraak op dezelfde plaats veroorzaakt dus geen extra
  buffer.
- Blokkades zijn geen plaats. Ze tellen alleen voor overlap, nooit als vertrek- of aankomstpunt.
- Vóór de eerste en na de laatste afspraak van een dag is er geen verplaatsing.
- Alles in echte tijd (UTC), dus zomer- en wintertijd zijn correct.

### 17.4 Niet ingesteld (`NULL`)

- Een kandidaat op locatie krijgt status `travel_buffer_not_configured`, zonder starturen. Bij het
  indienen volgt `422 PLANNING_UNAVAILABLE` met `status: travel_buffer_not_configured`.
- Een kandidaat in het Detailcenter blijft boekbaar, behalve als zijn directe buur op een andere
  plaats ligt en de tussentijd korter is dan 240 minuten. 240 is de grootste buffer die de eigenaar
  kan kiezen. Zo'n starturen blijven dus geldig, welke waarde de eigenaar later ook instelt; er wordt
  geen waarde aangenomen. Daardoor blokkeert ook een afspraak op locatie van de vorige avond het
  eerste startuur van vandaag niet.

### 17.5 Privacy in de publieke flow

De wizard stuurt het serviceadres mee met `POST /api/v1/availability`, in de body. Dat gebeurt
nooit in een URL, zodat het niet in toegangslogs belandt.
- Twee adressen worden in de publieke flow alleen vergeleken met afspraken van dezelfde
  aangemelde klant (eigen sessietoken).
- Een afspraak van iemand anders geldt altijd als een andere plaats. Anders zou een gast door een
  adres te typen kunnen afleiden of daar iemand een afspraak heeft.
- Indienen gebruikt dezelfde regel, dus wat de klant ziet, aanvaardt de server.
- Medewerkers (bevestigen, verplaatsen, conflictcontrole) vergelijken alle adressen.

### 17.6 Schrijfpaden

Elk pad dat een tijdstip plaatst of verplaatst, controleert de buffer onder de advisory lock
`app.booking_schedule`:

| Pad | Controle | Fout |
|---|---|---|
| `POST /booking-requests` | `verifySlot`: beschikbaarheid plus buffer met de huidige instelling | `409 TRAVEL_BUFFER_CONFLICT` (zonder details over de andere boeking), `422 PLANNING_UNAVAILABLE` |
| `POST /admin/booking-requests/:id/schedule` en `/reschedule` | `assertTravelBuffer` (alle adressen, de eigen rij telt niet mee) | `409 TRAVEL_BUFFER_CONFLICT` met referentie, tussentijd en vereiste minuten |
| `PATCH /admin/settings` met `travelBufferMinutes` | Alle opeenvolgende actieve paren vanaf nu | `409 TRAVEL_BUFFER_SETTING_CONFLICT` met de paren en de ontbrekende minuten; niets opgeslagen |

Andere paden hebben geen controle nodig:
- **Annuleren en weigeren.** Die verwijderen een afspraak. Plaatsgelijkheid is transitief, dus de
  nieuwe buren A en C liggen minstens `tussentijd(A,B) + duur(B) + tussentijd(B,C)` uit elkaar. Als
  A en C verschillen, verschilt B van minstens één van beide en was die tussentijd al minstens de
  buffer.
- **Verplaatsen naar `accepted`.** Wist het tijdstip; dat is hetzelfde als verwijderen.
- **Werkuren en blokkades.** Die veranderen geen plaats en geen tijdstip.
- **Adres van een bestaande boeking.** Er is geen pad dat het wijzigt.

Zonder ingestelde buffer controleren medewerkers zelf de verplaatsing. Wie later een buffer
instelt, krijgt de conflicten te zien.

### 17.7 Wijzigen van de buffer

- **Controle.** Het opslaan neemt eerst de rij van `business_settings` (versiecontrole), daarna de
  planningslock. Dan worden alle opeenvolgende actieve paren gecontroleerd die nog niet voorbij
  zijn.
- **Conflict.** Liggen twee afspraken op verschillende plaatsen te dicht bij elkaar, dan wordt
  niets opgeslagen en niets verplaatst of geannuleerd. De eigenaar ziet welke afspraken het zijn
  en hoeveel minuten ontbreken. Na een correctie via de gewone flow (verplaatsen of annuleren) kan
  hij opnieuw opslaan.
- **Verlagen of leegmaken.** Een lagere buffer of `NULL` kan geen conflict maken.
- **Lockvolgorde.** Planningspaden nemen alleen de planningslock en lezen de instellingen zonder
  rijlock. Er is dus geen deadlock.

### 17.8 Bewust niet in F4.17

Er is geen route- of afstandsberekening, geen betaalde route-API, geen buffer per postcode, geen
extra teams, geen aparte voorbereidingstijd, geen automatische pauze, geen minimale
boekingstermijn en geen behandeling over meerdere dagen.
