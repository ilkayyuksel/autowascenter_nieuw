# Databaseontwerp — Autowascenter (F2.1 ontwerp, F2.2 geïmplementeerd, bijgewerkt t.e.m. F3.2)

Status: **geïmplementeerd in F2.2** (lokaal getest; nog niet in productie). §1–§10 zijn het
F2.1-ontwerp. **§11 beschrijft wat er werkelijk gebouwd is**, met de afwijkingen, en gaat voor
bij een verschil. Enums en tabellen staan in schema `app`.

Doel-DBMS: PostgreSQL 18 (`postgres:18.6-alpine`, zoals genoteerd in `deploy/compose.yaml`).
ORM: Drizzle (`drizzle-orm` + `drizzle-kit`, alleen in `backend/`).

## 1. Principes

| Principe | Uitwerking |
|---|---|
| Geld | `integer` in **eurocent, inclusief btw**; kolommen eindigen op `_cents`. Nooit `real`, `double` of `numeric` in de app |
| Prijssoort | enum `price_kind`: `exact` · `from` · `on_request`. Bij `on_request` is `amount_cents` altijd `NULL` (CHECK) |
| Duur | `integer` minuten, `CHECK (1..1440)`. **Niet ingesteld = geen rij of `NULL`**, nooit een default |
| Sleutels | `uuid` (`gen_random_uuid()`) voor entiteiten; stabiele `slug` (text, UNIQUE) voor catalogusdata uit de code (`interior`, `suv`, `waasland`, …) |
| Tijd | `timestamptz` voor momenten; `date` voor kalenderdagen; tijdzone van het bedrijf `Europe/Brussels` |
| Snapshots | Boekingen bewaren naam, prijs en zone **zoals ze waren** op het moment van aanvragen; latere prijswijzigingen veranderen geen bestaande aanvraag |
| Soft-state | `active` / `bookable` in plaats van verwijderen zodra iets naar een boeking verwijst (`ON DELETE RESTRICT`) |
| `updated_at` | Trigger `set_updated_at()` op elke tabel met die kolom (zoals de oude migratie 0001) |
| Optimistic locking | `version integer NOT NULL DEFAULT 1` op tabellen die een admin bewerkt |
| Naamgeving | snake_case, meervoud, constraints `<tabel>_<kolom>_<soort>` |

## 2. Enums

```sql
CREATE TYPE location_type      AS ENUM ('detailcenter', 'on_site');
CREATE TYPE price_kind         AS ENUM ('exact', 'from', 'on_request');
CREATE TYPE service_role       AS ENUM ('main', 'extra');
CREATE TYPE preferred_period   AS ENUM ('morning', 'afternoon', 'no_preference');
CREATE TYPE booking_status     AS ENUM ('requested', 'under_review', 'accepted',
                                        'confirmed', 'completed', 'cancelled');
CREATE TYPE actor_type         AS ENUM ('customer', 'guest', 'staff', 'system');
CREATE TYPE enquiry_type       AS ENUM ('contact', 'business_quote', 'gift_card');
CREATE TYPE enquiry_status     AS ENUM ('new', 'in_progress', 'answered', 'archived');
CREATE TYPE staff_role         AS ENUM ('owner', 'staff');
```

Koppeling met de bestaande frontendlabels (`BookingLocation`, `PreferredPeriod`):

| DB | Frontend |
|---|---|
| `detailcenter` / `on_site` | `'Detailcenter'` / `'Op locatie'` |
| `morning` / `afternoon` / `no_preference` | `'voormiddag'` / `'namiddag'` / `'geen-voorkeur'` |
| `requested` … `cancelled` | Ontvangen · In behandeling · Aanvaard · Bevestigd · Afgewerkt · Geannuleerd |

## 3. ERD

```mermaid
erDiagram
  customers ||--o{ customer_vehicles : "heeft"
  customers ||--o{ booking_requests : "dient in (optioneel)"
  vehicle_categories ||--o{ customer_vehicles : "categorie"
  vehicle_categories ||--o{ service_offers : "prijs per"
  vehicle_categories ||--o{ service_durations : "duur per (optioneel)"
  vehicle_categories ||--o{ booking_requests : "snapshot-bron"
  service_categories ||--o{ services : "groepeert"
  services ||--o{ service_offers : "aanbod/prijs"
  services ||--o{ service_durations : "duur"
  services ||--o{ booking_request_items : "snapshot-bron"
  services ||--o{ promotion_services : "in actie"
  travel_zones ||--o{ postcode_zone_rules : "regels"
  travel_zones ||--o{ booking_requests : "snapshot-bron"
  booking_requests ||--|{ booking_request_items : "bevat"
  booking_requests ||--o{ booking_status_events : "historiek"
  customer_vehicles ||--o{ booking_requests : "optioneel"
  promotions ||--o{ promotion_services : "geldt voor"
  staff_members ||--o{ audit_log : "wijzigt"
  staff_members ||--o{ booking_status_events : "wijzigt"

  customers {
    uuid id PK
    text clerk_user_id UK "NULL voor gast"
    text first_name
    text last_name
    text email
    text phone
  }
  vehicle_categories {
    uuid id PK
    text slug UK
    text name
    text description
    text examples
    bool active
  }
  service_categories {
    uuid id PK
    text slug UK
    text name
    int sort_order
  }
  services {
    uuid id PK
    text slug UK
    uuid category_id FK
    service_role role
    text exclusive_group "polish"
    bool requires_covered_garage_on_site
    bool active
    bool bookable
  }
  service_offers {
    uuid id PK
    uuid service_id FK
    uuid vehicle_category_id FK
    location_type location
    bool available
    price_kind kind
    int amount_cents "NULL bij on_request"
  }
  service_durations {
    uuid id PK
    uuid service_id FK
    uuid vehicle_category_id FK "NULL = alle"
    location_type location "NULL = alle"
    int duration_minutes
  }
  travel_zones {
    uuid id PK
    text slug UK
    text name
    int fee_cents
    bool active
  }
  postcode_zone_rules {
    uuid id PK
    uuid zone_id FK
    int postcode_from
    int postcode_to
    int priority
  }
  booking_requests {
    uuid id PK
    text reference UK
    uuid customer_id FK "NULL = gast"
    booking_status status
    location_type location
    int total_cents "NULL bij on_request"
    timestamptz scheduled_start_at "NULL tot bevestigd"
    int version
  }
  booking_request_items {
    uuid id PK
    uuid booking_request_id FK
    uuid service_id FK
    text service_name
    price_kind price_kind
    int amount_cents
    int duration_minutes "NULL = niet ingesteld"
  }
  booking_status_events {
    uuid id PK
    uuid booking_request_id FK
    booking_status from_status
    booking_status to_status
    actor_type actor
  }
  staff_members {
    uuid id PK
    text clerk_user_id UK
    staff_role role
    bool active
  }
  audit_log {
    bigint id PK
    uuid staff_member_id FK
    text entity
    text action
    jsonb before
    jsonb after
  }
  promotions {
    uuid id PK
    text name
    int discount_percent
    date starts_on
    date ends_on
    int reference_price_cents
  }
  promotion_services {
    uuid promotion_id FK
    uuid service_id FK
  }
  customer_vehicles {
    uuid id PK
    uuid customer_id FK
    uuid vehicle_category_id FK
    text make_model
  }
```

Losse tabellen zonder relaties in het diagram: `business_settings` (één rij), `opening_hours`,
`blocked_periods`, `enquiries`, `gallery_items`, `idempotency_keys`.

## 4. Tabellen

### 4.1 Klanten en personeel

**`customers`**: bedrijfsgegevens van een klant. Clerk is de identiteit, PostgreSQL houdt de
bedrijfsgegevens bij.

| Kolom | Type | Regels |
|---|---|---|
| `id` | uuid PK | |
| `clerk_user_id` | text | UNIQUE, NULL toegestaan (gastklant). Enige koppeling met Clerk |
| `first_name` | text NOT NULL | 1–60 |
| `last_name` | text NOT NULL | 1–80 |
| `email` | text NOT NULL | genormaliseerd (trim, lowercase); index op `lower(email)` (niet uniek: een gast en een account kunnen hetzelfde adres hebben vóór de koppeling) |
| `email_verified_at` | timestamptz | gezet vanuit Clerk (`email_verified`) bij login |
| `phone` | text NOT NULL | ≤ 30, regex zoals `demo-validation.ts` |
| `created_at`, `updated_at`, `version` | | |
| `anonymized_at` | timestamptz | AVG-verwijderverzoek: persoonsgegevens worden overschreven, de boekingshistoriek blijft |

**`customer_vehicles`**

| Kolom | Type | Regels |
|---|---|---|
| `id` | uuid PK | |
| `customer_id` | uuid FK → customers ON DELETE CASCADE | |
| `vehicle_category_id` | uuid FK → vehicle_categories ON DELETE RESTRICT | |
| `make_model` | text | ≤ 100 (zoals het wizardveld "Merk en model") |
| `label` | text | optioneel ("Mijn SUV") ≤ 60 |
| `active` | bool DEFAULT true | |

