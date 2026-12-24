# Backendarchitectuur — Autowascenter (F2.1 ontwerp; F2.2 databank en F2.3 publieke API geïmplementeerd)

Status:

- **F2.2 geïmplementeerd:** de gedeelde domeinlogica (`packages/domain`), PostgreSQL 18 in
  Compose, het Drizzle-schema, de migraties, de catalogusseed en transactionele
  repositoryfuncties voor boekingsaanvragen. Zie §11 voor wat er gebouwd is en waar het
  afwijkt van het F2.1-ontwerp.
- **Later gebouwd:** Fastify-API (F2.3, §12), levenscyclus (F2.4, §13), Clerk (F3.1, §14),
  admin-API (F3.2, §15), publieke formulieren via de API met e-mailoutbox en Hostinger SMTP
  (F4.5, §16).
- **Nog niet gebouwd:** betalingen, echte beschikbaarheid en productiedeployment.

Samenhangende documenten:

| Document | Inhoud |
|---|---|
| `docs/DATABASE_DESIGN.md` | Tabellen, relaties, ERD, migraties, seeds, back-ups |
| `docs/API_SPECIFICATION.md` | Endpoints, validatie, responses, JSON-voorbeelden |
| `docs/AUTHENTICATION_AND_SECURITY.md` | Clerk, autorisatie, rate limiting, CORS, logging |
| `docs/BOOKING_DOMAIN_RULES.md` | Bedrijfsregels uit de huidige code, statussen, duur, concurrency |
| `docs/ARCHITECTURE.md` | Bestaande F1-beslissingen (self-hosting, Clerk zonder globale middleware) |

## 1. Onderzochte bronnen

**Nieuwe repository (leidend):**

- `src/lib/booking.ts` — diensten, prijzen, voertuigcategorieën, zones, postcoderegels,
  minimum, `bookingQuote`, `selectionBlock`, `allowedSelection`, `serviceErrors`, duurtabel.
- `src/lib/booking-request.ts` — wizardconcept, validatie per stap, voorkeursperiodes,
  hand-offtekst, Clerk-prefill.
- `src/lib/demo-validation.ts` — Zod-schema's voor klant, profiel, afspraak, blokkade, dienst,
  zone, galerij, duur.
- `src/lib/regions.ts` — 22 stadspagina's met postcode en zone.
- `src/lib/portal.ts` — (verwijderd in F4.9) mockdata en helpers voor het demo-klantportaal.
- `src/lib/commercial.ts` — offerte-, contact- en cadeaubonschema's.
- `src/lib/autowas.ts`, `src/lib/service-content.ts`, `src/lib/site.ts` — carwashformules en
  -prijzen, dienstbeschrijvingen, beheerde catalogus, bedrijfsgegevens en openingsuren.
- `src/components/autowas/booking.tsx`, `admin.tsx`, `admin-management.tsx`, `account.tsx`,
  `portal-ui.tsx`, `detail-prices.tsx`, `commercial.tsx` en alle tests in `src/test/`.
- `deploy/*`, `docs/ARCHITECTURE.md`, `nitro.config.ts`.

**Oude repository (alleen technische referentie, niets gewijzigd):**
`C:\Users\ilkay\Documents\autowascenter` op `migration/self-hosted`, met `apps/api`: de
Fastify-app, Drizzle-schema's, de migraties `0000`/`0001`, auth (Auth0 + jose), de
plugins voor rate limiting en CORS, de foutafhandeling, het migratiescript, de seed en
`docs/BACKUP-RESTORE.md`.

**Wat we van de oude API overnemen (patronen):**

- foutformaat `{ error: { code, message } }`, met een vertaling van PostgreSQL-SQLSTATE naar 409/400;
- expliciet migratiescript in het runtime-image: nooit migreren bij het opstarten;
- een JWKS- of JWT-verifier met een strikte claimcontrole, en tests met een lokale sleutelset;
- rate limiting per route, CORS met een allowlist en `trustProxy` alleen voor Caddy;
- een GiST-exclusieconstraint tegen overlappende ingeplande afspraken;
- een idempotente seed op natuurlijke sleutels.

**Wat we bewust níet overnemen:**

| Oud | Nieuw | Reden |
|---|---|---|
| `numeric(10,2)` voor bedragen | `integer` in eurocent | Geen afronding of floats; de brief vraagt centbedragen |
| Prijzen **exclusief** btw | Prijzen **inclusief** btw | Het prijsbord en de nieuwe site zijn inclusief btw |
| `duration_minutes NOT NULL DEFAULT 30` | Duur is `NULL` tot de eigenaar ze instelt | Verzonnen standaardduur is verboden |
| Boeking legt altijd `start_at`/`end_at` vast | Aanvraag met voorkeur; tijdstip pas bij bevestiging | De wizard verzamelt geen tijdslot |
| Auth0 | Clerk | Beslissing in `docs/ARCHITECTURE.md` |
| Oude diensten en prijzen | Catalogus uit `src/lib/booking.ts` | De nieuwe prijzen zijn leidend |

## 2. Componenten

```mermaid
flowchart LR
  subgraph Browser
    UI["React + TanStack Start<br/>(publieke site, wizard,<br/>klantportaal, admin)"]
    CK["Clerk JS<br/>(login, sessietoken)"]
  end

  subgraph VPS["Contabo VPS"]
    CADDY["Bestaande Caddy<br/>(80/443, TLS)"]
    subgraph NEW["Compose-project autowascenter-new · netwerk internal"]
      WEB["web<br/>Nitro node-server<br/>SSR :3000"]
      API["api<br/>Fastify + Zod<br/>:3001"]
      PG[("postgres<br/>autowascenter_new<br/>volume postgres_data")]
      BK["backup<br/>pg_dump → backup_data"]
    end
  end

  CLERK["Clerk (SaaS)<br/>gebruikers, sessies"]

  UI -->|HTTPS /| CADDY
  UI -->|"HTTPS /api/v1/* + Bearer token"| CADDY
  CADDY -->|"/"| WEB
  CADDY -->|"/api/*"| API
  WEB -->|"SSR-fetch http://api:3001"| API
  API -->|Drizzle / pg| PG
  BK -->|pg_dump| PG
  CK <-->|login| CLERK
  API -.->|"tokenverificatie zonder netwerk<br/>(CLERK_JWT_KEY); Backend API alleen<br/>voor profielgegevens"| CLERK
```

Verantwoordelijkheden:

| Component | Doet | Doet niet |
|---|---|---|
| `web` | Rendering, formulieren, live prijsindicatie (zelfde engine), Clerk-login | Definitieve prijzen, autorisatie, opslag |
| `api` | Validatie (Zod), bedrijfsregels, prijsberekening, aanvragen, autorisatie, databewerkingen, audit | HTML, sessies of cookies (alleen Bearer-tokens) |
| `postgres` | Opslag, integriteit (FK, CHECK, UNIQUE, exclusie), transacties | Bedrijfslogica buiten integriteit |
| Clerk | Identiteit, login, MFA, e-mailverificatie | Rollen of rechten in onze app (die staan in PostgreSQL) |

## 3. Deployment (uitbreiding van F1)

Nieuwe services in `deploy/compose.yaml`, in een latere fase en pas na goedkeuring:

| Service | Image | Netwerk | Volume | Hostpoort |
|---|---|---|---|---|
| `api` | `autowascenter-new-api:local` (`deploy/api.Dockerfile`, Node 22, non-root, read-only) | `internal` (+ ingress-overlay) | `uploads_data` (galerij) | geen |
| `postgres` | `postgres:18.6-alpine` · **in F2.2 toegevoegd** (§11) | `internal` | `postgres_data` | **nooit** (lokaal alleen `127.0.0.1:55432` via `compose.local.yaml`) |
| `backup` | `postgres:18.6-alpine` + script | `internal` | `backup_data` | geen |

- **Namen:** databank `autowascenter_new`, rollen `aw_new_migrator` (DDL) en `aw_new_app`
  (alleen DML). Volumes worden door Compose voorafgegaan door de projectnaam, dus
  `autowascenter-new_postgres_data`. De databank, volumes of rollen van de bestaande
  productiestack `autowascenter` worden nooit hergebruikt.
