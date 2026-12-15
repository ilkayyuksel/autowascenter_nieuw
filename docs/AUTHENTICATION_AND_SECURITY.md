# Authenticatie en beveiliging — Autowascenter (F2.1 ontwerp)

Status: **ontwerp**. Clerk is in F2.1 niet geconfigureerd en er zijn geen sleutels
aangemaakt. Uitgangspunt blijft `docs/ARCHITECTURE.md`: `ClerkProvider` in de frontend,
**geen** globale `clerkMiddleware()`, en de publieke site rendert zonder Clerk-secret.

## 1. Rollen

| Principal | Hoe herkend | Mag |
|---|---|---|
| **Gast** | geen token | catalogus lezen, quotes berekenen, aanvragen en enquiries indienen |
| **Klant** | geldig Clerk-token, geen actieve `staff_members`-rij | alles van de gast + eigen profiel, voertuigen en aanvragen (`/me/*`) |
| **Staff** | geldig token + `staff_members.active = true`, `role = 'staff'` | aanvragen, planning, blokkades, enquiries, galerij lezen |
| **Owner** | idem, met `role = 'owner'` | alles, inclusief prijzen, duren, zones, instellingen, promoties, galerij-upload, staffbeheer en audit-log |

Een beheerder is technisch ook een Clerk-gebruiker. Of hij admin is, beslist **uitsluitend**
de databank, nooit een claim in het token, een veld in de body of een header.

## 2. Clerk-integratie

### 2.1 Frontend (latere fase)

- `@clerk/tanstack-react-start`: `ClerkProvider` rond de app, zonder globale middleware.
- `/account` en `/admin` gebruiken `<SignedIn>`/`<SignedOut>` en `useAuth()`. **Die UI-scheiding
  is geen beveiliging**: elke beveiligde handeling gaat via de API.
- **Calls:** `const token = await getToken()` en dan `Authorization: Bearer ${token}`. Er worden
  geen cookies naar de API gestuurd.
- **Wizard:** voor een ingelogde klant worden de klantvelden vooraf ingevuld via de
  bestaande prop `<Booking customer={…} />` (`prefillCustomer`), met gegevens uit `GET /me`.
- **Admin-login:** Clerk-instellingen "MFA verplicht" voor beheerders. Dat is een
  Clerk-dashboardinstelling en gebeurt in de fase waarin Clerk wordt opgezet.

### 2.2 Backend: tokenverificatie zonder netwerk

Plugin `backend/src/plugins/auth.ts` met `@clerk/backend`:

```ts
import { verifyToken } from "@clerk/backend";

const payload = await verifyToken(token, {
  jwtKey: env.CLERK_JWT_KEY,                       // PEM public key: geen netwerkcall per request
  authorizedParties: env.CLERK_AUTHORIZED_PARTIES, // ["https://autowascenter.be"] → controleert azp
  clockSkewInMs: 5_000,
});
// payload.sub = Clerk user id; exp/nbf/iat/iss/signature zijn gecontroleerd
```

- **Algoritme:** RS256, met handtekening, `exp`, `nbf` en `azp` gecontroleerd. Bij een
  ontbrekende `sub` volgt 401.
- Gebruik geen `CLERK_SECRET_KEY` per request. De Backend API (`clerkClient.users.getUser`)
  wordt **alleen** gebruikt bij het aanmaken of verversen van het `customers`-record, om
  naam en geverifieerd e-mailadres op te halen. De resultaten worden gecachet.
- **Verkeerd token** (verlopen, ongeldige handtekening, verkeerde `azp`): `401 UNAUTHENTICATED`,
  zonder detail naar de client. De reden komt als korte code in de log (zoals de oude
  `TokenVerificationError`).
- **Tests:** een lokale sleutelset (gegenereerde RSA-sleutel in de test) via een
  injecteerbare verifier, zoals `createLocalVerifier` in de oude API. Geen netwerk in de
  tests.

### 2.3 Principal en guards

```ts
type Principal =
  | { kind: "guest" }
  | { kind: "customer"; clerkUserId: string; customerId: string }
  | { kind: "staff"; clerkUserId: string; staffId: string; role: "owner" | "staff"; customerId?: string };
```

- `optionalAuth`: publieke routes, waar een token toegestaan is (`POST /booking-requests`).
  Een **ongeldig** token geeft 401. Het verzoek valt niet stil terug op gast.
- `requireCustomer`: `/me/*`. Maakt het `customers`-record aan bij het eerste gebruik (upsert op
  `clerk_user_id`, in een transactie).