**`staff_members`**: de autoritaire lijst van beheerders.

| Kolom | Type | Regels |
|---|---|---|
| `id` | uuid PK | |
| `clerk_user_id` | text NOT NULL UNIQUE | |
| `display_name` | text NOT NULL | |
| `role` | staff_role NOT NULL | `owner` = alles; `staff` = aanvragen en planning (zie de security-doc) |
| `active` | bool NOT NULL DEFAULT true | gedeactiveerd = geen toegang, ook met een geldig Clerk-token |

### 4.2 Catalogus

**`vehicle_categories`**: seed uit `vehicles` + `vehicleHints` (`booking.ts`).

| Kolom | Type | Regels |
|---|---|---|
| `id` | uuid PK | |
| `slug` | text UNIQUE | `compact`, `suv`, `large`, `camper` |
| `name` | text NOT NULL | "Stadswagen / compact", … |
| `description` | text | hint uit `vehicleHints` |
| `examples` | text | voorbeeldmodellen |
| `sort_order` | int | |
| `active` | bool | inactief = niet kiesbaar in de wizard; bestaande aanvragen blijven geldig |

**`service_categories`**: de vijf presentatiegroepen van `detailSections` (`detail-prices.tsx`).

| slug | name |
|---|---|
| `interieur` | Dieptereiniging interieur |
| `exterieur` | Dieptereiniging exterieur |
| `extra` | Extra behandelingen |
| `polijsten` | Polijsten |
| `coating` | Coating |

Kolommen: `id`, `slug` UNIQUE, `name`, `description`, `sort_order`, `active`.

**`services`**

| Kolom | Type | Regels |
|---|---|---|
| `id` | uuid PK | |
| `slug` | text UNIQUE | `interior`, `exterior`, `seats`, `engine`, `odour`, `residue`, `polish-1`, `polish-1-coat`, `polish-2`, `polish-2-coat`, `polish-3`, `polish-3-coat`, `wheels`, `glass` |
| `category_id` | uuid FK → service_categories RESTRICT | |
| `name` | text NOT NULL | |
| `description` | text | uit `serviceDescriptions` |
| `role` | service_role NOT NULL | `extra` voor de 4 extra behandelingen, anders `main` |
| `exclusive_group` | text NULL | `polish` voor alle 6 polijstdiensten: max. één per aanvraag (`toggleService`) |
| `requires_covered_garage_on_site` | bool NOT NULL DEFAULT false | true voor de 3 polijst+coating-pakketten, `wheels` en `glass` |
| `bookable` | bool NOT NULL DEFAULT true | false = alleen tonen, niet in de wizard (admin "Niet boekbaar") |
| `visible` | bool NOT NULL DEFAULT true | false = niet op de publieke site |
| `active` | bool NOT NULL DEFAULT true | |
| `sort_order` | int | |
| `image_path` | text | optioneel, uit de galerij- of uploadopslag |
| `version`, `created_at`, `updated_at` | | |

Carwashformules (Exterieur/Compleet/Premium) staan **niet** in `services`: ze zijn niet boekbaar
en worden nergens geboekt. Ze blijven voorlopig in `src/lib/autowas.ts`. Een aparte tabel
`carwash_prices` is een optionele latere uitbreiding (beslissing B10).

**`service_offers`**: aanbod en prijs per dienst × voertuigcategorie × locatie. Dit is de
prijsmatrix van de admin.

| Kolom | Type | Regels |
|---|---|---|
| `id` | uuid PK | |
| `service_id` | uuid FK → services CASCADE | |
| `vehicle_category_id` | uuid FK → vehicle_categories CASCADE | |
| `location` | location_type NOT NULL | |
| `available` | bool NOT NULL DEFAULT true | false = combinatie niet kiesbaar (admin-"availability") |
| `price_kind` | price_kind NOT NULL | |
| `amount_cents` | int NULL | CHECK `(price_kind = 'on_request') = (amount_cents IS NULL)` en `amount_cents >= 0` |
| `version`, `updated_at`, `updated_by` | | |
| | | UNIQUE (`service_id`, `vehicle_category_id`, `location`) |

Waarom een **volledige matrix** zonder fallback-rijen: elke combinatie is expliciet, de
admin ziet precies wat er geldt, en er is geen vraag welke rij "wint". Een ontbrekende rij
betekent **niet aangeboden**, nooit €0. Huidige omvang: 14 × 4 × 2 = 112 rijen.

**`service_durations`**: duur, optioneel per voertuig en/of locatie (zie §5).

| Kolom | Type | Regels |
|---|---|---|
| `id` | uuid PK | |
| `service_id` | uuid FK → services CASCADE | |
| `vehicle_category_id` | uuid NULL FK | NULL = alle voertuigcategorieën |
| `location` | location_type NULL | NULL = beide locaties |
| `duration_minutes` | int NOT NULL | CHECK 1..1440 |
| `updated_at`, `updated_by`, `version` | | |
| | | UNIQUE NULLS NOT DISTINCT (`service_id`, `vehicle_category_id`, `location`) |

Een rij bestaat alleen als de eigenaar iets heeft ingesteld. Een duur "wissen" betekent de
rij verwijderen. Er komt **geen** duurkolom met een default op `services`.

### 4.3 Zones en instellingen

**`travel_zones`**: seed uit `zones` (`booking.ts`).

| slug | name | fee_cents |
|---|---|---|
| `local` | Tot 10 km | 0 |
| `waasland` | Waasland | 1500 |
| `cities` | Antwerpen, Gent, Aalst en Mechelen | 3000 |
| `central` | Brussel en Leuven | 4500 |
| `coast` | Kust, Brugge, Knokke-Heist en Oostende | 6000 |

Kolommen: `id`, `slug` UNIQUE, `name`, `fee_cents` (CHECK ≥ 0), `sort_order`, `active`,
`version`, `updated_at`.

**`postcode_zone_rules`**: de enige bron van de zoneberekening.

| Kolom | Type | Regels |
|---|---|---|
| `id` | uuid PK | |
| `zone_id` | uuid FK → travel_zones RESTRICT | |
| `postcode_from` | int NOT NULL | CHECK 1000..9999 |
| `postcode_to` | int NOT NULL | CHECK `postcode_to >= postcode_from` |
| `priority` | int NOT NULL | lager = wint |
| `note` | text | "Dendermonde (eigenaar)", … |

Resolutie: neem de actieve regel waarvan het bereik de postcode bevat, met de laagste
`priority`. Bij een gelijke priority wint het smalste bereik. Geen regel betekent **buiten
het werkgebied**, en dus geen aanvraag op locatie. Seed, exact gelijk aan `suggestZone()`:

| priority | from–to | zone | bron |
|---|---|---|---|
| 10 | 9200, 9830, 9840, 2930, 2900, 2950, 3080, 1640, 1180 (elk één rij, from = to) | cities | `municipalityZones` |
| 20 | 9100–9100 | local | `n===9100` |
| 30 | 9100–9190 | waasland | `9100..9190` |
| 40 | 2000–2199, 2800–2899, 9000–9099, 9300–9399 | cities | ranges |
| 40 | 1000–1299, 3000–3099 | central | ranges |
| 40 | 8000–8999 | coast | range |

Contracttest: voor elke postcode 1000–9999 geeft `resolveZone()` op de seed dezelfde zone als
het huidige `suggestZone()`, en de 22 regio's in `regions.ts` krijgen hun eigen zone.

**`business_settings`**: precies één rij (`id smallint PRIMARY KEY CHECK (id = 1)`).

| Kolom | Seed | Bron |
|---|---|---|
| `on_site_minimum_cents` | 15000 | `ON_LOCATION_MINIMUM` |
| `max_preference_days_ahead` | 366 | `latestPreferredDate` (één jaar) |
| `timezone` | `Europe/Brussels` | |
| `phone`, `whatsapp`, `email`, `street`, `postcode`, `city`, `vat_number` | uit `site.ts` | `business` |
| `version`, `updated_at`, `updated_by` | | |

**`opening_hours`**: `weekday smallint` (1 = maandag … 7 = zondag) PK, `opens_at time`,
`closes_at time`, `closed bool`, met CHECK `closed OR opens_at < closes_at`. De seed volgt
`site.ts`: ma–za 09:00–19:00, zo 09:00–18:00. Dit zijn de openingsuren van de carwash en
het onthaal. Werkuren voor detailing zijn een aparte beslissing (B6).

**`blocked_periods`**: zoals de oude tabel en de admin "Blokkades".

| Kolom | Type | Regels |
|---|---|---|
| `id` | uuid PK | |
| `starts_on`, `ends_on` | date NOT NULL | CHECK `starts_on <= ends_on` |
| `start_time`, `end_time` | time NULL | NULL = hele dag; CHECK beide NULL of `start_time < end_time` |
| `reason` | text NOT NULL | ≤ 100 (`blockSchema`) |
| `created_by` | uuid FK → staff_members | |