- **Caddy:** de bestaande Caddy krijgt later één extra blok. `/api/*` gaat naar
  `autowascenter-new-api-1:3001`, de rest naar `web`. Dat gebeurt pas in een goedgekeurde
  ingress-fase. Omdat de API op hetzelfde origin staat, is in productie geen CORS nodig.
- **SSR:** `web` roept de API intern aan via `http://api:3001` (env `API_INTERNAL_URL`), de
  browser via het relatieve pad `/api/v1`.
- **Health:** `GET /api/health` (liveness, zonder DB) en `GET /api/ready` (doet `SELECT 1`).
- **Hardening:** dezelfde `x-hardening` als `web`. Het `api`-image draait als `node`, met
  `tmpfs:/tmp`. Alleen `uploads_data` is schrijfbaar.
- **Secrets:** `deploy/.env` op de server (`chmod 600`, nooit in Git). Variabelen:
  `DATABASE_URL`, `DATABASE_MIGRATOR_URL`, `CLERK_JWT_KEY`, `CLERK_SECRET_KEY`,
  `CLERK_AUTHORIZED_PARTIES`, `CORS_ORIGIN` (alleen dev), `TRUST_PROXY`.

## 4. Projectstructuur

Frontend en backend blijven in één repository, maar logisch gescheiden.

```
repo_autowascenter_nieuw/
├─ src/                         TanStack Start-frontend (Lovable beheert dit deel)
│  ├─ lib/api-client.ts         LATER · fetch-wrapper (zie §6)
│  ├─ lib/booking.ts            F2.2 · dunne adapter op packages/domain (euro's, Nederlandse labels)
│  └─ server.ts, start.ts       bestaande TanStack Start-entry's (niet aanraken)
├─ packages/domain/src/         F2.2 · pure TypeScript, geen React/DOM/Node-API's, geen dependencies
│  ├─ catalog.ts                types + catalogProblems() (integriteitscontrole van een catalogus)
│  ├─ initial-catalog.ts        de huidige prijslijst in cent incl. btw: 112 offers, zones, regels
│  ├─ pricing.ts                quote(): de ene prijsberekening
│  ├─ rules.ts                  selectionBlock / allowedSelection / toggleSelection / selectionViolations
│  ├─ zones.ts                  resolveZone(): postcoderegels, laagste prioriteit, smalste bereik
│  ├─ durations.ts              resolveDuration() (4 rangen), totalDuration()
│  ├─ booking-status.ts         statussen + toegestane overgangen per actor
│  └─ schedule.ts               werkuren/blokkades voor voorkeursdata, bevestigingsvoorwaarden
├─ backend/                     F2.2 · eigen package.json en package-lock.json (npm)
│  ├─ package.json              drizzle-orm, pg, zod (later: fastify, @clerk/backend, pino)
│  ├─ tsconfig.json             includes: src/**, test/**, ../packages/domain/src/**
│  ├─ drizzle.config.ts
│  ├─ drizzle/                  gegenereerde + handgeschreven SQL-migraties
│  ├─ src/
│  │  ├─ main.ts                start server (listen)
│  │  ├─ app.ts                 buildApp(deps): registreert plugins + routes (testbaar)
│  │  ├─ config/env.ts          Zod-gevalideerde env, faalt bij opstart
│  │  ├─ plugins/               db, auth, cors, rate-limit, security-headers, error-handler, request-id
│  │  ├─ auth/                  clerk-verifier.ts, principal.ts, guards.ts (requireCustomer, requireAdmin)
│  │  ├─ db/                    client.ts, schema/*.ts (Drizzle), tx.ts
│  │  ├─ schemas/               API-specifieke Zod (params, query, admin-bodies) + re-export van domain/schemas
│  │  ├─ services/              catalog, pricing, booking-requests, scheduling, customers, enquiries,
│  │  │                         zones, settings, promotions, gallery, audit
│  │  ├─ routes/
│  │  │  ├─ public/             catalog.ts, quotes.ts, booking-requests.ts, enquiries.ts, health.ts
│  │  │  ├─ me/                 profile.ts, vehicles.ts, booking-requests.ts
│  │  │  └─ admin/              booking-requests.ts, customers.ts, catalog.ts, prices.ts, durations.ts,
│  │  │                         zones.ts, settings.ts, schedule.ts, promotions.ts, gallery.ts, enquiries.ts, audit.ts
│  │  ├─ errors/                app-error.ts, error-handler.ts
│  │  └─ scripts/               migrate.ts, seed-catalog.ts, seed-dev.ts
│  └─ test/                     node --test; integratietests met echte PostgreSQL (tijdelijke databank)
└─ deploy/api.Dockerfile        NIEUW (latere fase)
```

**Waarom `backend/` en niet `src/server/`:**

1. `src/server.ts` is al het TanStack Start-serverentry. Een map `src/server/` ernaast maakt
   imports als `@/server` dubbelzinnig.
2. Nitro, de serverlaag van de web-build, kent mapconventies op projectniveau zoals
   `server/`, `api/`, `routes/` en `plugins/`. Een Fastify-app in zo'n map riskeert in de
   web-bundel terecht te komen. `backend/` heeft geen betekenis voor Nitro of Vite.
3. Lovable beheert `src/`. Een aparte `backend/` met eigen `package.json` laat het
   `package.json` en `bun.lock` van de webapp ongemoeid. Fastify en pg komen dan nooit in
   de frontendbundel.
4. Tailwind scant `@source "../src"`. Backendcode valt daar buiten.

**Gedeelde domeinlogica (`packages/domain/`, F2.2):** de regels uit `booking.ts` zijn
verhuisd naar pure functies. Die functies krijgen een **catalogussnapshot** als argument in
plaats van hardgecodeerde constanten. Ze staan in `packages/domain` en niet in `src/domain`
(afwijking, zie §11).

- **Backend:** bouwt de snapshot uit PostgreSQL en roept dezelfde `quote()` aan.
- **Frontend:** haalt dezelfde snapshot op via `GET /api/v1/catalog` en toont de indicatie.

Eén implementatie, twee aanroepers. Er is dus geen tweede, afwijkende zone- of
prijsberekening. De bestaande tests (`booking.test.ts`, `booking-request.test.ts`,
`public-site.test.ts`) worden contracttests op de seedcatalogus.

## 5. Verzoekverwerking in de API

```mermaid
sequenceDiagram
  participant C as Client
  participant F as Fastify
  participant A as auth-plugin
  participant Z as Zod
  participant S as Service
  participant D as PostgreSQL
  C->>F: HTTP request (+ Bearer, Idempotency-Key)
  F->>F: request-id, rate limit, body limit (32 kB)
  F->>A: verify token (indien aanwezig/vereist)
  A-->>F: principal {clerkUserId, customerId?, staffRole?}
  F->>Z: params/query/body parse (strict, onbekende velden = fout)
  Z-->>F: getypeerde input of 400 VALIDATION_ERROR
  F->>S: service(input, principal)
  S->>D: BEGIN … transactie … COMMIT
  D-->>S: rijen / constraintfout
  S-->>F: resultaat of AppError
  F-->>C: JSON { data } of { error: { code, message, fields? } }
```

Regels:

- Routes bevatten geen bedrijfslogica. Ze parsen, roepen een service aan en mappen het resultaat.
- Services krijgen `principal` als argument en lezen nooit een klant-ID of rol uit de body.
- Elke schrijfactie die meerdere rijen raakt, gebeurt in één transactie (`db.transaction`).
- Tijd komt uit een injecteerbare `clock` en de zone `Europe/Brussels`, zodat de tests
  deterministisch zijn (zoals de oude `plugins/clock.ts`).

## 6. Frontend ↔ API

`src/lib/api-client.ts` (nieuw in een latere fase):

```ts
type ApiOk<T> = { data: T };
type ApiErr = { error: { code: string; message: string; fields?: Record<string, string> } };

export async function api<T>(path: string, init: RequestInit & { token?: string | null } = {}) {
  const base = import.meta.env.SSR ? process.env.API_INTERNAL_URL : "/api/v1";
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
      ...init.headers,
    },
  });
  const body = (await res.json()) as ApiOk<T> | ApiErr;
  if (!res.ok || "error" in body) throw new ApiError(res.status, body as ApiErr);
  return body.data;
}
```

- Het token komt uit Clerk `getToken()`, alleen voor `/me/*` en `/admin/*`. Publieke calls
  sturen geen token mee.