- `requireStaff(role?)`: `/admin/*`. Zoekt `staff_members` op `clerk_user_id` en `active`.
  Geen rij geeft `403 FORBIDDEN`. Is de rol te laag voor de route, dan ook `403`.
- Guards draaien als Fastify `preHandler` per routegroep (`app.register(adminRoutes, { prefix: "/admin" })`
  met een `onRequest`-hook). Een route zonder guard in de admingroep is daardoor niet mogelijk.
- Een **test** overloopt alle geregistreerde routes onder `/admin` en `/me` en controleert
  401 zonder token, en 403 met een klanttoken.

```mermaid
sequenceDiagram
  participant B as Browser (Clerk JS)
  participant C as Clerk
  participant A as API
  participant D as PostgreSQL
  B->>C: login (wachtwoord/e-mailcode, MFA voor staff)
  C-->>B: sessie + kortlevend session token (JWT)
  B->>A: GET /api/v1/admin/booking-requests<br/>Authorization: Bearer JWT
  A->>A: verifyToken(jwtKey, azp, exp)
  alt token ongeldig
    A-->>B: 401 UNAUTHENTICATED
  end
  A->>D: SELECT role FROM staff_members WHERE clerk_user_id=$sub AND active
  alt geen staff-rij
    A-->>B: 403 FORBIDDEN
  end
  A->>D: query (binnen rol)
  A-->>B: 200 data
```

### 2.4 Klantgegevens: Clerk tegenover PostgreSQL

| Gegeven | Bron van waarheid |
|---|---|
| Login, wachtwoord, MFA, sessies | Clerk |
| E-mailadres en verificatie | Clerk (bij login gespiegeld naar `customers.email` + `email_verified_at`) |
| Naam, telefoon, voertuigen, aanvragen | PostgreSQL |
| Adminrechten | PostgreSQL (`staff_members`) |

Een account verwijderen in Clerk (webhook `user.deleted`, latere fase, met Svix-verificatie)
wist `clerk_user_id` en anonimiseert het klantrecord. De aanvragen blijven voor de
boekhouding bestaan.

## 3. Gastaanvragen: opties en advies

| Optie | Voor | Tegen |
|---|---|---|
| A. Alleen ingelogd aanvragen | volledige historiek per account, minder spam | hoge drempel voor een eerste klant; de huidige wizard werkt zonder login |
| **B. Gast toegestaan, met koppeling bij login (advies)** | lage drempel, zoals de wizard nu werkt; ingelogde klanten krijgen hun historiek | spam vergt rate limiting en een honeypot; een gast kan niet zelf online annuleren |
| C. Gast + e-mailverificatielink vóór opname | minder valse aanvragen | vereist mailinfrastructuur (buiten deze fase) |

**Advies: B.**

- De aanvraag bewaart altijd een contactsnapshot.
- `customer_id` wordt alleen gezet vanuit een geldig token.
- `POST /me/booking-requests/claim` koppelt gastaanvragen alleen op basis van het
  **door Clerk geverifieerde** e-mailadres.
- Gasten annuleren via telefoon, WhatsApp of e-mail. Dat wordt door staff verwerkt en
  gelogd als `actor = staff`.
- Optie C kan later bovenop B, zodra transactionele e-mail bestaat.

## 4. Autorisatieregels (server-side)

1. **Eigenaarschap:** elke `/me`-query bevat `WHERE customer_id = $principal.customerId`.
   Een resource van iemand anders geeft `404` (niet `403`), zodat het bestaan ervan niet
   lekt.
2. **Geen identiteit uit de body:** `customerId`, `role`, `status`, `totalCents`,
   `travelFeeCents` en `durationMinutes` (behalve in het admin-duurendpoint) worden door
   `strict()`-schema's geweigerd.
3. **Prijs:** de server berekent elke prijs opnieuw uit de databank. `expectedTotalCents` mag
   alleen vergeleken worden (`409 PRICE_CHANGED`).
4. **Statussen:** alleen de overgangstabel in `BOOKING_DOMAIN_RULES.md` §5 is toegestaan,
   met per overgang de toegestane actor.
5. **Prijzen, duren en zones** zijn alleen wijzigbaar voor `owner`. Elke wijziging komt in
   `audit_log`.
6. **De laatste owner** kan zichzelf niet deactiveren of degraderen (409).