### 4.4 Boekingsaanvragen

**`booking_requests`**

| Kolom | Type | Regels |
|---|---|---|
| `id` | uuid PK | |
| `reference` | text NOT NULL UNIQUE | `AW-<jaar>-<5 cijfers>` uit sequence `booking_reference_seq`, bv. `AW-2027-00042` |
| `status` | booking_status NOT NULL DEFAULT `requested` | overgangen in `BOOKING_DOMAIN_RULES.md` |
| `customer_id` | uuid NULL FK → customers RESTRICT | gezet vanuit het token; NULL = gast |
| `contact_first_name`, `contact_last_name`, `contact_email`, `contact_phone` | text NOT NULL | snapshot, ook voor ingelogde klanten |
| `location` | location_type NOT NULL | |
| `postcode` | char(4) NULL | CHECK verplicht als `location = 'on_site'` |
| `street`, `city` | text NULL | ≤ 120 / ≤ 80 |
| `travel_zone_id` | uuid NULL FK RESTRICT | |
| `travel_zone_name` | text NULL | snapshot |
| `covered_garage` | bool NULL | antwoord op de garagevraag |
| `vehicle_category_id` | uuid NOT NULL FK RESTRICT | |
| `vehicle_category_name` | text NOT NULL | snapshot |
| `customer_vehicle_id` | uuid NULL FK SET NULL | optioneel opgeslagen voertuig |
| `vehicle_make_model` | text NULL | ≤ 100 |
| `preferred_date` | date NOT NULL | |
| `alternative_date` | date NULL | CHECK `alternative_date IS NULL OR alternative_date <> preferred_date` |
| `preferred_period` | preferred_period NOT NULL | |
| `notes` | text NULL | ≤ 1000 |
| `services_subtotal_cents` | int NOT NULL | som van de bekende bedragen (`from` telt mee als ondergrens) |
| `travel_fee_cents` | int NOT NULL DEFAULT 0 | |
| `on_site_minimum_cents` | int NULL | snapshot van de instelling bij on_site |
| `price_kind` | price_kind NOT NULL | `exact` / `from` / `on_request` (zie de domeinregels) |
| `total_cents` | int NULL | NULL bij `on_request`; CHECK `(price_kind = 'on_request') = (total_cents IS NULL)` |
| `final_price_cents` | int NULL | door de admin ingevuld bij aanvaarden of bevestigen ("vanaf" en "op aanvraag" concreet maken) |
| `total_duration_minutes` | int NULL | NULL zolang één item geen duur heeft |
| `scheduled_start_at`, `scheduled_end_at` | timestamptz NULL | verplicht vanaf `confirmed` (CHECK) |
| `admin_notes` | text NULL | niet zichtbaar voor de klant |
| `cancelled_at`, `cancelled_by_actor`, `cancellation_reason` | | |
| `idempotency_key` | uuid NULL UNIQUE | uit de header `Idempotency-Key` |
| `request_fingerprint` | text NOT NULL | sha256 van de genormaliseerde payload (dubbele-aanvraagdetectie) |
| `source` | text NOT NULL DEFAULT `web` | |
| `version` | int NOT NULL DEFAULT 1 | optimistic locking |
| `created_at`, `updated_at` | timestamptz | |

Constraints:

```sql
CHECK (location <> 'on_site' OR (postcode ~ '^[0-9]{4}$' AND travel_zone_id IS NOT NULL))
CHECK (status NOT IN ('confirmed','completed')
       OR (scheduled_start_at IS NOT NULL AND scheduled_end_at > scheduled_start_at
           AND total_duration_minutes IS NOT NULL))
CHECK (status <> 'cancelled' OR cancelled_at IS NOT NULL)
CHECK (services_subtotal_cents >= 0 AND travel_fee_cents >= 0)

-- capaciteit 1 (beslissing B5): geen overlap tussen ingeplande afspraken
EXCLUDE USING gist (tstzrange(scheduled_start_at, scheduled_end_at, '[)') WITH &&)
  WHERE (status IN ('confirmed', 'completed'));
```

Indexen: `(status, created_at DESC)`, `(customer_id, created_at DESC)`, `(preferred_date)`,
`lower(contact_email)`, `(scheduled_start_at) WHERE scheduled_start_at IS NOT NULL`.

**`booking_request_items`**

| Kolom | Type | Regels |
|---|---|---|
| `id` | uuid PK | |
| `booking_request_id` | uuid FK CASCADE | |
| `service_id` | uuid FK RESTRICT | |
| `service_name` | text NOT NULL | snapshot |
| `role` | service_role NOT NULL | snapshot |
| `price_kind` | price_kind NOT NULL | snapshot |
| `amount_cents` | int NULL | CHECK zoals bij `service_offers` |
| `duration_minutes` | int NULL | snapshot van de **opgeloste** duur; NULL = niet ingesteld |
| `sort_order` | int | |
| | | UNIQUE (`booking_request_id`, `service_id`) |

**`booking_status_events`**: volledige historiek; elke overgang voegt een rij toe in dezelfde
transactie.

| Kolom | Type |
|---|---|
| `id` | uuid PK |
| `booking_request_id` | uuid FK CASCADE |
| `from_status` | booking_status NULL (NULL bij aanmaken) |
| `to_status` | booking_status NOT NULL |
| `actor` | actor_type NOT NULL |
| `customer_id` / `staff_member_id` | uuid NULL |
| `note` | text NULL |
| `created_at` | timestamptz |

**`idempotency_keys`**: optionele generieke tabel voor andere POST-endpoints (enquiries):
`key uuid PK`, `scope text`, `fingerprint text`, `response jsonb`, `created_at`. Een opruimjob
verwijdert rijen ouder dan 48 uur.

### 4.5 Overige domeinen

**`enquiries`**: één inbox, zoals de admin `EnquiriesInbox` (types Contactformulier,
Bedrijfsofferte, Cadeaubonaanvraag).

| Kolom | Type | Regels |
|---|---|---|
| `id` | uuid PK | |
| `reference` | text UNIQUE | `AV-<jaar>-<5 cijfers>` |
| `type` | enquiry_type NOT NULL | |
| `status` | enquiry_status NOT NULL DEFAULT `new` | |
| `name`, `email`, `phone` | text | `phone` NULL toegestaan bij contact (`contactSchema`) |
| `subject` | text NOT NULL | |
| `message` | text NULL | ≤ 2000 |
| `details` | jsonb NOT NULL DEFAULT '{}' | per type gevalideerd met Zod: `business_quote` = {company, count, vehicle, services[], frequency}; `gift_card` = {amount_cents, recipient, sender} |
| `customer_id` | uuid NULL | als de afzender ingelogd was |
| `handled_by`, `answered_at` | | |
| `created_at`, `updated_at`, `version` | | |

**`promotions`** + **`promotion_services`**: zoals de admin "Acties & promoties".

| Kolom | Type | Regels |
|---|---|---|
| `name` | text NOT NULL | |
| `discount_percent` | smallint | CHECK 1..100 |
| `starts_on`, `ends_on` | date | CHECK `starts_on <= ends_on` |
| `active` | bool | |
| `reference_price_cents` | int NOT NULL | "Laagste prijs voorbije 30 dagen" (prijsaanduidingsregel); CHECK ≥ 0 |
| `promotion_services(promotion_id, service_id)` | PK samengesteld | alleen detailingdiensten; de carwashformules kunnen er niet in (zoals `validPromotion`) |

Promoties worden **nog niet** in de prijsberekening toegepast (beslissing B9).

**`gallery_items`**

| Kolom | Type | Regels |
|---|---|---|
| `id` | uuid PK | |
| `title` | text NOT NULL | |
| `category` | text NOT NULL | `carwash` / `detailing` (`galleryCategories`) |
| `kind` | text NOT NULL | `atmosphere` (sfeerbeeld) of `result` (echte realisatie) |
| `image_path` | text NOT NULL | relatief pad in `uploads_data`, met contenthash in de naam |
| `after_image_path` | text NULL | alleen bij `kind = 'result'` (CHECK) |
| `alt` | text NOT NULL | toegankelijkheid |
| `result_consent` | bool NOT NULL DEFAULT false | CHECK `kind <> 'result' OR result_consent`: een echte realisatie mag alleen met toestemming van de klant |
| `published`, `sort_order`, `created_at`, `updated_at` | | |

**`audit_log`**

| Kolom | Type |
|---|---|
| `id` | bigint identity PK |
| `staff_member_id` | uuid FK |
| `entity` | text (`service_offer`, `service_duration`, `travel_zone`, `postcode_zone_rule`, `business_settings`, `booking_request`, …) |
| `entity_id` | text |
| `action` | text (`create`, `update`, `delete`, `transition`) |
| `before`, `after` | jsonb (zonder persoonsgegevens van klanten) |
| `request_id` | text |
| `created_at` | timestamptz |

## 5. Duurresolutie

Voor één dienst `s`, voertuig `v` en locatie `l` geldt **de eerste rij die bestaat**:

