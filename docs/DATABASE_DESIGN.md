# Databaseontwerp — Autowascenter (F2.1 ontwerp)

Status: **ontwerp**. Er is in F2.1 geen databank aangemaakt, geen container gestart en geen
migratie uitgevoerd.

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
2. Een init-script in `deploy/postgres/init/01-roles.sql` (read-only gemount) maakt:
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

- **Bron van de catalogusseed:** de huidige `src/lib/booking.ts` (via `src/domain/`), zodat
  de seed bewijsbaar gelijk is aan de site. Een test vergelijkt seed en code.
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
| Offsite | kopie naar externe opslag (beslissing B11: de bestemming kiest de eigenaar), versleuteld met `age` of `gpg` |
| Herstel | `pg_restore --clean --if-exists -d autowascenter_new` door de migrator-rol, met de API gestopt |
| Bewijs | maandelijkse en per-migratie hersteltest naar een tijdelijke databank `autowascenter_new_restoretest`, met een controle van de rijtellingen |
| Retentie persoonsgegevens | `enquiries` > 24 maanden en `booking_requests` met afgesloten status > 7 jaar worden geanonimiseerd (fiscale termijn; bevestigen met de boekhouder, B12) |

Een back-up geldt pas als bewezen wanneer een herstel getest is (zelfde principe als de oude
`docs/BACKUP-RESTORE.md`).