| Endpointgroep | Gast | Klant | Staff | Owner |
|---|---|---|---|---|
| GET catalogus/prijzen/zones/uren, POST quotes | ✔ | ✔ | ✔ | ✔ |
| POST booking-requests / enquiries | ✔ | ✔ (gekoppeld) | ✔ | ✔ |
| `/me/*` | ✘ 401 | ✔ eigen data | ✔ eigen data | ✔ eigen data |
| `/admin` aanvragen, planning, blokkades, enquiries, klanten lezen | ✘ 401 | ✘ 403 | ✔ | ✔ |
| `/admin` prijzen, duren (schrijven), zones, instellingen, promoties, galerij-upload, staff, audit | ✘ 401 | ✘ 403 | ✘ 403 | ✔ |

## 5. Bescherming tegen misbruik

### 5.1 Rate limiting (`@fastify/rate-limit`, per route opt-in)

| Route | Limiet (per IP) | Opmerking |
|---|---|---|
| `POST /booking-requests` | 5 / 10 min, 20 / dag | + idempotency + dubbele-aanvraagdetectie |
| `POST /enquiries/*` | 5 / 10 min | + honeypot |
| `POST /quotes` | 60 / min | stateless, goedkoop |
| `GET /travel-zones/lookup` | 60 / min | voorkomt postcode-scraping op grote schaal |
| `GET /catalog`, overige GET | 120 / min | daarnaast cache-headers |
| `/me/*` | 60 / min per `clerkUserId` | sleutel = user, niet IP |
| `/admin/*` | 300 / min per `staffId` | |

- `trustProxy` staat alleen op het IP of subnet van de bestaande Caddy (`TRUST_PROXY`),
  anders zou `X-Forwarded-For` te vervalsen zijn.
- De opslag is in-memory: één API-proces volstaat. Bij meerdere replica's is een gedeelde
  store nodig; dat is genoteerd, maar nu niet nodig.

### 5.2 Spam en dubbele aanvragen

- **Honeypotveld** `website`: een gevuld veld krijgt een `201` zonder opslag.
- **Minimale invultijd**: de frontend stuurt `startedAt` mee; een aanvraag die binnen
  3 seconden na het openen binnenkomt, wordt als verdacht gelogd en niet geweigerd.
- **`Idempotency-Key`**: dezelfde key met dezelfde payload geeft hetzelfde antwoord; dezelfde
  key met een andere payload geeft `409 IDEMPOTENCY_MISMATCH`.
- **Fingerprint** (genormaliseerd e-mailadres + diensten + datum + locatie + postcode): dezelfde
  fingerprint binnen 10 minuten geeft `409 DUPLICATE_REQUEST` met de bestaande referentie.
- **CAPTCHA** (bv. Cloudflare Turnstile) is niet nodig bij de start. Het wordt een optie
  als het spamvolume dat rechtvaardigt (beslissing B13).

### 5.3 CORS

- **Productie:** dezelfde origin via Caddy, dus geen CORS-headers nodig. De plugin staat
  ingesteld met een expliciete allowlist `CORS_ORIGIN=https://autowascenter.be`; `*` wordt in
  productie bij het opstarten geweigerd (zoals de oude `config/env.ts`).
- **Methods:** `GET, POST, PATCH, PUT, DELETE, OPTIONS`.
- **Headers:** `Content-Type, Authorization, Idempotency-Key, If-Match`.
- `credentials: false`, want er worden geen cookies gebruikt.
- **Development:** `http://localhost:3000` en `http://127.0.0.1:3100`.

### 5.4 HTTP-beveiliging

- `@fastify/helmet` op de API, met `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: no-referrer` en `Cross-Origin-Resource-Policy: same-origin`. De
  website-headers blijven in `nitro.config.ts`.
- Body-limiet 32 kB, multipart alleen op de galerij-upload (8 MB, alleen JPEG, PNG en WebP,
  magic-byte-controle, met een contenthash als bestandsnaam).
- `Cache-Control: no-store` op `/me/*` en `/admin/*`.
- Zod `strict()` overal; parameters als uuid of slug gevalideerd vóór de query.
- Alle SQL via Drizzle met parameters. Geen string-concatenatie.

### 5.5 Veilige foutmeldingen

- Eén error handler, met het formaat `{ error: { code, message, fields? } }`.
- Zod-fouten geven `400` met `fields` (paden zoals `customer.email`) en Nederlandse
  meldingen uit de gedeelde schema's.
- **PostgreSQL-fouten** worden vertaald (zoals in de oude `error-handler.ts`):

  | SQLSTATE | Antwoord |
  |---|---|
  | `23P01` (exclusie) | `409 SCHEDULE_CONFLICT` |
  | `23505` | `409` |
  | `23503` | `409 RESOURCE_IN_USE` |
  | `23514` / `23502` | `400` |
  | verbindingsfouten | `503` |

- Onverwachte fouten geven `500 INTERNAL_ERROR` met een `requestId`; het detail staat alleen
  in de log.