| Rang | `vehicle_category_id` | `location` | Betekenis |
|---|---|---|---|
| 1 | v | l | specifiek voor dit voertuig op deze locatie |
| 2 | v | NULL | dit voertuig, beide locaties |
| 3 | NULL | l | alle voertuigen, deze locatie |
| 4 | NULL | NULL | standaard voor de dienst |
| — | geen rij | | **niet ingesteld (NULL)** |

- De totale duur van een aanvraag is de som van de opgeloste duren. Is één dienst NULL,
  dan is het totaal NULL.
- Bij aanmaken wordt de opgeloste duur per item gesnapshot (eventueel NULL). Bij
  bevestigen wordt opnieuw opgelost en moet alles ingesteld zijn (zie de domeinregels §7).
- Dit breidt de huidige frontendregel uit: `durationFor` kent vandaag rang 1, rang 2 en de
  dienststandaard (`durationMinutes`). Rang 3 is nieuw en optioneel. Het adminscherm toont
  per cel de **effectieve** duur en uit welke rang die komt.

## 6. Migraties (Drizzle)

- **Locatie:** `backend/drizzle/`, met `meta/_journal.json` van drizzle-kit.
- **Ontwikkeling:** `drizzle-kit generate` uit `backend/src/db/schema/*.ts` maakt
  `NNNN_<naam>.sql`. Na elke generate volgt een review in de PR.
- **Handgeschreven migraties** voor wat de DSL niet kan, zoals in de oude `0001`:
  - `CREATE EXTENSION btree_gist` en `citext`, indien gekozen;
  - de exclusieconstraint, `UNIQUE NULLS NOT DISTINCT` (als drizzle-kit die niet genereert),
    de `set_updated_at()`-trigger en `booking_reference_seq`;
  - CHECKs die meerdere kolommen raken.

  Deze bestanden krijgen een kop "hand-written, do not regenerate".
- **Uitvoeren:** `backend/src/scripts/migrate.ts` gebruikt `drizzle-orm/node-postgres/migrator`
  met de **migrator-rol**, als expliciete stap:
  `docker compose run --rm api node dist/scripts/migrate.js`.
  De API migreert **nooit** bij het opstarten, en twee keer draaien is onschadelijk.
- **Backwards compatible:** eerst additief (kolom toevoegen, nullable), dan de code
  uitrollen, dan pas opruimen in een latere migratie. Geen hernoemingen in één stap.
- **CI-controle:** `drizzle-kit check` plus een integratietest die alle migraties op een lege
  databank toepast en het schema met het Drizzle-model vergelijkt.

## 7. Nieuwe databank aanmaken (eenmalig, latere fase)

1. In `deploy/compose.yaml`: service `postgres` met `POSTGRES_DB=autowascenter_new`,
   `POSTGRES_USER=aw_new_owner` en een wachtwoord uit `deploy/.env`. Volume `postgres_data`,
   netwerk `internal`, **geen** `ports`.
2. Een init-script in `deploy/postgres/init/01-roles.sh` (read-only gemount) maakt:
   - `aw_new_migrator`: eigenaar van het schema `app`, mag DDL;
   - `aw_new_app`: alleen `SELECT/INSERT/UPDATE/DELETE` op de tabellen en `USAGE` op de
     sequences. Geen DDL en geen `TRUNCATE`.
   - `REVOKE ALL ON SCHEMA public FROM PUBLIC`.
3. Migraties draaien met de migrator, en de catalogusseed draait (§8).
4. **Verificatie:** `\l` toont alleen `autowascenter_new`, er is geen verbinding naar de
   oude productiedatabank, en `docker volume ls` toont `autowascenter-new_postgres_data`.

De bestaande productiedatabank en -data worden nergens gebruikt of gekopieerd.

## 8. Seeds

| Script | Inhoud | Wanneer | Productie |
|---|---|---|---|
| `seed-catalog.ts` | `vehicle_categories`, `service_categories`, `services`, `service_offers` (112), `travel_zones`, `postcode_zone_rules`, `business_settings`, `opening_hours` | na de eerste migratie; daarna alleen bewust | ja, **idempotent** (upsert op `slug` en natuurlijke sleutels) |
| `seed-dev.ts` | fictieve klanten, aanvragen en enquiries met `example.be`-adressen | lokaal en in tests | **weigert** als `NODE_ENV=production` |

- **Bron van de catalogusseed:** `packages/domain/src/initial-catalog.ts`, dezelfde module
  waaruit `src/lib/booking.ts` de site rekent, zodat de seed bewijsbaar gelijk is aan de site.
  Een test vergelijkt seed en code. `seed-dev.ts` is nog niet gebouwd; tests maken hun eigen
  fictieve data met `example.be`-adressen.
- **`service_durations` wordt nooit geseed.** De tabel blijft leeg tot de eigenaar duren
  instelt.
- **Geen persoonsgegevens:** `seed-catalog.ts` bevat geen klantdata. Dev-data gebruikt
  uitsluitend het domein `example.be`.
- **Upsert-gedrag:** de seed overschrijft geen prijzen die een admin later wijzigde
  (`ON CONFLICT DO NOTHING` voor offers en zones). Een herprijzing gebeurt alleen via de
  admin-API of een expliciete migratie.

## 9. Veilig uitrollen van schemawijzigingen

1. De migratie werkt lokaal en in CI op een lege databank **en** op een restore van de
   laatste back-up.
2. Vóór het uitrollen: `backup`-job manueel (`pg_dump -Fc`), met een controle op grootte
   en `pg_restore --list`.
3. `docker compose run --rm api node dist/scripts/migrate.js`
4. Nieuwe `api`-image uitrollen (`up -d api`), daarna `/api/ready` controleren.
5. **Rollback:** de code terugzetten is altijd mogelijk, omdat migraties additief zijn. Een
   schema-rollback gebeurt alleen via een expliciete down-migratie of een restore, nooit
   automatisch.

## 10. Back-up en herstel

| Aspect | Voorstel |
|---|---|
| Wat | `pg_dump -Fc autowascenter_new` + tar van `uploads_data` |
| Hoe vaak | dagelijks 03:30 (`backup`-container met een cron-loop) + manueel vóór elke migratie |
| Bewaren | 14 dagelijkse, 8 wekelijkse, 6 maandelijkse in `autowascenter-new_backup_data` |
| Offsite | **Open beslissing (B11):** de bestemming en de bewaartermijnen kiest de eigenaar. Versleuteld met `age` of `gpg` |
| Herstel | `pg_restore --clean --if-exists -d autowascenter_new` door de migrator-rol, met de API gestopt |
| Bewijs | maandelijkse en per-migratie hersteltest naar een tijdelijke databank `autowascenter_new_restoretest`, met een controle van de rijtellingen |
| Retentie persoonsgegevens | **Open beslissing (B12).** Bewaartermijnen worden nog vastgelegd met de eigenaar en de boekhouder. Tot dan worden klantgegevens **nooit automatisch** verwijderd of geanonimiseerd; `anonymized_at` bestaat alleen voor een handmatig AVG-verzoek |

Een back-up geldt pas als bewezen wanneer een herstel getest is (zelfde principe als de oude
`docs/BACKUP-RESTORE.md`).

## 11. Implementatie F2.2

### 11.1 Tabellen en relaties (23 tabellen in schema `app`)

| Domein | Tabel | Verwijst naar (ON DELETE) |
|---|---|---|
| Personen | `customers` | — |
| | `customer_vehicles` | customers (CASCADE), vehicle_categories (RESTRICT) |
| | `staff_members` | — |
| Catalogus | `vehicle_categories`, `service_categories` | — |
| | `services` | service_categories (RESTRICT) |
| | `service_offers` | services (CASCADE), vehicle_categories (CASCADE), staff_members via `updated_by` (SET NULL) |
| | `service_durations` | services (CASCADE), vehicle_categories (CASCADE, NULL = alle), staff_members (SET NULL) |
| Zones | `travel_zones` | — |
| | `postcode_zone_rules` | travel_zones (RESTRICT) |
| Instellingen | `business_settings` | staff_members (SET NULL) |
| | `opening_hours`, `detailing_work_hours` | — |
| | `blocked_periods` | staff_members (SET NULL) |
| Boekingen | `booking_requests` | customers (RESTRICT), travel_zones (RESTRICT), vehicle_categories (RESTRICT), customer_vehicles (SET NULL) |
| | `booking_request_items` | booking_requests (CASCADE), services (RESTRICT) |
| | `booking_status_events` | booking_requests (CASCADE), customers (RESTRICT), staff_members (RESTRICT) |
| | `idempotency_keys` | — |
| Overig | `enquiries` | customers (SET NULL), staff_members via `handled_by` (SET NULL) |
| | `promotions` | staff_members (SET NULL) |
| | `promotion_services` | promotions (CASCADE), services (RESTRICT); PK (promotion_id, service_id) |
| | `gallery_items` | — |
| | `audit_log` | staff_members (RESTRICT) |

