# Backendarchitectuur — Autowascenter (F2.1 ontwerp)

Status: **ontwerp, nog niet geïmplementeerd**. Er is in F2.1 geen code, dependency, container,
databank of Clerk-configuratie toegevoegd. Dit document is het vertrekpunt voor F2.2 en verder.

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
- `src/lib/portal.ts` — mockdata en helpers voor klantportaal en admin (statussen, annuleren,
  promoties, blokkades, galerij, zones, aanvragen, instellingen).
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
| `postgres` | `postgres:18.6-alpine` (zoals al genoteerd in `compose.yaml`) | `internal` | `postgres_data` | **nooit** |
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
│  ├─ domain/                   NIEUW · pure TypeScript, geen React/DOM/Node-API's
│  │  ├─ catalog.ts             types: VehicleCategory, Service, Offer, Zone, Settings
│  │  ├─ pricing.ts             quote(): de ene prijsberekening (cent, incl. btw)
│  │  ├─ rules.ts               selectionBlock/allowedSelection/serviceErrors
│  │  ├─ zones.ts               resolveZone(postcode, rules)
│  │  ├─ duration.ts            resolveDuration(), totalDuration()
│  │  ├─ booking-status.ts      statussen + toegestane overgangen
│  │  └─ schemas.ts             Zod-schema's voor requests (client én server)
│  ├─ lib/api-client.ts         NIEUW · fetch-wrapper (zie §6)
│  ├─ lib/booking.ts …          bestaande code; wordt geleidelijk een dunne laag op domain/
│  └─ server.ts, start.ts       bestaande TanStack Start-entry's (niet aanraken)
├─ backend/                     NIEUW · Fastify-API, eigen package.json en lockfile
│  ├─ package.json              fastify, @fastify/*, drizzle-orm, pg, @clerk/backend, zod, pino
│  ├─ tsconfig.json             includes: src/**, ../src/domain/**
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
│  └─ test/                     integratietests met echte PostgreSQL (Testcontainers of compose-testdb)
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

**Gedeelde domeinlogica (`src/domain/`):** de regels uit `booking.ts` en `booking-request.ts`
verhuizen naar pure functies. Die functies krijgen een **catalogussnapshot** als argument in
plaats van hardgecodeerde constanten.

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
- **Fallback tijdens de migratie:** zolang de API niet live is, blijft de huidige
  hand-off via e-mail of WhatsApp de manier van indienen. Een feature-vlag
  `VITE_BOOKING_API=on` schakelt over naar de API.

## 7. Configuratie (`backend/src/config/env.ts`)

| Variabele | Verplicht | Opmerking |
|---|---|---|
| `NODE_ENV` | ja | `production` verbiedt `CORS_ORIGIN=*` en dev-seeds |
| `HOST` / `PORT` | ja | `0.0.0.0` / `3001` in de container |
| `DATABASE_URL` | ja | rol `aw_new_app` |
| `DATABASE_MIGRATOR_URL` | alleen migratiescript | rol `aw_new_migrator` |
| `CLERK_JWT_KEY` | ja (zodra auth actief) | PEM-publieke sleutel voor verificatie zonder netwerk |
| `CLERK_SECRET_KEY` | ja (zodra auth actief) | alleen om profielgegevens op te halen via de Backend API |
| `CLERK_AUTHORIZED_PARTIES` | ja | bv. `https://autowascenter.be`; controle van de `azp`-claim |
| `TRUST_PROXY` | productie | IP of subnet van de Caddy-container, nooit `true` |
| `CORS_ORIGIN` | alleen dev | kommagescheiden allowlist |
| `UPLOAD_DIR` | ja | `/data/uploads` (volume) |
| `LOG_LEVEL` | nee | `info` |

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
| F2.2 | `src/domain/` extraheren uit `booking.ts` (zonder gedragswijziging, tests groen) | nee |
| F2.3 | `backend/` skelet, Drizzle-schema, migraties, catalogusseed, lokale compose-postgres | nee (lokaal) |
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
8. Postcodezones blijven postcodegebaseerd; "Tot 10 km" is in de praktijk postcode 9100.