### 5.6 Logging

- pino met een request-id (ook teruggegeven in de header `X-Request-Id`).
- **Redactie:**

  ```
  req.headers.authorization, req.headers.cookie,
  *.email, *.phone, *.firstName, *.lastName, *.street, *.notes
  ```

- Gelogd worden de beslissing en de context, niet de persoonsgegevens: `auth.denied`
  {route, reason}, `booking.created` {reference, priceKind}, `rate_limited` {route}.
- Adminwijzigingen gaan naar `audit_log` (databank), niet alleen naar stdout.
- Er staan nooit tokens, wachtwoorden, `DATABASE_URL` of `CLERK_*` in de logs; de
  startup-log toont alleen of een variabele "aanwezig" is.

## 6. Secrets en databankrechten

- Secrets staan uitsluitend in `deploy/.env` op de server (`chmod 600`, eigenaar root) en
  lokaal in `backend/.env`. Beide staan in `.gitignore`; `.env.example` bevat alleen
  placeholders.
- `CLERK_JWT_KEY` is een publieke sleutel, maar wordt toch als configuratie beheerd.
  `CLERK_SECRET_KEY` is geheim.
- Er zijn drie databankrollen: `aw_new_owner` (alleen init), `aw_new_migrator` (DDL) en
  `aw_new_app` (alleen DML). De API draait met `aw_new_app`, zodat een gecompromitteerde
  API het schema niet kan wijzigen.
- PostgreSQL is alleen bereikbaar op het `internal`-netwerk en publiceert nooit een poort.
- Er wordt geen verbinding gemaakt met, en geen gebruik gemaakt van, de databank of
  credentials van de bestaande productiestack.

## 7. Dreigingen en maatregelen (samenvatting)

| Dreiging | Maatregel |
|---|---|
| Klant ziet de aanvraag van een ander | eigenaarschapsfilter in elke query, 404, routetest |
| Klant roept een admin-endpoint aan | `requireStaff` op het hele prefix + routetest |
| Gemanipuleerde prijs in de request | `strict()`, serverberekening, snapshot in de transactie |
| Gemanipuleerde rol of klant-ID | alleen uit het token + databank |
| Gestolen, verlopen of vervalst token | RS256-verificatie, `exp`, `azp`; korte levensduur van Clerk-sessietokens |
| Spam en flooding | rate limits, honeypot, idempotency, fingerprint |
| Twee admins bewerken tegelijk | `version` → 409 |
| Dubbel ingepland | exclusieconstraint + transactie (zie de domeinregels) |
| SQL-injectie | Drizzle-parameters, gevalideerde input |
| Lek via fouten of logs | generieke foutmeldingen, redactie |
| Kwaadaardige upload | type-, grootte- en magic-byte-check, contenthash-naam, opslag buiten de webroot, `nosniff` |

## 8. Implementatiestatus F2.3

| Maatregel | Status |
|---|---|
| Rate limits per IP: aanvragen 5/10 min, formulieren 5/10 min, quotes en postcode-lookup 60/min, rest 120/min; `429 RATE_LIMITED` + `Retry-After` | geïmplementeerd (`backend/src/plugins/rate-limit.ts`) |
| Daglimiet 20 aanvragen per IP | **F2.4: geïmplementeerd** in PostgreSQL (`request_quotas`), zie §9 |
| Honeypot `website` op aanvragen en formulieren (stil `201`, niets opgeslagen) | geïmplementeerd |
| Minimale invultijd (`startedAt`) | **F2.4: geïmplementeerd** met een door de server ondertekend `formToken`, standaard alleen loggen, zie §9 |
| `Idempotency-Key` verplicht; replay `200`; andere inhoud `409 IDEMPOTENCY_CONFLICT` (in F2.1 `IDEMPOTENCY_MISMATCH` genoemd) | geïmplementeerd; bij aanvragen tellen de vingerafdruk én de overige snapshotvelden (namen, telefoon, adres, notities, garage, merk/model) |
| Fingerprint + 10 minuten → `409 DUPLICATE_REQUEST` met referentie | geïmplementeerd, met een advisory lock tegen gelijktijdige duplicaten |
| Strikte schema's: geen `customerId`, `totalCents`, `status` of `role` in een body | geïmplementeerd |
| CORS-allowlist (`CORS_ORIGIN`), `*` geweigerd in productie, `credentials: false` | geïmplementeerd |
| Helmet: CSP `default-src 'none'`, `frame-ancestors 'none'`, `nosniff`, `no-referrer`, CORP `same-origin`, geen `x-powered-by` | geïmplementeerd |
| `TRUST_PROXY` alleen met IP's/CIDR's | geïmplementeerd (standaard uit) |
| Veilige fouten met `requestId`; 5xx alleen in de log; geredigeerde persoonsgegevens | geïmplementeerd |
| API als `aw_new_app` (alleen DML); migraties apart als `aw_new_migrator` | geïmplementeerd; de tests draaien de API als een tijdelijke rol met dezelfde rechten |
| Clerk, `/me/*`, `/admin/*`, guards | F3; de principal is in F2.3 altijd `guest` |