Belangrijkste constraints (namen zoals in de databank):

| Constraint | Regel |
|---|---|
| `service_offers_service_vehicle_location_unique` | één prijs per dienst × voertuig × locatie |
| `service_offers_amount_matches_kind`, `…_amount_nonnegative` | `on_request` ⇔ `amount_cents IS NULL`; nooit negatief; kolom `integer` (geen float) |
| `service_durations_scope_unique` | `UNIQUE NULLS NOT DISTINCT (service_id, vehicle_category_id, location)` |
| `service_durations_minutes_range` | 1..1440, `NOT NULL`; geen default |
| `postcode_zone_rules_range_priority_unique` | één regel per bereik en prioriteit (natuurlijke sleutel voor de seed) |
| `booking_requests_total_matches_kind` | `on_request` ⇔ `total_cents IS NULL` |
| `booking_requests_on_site_address` | op locatie: postcode, zone, zonenaam en minimum-snapshot verplicht |
| `booking_requests_detailcenter_no_travel` | in het Detailcenter is de verplaatsing altijd 0 |
| `booking_requests_schedule_pair`, `…_schedule_only_when_planned` | start en einde samen; einde na start; een tijdvak alleen bij `confirmed`, `completed` of `cancelled` |
| `booking_requests_confirmed_complete` | `confirmed`/`completed` vereist tijdvak, totale duur, `final_price_cents` **en** `customer_agreed_at` |
| `booking_requests_no_overlap` | `EXCLUDE USING gist (tstzrange(start, einde, '[)') WITH &&) WHERE status IN ('confirmed','completed')` |
| `booking_status_events_staff_actor`, `…_customer_actor` | een staff- of klantevent noemt altijd wie het was |
| triggers `*_append_only` | `booking_status_events` (geen UPDATE) en `audit_log` (geen UPDATE/DELETE) |
| triggers `*_set_updated_at` | `updated_at` wordt door de databank gezet, op alle 17 tabellen met die kolom |

### 11.2 Afwijkingen van het ontwerp (§1–§10)

| Ontwerp | Geïmplementeerd | Reden |
|---|---|---|
| Geen tabel voor detailingwerkuren (B6 open) | **`detailing_work_hours`**, zelfde vorm als `opening_hours`, leeg geseed | goedgekeurde beslissing: werkuren apart configureerbaar. Een weekdag zonder rij wordt niet gevalideerd; een rij met `closed = true` weigert voorkeursdata en inplannen op die dag. Volledige-dagblokkades sluiten een datum ook |
| `final_price_cents` alleen verplicht bij `from`/`on_request` (B16) | **altijd verplicht** voor `confirmed`, samen met de nieuwe kolom **`customer_agreed_at`** (CHECK) | goedgekeurde beslissing: definitief alleen met concrete eindprijs én akkoord van de klant |
| Klant annuleert `confirmed` volgens B7 | klant annuleert alleen `requested`/`under_review`/`accepted` | goedgekeurde beslissing; staff annuleert bevestigde afspraken |
| `booking_request_items` zonder slug | extra kolom **`service_slug`** (snapshot) | duurresolutie bij bevestigen werkt op slugs, ook als een dienst later hernoemd wordt |
| `postcode_zone_rules` zonder `active` | extra **`active`**, `version`, `updated_at` en UNIQUE (`postcode_from`, `postcode_to`, `priority`) | regels uitschakelen in plaats van verwijderen; natuurlijke sleutel voor een idempotente seed |
| `extension btree_gist` (en eventueel `citext`) | **geen extensies** | de exclusie gebruikt alleen een range (`tstzrange`), die GiST zelf ondersteunt; e-mail wordt genormaliseerd opgeslagen (CHECK `email = lower(btrim(email))`) |
| `booking_status_events` alleen via transacties | ook **append-only trigger** en geen UPDATE/DELETE-recht voor de app-rol | historiek is bewijs |
| `blocked_periods.created_by` FK zonder actie | `ON DELETE SET NULL` | personeel kan later uit dienst gaan |
| `enquiries.reference` uit sequence | `enquiry_reference_seq` aangemaakt, nog niet gebruikt | endpoints volgen later |
| `gallery_items.category`/`kind` | tekst met CHECK in plaats van enum | de admin kan later categorieën toevoegen zonder enummigratie |
| `idempotency_keys` opruimjob | nog niet | geen endpoints in F2.2 |

### 11.3 Migraties

| Bestand | Inhoud |
|---|---|
| `backend/drizzle/0000_initial_schema.sql` | door `drizzle-kit generate` gemaakt: schema `app`, 9 enums, 2 sequences, 23 tabellen, FK's, UNIQUE, CHECK, indexen |
| `backend/drizzle/0001_integrity.sql` | handgeschreven (`--custom`): `set_updated_at()`-trigger op 17 tabellen, exclusieconstraint tegen overlap, append-only-triggers |

```bash
cd backend
npm run db:generate      # na een wijziging in src/db/schema: nieuwe migratie, daarna review
npm run db:check         # consistentie van de migratiegeschiedenis
npm run db:migrate       # past openstaande migraties toe met DATABASE_MIGRATOR_URL; daarna grants voor DB_APP_ROLE
```

- De API migreert nooit bij het opstarten. Twee keer migreren is onschadelijk (getest).
- **Terugdraaien:** er zijn geen automatische down-migraties. Code terugzetten kan altijd,
  omdat migraties additief zijn. Een schema terugdraaien gebeurt met een restore van de
  back-up van vlak vóór de migratie (§10 en hieronder). Voor een lege ontwikkeldatabank kan
  het ook handmatig: `DROP SCHEMA app CASCADE; DROP SCHEMA drizzle CASCADE;` als
  `aw_new_migrator`, en daarna opnieuw migreren. **Nooit** op een databank met echte data.

### 11.4 Seed

`npm run db:seed` voert `seedCatalog()` uit in één transactie:

1. Eerst `catalogProblems()`: dubbele sleutels, verwijzingen naar onbekende diensten,
   voertuigen of zones, bedragen die geen hele cent zijn, of een prijssoort die het bedrag
   tegenspreekt. Bij één probleem wordt niets geschreven.
2. Daarna alleen `INSERT … ON CONFLICT DO NOTHING` op de natuurlijke sleutels. Er is geen
   UPDATE, dus een tweede run overschrijft geen prijs, zone, regel, instelling of
   openingsuur die een admin later wijzigde.

| Tabel | Rijen | Bron |
|---|---|---|
| `vehicle_categories` | 4 | `initial-catalog.ts` (`vehicleHints` van de site) |
| `service_categories` | 5 | de vijf groepen van het prijsbord |
| `services` | 14 | huidige diensten |
| `service_offers` | **112** = 14 × 4 × 2: 30 `exact`, 48 `from`, 34 `on_request` (residue ×6 en alle 28 caravan/mobilhome-rijen) | prijsbord van de site, in cent incl. btw |
| `travel_zones` | 5 | 0, 1500, 3000, 4500, 6000 cent |
| `postcode_zone_rules` | 18 | 9 vaste gemeenten (prio 10), 9100 (prio 20), 9100–9190 (prio 30), 7 bereiken (prio 40) |
| `business_settings` | 1 | minimum 15000 cent, 366 dagen, contactgegevens uit `src/lib/site.ts` |
| `opening_hours` | 7 | `site.ts`: ma–za 09:00–19:00, zo 09:00–18:00 |
| `service_durations`, `detailing_work_hours` | **0** | nooit geseed: niet ingesteld = NULL / niet gevalideerd |

- **Scheiding:** de initiële catalogus staat in code (`packages/domain/src/initial-catalog.ts`).
  De databank is de live catalogus. Adminwijzigingen verhogen `version` en worden gelogd in
  `audit_log`.
- **Verwijderen:** seeded rijen worden uitgeschakeld (`active`, `available`, `bookable`), niet
  verwijderd. Een verwijderde rij maakt de seed bij een volgende run opnieuw aan.
- **Geen oude data:** geen prijzen uit de oude repository, geen bedragen exclusief btw, geen
  verouderde voertuigcategorieën en geen verzonnen duren.

### 11.5 Databankconfiguratie en rechten

| Rol | Aangemaakt door | Rechten |
|---|---|---|
| `aw_new_owner` | image (`POSTGRES_USER`) | superuser; alleen voor initialisatie, onderhoud, back-up en herstel |
| `aw_new_migrator` | `deploy/postgres/init/01-roles.sh` | `CONNECT`, `TEMPORARY`, `CREATE` op de databank; eigenaar van schema's `app` en `drizzle` |
| `aw_new_app` | idem | na elke migratie (`DB_APP_ROLE`): `USAGE` op `app`, `SELECT/INSERT/UPDATE/DELETE` op de tabellen, `USAGE/SELECT` op de sequences. Geen DDL, geen `TRUNCATE`, geen UPDATE/DELETE op `booking_status_events` en `audit_log`, sinds F2.4 ook geen DELETE op `booking_requests` en `booking_request_items`, geen toegang tot `drizzle` |