- TanStack Query (al aanwezig: `@tanstack/react-query`) cachet de catalogus. De wizard
  gebruikt de catalogus voor live indicaties, maar het **definitieve** bedrag komt uit de
  response van `POST /booking-requests`.
- **Sinds F4.5** dienen alle publieke formulieren in via de API (`src/lib/public-api.ts`,
  `src/components/autowas/form-submit.tsx`); de mailto-/WhatsApp-hand-off is verwijderd.
  Contactlinks (`tel:`, WhatsApp) blijven bestaan. Er is geen feature-vlag.

## 7. Configuratie (`backend/src/config/env.ts`)

| Variabele | Verplicht | Opmerking |
|---|---|---|
| `NODE_ENV` | ja | `production` verbiedt `CORS_ORIGIN=*` en dev-seeds |
| `HOST` / `PORT` | ja | `0.0.0.0` / `3001` in de container |
| `DATABASE_URL` | ja | rol `aw_new_app` |
| `DATABASE_MIGRATOR_URL` | alleen migratie en seed | rol `aw_new_migrator` (F2.2) |
| `DB_APP_ROLE` | nee | F2.2 · na het migreren krijgt deze rol DML-rechten op schema `app` (`aw_new_app`) |
| `TEST_ADMIN_DATABASE_URL` | alleen tests | F2.2 · superuser op de lokale maintenance-databank; tests maken en verwijderen `aw_test_<random>` |
| `CLERK_JWT_KEY` | ja (zodra auth actief) | PEM-publieke sleutel voor verificatie zonder netwerk |
| `CLERK_ISSUER` | ja (zodra auth actief) | F3.1 · Frontend API URL, exacte `iss` |
| `CLERK_SECRET_KEY` | ja (zodra auth actief) | alleen om profielgegevens op te halen via de Backend API |
| `CLERK_AUTHORIZED_PARTIES` | ja | bv. `https://autowascenter.be`; controle van de `azp`-claim |
| `CLERK_AUDIENCE` | nee | F3.1 · alleen bij een JWT-template met `aud` |
| `TRUST_PROXY` | productie | IP of subnet van de Caddy-container, nooit `true` |
| `CORS_ORIGIN` | alleen dev | kommagescheiden allowlist |
| `UPLOAD_DIR` | ja | `/data/uploads` (volume) |
| `LOG_LEVEL` | nee | `info` |
| `REQUEST_SIGNING_SECRET` | productie (API) | F2.4 · ≥ 32 tekens; ondertekent formuliertokens en IP-subjects van de daglimiet |
| `BOOKING_REQUESTS_PER_IP_PER_DAY` | nee | F2.4 · `20` |
| `FORM_MIN_FILL_SECONDS` / `FORM_TIMING_ACTION` / `FORM_TOKEN_MAX_AGE_HOURS` | nee | F2.4 · `3` / `log` (of `reject`; Compose: `reject` sinds F4.5) / `24` |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE` / `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM_EMAIL` / `SMTP_FROM_NAME` / `SMTP_NOTIFICATION_TO` | alleen e-mailworker | F4.5 · `docs/EMAIL_CONFIGURATION.md`; de API leest ze niet |

De API faalt bij het opstarten als een verplichte variabele ontbreekt. Een geheime waarde
wordt nooit gelogd.

## 8. Observability en beheer

- **Logging:** pino als JSON naar stdout. Docker gebruikt de json-file-driver met rotatie,
  zoals bij `web`. Velden: `reqId`, `route`, `status`, `durationMs`, `principal.kind`.
- **Redactie:** `authorization`, `cookie`, `body.customer.*`, `body.email`, `body.phone`.
- **Audit:** elke adminwijziging aan prijzen, duren, zones, instellingen of
  boekingsstatussen komt in `audit_log` (zie de databank).
- **Metrics:** voorlopig geen aparte stack. Health- en readiness-endpoints volstaan voor
  Compose-healthchecks.

## 9. Faseplan (voorstel)

| Fase | Inhoud | Raakt productie? |
|---|---|---|
| F2.2 ✔ | `packages/domain` uit `booking.ts` (zonder gedragswijziging) + `backend/` met Drizzle-schema, migraties, catalogusseed, repository's en lokale compose-postgres | nee (lokaal) |
| F2.4 | Publieke read-endpoints + `POST /quotes` + `POST /booking-requests` + integratietests | nee |
| F2.5 | Clerk in frontend en backend, `/me/*` | nee |
| F2.6 | Admin-endpoints + adminpaneel op de API (prijzen, duren, zones, aanvragen) | nee |
| F2.7 | Deploy van `api`/`postgres`/`backup` naast de bestaande stack, ingress-overlay, back-uptest | **ja, met aparte goedkeuring** |

## 10. Beslissingen die goedkeuring vragen

Volledige lijst met advies: `docs/BOOKING_DOMAIN_RULES.md` §12. Kort:

1. Gastaanvragen toestaan (advies: ja, met optionele koppeling bij login).
2. `backend/` als aparte map en package (advies: ja).
3. Clerk-verificatie via `@clerk/backend` `verifyToken` met `jwtKey` (advies: ja).
4. Adminrechten uit een eigen tabel `staff_members` en niet uit Clerk-metadata (advies: ja).
5. Capaciteit: één team, dus geen overlap van bevestigde afspraken, ook niet op locatie
   (advies: ja, uitbreidbaar per resource).
6. Annuleringsregel voor bevestigde afspraken.
7. Eén `enquiries`-tabel voor contact, offerte en cadeaubon.
8. Postcodezones blijven postcodegebaseerd. De zone "Tot 10 km" draagt de naam van het
   prijsbord, maar wordt toegekend via een configureerbare postcoderegel (nu: 9100). Dat is
   geen bewering dat 9100 binnen een straal van 10 km ligt; er is geen afstandsberekening.

## 11. Implementatie F2.2

### 11.1 Wat er gebouwd is

| Onderdeel | Locatie |
|---|---|
| Gedeelde domeinlogica en initiële catalogus | `packages/domain/src/` |
| Frontendadapter (zelfde exports, zelfde gedrag) | `src/lib/booking.ts`; `src/lib/regions.ts` leidt de zone af uit de postcoderegels |
| Backendproject (npm, Node 22 type stripping, geen build) | `backend/` |
| Drizzle-schema (23 tabellen in schema `app`) | `backend/src/db/schema/` |
| Migraties | `backend/drizzle/0000_initial_schema.sql`, `0001_integrity.sql` |
| Migratie- en grantscript | `backend/src/db/migrate.ts`, `backend/src/scripts/migrate.ts` |
| Idempotente catalogusseed | `backend/src/db/seed-catalog.ts`, `backend/src/scripts/seed.ts` |
| Transactionele repository's | `backend/src/repositories/catalog.ts`, `booking-requests.ts` |
| Postgres-service, rollen-init, lokale poort | `deploy/compose.yaml`, `deploy/postgres/init/01-roles.sh`, `deploy/compose.local.yaml`, `deploy/.env.example` |

`booking-requests.ts` biedt `createBookingRequest`, `transitionBookingRequest`,
`recordFinalPrice`, `scheduleAndConfirm` en `getBookingRequest`. Elke functie draait in één
PostgreSQL-transactie met rijvergrendeling (`SELECT … FOR UPDATE`), een versiecontrole en een
statusevent. Sinds F2.3 roept de publieke API (§12) `createBookingRequest` aan.

### 11.2 Eén implementatie van de regels

| Regel | Enige implementatie | Gebruikt door |
|---|---|---|
| Prijsberekening (cent, incl. btw, exact/vanaf/op aanvraag) | `quote()` in `pricing.ts` | website (`bookingQuote`, `quoteFor`, `priceFor`), backend (`createBookingRequest`) |
| Toegestane combinaties | `rules.ts` | website (`selectionBlock`, `allowedSelection`, `toggleService`, `serviceErrors`), backend |
| Minimumbedrag op locatie | `Catalog.onSiteMinimumCents` + `quote()` | website, backend (uit `business_settings`) |
| Verplaatsingszones | `resolveZone()` in `zones.ts` | website (`suggestZone`, regiopagina's), backend (uit `postcode_zone_rules`) |
| Behandelingsduur | `resolveDuration()` / `totalDuration()` in `durations.ts` | website (`durationFor`), backend (snapshot en bevestiging) |
| Statusovergangen | `canTransition()` in `booking-status.ts` | backend |

De website rekent nog met de vaste `initialCatalog`; de backend leest dezelfde vorm uit
PostgreSQL. De frontend gebruikt de API pas in een latere fase. Een tijdelijke
vergelijkingstest bevestigde vóór de commit dat de adapter voor elke prijs, zone (0000–9999),
offerte, combinatieregel en duur hetzelfde resultaat geeft als de vorige `booking.ts`.

### 11.3 Afwijkingen van het F2.1-ontwerp

| Ontwerp | F2.2 | Reden |
|---|---|---|
| `src/domain/` | `packages/domain/src/` | `src/` is het door Lovable beheerde frontenddeel; een aparte map houdt de pure regels los van Vite-aliassen en laat Node de bestanden rechtstreeks laden met type stripping. Het web-image kopieert `packages/` mee |
| `schemas.ts` met Zod in het domein | geen Zod in `packages/domain` | het domein blijft zonder dependencies. De backend hergebruikt `bookingCustomerSchema` uit `src/lib/demo-validation.ts` (AGENTS.md) |
| Fastify-skelet in `backend/` | nog niet | de opdracht van F2.2 sluit endpoints uit |
| `deploy/postgres/init/01-roles.sql` | `01-roles.sh` | wachtwoorden komen uit omgevingsvariabelen; een `.sql`-bestand kan die niet lezen |
| Integratietests met Testcontainers of compose-testdb | lokale compose-postgres; per testbestand een tijdelijke databank | geen extra dependency; de echte databank wordt nooit door tests aangeraakt |
| `backend/drizzle/` | idem | let op: de Lovable-regel over `drizzle/` geldt voor de map in de root, niet voor `backend/drizzle/` |

De afwijkingen in het datamodel staan in `docs/DATABASE_DESIGN.md` §11.

## 12. Implementatie F2.3: Fastify en publieke REST API

### 12.1 Structuur

| Onderdeel | Locatie |
|---|---|
| App-factory (zonder `listen`, testbaar met `inject`) | `backend/src/app.ts` → `buildApp({config, databaseUrl \| database, rateLimits?, logger?})` |
| Serverentry, graceful shutdown (SIGTERM/SIGINT, `app.close()`, harde exit na 10 s) | `backend/src/server.ts` (`npm start`); migreert **nooit** bij het opstarten |
| Configuratie (Zod, alleen aanwezigheid gelogd) | `backend/src/config/env.ts`: `HOST`, `PORT`, `LOG_LEVEL`, `CORS_ORIGIN`, `TRUST_PROXY`, `DATABASE_URL` |
| Plugins | `backend/src/plugins/`: `database` (pool + Drizzle, sluit bij `onClose`), `request-context` (request-ID, principal = gast), `security` (helmet, CORS-allowlist), `rate-limit`, `error-handler` |
| Foutmodel en mapping domein → HTTP | `backend/src/http/errors.ts`, `validation.ts` |
| Request-schema's (strict) | `backend/src/schemas/public.ts` |
| Services | `backend/src/services/`: `catalog`, `quote`, `booking-requests`, `enquiries` |
| Routes | `backend/src/routes/health.ts` (`/health/live`, `/health/ready`), `public.ts` (onder `/api/v1`) |
| Tests | `backend/test/api.test.ts` (31 tests) naast `domain.test.ts` en `database.test.ts` |
| Container | `deploy/api.Dockerfile`; `api`- en `migrate`-service in `deploy/compose.yaml` |

Volgorde van registratie: foutafhandeling → request-context → security → rate limit →
databank → routes. Logs zijn JSON (pino) met `reqId`; e-mail, telefoon, namen, straat, notities,
`authorization`, cookies en wachtwoorden worden geredigeerd. Elke aanvraag logt
`booking.created` met referentie en status, nooit met persoonsgegevens.

### 12.2 Verzoekverwerking

1. Fastify parseert alleen JSON (32 kB); een ander content-type geeft `415`.
2. Zod valideert (strict); daarna valideren de schema's van de website de contactvelden.
3. De service laadt de catalogus uit PostgreSQL (`loadCatalog`) en rekent met
   `packages/domain`. De server vertrouwt nooit een totaal van de client: `expectedTotalCents`
   wordt alleen vergeleken (`409 PRICE_CHANGED` bij een verschil, niets opgeslagen).
4. Opslag in één transactie: advisory lock op de vingerafdruk, idempotency-replay
   (vingerafdruk **en** de overige snapshotvelden moeten gelijk zijn), duplicaatcheck van 10
   minuten, aanvraag + items + statusevent. Een fout rolt alles terug.
5. Ontbrekende duur blokkeert een aanvraag niet: `NULL`, geen standaardwaarde, geen tijdslot.

### 12.3 Auth-voorbereiding (F3)

Elke request krijgt `request.principal = {kind: "guest"}`. `submitBookingRequest` neemt een
`customerId` alleen uit een principal van het type `customer`; de body kan er geen bevatten
(strict schema). F3 vult de principal met een Clerk-verificatie in een `onRequest`-hook en
registreert `/api/v1/me/*` en `/api/v1/admin/*` elk achter een guard op het hele prefix. Tot dan
bestaan die paden niet (`404`).

### 12.4 Docker

`deploy/api.Dockerfile` (node 22.18 alpine) installeert alleen productie-dependencies met
`npm ci --omit=dev` en kopieert `backend/src`, `backend/drizzle`, `packages/domain/src` en de
drie gedeelde validatiebestanden uit `src/lib`. Geen build, geen `.env`, gebruiker `node`. In
Compose: `read_only`, `tmpfs /tmp`, `cap_drop: ALL`, `no-new-privileges`, healthcheck op
`/health/ready`, alleen op het netwerk `internal`, **geen** hostpoort in `compose.yaml`
(lokaal `127.0.0.1:3101` via `compose.local.yaml`). De wachtwoorden komen uit `deploy/.env`.
Migraties draaien apart: `docker compose -f deploy/compose.yaml run --rm migrate`.

### 12.5 Bewust niet gebouwd

Clerk en klantlogin, admin-API, koppeling van portaal en adminpaneel, e-mail, betalingen,
beschikbaarheidskalender, de route `/api/*` in de bestaande Caddy en elke productie-deploy.
De website gebruikt de API nog niet (de wizard blijft demo-state tot een volgende fase).
Rate limits zijn in-memory (één API-proces); de daglimiet uit het ontwerp ontbreekt nog (sinds F2.4 aanwezig, §13).

## 13. Implementatie F2.4: levenscyclus, planning en hardening

| Onderdeel | Locatie |
|---|---|
| Levenscyclusservice (principal → actor, geen HTTP) | `backend/src/services/booking-lifecycle.service.ts` |
| Transacties, locks, audit | `backend/src/repositories/booking-requests.ts` (`transitionBookingRequest`, `recordFinalPrice`, `recordCustomerAgreement`, `scheduleAndConfirm`, daglimiet in `createBookingRequest`) |
| Pure regels | `packages/domain/src/schedule.ts` (`scheduleWindowProblem`, `agreement_price_mismatch`), `price-basis.ts` |
| Misbruik (HMAC-tokens, IP-subject) | `backend/src/http/abuse.ts`; route `POST /api/v1/form-tokens` |
| Migraties | `backend/drizzle/0002_f24_lifecycle.sql`, `0003_f24_integrity.sql` |
| Tests | `backend/test/lifecycle.test.ts` (20, tijdelijke PostgreSQL-databank) en uitbreidingen in de drie bestaande testbestanden |

De regels staan in `BOOKING_DOMAIN_RULES.md` §13, de foutcodes in `API_SPECIFICATION.md` §8,
de databankwijzigingen in `DATABASE_DESIGN.md` §12 en de beveiliging in
`AUTHENTICATION_AND_SECURITY.md` §9. Nog steeds niet gebouwd: Clerk, login, admin-API,
koppeling van website en portaal, e-mail, betalingen en deployment.

## 14. Implementatie F3.1: Clerk-authenticatie en identiteit

| Onderdeel | Locatie |
|---|---|
| Tokenverificatie (`verifyToken`, netwerkloos, extra eisen) | `backend/src/auth/clerk-verifier.ts` |
| Clerk Backend API (alleen bij koppelen en bootstrap) | `backend/src/auth/identity.ts` |
| Permissiematrix en `authorize()` | `backend/src/auth/permissions.ts` |
| `onRequest`-hook: token → principal uit de databank | `backend/src/plugins/auth.ts` (na rate limit en databank) |
| `/api/v1/me` (guard + profiel + eigen aanvragen) | `backend/src/routes/me.ts`, `schemas/me.ts`, `services/customer-account.service.ts`, `repositories/customers.ts` |
| `/api/v1/admin` (guard + `/session`) | `backend/src/routes/admin.ts` |
| Staffbeheer en owner-bootstrap (service, CLI) | `backend/src/services/staff.service.ts`, `scripts/bootstrap-owner.ts` (`npm run admin:bootstrap-owner`) |
| Migratie | `backend/drizzle/0004_f31_identity.sql` (naam en telefoon van klanten optioneel) |
| Website | `src/lib/clerk-config.ts`, `src/components/autowas/auth.tsx`, `src/routes/sign-in.$.tsx`, `sign-up.$.tsx`, `__root.tsx`, header in `layout.tsx` |
| Tests | `backend/test/auth.test.ts` (40, echte RS256-tokens door `verifyToken`, tijdelijke PostgreSQL, minimale app-rol), `src/test/auth-config.test.ts` |

Volgorde van registratie: foutafhandeling → request-context (gast) → security → rate limit →
databank → **auth** → routes. Elke groep (`/me`, `/admin`) heeft één `onRequest`-guard op het
hele prefix, dus een route zonder guard is in die groep niet mogelijk.

Beslissingen:

- geen Clerk-middleware in de website (proef F0);
- de publishable key wordt tijdens runtime geladen, zodat één image voor elke omgeving werkt
  zonder build-argument;
- geen webhooks in F3.1 (`AUTHENTICATION_AND_SECURITY.md` §15);
- de Clerk-SDK wordt alleen in `backend/src/auth/` gebruikt.

Details: `AUTHENTICATION_AND_SECURITY.md` §10–§16, `API_SPECIFICATION.md` §9.

## 15. Implementatie F3.2: admin-API

| Onderdeel | Locatie |
|---|---|
| Guard, tabel endpoint → recht (`adminRoutePermissions`), not-found binnen de guard, `admin.rejected`-log | `backend/src/routes/admin.ts` |
| Routes | `backend/src/routes/admin/bookings.ts`, `schedule.ts`, `catalog.ts`, `business.ts` |
| Zod-schema's (strict) | `backend/src/schemas/admin.ts` |
| Gedeeld: actieve staff opnieuw controleren in de transactie, versievergrendeling, audit, generieke create/update/delete, paginering | `backend/src/services/admin-support.ts` |
| Services | `admin-bookings` (lijst, detail), `admin-schedule` (agenda, blokkades, uren), `admin-catalog` (catalogus, prijzen, duur), `admin-zones` (zones, regels, instellingen), `admin-people` (klanten, aanvragen, staff, audit), `admin-content` (promoties, galerij) |
| Levenscyclus (ongewijzigde regels, nieuw: `rescheduleAppointment`, `setAdminNotes`) | `backend/src/services/booking-lifecycle.service.ts`, `repositories/booking-requests.ts` |
| Domein: werkdaglimiet | `packages/domain/src/schedule.ts` (`exceeds_work_day`, `workDayMinutes`) |
| Migratie | `backend/drizzle/0005_f32_admin.sql` |
| Tests | `backend/test/admin.test.ts` (HTTP, echte tokens, tijdelijke PostgreSQL, minimale app-rol), fixtures in `test/clerk-fixtures.ts` |

Niet gebouwd in F3.2:

- koppeling van het adminpaneel en het klantenportaal aan de API (F4);
- de wizard op de API;
- e-mail, betalingen, deployment;
- uploads en object storage voor de galerij;
- notities bij contactaanvragen (het model heeft daar geen kolom voor).

## 16. Implementatie F4.5: formulieren, e-mailoutbox en Hostinger SMTP

| Onderdeel | Locatie |
|---|---|
| Tabel `app.email_outbox` (geen persoonsgegevens, unieke Message-ID, één rij per bron en sjabloon) | `backend/src/db/schema/email.ts`, migratie `backend/drizzle/0006_f45_email_outbox.sql` |
| Taken aanmaken in de transactie van de aanvraag | `services/enquiries.service.ts`, `services/booking-requests.service.ts` (`afterCreate` in `repositories/booking-requests.ts`), `email/outbox.ts` |
| Claimen (`FOR UPDATE SKIP LOCKED`), back-off, markeren | `backend/src/email/outbox.ts` |
| Sjablonen (8, HTML + tekst, escaping, headerbeveiliging) | `backend/src/email/templates.ts`, `email/render.ts` |
| SMTP-transport (Nodemailer, 465 TLS / 587 STARTTLS verplicht, certificaatcontrole) en foutclassificatie | `backend/src/email/mailer.ts` |
| Worker en controle | `backend/src/email/worker.ts`, `scripts/email-worker.ts`, `scripts/email-verify.ts` |
| Configuratie (`SMTP_*`, `EMAIL_*`), samenvatting zonder waarden | `backend/src/config/env.ts` |
| Website: API-client, token, idempotency, foutafhandeling, `PRICE_CHANGED` | `src/lib/public-api.ts`, `src/components/autowas/form-submit.tsx`, `commercial.tsx`, `booking.tsx` |
| Docker | service `email-worker` in `deploy/compose.yaml` |
| Tests | `backend/test/email.test.ts`; `src/test/public-forms.test.tsx`, `booking-submit.test.tsx`, `booking-wizard.test.tsx` |

Beslissingen:

- **De API kent het SMTP-wachtwoord niet;** alleen de worker. De API schrijft enkel de outbox.
- Levering is *at least once* met een vaste Message-ID per taak; een herhaling na een crash is
  voor de ontvanger dezelfde mail.
- `FORM_TIMING_ACTION` staat in Compose standaard op `reject`, nu de website het token meestuurt.
- De cadeaubon vraagt nu een e-mailadres (verplicht) en telefoon (optioneel), en ontvanger en
  afzender zijn verplicht: dat eiste het bestaande API-schema `giftSchema` al.
- Details: `docs/EMAIL_CONFIGURATION.md`.

## 17. Implementatie F4.7: publieke website leest de live catalogus

Sinds F4.7 komen alle prijzen, diensten, voertuigcategorieën, combinatieregels, zones,
postcoderegels, het minimum op locatie, de bedrijfsgegevens en de openingsuren van de website uit
PostgreSQL via de publieke REST API. Er is geen tweede API en geen statische prijskopie meer in
publieke code.

| Onderdeel | Locatie |
|---|---|
| Publieke endpoints: `GET /catalog` (+ `zoneRules`, `revision`), nieuw `GET /business` (allowlist), `GET /opening-hours` | `backend/src/routes/public.ts`, `services/catalog.service.ts` (`fullCatalog`, `listPublicZoneRules`, `publicBusiness`) |
| Getypeerde client: zod-schema's, time-out (3 s), foutredenen, korte cache per bron, één verzoek tegelijk per bron, fouten nooit gecachet | `src/lib/public-site.ts` (`fetchPublicResource`, `createPublicDataLoader`, `toDomainCatalog`) |
| Serverfunctie voor SSR en navigatie (`POST`, nooit door browser of proxy gecachet) | `src/lib/site-data.ts` (`getPublicSiteData`, `serverApiOrigin`) |
| Root-loader (`staleTime` 15 s) en context voor alle pagina's | `src/routes/__root.tsx`, `src/components/autowas/site-data.tsx` (`PublicSiteProvider`, `useBookingModel`, `useSiteInfo`, `CatalogUnavailable`) |
| Prijs-, zone- en regelmodel uit één API-antwoord (dezelfde domeinfuncties als de backend) | `src/lib/booking.ts` (`createBookingModel`) |
| Bedrijfsgegevens, openingsuren, links, JSON-LD | `src/lib/site-info.ts` |
| Regiopagina's: vaste SEO-teksten, zone en bedragen live | `src/lib/regions.ts` (`regionFor`, `regionsFor`), `routes/detailing.$stad.tsx` |
| Clerk-sessietoken bij formulieren | `components/autowas/auth.tsx` (`ClerkSiteAuth`), `form-submit.tsx`, `lib/public-api.ts` |
| Demo-model voor admin-/portaldemo's (gemarkeerd, nooit publiek) | `src/lib/demo-catalog.ts` |
| Tests | `backend/test/public-catalog.test.ts`; `src/test/live-catalog.test.tsx` |

### 17.1 Drie paden naar de API

- **Webserver (SSR en serverfunctie):** `API_INTERNAL_ORIGIN`, in Compose vast `http://api:3001`
  op het netwerk `internal`. Geen publiek adres, geen CORS, geen geheim.
- **Browser:** formulieren posten naar `PUBLIC_API_ORIGIN` (`""` = zelfde origin). Lokaal
  `http://127.0.0.1:3101` via `compose.local.yaml`.
- **Productie later:** Caddy routeert `/api/*` naar de API; de browser blijft dezelfde origin
  gebruiken, de webcontainer het interne adres. Er staan geen productie-IP's in de code.
- Zonder `API_INTERNAL_ORIGIN` valt de server terug op een absolute `PUBLIC_API_ORIGIN`
  (`vite dev`); zonder beide is de catalogus “niet geconfigureerd” en tonen pagina's geen prijzen.
- `web` heeft bewust **geen** `depends_on: api`: de website moet blijven werken als de API
  ontbreekt.

### 17.2 Cachebeleid

| Laag | Catalogus (prijzen) | Bedrijf, openingsuren |
|---|---|---|
| API `Cache-Control` + ETag/304 | 30 s | 120 s |
| Webserver (in-proces, per container) | 10 s | 60 s |
| Router (`staleTime` root-loader) | 15 s | 15 s |

Een adminwijziging is dus zonder redeploy binnen ongeveer een halve minuut zichtbaar. De
`revision` (inhoudshash) laat de website het prijsmodel alleen herbouwen als de inhoud echt
veranderde. Geen Redis, geen onbeperkte prijscache. Een mislukte call wordt nooit gecachet:
tijdens een storing wacht een pagina met verlopen cache hooguit de time-out (3 s) en probeert
het volgende verzoek opnieuw.

### 17.3 Geen oude prijzen

- Zonder catalogus is het model `null`: prijsbord, zonelijst, locatievergelijking, regioprijzen
  en de wizard tonen `CatalogUnavailable` (duidelijke melding + “Opnieuw proberen”, dat de
  router-loaders opnieuw uitvoert). Geen enkel bedrag, ook niet in meta-beschrijvingen.
- De wizard bewaart het concept in `sessionStorage`; na een geslaagde nieuwe poging gaat de
  klant verder waar hij was. Een voertuig of dienst die intussen verdween, wordt bij stap 2 en 3
  als fout gemeld; `PRICE_CHANGED` werkt ongewijzigd.
- Contactgegevens en openingsuren zijn geen prijzen: bij een storing gebruikt de website de
  gepubliceerde waarden uit `src/lib/site.ts` (vlag `live` in `SiteInfo`), zodat een bezoeker
  altijd kan bellen of de weg vindt.

### 17.4 Clerk bij boeken

Een aangemelde gebruiker stuurt zijn Clerk-sessietoken (`Authorization: Bearer`) mee met de
publieke formulieren; de API koppelt de aanvraag dan aan de klant (bestaand gedrag van de
auth-plugin). Bij `401` volgt één nieuwe poging met een vers token en dezelfde
Idempotency-Key; daarna meldt het formulier dat de sessie verlopen is. Gasten sturen geen token
en kunnen gewoon blijven aanvragen.

### 17.5 Bewust statisch gebleven

| Gegeven | Waarom | Later |
|---|---|---|
| Carwashformules en -prijzen (`src/lib/autowas.ts`) | Niet in de database (ontwerpbeslissing B10: carwash blijft walk-in, geen reservatie) | Eigen tabel + admin in een latere fase |
| Bedrijfsnaam, tagline, Instagram, navigatie | Niet in `business_settings` | F4.10 bedrijfsprofiel |
| SEO-teksten van de 22 regio's | Redactionele inhoud; bedragen erin zijn plaatshouders die live worden ingevuld | — |
| Afbeeldingen | `public/media/` | F4.11 media |
| Adres in e-mailsjablonen van de backend | Gebruikt nog de gepubliceerde waarden uit `src/lib/site.ts` | F4.10 |
| Klantportaaldemo | Ephemere demo-state op het seed-prijsbord (`demo-catalog.ts`), zichtbaar gemarkeerd (het adminpaneel is sinds F4.8 live, §18) | F4.9 |

## 18. Implementatie F4.8: adminpaneel op de admin-API

Sinds F4.8 werkt `/admin` uitsluitend met de bestaande admin-API (§11, `/api/v1/admin`). Er is
geen nieuwe backend en geen tweede API; de enige backendwijziging is dat `GET /admin/session` ook
`staffMemberId` en `displayName` teruggeeft. Autorisatie is ongewijzigd: de server beslist per
route (`adminRoutePermissions`), het paneel verbergt alleen wat de rol toch niet mag
(`adminTabPermissions`, spiegel van de routes).

| Onderdeel | Locatie |
|---|---|
| Eén API-client: vers Clerk-token als Bearer, één nieuwe poging bij `401`, daarna sessie wissen en opnieuw aanmelden; `403` = geen toestemming; `409` met details (`currentVersion`, `appointments`, `usage`); time-out 15 s; netwerkfout → “Opnieuw proberen”, invoer blijft staan | `src/lib/admin-api.ts` (`createAdminClient`, `AdminApiError`, `adminErrorMessage`) |
| Types, euro↔centen, minuten, Brusselse tijd met offset (`zonedIso`), statusacties, veilige auditsamenvatting | `src/lib/admin-api.ts` |
| Gedeelde bouwstenen: query per scherm (react-query, sleutel `admin-data`), actie met succesmelding pas na het API-antwoord en daarna opnieuw laden (ook bij `VERSION_CONFLICT`), laad-/leeg-/foutstatus, dialogen, paginering | `src/components/autowas/admin/ui.tsx` |
| Shell: zijbalk in groepen, mobiel menu, kruimelpad, naam + rolbadge, afmelden; secties en filters in `?tab=`, `q`, `status`, `page`, `id`, `view`, `date`, … | `src/components/autowas/admin.tsx`, `src/routes/admin.tsx` |
| Schermen | `src/components/autowas/admin/{dashboard,bookings,agenda,services,prices,durations,hours,zones,settings,customers,enquiries,staff,promotions,gallery,audit}.tsx` |

### 18.1 Regels die het paneel volgt

- **Eén bron van waarheid.** Niets wordt in React-state, `localStorage` of `sessionStorage`
  bewaard behalve wat er in een formulier getypt wordt; na elke bewaring wordt opnieuw geladen.
  `admin-management.tsx`, `service-content.ts` en de demo-gegevens van het oude paneel zijn weg.
- **Status.** “Ingepland (bevestigd)” verschijnt alleen als de API `confirmed` teruggeeft. De
  agenda toont bevestigde afspraken, open voorkeuren en blokkades, maar berekent of toont nooit
  vrije tijdsloten; inplannen stuurt een gekozen tijdstip met Brusselse offset en de server
  controleert werkuren, blokkades, overlap en duur.
- **Prijzen** worden in euro ingevoerd en als hele centen verstuurd (`PUT /prices`, alles of
  niets, met `expectedVersion` per rij). Na bewaren leest het paneel de publieke
  `GET /api/v1/catalog` (zonder browsercache) en meldt of de website de nieuwe prijzen toont.
- **Duur**: per scope (algemeen, voertuig, locatie, voertuig + locatie) in hele minuten; een leeg
  veld is “niet ingesteld” (`null` verwijdert de instelling), er worden nooit standaardwaarden
  ingevuld. Het aantal aangeboden combinaties zonder duur staat bovenaan.
- **Uren**: openingsuren (carwash, publiek) en detailing-werkuren apart; bij
  `409 WORK_HOURS_CONFLICT` toont het paneel de betrokken afspraken en verandert er niets.
- **Promoties** worden beheerd maar nooit op prijzen toegepast (`appliedToPrices: false`, zo ook
  getoond). **Galerij**: alleen metadata van bestaande `/media/`-paden, geen upload (F4.11).
- **Medewerkers** (alleen eigenaar): toevoegen via Clerk-user-ID, rol wijzigen, (de)activeren; de
  eigen rij heeft geen acties en de server bewaakt `LAST_OWNER` en eigen wijzigingen.
- **Bedrijfsgegevens**: alleen de velden van `PATCH /settings`; geen e-mailserverinstellingen.

### 18.2 Tests

- `src/test/admin-api.test.ts`: token, `401`-herpoging en sessie wissen, `403`, `409`-details,
  time-out, netwerkfout, euro- en minuteninvoer, tijdzone, statusacties, auditsamenvatting.
- `src/test/admin-panel.test.tsx`: de echte schermen tegen een nagebootste API (aanvaarden met
  versie, annuleren met verplichte reden, versieconflict, inplanconflict, invoer bewaard bij
  netwerkfout, prijs in centen + publieke controle, werkurenconflict, promoties, eigen
  medewerkersrij, `403`, “aan mij toewijzen” door staff).
- `src/test/admin-guard.test.tsx`: de F4.1-toegang met het volledige paneel (16 secties voor de
  eigenaar, 6 voor staff).
- `backend/test/admin-ui.test.ts`: op een tijdelijke PostgreSQL-databank elk scherm voor
  eigenaar, staff, klant en gast; prijs bewaren → opnieuw lezen → databank → publieke catalogus;
  versieconflict; nieuwe dienst inactief; duur zonder standaard; blokkade aanmaken/verwijderen;
  bericht toewijzen; geen eigen rolwijziging; promotie verandert geen prijs.

## 19. Implementatie F4.9: klantenportaal en eigen annulering

`/account` is een echte omgeving op Clerk, de Fastify-API en PostgreSQL. Er is geen tweede
klant- of aanmeldsysteem: dezelfde Clerk-sessie, dezelfde `/api/v1/me`-routes (F3.1) en dezelfde
`booking-lifecycle.service.ts` als het adminpaneel.

### 19.1 Toegang en identiteit

- `AccountGuard` (`components/autowas/account.tsx`) leest de bestaande `useAdminAccess()`-fase:
  zonder Clerk een neutrale melding; gast → één keer naar `/sign-in/$` met `redirect` via
  `safeReturnPath` (alleen `/account…`); een geweigerd token (`401`) → “Meld je opnieuw aan”.
  Klant, eigenaar en medewerker zien daarna alleen hun **eigen** klantgegevens; `/admin` blijft
  achter `AdminGuard` (een klant krijgt daar “geen toegang”).
- Elke API-aanvraag gebruikt de client van `src/lib/admin-api.ts` met prefix `/api/v1/me` (vers
  Clerk-token, één herpoging op `401`, getypeerde fouten). De server bepaalt het klantrecord bij
  elke aanvraag uit de Clerk-gebruiker; er staat nergens een klant-ID in een pad of body.
- `GET /me` gaat altijd eerst: het maakt of koppelt het klantrecord. Gastaanvragen worden alleen
  gekoppeld via het **geverifieerde** primaire e-mailadres uit Clerk (nooit op naam of telefoon);
  een niet-geverifieerd adres geeft `403 EMAIL_NOT_VERIFIED` en het portaal vraagt dat te bevestigen.
- Aanvragen die een aangemelde **klant** indient, krijgen meteen diens `customer_id` (F3.1,
  ongewijzigd). Een aanvraag die eigenaar of medewerker via het publieke formulier indient, blijft
  ongekoppeld (principal `staff`); dat is bestaand gedrag en niet gewijzigd.

### 19.2 Schermen

- **Overzicht**: welkom met voornaam, aantal aanvragen, open aanvragen (ontvangen, in behandeling,
  aanvaard), bevestigde toekomstige afspraken, eerstvolgende bevestigde afspraak, laatste aanvraag.
- **Mijn afspraken** (`?tab=afspraken&status=…`): filters Alle, Ontvangen, In behandeling,
  Aanvaard, Bevestigd, Afgewerkt, Geannuleerd; kaarten met referentie, datum van indienen,
  behandelingen en extra's, wagen, locatie, prijs. Een voorkeursdatum staat er als “Voorkeur”, een
  definitief tijdstip als “Afspraak” en alleen wanneer de API een ingeplande, bevestigde afspraak
  teruggeeft.
- **Detail** (`?ref=AW-…`): alle velden, voorkeur en definitieve afspraak gescheiden, prijs
  (overeengekomen eindprijs, voorgestelde eindprijs of indicatie), verloop. Andermans of een
  onbekende referentie → neutrale “niet gevonden” (de API antwoordt `404`).
- **Annuleren**: knop alleen bij ontvangen, in behandeling of aanvaard; bevestigingsvenster met
  optionele reden; succes pas na het API-antwoord, daarna opnieuw geladen. Bevestigd: de vaste
  tekst “Deze afspraak is definitief bevestigd. Neem contact met ons op om een annulering te
  bespreken.” en geen knop. De aanvraag wordt nooit verwijderd.
- **Profiel**: voornaam, achternaam, telefoon (`PATCH /me` met `expectedVersion`); het e-mailadres
  is alleen-lezen (bron: Clerk). Geen zakelijke velden (F4.10).
- Afmelden wist eerst alle portaal- en admingegevens uit het geheugen. Niets wordt in
  localStorage of sessionStorage bewaard.

### 19.3 Annuleren op de server

`POST /me/booking-requests/:reference/cancel` (`routes/me.ts`) → `cancelOwnBookingRequest`
(`services/customer-account.service.ts`): klantrecord uit de Clerk-gebruiker, eigendom via
`getCustomerBookingRequest` (anders `404`), dan `cancelBookingRequest` met een klant-principal —
ook voor eigenaar en medewerkers, zodat beheerrechten hier nooit gelden. De lifecycle vergrendelt
de rij, controleert versie en `canTransition` (`customerCancellableFrom` = requested,
under_review, accepted), zet `cancelled_at`, `cancelled_by_actor = customer` en de reden, schrijft
een statusgebeurtenis en een auditrij in dezelfde transactie. Een bevestigde afspraak geeft
`409 CONFIRMED_NOT_CANCELLABLE`, afgewerkt of al geannuleerd `409 INVALID_TRANSITION`. Capaciteit:
alleen bevestigde en afgewerkte afspraken bezetten de agenda (uitsluitingsconstraint), dus een
annuleerbare aanvraag houdt geen tijd vast; een eerder ingepland tijdstip komt na annulering vrij.
Geen databankwijziging of migratie nodig.

### 19.4 Tests

- `backend/test/customer-portal.test.ts` (tijdelijke PostgreSQL): gast en verlopen token `401`,
  eigen lijst/detail zonder interne velden, andermans detail en annulering `404` (onveranderd),
  `customerId` in de body `400`, annuleren vanuit ontvangen/in behandeling/aanvaard met
  historiek en audit, bevestigd/afgewerkt/al geannuleerd geweigerd (ook voor de eigenaar via
  `/me`), versieconflict, twee gelijktijdige annuleringen (één slaagt), vrijgegeven tijdstip
  herbruikbaar, mislukte transactie laat niets achter, profiel bewaren, koppelen alleen met
  geverifieerd e-mailadres.
- `src/test/account-portal.test.tsx`: gast → aanmelden met terugkeerpad, verlopen sessie zonder
  verzoeklus, tellers uit de API, lege toestand, netwerkfout met opnieuw proberen, filters,
  voorkeur vs. afspraak, detail, andermans referentie, annuleren met venster (alleen versie en
  reden verstuurd), sluiten annuleert niets, bevestigd zonder knop, serverweigering, profiel
  bewaren en veldfout, niet-geverifieerd e-mailadres, afmelden.
- Lokale browsercontrole met een Clerk-testklant: aanmelden, overzicht, aanvraag, detail,
  annuleren, andermans referentie, `/admin` geweigerd, profiel, mobiel, afmelden.

## 20. Klanten- en bedrijfsprofiel (F4.10)

| Laag | Bestand |
|---|---|
| Validatie (website en API) | `src/lib/demo-validation.ts`: `addressSchema`, `companySchema`, `onboardingSchema`, `profileUpdateSchema`, `normalizeVatNumber` |
| Repository | `backend/src/repositories/customer-profile.ts`: laden, onboarding, profielupdate, e-mailsync, `bookingProfileSnapshot` |
| Service | `backend/src/services/customer-account.service.ts`: `getOwnProfile`, `completeOwnOnboarding`, `updateOwnProfile`, `syncEmailWithClerk` |
| Routes | `backend/src/routes/me.ts`: `GET /me`, `POST /me/onboarding`, `PATCH /me` |
| Website | `src/components/autowas/account-profile.tsx` (onboarding, profieleditor, overzicht) en `account-data.ts` |

Schema en migraties: `DATABASE_DESIGN.md` §15. API: `API_SPECIFICATION.md` §11. Beveiliging:
`AUTHENTICATION_AND_SECURITY.md` §19.

## 21. Foto-upload en galerij (F4.11)

| Laag | Bestand |
|---|---|
| Beeldcontrole en WebP-varianten | `backend/src/media/images.ts` (`detectFormat`, `processImage`, `mediaLimits`, `variantSizes`) |
| Opslag op het volume | `backend/src/media/storage.ts` (`MediaStorage`, `LocalMediaStorage`) |
| Opruimen | `backend/src/media/cleanup.ts`, script `src/scripts/media-cleanup.ts` (droog; `--apply`) |
| Service | `backend/src/services/media.service.ts` (`storeUpload`, `publicGallery`, `publicMediaFile`, `adminGallery`); galerijbeheer in `admin-content.service.ts` (`reorderGallery`, archiveren bij vervangen/verwijderen) |
| Routes | `routes/admin/media.ts` (`POST /admin/media`, preview), `routes/admin/business.ts` (`PUT /admin/gallery/order`), `routes/public.ts` (`GET /gallery`, `GET /media/:assetId/:variant`), `routes/media-file.ts` (headers) |
| Admin-UI | `src/components/autowas/admin/gallery.tsx`, upload via `AdminApi.upload` (XHR met voortgang en annuleren) in `src/lib/admin-api.ts`, voorcontrole in `src/lib/gallery-upload.ts` |
| Publieke website | `/galerij` (`src/routes/galerij.tsx`, `components/autowas/gallery.tsx`), server-functie `src/lib/gallery-data.ts` (30 s cache), schema `src/lib/public-gallery.ts` |

- `createApp({ media })`: `server.ts` maakt `LocalMediaStorage(MEDIA_ROOT)`. Zonder `MEDIA_ROOT`
  starten de API en de galerij met vaste beelden; uploads geven `503 MEDIA_UNAVAILABLE`.
- Multipart wordt alleen in de scope van de mediaroute geregistreerd (één bestand, geen velden,
  15 MB) en gestreamd naar een tijdelijk bestand op het volume. sharp decodeert één beeld
  tegelijk (`sharp.concurrency(1)`, geen cache).
- Rechten: de drie nieuwe adminroutes staan in `adminRoutePermissions` met `gallery:manage`
  (alleen de eigenaar); `adminTabPermissions` was al gelijk. Rate limits: `mediaUploads` (30 per
  10 min) en `mediaFiles` (600/min).
- Docker: het volume `media_data` is alleen in de `api`-service op `/data/media` gemount;
  `api.Dockerfile` maakt de map voor `node` (0750). De rootfs blijft read-only.

Opslag, limieten, retentie en back-up: `MEDIA_STORAGE.md`. API: `API_SPECIFICATION.md` §12.
Databank: `DATABASE_DESIGN.md` §16.

## 22. Beschikbaarheid en tijdslotreservatie (F4.16)

| Laag | Bestand |
|---|---|
| Rekenregels (puur, gedeeld) | `packages/domain/src/availability.ts`: `dayAvailability`, `isAvailableStart`, `zonedTimeToUtc` (zomer- en wintertijd), `isValidSlotInterval` |
| Gegevens en controle | `backend/src/repositories/availability.ts`: `loadPlanningConfig`, `resolveSelection`, `busyPeriods`, `computeAvailability`, `verifySlot`, `blockedRange` |
| Publiek antwoord | `backend/src/services/availability.service.ts` (`publicAvailability`, Nederlandse statusteksten) |
| Route | `GET /api/v1/availability` in `routes/public.ts`, schema `availabilityQuery` in `schemas/public.ts`, rate limit `availability` (60/min) |
| Reservatie | `createBookingRequest` in `repositories/booking-requests.ts`: advisory lock, `verifySlot` en insert met `scheduled_start_at`/`scheduled_end_at` in één transactie; 23P01 wordt `SLOT_UNAVAILABLE` |
| Admin | `admin-schedule.service.ts`: reservaties in de agenda, conflicten bij blokkades en werkuren; `PATCH /admin/settings` met `slotIntervalMinutes` |
| Website | `src/lib/availability.ts` (client, nooit een throw, `no-store`), `src/components/autowas/slot-picker.tsx` (`useAvailability`, `SlotPicker`), stap 3 van `booking.tsx`, draft in `booking-request.ts` (`withChange` wist het slot bij een wijziging) |

- Er is één berekening. De publieke lijst en de controle bij het reserveren gebruiken dezelfde
  functie. Wat de klant ziet, is dus wat de server aanvaardt, behalve wanneer iemand anders het
  uur intussen nam: dan volgt `409`.
- De API geeft alleen data, starturen, duur, tijdzone en status terug. Bezette periodes worden
  intern als begin en einde geladen en verlaten de server nooit.
- Niet ingevuld (zie `BOOKING_DOMAIN_RULES.md` §16.2): berekende reistijd, andere buffers,
  minimale voorbereidingstijd en meerdere teams. De vaste reistijdbuffer kwam er in F4.17 (§23).

API: `API_SPECIFICATION.md` §14. Databank: `DATABASE_DESIGN.md` §18.

## 23. Reistijdbuffer tussen afspraken (F4.17)

| Laag | Bestand |
|---|---|
| Rekenregels (puur) | `packages/domain/src/availability.ts`: `serviceAddressKey`, `sameLocation`, `requiredGapMinutes`, `neighbours`, `travelProblem`, `travelBufferConflicts`, `slotProblem`; `dayAvailability` met optionele `travel` |
| Gegevens | `backend/src/repositories/availability.ts`: `loadPlanningConfig` (met `travelBufferMinutes`), `physicalLocation`, `loadCalendar` (bezette periodes plus afspraken met hun plaats; `PlanningViewer` bepaalt welke adressen vergeleken worden), `verifySlot`, `assertTravelBuffer`, `travelBufferSettingConflicts` |
| Publiek | `GET` en nieuw `POST /api/v1/availability` (`availabilitySearch`, adres in de body), `planningViewer` in `availability.service.ts` (alleen lezen: de klantrij van de aangemelde bezoeker) |
| Reservatie | `createBookingRequest`: `verifySlot` met locatie, adressnapshot en viewer |
| Admin | `scheduleAndConfirm` (en dus `/reschedule`): `assertTravelBuffer`; `updateSettings`: conflictcontrole onder de planningslock; `scheduleView`: `travelBufferMinutes` en `travelConflicts` (zonder adressen) |
| Fouten | `http/errors.ts`: `TRAVEL_BUFFER_CONFLICT` (409), `TRAVEL_BUFFER_SETTING_CONFLICT` (409), `PLANNING_UNAVAILABLE` met `travel_buffer_not_configured` |
| Website | `src/lib/availability.ts` (`availabilityRequest`, POST met optioneel sessietoken, 401 → opnieuw als gast), `slot-picker.tsx` (cachesleutel met gebruiker en body), `booking.tsx` (adres in de selectie), `public-api.ts` (`TRAVEL_BUFFER_CONFLICT` gedraagt zich als `SLOT_UNAVAILABLE`), `admin/settings.tsx` (veld, conflictlijst, melding blijft na opslaan), `admin/agenda.tsx` (buffer en te krappe paren) |

- Eén berekening. Het startuur dat de klant ziet en de controle bij het indienen gebruiken dezelfde
  functies, met dezelfde instelling en dezelfde viewer.
- `loadCalendar` laadt één dag rond de gevraagde periode. Een buffer is hoogstens 240 minuten,
  dus elke buur die ertoe doet, zit erin.
- Adressen verlaten de server nooit via de publieke API. De agenda gebruikt ze alleen intern om
  plaatsen te vergelijken.

Regels: `BOOKING_DOMAIN_RULES.md` §17. API: `API_SPECIFICATION.md` §15. Databank:
`DATABASE_DESIGN.md` §19.