## 9. Implementatiestatus F2.4

### 9.1 Autorisatiegrens

- De levenscyclus (`backend/src/services/booking-lifecycle.service.ts`) neemt een `Principal`
  (`guest`, `customer` met `customerId`, `staff` met `staffMemberId` en rol). Gast →
  `UNAUTHENTICATED`; klant op een staffactie → `FORBIDDEN`; klant op andermans aanvraag →
  `NOT_FOUND` (bestaan wordt niet onthuld).
- De repository controleert binnen de transactie opnieuw dat een staff-ID een **actieve**
  `staff_members`-rij heeft (`FOR SHARE`). Een vervalste of gedeactiveerde staff-ID kan dus
  niets wijzigen, ook niet als een toekomstige route een fout maakt.
- In F2.4 maakt de request-context **altijd** een gast. Geen header, cookie of body kan een klant
  of staff worden (getest met `authorization`, `x-customer-id`, `x-staff-member-id`, `x-principal`). Er is geen
  admin-endpoint, geen eigen login, geen wachtwoord en geen hardgecodeerd admin-ID.
- **Testprincipal:** de tests roepen de service rechtstreeks aan met een zelfgemaakte principal
  en staff-rijen in een tijdelijke databank. Die principal bestaat alleen in testcode; de
  HTTP-laag heeft geen pad om hem te maken. F3 vervangt de gast door de geverifieerde
  Clerk-principal (§2.3), zonder de service te wijzigen.
- Elke wijziging bewaart wie ze deed: `booking_status_events.actor`, `staff_member_id` of
  `customer_id`, en `audit_log.staff_member_id` (klant-ID in `after.actor`).

### 9.2 Misbruikbeveiliging

| Maatregel | Werking |
|---|---|
| Daglimiet | `BOOKING_REQUESTS_PER_IP_PER_DAY` (standaard 20) opgeslagen aanvragen per IP per kalenderdag (Europe/Brussels), geteld in PostgreSQL in de transactie van de aanvraag: correct bij gelijktijdigheid en over herstarts heen. Subject = HMAC van het IP (IPv6 per /64); geen IP in de databank. Andere headers, een andere `Idempotency-Key` of een andere inhoud omzeilen de limiet niet. `429 DAILY_LIMIT_REACHED` + `Retry-After` |
| Minimale invultijd | `POST /form-tokens` geeft een HMAC-ondertekend token met formulier en uitgiftemoment. De server meet zelf de tijd tot het indienen; een tijd van de browser wordt niet vertrouwd. `FORM_MIN_FILL_SECONDS` (3, uit F2.1 §5.2), `FORM_TOKEN_MAX_AGE_HOURS` (24, aanname, instelbaar) |
| Actie bij een te snel formulier | `FORM_TIMING_ACTION=log` (standaard): alleen `spam.form_timing` in de log. `reject`: `422 FORM_CHECK_FAILED`. **Beleidsbeslissing open:** naar `reject` gaan zodra de website het token meestuurt |
| Honeypot, idempotency, fingerprint, rate limits | ongewijzigd uit F2.3 |

### 9.3 Nieuw secret

`REQUEST_SIGNING_SECRET` (minstens 32 tekens) ondertekent formuliertokens en de IP-subjects.
In productie start de API niet zonder (`serverConfig`); migratie en seed hebben het niet nodig.
In ontwikkeling maakt de API zonder secret een willekeurig secret per proces (met een
waarschuwing in de log). Compose leest het uit `AW_REQUEST_SIGNING_SECRET` in het genegeerde
`deploy/.env`; de startlog toont alleen `present`/`missing`. Een nieuw secret maakt open
formuliertokens ongeldig en begint de daglimiet van die dag opnieuw te tellen.

### 9.4 Databank als laatste verdediging

Append-only historiek voor alle rollen, onveranderlijke snapshots, geen DELETE op aanvragen voor
de app-rol, CHECKs op eindprijs en akkoord, en de exclusieconstraint tegen overlap
(`DATABASE_DESIGN.md` §12).