- `REVOKE ALL ON DATABASE … FROM PUBLIC` en `REVOKE ALL ON SCHEMA public FROM PUBLIC`.
- Authenticatie `scram-sha-256`, ook lokaal in de container.
- **Geen publieke poort:** `deploy/compose.yaml` heeft geen `ports`. Alleen
  `deploy/compose.local.yaml` bindt `127.0.0.1:55432` op de ontwikkel-pc.
- Wachtwoorden staan alleen in `deploy/.env` en `backend/.env` (beide in `.gitignore`). In
  Git staan alleen de voorbeelden met `change-me-*`.
- De container draait als gebruiker `postgres`, met een read-only rootfilesystem,
  `cap_drop: ALL` en `no-new-privileges`. Data staat in volume
  `autowascenter-new_postgres_data`.

### 11.6 Lokale ontwikkeling

```bash
cp deploy/.env.example deploy/.env             # lange willekeurige wachtwoorden invullen
docker compose -f deploy/compose.yaml -f deploy/compose.local.yaml up -d postgres
cd backend && cp .env.example .env              # dezelfde wachtwoorden
npm ci && npm run db:migrate && npm run db:seed
npm test                                        # tijdelijke databank aw_test_<random> per testbestand
docker compose -f deploy/compose.yaml -f deploy/compose.local.yaml stop   # data blijft in het volume
```

Het init-script draait alleen bij een leeg volume. Wie de wachtwoorden in `deploy/.env`
wijzigt, moet de rollen met `ALTER ROLE … PASSWORD` aanpassen. Een lokaal volume wissen
(`down -v`) mag alleen voor de ontwikkeldatabank en nooit op de server.

### 11.7 Back-up en herstel (procedure, lokaal getest)

```bash
C="docker compose -f deploy/compose.yaml -f deploy/compose.local.yaml exec -T postgres"
# Back-up (custom format)
$C sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" pg_dump -h 127.0.0.1 -U aw_new_owner -d autowascenter_new -Fc' > autowascenter_new.dump
$C pg_restore --list < autowascenter_new.dump      # controle: inhoudsopgave leesbaar
# Hersteltest in een aparte databank
$C sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" createdb -h 127.0.0.1 -U aw_new_owner autowascenter_new_restoretest'
$C sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" pg_restore -h 127.0.0.1 -U aw_new_owner -d autowascenter_new_restoretest --exit-on-error' < autowascenter_new.dump
$C sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" dropdb -h 127.0.0.1 -U aw_new_owner autowascenter_new_restoretest'
```

In F2.2 zo getest: de dump bevatte 23 tabellen, en de hersteltest gaf 112 offers, 18
postcoderegels en 2 migraties terug. Een echte herstelling (`pg_restore --clean --if-exists -d
autowascenter_new`) gebeurt met de API gestopt. De `backup`-service, de offsite bestemming
(B11) en de bewaartermijnen (B12) zijn **open beslissingen**. Klantgegevens worden nooit
automatisch verwijderd.

## 12. Implementatie F2.4

### 12.1 Migraties

| Bestand | Soort | Inhoud |
|---|---|---|
| `0002_f24_lifecycle.sql` | gegenereerd (`drizzle-kit generate --name f24_lifecycle`), met een handmatige backfill | kolommen `final_price_set_at`, `final_price_basis`, `customer_agreed_price_cents` op `booking_requests`; tabel `request_quotas`; twee CHECKs |
| `0003_f24_integrity.sql` | handgeschreven (`--custom`) | append-only historiek ook tegen DELETE via cascade, onveranderlijke snapshots, `updated_at`-trigger op `request_quotas` |

Beide zijn additief: geen kolom of rij wordt verwijderd. De backfill vult de nieuwe kolommen
voor bestaande rijen in (`final_price_set_at = updated_at` waar een eindprijs bestaat,
`customer_agreed_price_cents = final_price_cents` waar een akkoord bestaat), zodat de CHECKs
op bestaande data slagen. `drizzle-kit check` is groen; `npm run db:migrate` is idempotent
(twee keer gedraaid op de lokale databank).

### 12.2 Nieuwe kolommen en constraints

| Tabel.kolom | Type | Betekenis |
|---|---|---|
| `booking_requests.final_price_set_at` | timestamptz | moment waarop staff de eindprijs vastlegde |
| `booking_requests.final_price_basis` | jsonb | de catalogusprijs (soort, totaal, subtotaal, verplaatsing, zone, lijnen) op dat moment; bevestigen vergelijkt ze met de actuele berekening |
| `booking_requests.customer_agreed_price_cents` | integer | het bedrag waarmee de klant akkoord ging |

| CHECK | Regel |
|---|---|
| `booking_requests_final_price_set_at` | eindprijs en `final_price_set_at` zijn samen ingevuld of samen leeg |
| `booking_requests_agreement_matches_final_price` | `customer_agreed_at` en `customer_agreed_price_cents` samen ingevuld of samen leeg, en een akkoord is altijd voor de huidige eindprijs |

Bestaande regels uit F2.2 blijven: `confirmed`/`completed` vereisen start, einde, eindprijs en
akkoord; de exclusieconstraint `booking_requests_no_overlap` (`tstzrange`, alleen
`confirmed`/`completed`) blijft de laatste verdediging tegen dubbele planning.

### 12.3 `request_quotas`

| Kolom | Type |
|---|---|
| `scope` | text (`booking_request`) |
| `subject` | text: HMAC-SHA256 van het IP (IPv6 per /64), nooit het adres zelf |
| `day` | date (Europe/Brussels) |
| `count` | integer, CHECK `> 0` |
| `updated_at` | timestamptz (trigger) |

Primaire sleutel `(scope, subject, day)`. De teller gaat omhoog met `INSERT … ON CONFLICT DO
UPDATE … RETURNING count` in de transactie van de aanvraag; de rijvergrendeling maakt dat
gelijktijdig. Oude rijen worden niet automatisch gewist (geen automatische verwijdering, §8 van
de opdracht); opruimen is een bewuste onderhoudsstap
(`DELETE FROM app.request_quotas WHERE day < current_date - 30` als eigenaar).

### 12.4 Triggers

| Trigger | Tabel | Werking |
|---|---|---|
| `booking_status_events_append_only` | `booking_status_events` | nu `BEFORE UPDATE OR DELETE` (was alleen UPDATE en DELETE via de app-rol); geldt voor alle rollen. Een aanvraag met historiek kan dus niet verwijderd worden, ook niet via `ON DELETE CASCADE` |
| `booking_requests_snapshot_immutable` | `booking_requests` | `app.protect_columns()`: referentie, aanmaakmoment, locatie, postcode, zone, voertuig, voorkeuren, alle snapshotbedragen, `price_kind`, idempotency-key en fingerprint kunnen niet meer wijzigen (`23001 restrict_violation`) |
| `booking_request_items_snapshot_immutable` | `booking_request_items` | idem voor dienst, naam, rol, prijssoort, bedrag en volgorde; `duration_minutes` mag wel (wordt bij bevestigen ingevuld) |
| `booking_request_items_no_delete` | `booking_request_items` | geen DELETE |
| `request_quotas_set_updated_at` | `request_quotas` | `updated_at` |

`audit_log` behoudt zijn `action`-CHECK (`create`, `update`, `delete`, `transition`); de
levenscyclus schrijft `transition` of `update` met de soort wijziging in `after.change` en de
actor in `after.actor`.

### 12.5 Terugdraaien

Er is geen automatische down-migratie. Handmatig, als eigenaar en met de API gestopt:
`0003` terugdraaien = de vier nieuwe triggers en `app.protect_columns()` droppen en de
oorspronkelijke append-only-trigger herstellen; `0002` terugdraaien = de twee CHECKs, de drie
kolommen en `request_quotas` droppen en de twee rijen uit `drizzle.__drizzle_migrations`
verwijderen. Dat laatste verliest de eindprijsbasis en de akkoordbedragen; maak eerst een
back-up (§11.7).

### 12.6 Privacy

Omdat historiek niet te verwijderen is, kan een aanvraag niet zomaar gewist worden. Een
wisverzoek (GDPR) wordt een bewuste onderhoudsprocedure die persoonsgegevens anonimiseert in
plaats van rijen te verwijderen; die procedure moet nog beslist worden (open beslissing B12).

## 13. Implementatie F3.1

Migratie `0004_f31_identity.sql` (gegenereerd met `drizzle-kit generate --name f31_identity`):
`customers.first_name`, `last_name` en `phone` worden optioneel (`DROP NOT NULL`).

- Een Clerk-account hoeft geen naam of telefoon te hebben, en de API verzint niets.
- De bestaande CHECKs (lengte) blijven en gelden alleen voor ingevulde waarden.
- Additief: geen data gewijzigd of verwijderd.
- Terugdraaien kan alleen als er geen `NULL`-waarden zijn (`SET NOT NULL`).

Gedrag zonder schemawijziging:

| Onderwerp | Hoe |
|---|---|
| Koppeling | `customers.clerk_user_id` (uniek) wordt gezet bij de eerste `GET /me` (`AUTHENTICATION_AND_SECURITY.md` §11) |
| Gastaanvragen | krijgen `booking_requests.customer_id` en `version + 1`; `customer_id` valt niet onder de snapshottrigger |
| Staff | `staff_members`: rol en `active` met `version` en een auditregel per wijziging |
| Advisory locks | `app.customer_clerk_user`, `app.customer_email` (tweeledige sleutel) en `app.staff_roles` |
| Audit | entiteiten `customer` (`account_link`, `profile`: alleen veldnamen) en `staff_member` (`staff_add`, `staff_access`, `owner_bootstrap`) |

Staffrijen met auditregels kunnen niet verwijderd worden (FK en append-only auditlog): een
medewerker wordt gedeactiveerd.

## 14. Implementatie F3.2

Migratie `0005_f32_admin.sql`: gegenereerd met `drizzle-kit generate --name f32_admin`, met één
handmatig toegevoegde trigger.

| Wijziging | Waarom |
|---|---|
| `blocked_periods.version` (integer, standaard 1) en `updated_at` + trigger `blocked_periods_set_updated_at` | optimistische vergrendeling bij wijzigen en verwijderen via de admin-API |
| `gallery_items.version` | idem voor galerijmetadata |

- Additief: bestaande rijen krijgen versie 1, er wordt geen data gewijzigd.
- Terugdraaien: de trigger en de drie kolommen verwijderen; niets anders hangt ervan af.

Gedrag zonder schemawijziging:

| Onderwerp | Hoe |
|---|---|
| Versies | elke beheerde rij met `version` wordt `FOR UPDATE` gelezen en vergeleken met `expectedVersion`. Een update zet `version + 1` in dezelfde transactie. Openingsuren en werkuren hebben geen versiekolom: de API vergelijkt een `revision` (hash van de week) onder de agenda-lock |
| Advisory locks | `app.booking_schedule` nu ook voor blokkades en werkuren (naast inplannen); `app.catalog_prices` voor prijsbatches; `app.staff_roles` (F3.1) voor staffbeheer |
| Statushistoriek | `booking_status_events.created_at` krijgt `clock_timestamp()` in plaats van de transactiestart, zodat twee overgangen in één transactie (herplannen) geordend blijven |
| Verwijderen | alleen configuratie die nergens naar verwezen wordt: lege dienstcategorieën, diensten en voertuigcategorieën zonder boekingshistoriek (prijzen en duur verdwijnen dan via `ON DELETE CASCADE`, met de aantallen in de audit), postcoderegels, promoties, galerijmetadata, toekomstige blokkades. Aanvragen, items, statushistoriek en audit blijven onverwijderbaar (rechten en triggers uit F2.4) |
| Audit | nieuwe entiteiten: `service_category`, `service`, `vehicle_category`, `service_offer`, `service_duration`, `opening_hours`, `detailing_work_hours`, `blocked_period`, `travel_zone`, `postcode_zone_rule`, `business_settings`, `enquiry`, `promotion`, `gallery_item`. `booking_request` krijgt `admin_notes` (lengte, geen tekst). `after.change` noemt de soort wijziging, `after.actor = "staff"` |

## 15. Implementatie F4.10: klanten- en bedrijfsprofiel

Twee migraties, beide gegenereerd met `drizzle-kit generate` en aangevuld met handgeschreven
triggers; `0007` en `0008` volgen direct op `0006_f45_email_outbox` (geen dubbele nummers,
`drizzle-kit check` zonder opmerkingen).

### 15.1 `0007_f410_customer_profile.sql`

| Wijziging | Inhoud |
|---|---|
| enum `account_type` | `individual`, `business` |
| enum `address_kind` | `billing`, `service` |
| `customers.account_type` | nullable: leeg tot de onboarding voltooid is |
| `customers.onboarding_completed_at` | tijdstip van `POST /me/onboarding`; check `customers_onboarding_complete`: gezet ⇒ voornaam, familienaam, gsm en accounttype gezet |
| tabel `customer_companies` | één rij per klant (`customer_id` = PK én FK, `ON DELETE CASCADE`): `company_name` (verplicht, ≤ 120), `vat_number`, `enterprise_number`, `billing_email`, `created_at`/`updated_at` |
| tabel `customer_addresses` | meerdere adressen per klant: `kind`, `is_default`, `street`, `house_number`, `box`, `postcode`, `city`, `country` (char(2), standaard `BE`), tijdstempels |
| indexen | `customer_addresses_customer_idx (customer_id)`; uniek partieel `customer_addresses_one_default (customer_id, kind) WHERE is_default`: hoogstens één standaard facturatieadres en één standaard serviceadres |
| checks | `customer_companies_vat_format` (`BE` + 10 cijfers die met 0 of 1 beginnen, of ander EU-formaat), `customer_companies_enterprise_format` (10 cijfers), `customer_companies_billing_email_normalized` (kleine letters, getrimd), `customer_companies_name_length`; adressen: lengtes, `customer_addresses_country` (BE, NL, LU, FR, DE) en `customer_addresses_postcode_format` per land |
| triggers | `customer_companies_set_updated_at`, `customer_addresses_set_updated_at` (`app.set_updated_at()`) |

Er is geen generiek adresveld: elk onderdeel heeft een eigen kolom. Het e-mailadres blijft in
`customers.email` als gesynchroniseerde kopie van Clerk (§15.3).

### 15.2 `0008_f410_booking_snapshot.sql`

Nieuwe snapshotkolommen op `booking_requests`: `customer_account_type`, `company_name`,
`vat_number`, `enterprise_number`, `billing_email`, `billing_street`, `billing_house_number`,
`billing_box`, `billing_postcode`, `billing_city`, `billing_country`.

- `booking_requests_company_snapshot`: bedrijfsvelden alleen bij `customer_account_type =
  'business'`; btw, ondernemingsnummer en facturatie-e-mail alleen met een bedrijfsnaam.
- `booking_requests_billing_snapshot`: facturatieadres volledig of helemaal leeg; bus alleen met
  straat.
- `booking_requests_snapshot_immutable` (trigger uit 0003) wordt opnieuw aangemaakt met de
  oorspronkelijke lijst, de contact- en adresvelden van de aanvraag (`contact_*`, `street`,
  `city`, `covered_garage`, `vehicle_make_model`) en alle nieuwe kolommen. `customer_id` blijft
  schrijfbaar voor het koppelen van gastaanvragen.

De snapshot wordt in `createBookingRequest` binnen dezelfde transactie gevuld uit het profiel
(`bookingProfileSnapshot`): bedrijfsvelden alleen als het account `business` is en er een bedrijf
is, het facturatieadres uit het standaard facturatieadres. Het adres van een aanvraag op locatie
(`street`, `postcode`, `city`) is het effectieve serviceadres van die aanvraag en komt uit de
wizard. Gastaanvragen hebben geen profielsnapshot.

### 15.3 Opslagregels

| Onderwerp | Regel |
|---|---|
| E-mail | Clerk is de bron. `customers.email` wordt alleen door de server gewijzigd, na een tokencontrole en enkel naar het **geverifieerde** primaire adres uit Clerk (bij `GET /me` en `POST /me/onboarding`). Audit `email_sync` zonder adres. Geen versieverhoging, snapshots blijven onaangeroerd |
| Bedrijf → particulier | `customer_companies` blijft bestaan maar is inactief; nieuwe aanvragen krijgen geen bedrijfsvelden. Terug naar bedrijf maakt dezelfde rij weer actief |
| Adres verwijderen | `null` in `PATCH /me` verwijdert het standaardadres van die soort; aanvraagsnapshots blijven |
| Audit | `customer`-entiteit met `change` `onboarding`, `profile` of `email_sync`; alleen veldnamen en het accounttype van/naar, geen waarden |

### 15.4 Terugdraaien en privacy

- Terugdraaien: in omgekeerde volgorde. `0008`: de trigger herstellen naar de 0003-lijst, de
  twee checks en elf kolommen verwijderen. `0007`: twee tabellen, twee kolommen, de check en de
  twee enums verwijderen. Er wordt geen bestaande data gewijzigd; bestaande aanvragen krijgen
  `NULL` in de nieuwe kolommen.
- Privacy, **open beslissing**: hoe lang inactieve bedrijfsgegevens en snapshots met
  facturatiegegevens bewaard worden, en of ze bij een verwijderverzoek gewist of geanonimiseerd
  worden. Dat wissen is een bewuste onderhoudsstap (trigger tijdelijk uit, met audit) en
  gebeurt niet via de API.

## 16. Implementatie F4.11: media-assets en galerij

Migratie `0009_f411_media` (gegenereerd, plus één trigger met de hand). Bestanden staan op het
volume `autowascenter-new_media_data` en niet in de databank; zie `docs/MEDIA_STORAGE.md`.

### 16.1 Tabellen

| Tabel | Kolommen | Regels |
|---|---|---|
| `media_assets` | `id`, `storage_key` (uuid, uniek; mapnaam op het volume), `sha256` (van het origineel, uniek), `source_format` (jpeg/png/webp), `source_bytes`, `mime_type` (altijd `image/webp`), `width`, `height` (na oriëntatie), `status` (`media_asset_status`: active/archived), `archived_at`, `created_by` → `staff_members` (restrict), `created_at`, `updated_at` (trigger) | checks op hashformaat, formaat, MIME, grootte > 0, afmetingen > 0 en `(status = 'archived') = (archived_at IS NOT NULL)`; index `(status, archived_at)` voor de opruimtaak |
| `media_asset_variants` | `asset_id` → `media_assets` (cascade), `variant` (`media_variant`: thumb/standard/large), `width`, `height`, `bytes` | PK `(asset_id, variant)`; alle maten > 0 |
| `gallery_items` (gewijzigd) | nieuw: `image_asset_id` → `media_assets` (**restrict**), `description` (≤ 500 tekens); `image_path` is nu nullable | `gallery_items_one_image`: precies één van `image_path` en `image_asset_id`; indexen op `image_asset_id` en `(published, sort_order)` |

De databank bewaart geen publieke URL en geen bestandssysteempad: de API leidt
`/api/v1/media/<id>/<variant>` af uit de id, en het pad op het volume uit `storage_key`.
`title`, `alt`, `category`, `kind`, `sort_order` (positie), `published` en de
toestemmingsregel voor klantresultaten bestonden al (F2.2/F3.2).

### 16.2 Levenscyclus

- Upload: één transactie voegt het asset, drie varianten en één auditregel toe. Bij een fout
  worden de al geschreven bestanden verwijderd.
- Vervangen of verwijderen van een item zet een niet meer gebruikt asset op `archived` (in
  dezelfde transactie). `ON DELETE RESTRICT` verhindert dat een gebruikt asset verdwijnt.
- De opruimtaak (`media-cleanup --apply`) verwijdert gearchiveerde, ongebruikte assets na
  `MEDIA_ARCHIVE_RETENTION_DAYS` (30) met een auditregel en daarna hun bestanden.
- Audit: entiteit `media_asset` met `media_asset_upload`, `media_asset_restore` of
  `media_cleanup`; geen bestandsnamen.

### 16.3 Bestaande data en terugdraaien

- Bestaande galerij-items houden hun `image_path` en voldoen aan de nieuwe check; geen rij wordt
  gewijzigd.
- Terugdraaien: geen automatische down-migratie. Herstel de back-up van vóór de migratie, of
  (alleen zolang geen geüploade foto gebruikt wordt) verwijder de trigger, de twee checks, de
  foreign key, de twee indexen en de kolommen `image_asset_id` en `description` van
  `gallery_items`, beide mediatabellen en beide types, en zet `image_path` weer op
  `NOT NULL`. Migraties raken het media-volume nooit.
- **Back-up**: een databankback-up alleen is niet voldoende. `media_assets` verwijst naar bestanden
  op het volume; back-up beide samen (`MEDIA_STORAGE.md` §8).

## 17. F4.12: boekingen op het klantenprofiel (geen migratie)

F4.12 voegt geen tabel, kolom of trigger toe. Alles bestaat al sinds F4.10 (migratie `0008`).

| Onderwerp | Regel |
|---|---|
| Koppeling | `booking_requests.customer_id` wordt gezet voor elke aangemelde boeker (ook eigenaar en medewerkers) met een voltooide registratie (`customers.onboarding_completed_at`). Bepaald door de API uit de Clerk-sessie, nooit uit de body |
| Profielsnapshot | `customer_account_type`, `company_name`, `vat_number`, `enterprise_number`, `billing_email`, `billing_street` … `billing_country` worden in de insert-transactie uit het profiel gelezen (`bookingProfileSnapshot`) |
| Contact | `contact_email` = `customers.email` van de boeker; naam en telefoon zoals ingediend (mogen per aanvraag afwijken) |
| Serviceadres | `postcode`, `street`, `city`: het gekozen adres van deze aanvraag, alleen bij `on_site`. Het facturatieadres blijft in `billing_*` en wordt nooit als serviceadres gekopieerd |
| Historiek | De trigger `booking_requests_snapshot_immutable` (0008) verbiedt latere wijzigingen van contact, serviceadres en profielsnapshot. Een profielwijziging raakt bestaande aanvragen dus niet (getest) |
| Provisioning | Een nieuw klantrecord voor een aangemelde boeker ontstaat via `linkOrCreateCustomer` (advisory locks op Clerk-user-id en e-mailadres). Het blijft bestaan als de registratie nog ontbreekt (`409 PROFILE_INCOMPLETE`); `staff_members` wordt nooit geschreven |


## 18. Implementatie F4.16: beschikbaarheid en tijdslotreservatie (migratie `0010`)

`backend/drizzle/0010_f416_availability.sql` is additief en verandert geen bestaande rij. Het
gegenereerde deel komt van drizzle-kit; het deel over de exclusieconstraint is met de hand
toegevoegd en draagt rollbackcommentaar.

| Wijziging | Waarom |
|---|---|
| `business_settings.slot_interval_minutes integer NULL` met de check `business_settings_slot_interval` (NULL, of een veelvoud van 5 van 5 tot 240) | Het startinterval is expliciet ingesteld door de eigenaar. NULL = niet ingesteld = geen online uren. Er is geen standaardwaarde en geen seed |
| Check `booking_requests_schedule_only_when_planned` verwijderd | Een aanvraag in `requested`, `under_review` of `accepted` mag nu een gereserveerd tijdstip dragen. Bestaande kolommen worden hergebruikt: `scheduled_start_at` en `scheduled_end_at` (UTC). De check `booking_requests_schedule_pair` (begin en einde samen, einde na begin) blijft |
| Exclusieconstraint `booking_requests_no_overlap` opnieuw aangemaakt, nu `WHERE (status <> 'cancelled' AND scheduled_start_at IS NOT NULL)` (voorheen alleen `confirmed` en `completed`) | Eén team: elke actieve rij met een tijdstip, in het Detailcenter of op locatie, sluit overlap uit. PostgreSQL weigert de tweede van twee gelijktijdige transacties (23P01). Een geannuleerde rij geeft haar tijd vrij en houdt haar tijdstip als historiek |

Er is geen nieuwe tabel en geen nieuwe status. De snapshots (prijs, duur, profiel) en hun
triggers blijven ongewijzigd. `total_duration_minutes` krijgt bij een slotaanvraag meteen de
serverduur.

Blokkades staan niet in de exclusieconstraint, omdat ze in een andere tabel staan. Ze worden
geserialiseerd met de advisory lock `hashtext('app.booking_schedule')`, die reservatie,
bevestiging, blokkades en werkurenwijzigingen allemaal nemen.

**Rollback.** Annuleer de open aanvragen met een tijdstip of wis hun tijdstip. Maak dan de
constraint opnieuw aan met `WHERE (status IN ('confirmed', 'completed'))`, zet de check terug en
verwijder de kolom. Dit staat ook als commentaar in de migratie.

Tests:
- `backend/test/availability.test.ts` (echte PostgreSQL): parallelle POST's, de constraint alleen
  met twee rauwe transacties, vrijgave door annulering;
- `backend/test/database.test.ts`: 11 migraties (sinds F4.17: 12).

## 19. Implementatie F4.17: reistijdbuffer (migratie `0011`)

`backend/drizzle/0011_f417_travel_buffer.sql` is gegenereerd door drizzle-kit, met een
commentaarkop met de rollback. Migratie `0010` is niet aangepast.

| Wijziging | Waarom |
|---|---|
| `business_settings.travel_buffer_minutes integer NULL` met de check `business_settings_travel_buffer` (NULL, of een veelvoud van 5 van 0 tot 240) | De vaste reistijdbuffer tussen opeenvolgende afspraken op verschillende plaatsen. NULL = niet ingesteld; 0 = bewust geen buffer. Er is geen standaardwaarde en geen seed |

De migratie wijzigt geen rij, verplaatst geen reservatie en raakt geen snapshot. Het adres om
plaatsen te vergelijken is de bestaande snapshot `booking_requests.street`, `postcode` en `city`.
Er komt geen nieuwe kolom per boeking.

De buffer zit niet in een constraint, want hij hangt af van de plaats van de buren. Hij wordt
bewaakt onder de advisory lock `app.booking_schedule`, die elk pad neemt dat een tijdstip plaatst,
verplaatst of de buffer wijzigt. De exclusieconstraint tegen overlap blijft ongewijzigd.

**Rollback.** `ALTER TABLE app.business_settings DROP CONSTRAINT business_settings_travel_buffer;
ALTER TABLE app.business_settings DROP COLUMN travel_buffer_minutes;`

Tests: `backend/test/travel-buffer.test.ts` (echte PostgreSQL) en `backend/test/database.test.ts`
(12 migraties).
