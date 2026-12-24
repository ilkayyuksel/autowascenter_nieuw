# Authenticatie en beveiliging — Autowascenter (F2.1 ontwerp, F3.1–F3.2 geïmplementeerd)

Status: §1–§7 zijn het F2.1-ontwerp. **Clerk is sinds F3.1 geïmplementeerd** (§10–§16) en de
**admin-API sinds F3.2** (§17); waar het ontwerp afwijkt, geldt §10 en verder. Er zijn nog geen echte Clerk-sleutels in de repository of
in een gedeelde configuratie. Uitgangspunt blijft `docs/ARCHITECTURE.md`: `ClerkProvider` in de frontend,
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
| Actie bij een te snel formulier | `FORM_TIMING_ACTION=log` (standaard): alleen `spam.form_timing` in de log. `reject`: `422 FORM_CHECK_FAILED`. Sinds F4.5 stuurt de website het token mee en staat `deploy/compose.yaml` standaard op `reject` |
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

## 10. Implementatie F3.1: Clerk

### 10.1 Uitgangspunt uit de eerdere proef

De Clerk-proef van F0 (`@clerk/tanstack-react-start` 1.7.32, `@clerk/backend` 3.39.0, 10/10
verificatietests) liet zien dat Clerks globale servermiddleware (`clerkMiddleware()`) elke
publieke pagina liet falen zonder secret (500) en bij een development-instantie elk eerste bezoek
omleidde (307). F3.1 volgt daarom variant B van die proef:

- website: alleen `ClerkProvider`, **geen** `clerkMiddleware()`; `src/start.ts` (foutpagina +
  CSRF-bescherming voor serverfuncties) is ongewijzigd;
- API: eigen verificatie met `verifyToken` en `CLERK_JWT_KEY`, zonder netwerk per request.

Versies (exact gepind, ouder dan 24 uur volgens `bunfig.toml`): `@clerk/tanstack-react-start`
1.7.33 en `@clerk/backend` 3.39.1. Dat is de patchrelease van dezelfde major als in de proef, en
boven het minimum 3.36.0 dat Clerk voor netwerkloze verificatie met 3072-bit-sleutels vraagt.

### 10.2 Tokenvalidatie in de API

`backend/src/auth/clerk-verifier.ts` + `backend/src/plugins/auth.ts` (één `onRequest`-hook,
na de rate limit):

| Controle | Door | Fout |
|---|---|---|
| `Authorization: Bearer <token>`; ander formaat of meerdere tokens | plugin | 401 |
| Compact JWS, ≤ 8 kB | verifier | 401 `malformed` |
| Sessietoken (header `cat` van Clerk-sessietokens; geen JWT-template, OAuth- of M2M-token) | verifier | 401 `not-a-session-token` |
| RS256-handtekening met de PEM-sleutel (`CLERK_JWT_KEY`) | `verifyToken` | 401 `token-invalid-signature` / `token-invalid-algorithm` |
| `exp`, `nbf`, `iat` met 5 s speling | `verifyToken` | 401 `token-expired`, `token-not-active-yet` |
| `iss` = `CLERK_ISSUER` (verifyToken controleert `iss` **alleen** als de issuer wordt meegegeven; wij geven hem altijd mee) | `verifyToken` | 401 `token-invalid-issuer` |
| `azp` aanwezig en in `CLERK_AUTHORIZED_PARTIES` | `verifyToken` + verifier | 401 |
| `aud` als `CLERK_AUDIENCE` is ingesteld (verifyToken slaat dit over als het token geen `aud` heeft; de verifier eist het dan zelf) | verifier | 401 `aud-missing` |
| `sub` = `user_…`, `sid` = `sess_…` | verifier | 401 |

- Een ongeldig token valt **nooit** terug op gast, ook niet op publieke routes.
- Uit het token wordt alleen `sub` (Clerk-user-ID) en `sid` gebruikt. Rollen, metadata,
  organisatieclaims of e-mail in het token worden genegeerd.
- Logs: alleen `auth.rejected` met de korte reden. De `authorization`-header wordt geredigeerd;
  token, claims en sleutels komen nooit in een log of response.
- Zonder `CLERK_JWT_KEY` staat authenticatie uit: gasten werken, elk token krijgt 401, en de
  API logt bij het opstarten een waarschuwing.

### 10.3 Principals

| Kind | Hoe | Mag |
|---|---|---|
| `guest` | geen token | publieke API |
| `user` | geldig token, geen klantrecord en geen actieve staff | `GET /me` (maakt of koppelt het klantrecord) |
| `customer` | geldig token + `customers.clerk_user_id` | eigen profiel en eigen aanvragen |
| `staff` (rol `staff`) | geldig token + actieve `staff_members`-rij | zie §10.5 |
| `staff` (rol `owner`) | idem met `role = 'owner'` | alles |

Een inactieve staff-rij geeft geen adminrechten; die persoon is gewoon klant. Repositories
controleren binnen hun transactie opnieuw dat een staff-ID actief is (`FOR SHARE`), en
staffbeheer leest de rol van de handelende owner opnieuw uit de databank.

### 10.4 Frontend

| Onderdeel | Bestand |
|---|---|
| Publishable key, **runtime** uit `CLERK_PUBLISHABLE_KEY` via een serverfunctie (Lovable-preview: `VITE_CLERK_PUBLISHABLE_KEY`); alleen een geldige `pk_test_`/`pk_live_` wordt doorgegeven | `src/lib/clerk-config.ts` |
| `ClerkProvider` (zonder middleware, telemetrie uit, Autowascenter-kleuren) en context "auth aan/uit" | `src/components/autowas/auth.tsx`, `src/routes/__root.tsx` |
| `/sign-in/*` en `/sign-up/*` (catch-all voor Clerks tussenstappen, `noindex`, niet in de sitemap) | `src/routes/sign-in.$.tsx`, `sign-up.$.tsx` |
| Header: "Inloggen" of Clerks `UserButton` (profiel, afmelden); mobiel menu: status "Aangemeld als …" en "Afmelden" | `AccountMenu`, `MobileAccountMenu` |

- Zonder publishable key rendert de site precies zoals vroeger: geen accountmenu, en
  `/sign-in` meldt dat inloggen nog niet beschikbaar is.
- Alle publieke pagina's (home, carwash, exclusieve detailing, stadspagina's, bedrijven,
  cadeaubon, contact, over ons) blijven publiek en renderen op de server zonder Clerk. Getest met
  en zonder sleutel: alle routes 200, een onbekende stad 404.
- Prijs van deze keuze: de server kent de aanmeldstatus niet; de knoppen verschijnen pas in de
  browser.
- `/account` blijft een demo tot F4. `/admin` is sinds F4.1 beveiligd (§18). UI tonen of
  verbergen is nooit autorisatie.

### 10.5 Rollen en rechten

Eén bron: `backend/src/auth/permissions.ts` (`authorize(principal, permission)`).

| Recht | Staff | Owner |
|---|---|---|
| `bookings:read`: aanvragen bekijken | ✔ | ✔ |
| `bookings:manage`: statussen, eindprijs, inplannen, annuleren (volgens `BOOKING_DOMAIN_RULES.md` §13) | ✔ | ✔ |
| `schedule:read`, `schedule:blocks:manage`: agenda en blokkades | ✔ | ✔ |
| `customers:read`: klantgegevens nodig voor het werk | ✔ | ✔ |
| `enquiries:read`, `enquiries:manage`: contact-, offerte- en cadeaubonaanvragen | ✔ | ✔ |
| `catalog:manage`: diensten en prijzen | ✘ | ✔ |
| `durations:manage`: behandelingsduur | ✘ | ✔ |
| `work_hours:manage`: (detailing)werkuren | ✘ | ✔ |
| `zones:manage`, `promotions:manage`, `gallery:manage` | ✘ | ✔ |
| `settings:manage`: instellingen | ✘ | ✔ |
| `staff:manage`: staff beheren | ✘ | ✔ |
| `audit:read`: auditlog | ✘ | ✔ |

Regels voor staffbeheer (`backend/src/services/staff.service.ts`, sinds F3.2 via
`GET/POST /admin/staff` en `PATCH /admin/staff/:id`):

- alleen een actieve owner;
- nooit de eigen rol of toegang (geen self-promotion, geen zelfbuitensluiting);
- altijd minstens één actieve owner;
- optimistische versie, advisory lock, auditregel per wijziging;
- een staff-lid toevoegen vereist een bestaande Clerk-gebruiker met geverifieerd primair adres.

Niet toegestaan als bron van rechten: claims of metadata in het token, Clerk public metadata,
velden of headers in de request, e-mailadressen, en "iedereen die ingelogd is".

Beveiligingsinstellingen en credentials (Clerk-sleutels, databankwachtwoorden, signing secret)
zijn **geen** applicatierecht: ze bestaan alleen als omgevingsvariabelen op de server en kunnen
door geen enkele rol via de API gewijzigd worden.

## 11. Klantidentiteit en gastaanvragen

`backend/src/services/customer-account.service.ts` + `repositories/customers.ts`, bij de eerste
`GET /me` (of een andere `/me`-aanroep):

1. Bestaat er een klantrecord met deze Clerk-user-ID? Dan dat record (geen Clerk-call).
2. Zo niet: de API haalt de gebruiker server-side op via de Clerk Backend API
   (`CLERK_SECRET_KEY`). Alleen het **primaire** adres telt, en alleen als Clerk het als
   `verified` meldt. Anders `403 EMAIL_NOT_VERIFIED` en er gebeurt niets. Een geblokkeerd of
   vergrendeld account geeft `403 ACCOUNT_DISABLED`; een gebruiker die Clerk niet kent `401`.
3. Niet-gekoppelde, niet-geanonimiseerde klantrecords met exact dat genormaliseerde adres
   (`lower(trim())`):
   - precies één: dat record wordt gekoppeld (`linked`); bestaande naam en telefoon blijven;
   - geen: nieuw record met naam uit Clerk (`created`);
   - meerdere: **geen** automatische koppeling, nieuw record (`created_unlinked`); de auditregel
     telt de kandidaten, staff lost het op.
4. Gastaanvragen (`booking_requests.customer_id IS NULL`) met hetzelfde adres in
   `contact_email` worden aan de klant gekoppeld, behalve bij `created_unlinked`.
5. Nooit op naam of telefoon.

Gelijktijdigheid: alles in één transactie met een advisory lock per Clerk-gebruiker (twee
tabbladen, dubbele klik) en per e-mailadres (twee accounts met hetzelfde adres); kandidaten
`FOR UPDATE`; de unieke index op `clerk_user_id` is de laatste verdediging. Getest met acht
gelijktijdige eerste aanmeldingen van twee gebruikers: één record per gebruiker, één koppeling,
elke aanvraag één keer gekoppeld.

**Restrisico (bewust aanvaard, ontwerp F2.1 optie B):** een gast kan een verkeerd e-mailadres
intikken. De eigenaar van dat adres ziet die aanvraag dan na aanmelding. Het adres is wel door
Clerk geverifieerd, dus niemand kan zich andermans aanvragen toe-eigenen. Gastaanvragen die
**na** de eerste aanmelding met hetzelfde adres binnenkomen, worden niet automatisch
nagekoppeld; aangemeld aanvragen koppelt ze meteen (F4 kan een expliciete "koppel"-actie toevoegen).

Wat een klant mag wijzigen (`PATCH /me`): voornaam, familienaam en telefoon, met dezelfde
validatie als de website (`bookingCustomerSchema`). Het e-mailadres wijzigt alleen in Clerk.

## 12. Eerste owner (bootstrap)

Er is geen endpoint en geen UI om iemand admin te maken. De eerste owner ontstaat via een
bewuste lokale beheeractie:

```bash
cd backend
# 1. Registreer jezelf op de website (/sign-up) en bevestig je e-mailadres.
# 2. Zoek je user-ID (user_…) in het Clerk Dashboard → Users.
npm run admin:bootstrap-owner -- --clerk-user-id user_XXXX --display-name "Naam" --confirm user_XXXX
```

- Vereist `DATABASE_URL` en `CLERK_SECRET_KEY` in `backend/.env`. Op de server:
  `docker compose -f deploy/compose.yaml run --rm api node src/scripts/bootstrap-owner.ts …`.
- Werkt alleen zolang er **geen actieve owner** bestaat (advisory lock; twee gelijktijdige
  pogingen geven precies één owner). Daarna: `OWNER_EXISTS`, er verandert niets.
- De Clerk-gebruiker moet bestaan, mag niet geblokkeerd of vergrendeld zijn en moet een
  geverifieerd primair e-mailadres hebben.
- `--confirm` herhaalt de user-ID, zodat een geplakt commando niet per ongeluk draait.
- Bestaat er al een staff-rij voor die gebruiker (bijvoorbeeld een gedeactiveerde owner), dan
  wordt die opnieuw actieve owner. Dit is ook de noodprocedure als er geen actieve owner meer is.
- Auditregel met `actor: "bootstrap-cli"`.

## 13. Omgevingsvariabelen

| Variabele | Waar | Geheim? | Betekenis |
|---|---|---|---|
| `CLERK_PUBLISHABLE_KEY` | web (runtime) | nee | `pk_test_…`/`pk_live_…`; in Compose `AW_CLERK_PUBLISHABLE_KEY` |
| `VITE_CLERK_PUBLISHABLE_KEY` | `.env.local` voor `bun run dev` / Lovable | nee | zelfde sleutel voor de Vite-dev-server |
| `CLERK_TELEMETRY_DISABLED` | web | nee | `1` |
| `CLERK_JWT_KEY` | API | nee (publieke sleutel), wel configuratie | PEM-sleutel, op één regel met `\n` |
| `CLERK_ISSUER` | API | nee | Frontend API URL, `https://<naam>.clerk.accounts.dev` |
| `CLERK_AUTHORIZED_PARTIES` | API | nee | origins van de website, kommagescheiden; `*` verboden; https in productie |
| `CLERK_AUDIENCE` | API | nee | optioneel, alleen bij een JWT-template met `aud` |
| `CLERK_SECRET_KEY` | API (+ bootstrap) | **ja** | `sk_test_…`; nooit in de website, Git, logs of build-argumenten |

- De drie verificatievariabelen staan er samen of geen enkele; anders start de API niet.
- De startlog toont alleen `clerkAuth: configured|disabled`, het aantal origins en
  `clerkSecretKey: present (development instance)|missing`, nooit een waarde.
- Docker: alle waarden komen als runtime-omgeving uit het genegeerde `deploy/.env`. De web-image
  heeft geen build-argumenten en bevat geen Clerk-waarde; de clientbundle is gescand op
  `sk_`-sleutels en PEM-blokken (geen treffers).

## 14. Lokale configuratie van een Clerk Development Instance

1. Maak in het Clerk Dashboard een **aparte** applicatie (development instance) voor de nieuwe
   site. Gebruik niet de Auth0-tenant of iets van de oude productie.
2. *User & authentication*: e-mailadres verplicht en **verificatie verplicht**. Voornaam en
   familienaam optioneel (de API vult niets in als ze ontbreken). Voor beheerders later MFA.
3. *Paths*: sign-in URL `/sign-in`, sign-up URL `/sign-up` (de componenten gebruiken
   `routing="path"`).
4. *API keys*: kopieer
   - de publishable key naar `.env.local` (`VITE_CLERK_PUBLISHABLE_KEY`) en/of
     `deploy/.env` (`AW_CLERK_PUBLISHABLE_KEY`);
   - de secret key naar `backend/.env` (`CLERK_SECRET_KEY`) en/of `deploy/.env`;
   - "Show JWT public key → PEM Public Key" naar `CLERK_JWT_KEY` (één regel, `\n`);
   - de Frontend API URL naar `CLERK_ISSUER`.
5. `CLERK_AUTHORIZED_PARTIES`: de origin(s) waarop je de site opent, bv.
   `http://localhost:8080,http://127.0.0.1:3100`.
6. Herstart API en website. Controle: de startlog toont `clerkAuth: "configured"`, en de header
   toont "Inloggen".
7. Registreer, bevestig je e-mailadres en voer de bootstrap (§12) uit.

Zet nooit een sleutel in de chat, in Git of in een gedeelde map; alleen in de genegeerde
`.env`-bestanden.

## 15. Webhooks: beoordeling (bewust niet gebouwd in F3.1)

Webhooks zijn in F3.1 **niet nodig**:

- De koppeling gebeurt op het moment dat het telt (eerste `/me`), met een directe, server-side
  opvraging bij Clerk. Clerk noemt webhooks zelf "eventually consistent": ze kunnen laat, dubbel
  of in de verkeerde volgorde aankomen.
- Geen enkele beveiligingsbeslissing hangt van Clerk-data in onze databank af; rollen staan in
  `staff_members`, en elk request wordt met het token geverifieerd.
- Een webhook vraagt een publiek endpoint, een extra secret en een tunnel om lokaal te testen.

Wat later wel nuttig is: een gewijzigd e-mailadres en een verwijderd account. Ontwerp voor
F4 of later:

- `POST /api/webhooks/clerk`, publiek maar alleen met een geldige Svix-handtekening
  (`verifyWebhook` uit `@clerk/backend/webhooks`, `CLERK_WEBHOOK_SIGNING_SECRET`);
- tabel `processed_webhook_events (svix_id PK, type, received_at)`: een dubbel event wordt
  genegeerd;
- per klant de `updated_at` van de Clerk-gebruiker bewaren, zodat een ouder event nooit
  nieuwere gegevens overschrijft;
- `user.deleted`: alleen `clerk_user_id` loskoppelen en eventueel anonimiseren (§16), nooit
  aanvragen, historiek of audit verwijderen;
- een webhook is nooit de enige controle voor een API-request.

## 16. Privacy en accountbeheer

Er is nog geen goedgekeurd bewaarbeleid (open beslissingen B11/B12). Daarom in F3.1:

- geen automatische verwijdering van accounts, aanvragen, statushistoriek of auditlog;
- snapshots in aanvragen blijven onveranderlijk (databanktriggers uit F2.4);
- de auditlog bewaart bij klantwijzigingen alleen **welke velden** wijzigden en de uitkomst van
  een koppeling, geen namen, adressen of telefoonnummers;
- identiteit (`clerk_user_id`, `email_verified_at`) en persoonsgegevens (naam, telefoon,
  e-mail) staan in aparte kolommen; naam en telefoon zijn optioneel (migratie `0004`).

**Procedure voor een later wisverzoek** (handmatig, als eigenaar van de databank, na
goedkeuring van het beleid):

1. Identiteit controleren via Clerk (aangemelde gebruiker of een geverifieerd e-mailadres).
2. In één transactie: `customers` → naam, telefoon en `clerk_user_id` op `NULL`, e-mail
   vervangen door een niet-terug te leiden waarde, `anonymized_at = now()`; voertuigen
   deactiveren.
3. Contactvelden van aanvragen anonimiseren vraagt een bewuste uitzondering op de
   snapshottrigger (beleid B12), want de huidige databank weigert die wijziging. Prijs, status en
   historiek blijven voor de boekhouding.
4. Account in Clerk verwijderen.
5. Een auditregel met alleen de klant-ID en "anonymised".

## 17. Admin-API (F3.2): autorisatie, audit en privacy

### 17.1 Eén autorisatiesysteem, drie lagen

Er is geen tweede rechtensysteem: alle lagen gebruiken `authorize()` en de matrix van
`backend/src/auth/permissions.ts` (§10.5).

1. **Guard op `/api/v1/admin`** (`routes/admin.ts`): gast `401`, geen actieve staff `403`.
   Daarna het recht van de route uit `adminRoutePermissions` (endpoint → recht). Dat gebeurt
   vóór de validatie van de body, dus staff krijgt `403` op een owner-route, wat de request
   ook bevat. Een route die niet in die tabel staat, laat de server niet starten. Onbekende
   adminpaden geven alleen aan actieve staff een `404`.
2. **Service** (`services/admin-*.service.ts`, `booking-lifecycle.service.ts`): dezelfde
   `authorize()` op de principal.
3. **Transactie** (`services/admin-support.ts` `actingStaff`, of de repository bij boekingen):
   de staffrij wordt opnieuw gelezen (`FOR SHARE`). Ze moet nog actief zijn, en de **huidige**
   rol in de databank moet het recht hebben. Een principal die vlak voor een degradatie of
   deactivering werd opgehaald, kan dus niets meer wijzigen. Getest.

### 17.2 Rechten per endpoint

| Recht | Endpoints | Staff | Owner |
|---|---|---|---|
| — (actieve staff) | `GET /admin/session` | ✔ | ✔ |
| `bookings:read` | lijst en detail van aanvragen | ✔ | ✔ |
| `bookings:manage` | review, accept, eindprijs, akkoord, inplannen, herplannen, vrijgeven, afwerken, annuleren, interne notitie | ✔ | ✔ |
| `schedule:read` | agenda, blokkades lezen | ✔ | ✔ |
| `schedule:blocks:manage` | blokkades aanmaken, wijzigen, verwijderen | ✔ | ✔ |
| `customers:read` | klanten zoeken en bekijken (alleen lezen) | ✔ | ✔ |
| `enquiries:read`, `enquiries:manage` | contact-, offerte- en cadeaubonaanvragen: lezen, status, behandelaar | ✔ | ✔ |
| `work_hours:manage` | openingsuren en detailingwerkuren lezen en wijzigen | ✘ | ✔ |
| `catalog:manage` | categorieën, diensten, voertuigcategorieën, combinatieregels, prijzen | ✘ | ✔ |
| `durations:manage` | behandelingsduur lezen en wijzigen | ✘ | ✔ |
| `zones:manage` | zones, toeslagen, postcoderegels, zonetest | ✘ | ✔ |
| `settings:manage` | bedrijfsinstellingen | ✘ | ✔ |
| `promotions:manage`, `gallery:manage` | promoties, galerijmetadata | ✘ | ✔ |
| `staff:manage` | staff bekijken, toevoegen, rol of toegang wijzigen | ✘ | ✔ |
| `audit:read` | auditlog lezen | ✘ | ✔ |

**Standaard geen extra rechten.** Waar de matrix geen leesrecht apart kent, is ook lezen
owner-only tot de eigenaar iets anders beslist:

- de duurconfiguratie (staff ziet de duur van één aanvraag wel in het detail);
- prijzen en catalogus in beheervorm (de publieke catalogus blijft voor iedereen);
- de uren in beheervorm (de agenda toont de detailingwerkuren aan staff);
- zones, instellingen, galerij, promoties en de auditlog.

Elk van deze kan later een apart `…:read`-recht voor staff krijgen. Dat is één regel in
`permissions.ts` en de tabel.

### 17.3 Staffbeheer via de API

- Alleen een actieve owner. De doel-Clerk-gebruiker wordt server-side bij Clerk gecontroleerd:
  hij moet bestaan, mag niet geblokkeerd zijn en heeft een geverifieerd primair adres.
- Niemand wijzigt de eigen rol of toegang, ook niet om zichzelf owner te maken. Staff heeft het
  recht niet.
- Er blijft altijd minstens één actieve owner. Twee owners die elkaar tegelijk degraderen:
  één slaagt, de ander krijgt `403` (de actor wordt in de transactie opnieuw gecontroleerd).
  Getest.
- Een nieuw of gedeactiveerd staff-lid krijgt of verliest toegang bij de eerstvolgende request.
  Er is geen sessiecache.
- De eenmalige owner-bootstrap blijft alleen een lokaal commando (§12). Er is geen publiek
  endpoint om admin te worden.

### 17.4 Audit en logging

- Elke geslaagde adminwijziging schrijft in dezelfde transactie één regel in `audit_log`:
  - wie (`staff_member_id`), welke actie (`create`/`update`/`delete`/`transition`), welke
    entiteit en ID, wanneer, en het request-ID (gelijk aan de header `x-request-id`);
  - alleen de **gewijzigde** zakelijke velden in `before` en `after`, met de versie.
- **Nooit** in de audit: tokens, secrets, de tekst van interne notities (alleen de lengte), de
  inhoud van aanvragen, en e-mailadressen of telefoonnummers van klanten. Getest.
- Een geweigerde of mislukte wijziging rolt volledig terug en laat geen auditregel achter. De
  applicatielog bevat dan `admin.rejected` met route, methode, status en staff-ID, zonder
  body. Zo is ook een poging zichtbaar, zonder persoonsgegevens.
- De auditlog is append-only (databanktrigger en databankrechten) en heeft geen endpoint om te
  wijzigen of te verwijderen.

### 17.5 Privacy in de admin-API

- Klantenlijsten tonen naam, e-mail, aantal aanvragen en `hasAccount`. De Clerk-ID verschijnt
  nooit; het telefoonnummer alleen in het detail.
- De lijst van contactaanvragen toont geen bericht en geen telefoonnummer. Die staan alleen in
  het detail, voor wie `enquiries:read` heeft.
- Er is geen verwijderfunctie voor klanten, aanvragen, contactaanvragen of audit. Een wisverzoek
  volgt de handmatige procedure van §16.
- Galerij: alleen metadata. Een afbeeldingspad moet een gehasht bestand onder `/media/` zijn dat
  met de website meegeleverd wordt. Er is **geen uploadendpoint en geen object storage**; dat
  vraagt een aparte keuze van opslag en scanning. Een klantresultaat (`kind = result`) vraagt
  `resultConsent = true` (API en databank).

## 18. Beveiligde adminomgeving in de website (F4.1)

Twee lagen. De API blijft de autoriteit (§17); de website opent de beheeromgeving pas nadat de
API de sessie bevestigd heeft.

| Onderdeel | Plaats |
|---|---|
| Pure regels: sessie-antwoord lezen, veilige return-URL, bestemming na login, secties per recht | `src/lib/admin-access.ts` |
| Eén query naar `GET /api/v1/admin/session` (Bearer-token van Clerk), `AdminGuard`, afmelden | `src/components/autowas/admin-access.tsx` |
| Doorsturen na login (`PostSignIn`), link "Beheer · Owner/Staff" in header en mobiel menu | `src/components/autowas/auth.tsx` |
| API-origin voor de browser (`PUBLIC_API_ORIGIN`, leeg = zelfde origin via Caddy) | `src/lib/clerk-config.ts` |

- **Routes.** Het adminpaneel is één route, `/admin`; de secties zijn `?tab=…` (dashboard,
  agenda, reservaties, diensten, prijzen, zones, blokkades, galerij, promoties, aanvragen,
  instellingen). Ze gaan allemaal door dezelfde `AdminGuard`. `/admin/<iets>` bestaat niet en geeft
  404, nooit het paneel.
- **Toegang.** Alleen een 200 met rol `owner` of `staff` opent het paneel. 401 → "meld je
  opnieuw aan" (eerst één nieuwe poging met een vers token), 403 → "Je hebt geen toegang tot deze
  pagina.", netwerkfout, time-out (8 s), 5xx of een onverwacht antwoord → gesloten met "Opnieuw
  proberen". Geen rol uit Clerk-metadata, frontendstate of request.
- **Secties.** Een sectie verschijnt alleen als de sessie alle rechten heeft die de API ervoor
  vraagt (`adminTabPermissions`); staff ziet dashboard, agenda, reservaties, blokkades en
  aanvragen. Een owner-sectie via URL geeft staff een weigering in plaats van de inhoud.
- **Gast.** Op `/admin` opent de aanmeldmodal over de pagina, met `/admin…` als terugkeeradres
  (§20). Sluit de gast de modal, dan blijft de melding "Aanmelden vereist." met een knop
  "Inloggen": geen doorverwijzing, geen nieuwe modal vanzelf. De server rendert voor `/admin`
  alleen de laadstatus: Clerk-status bestaat enkel in de browser, dus de HTML bevat geen
  admingegevens.
- **Na login via de reservepagina** (`/sign-in`, §20). `SignIn` en `SignUp` keren via
  `forceRedirectUrl` terug naar `/sign-in`, waar de API gevraagd wordt: owner/staff → return-URL of `/admin`; anderen → `/account` (of een veilige
  niet-admin return-URL), nooit `/admin`. Bij 401 of een onbereikbare API blijft de gebruiker op
  `/sign-in` met een melding: geen lus.
- **Return-URL.** Alleen `/`, `/account` en `/admin` (met query) zijn toegestaan; absolute,
  protocol-relatieve, backslash- en controletekens-URL's en `/sign-in` worden geweigerd.
- **Sessies.** Het antwoord hangt aan Clerk-user en -sessie, wordt bij afmelden gewist, bij focus
  en netwerkherstel opnieuw gevraagd, en elke minuut zolang het toegang geeft. Een mislukte
  hercontrole vervangt een eerdere toegang (fail closed); een rolwijziging of deactivering geldt
  bij de volgende controle.
- **Nog demo.** De inhoud van het paneel (klanten, afspraken, omzet, prijsaanpassingen) is nog
  fictief en wordt zo gelabeld; het koppelen aan de admin-API is een volgende fase.

## 19. Registratie en klantenprofiel (F4.10)

### 19.1 Publieke registratie maakt alleen klanten

- `/sign-up` is Clerk (naam, e-mail, wachtwoord, verificatie). Daarna toont `/account` het
  onboardingformulier tot `POST /api/v1/me/onboarding` geslaagd is. Er is geen rolkeuze.
- De onboarding- en profielschema's zijn `strict`: `role`, `staffRole`, `isAdmin`, `customerId`,
  `email`, `clerkUserId` of elk ander onbekend veld geeft `400` en er wordt niets bewaard.
- Geen enkel `/me`-pad leest of schrijft `staff_members`. Rollen komen nog steeds alleen uit
  actieve `staff_members`-rijen (§10.5), nooit uit token-claims, Clerk-metadata of requestdata.
  De eerste owner komt alleen uit het bootstrapcommando (§12). Medewerkers voegt alleen de owner
  toe via `POST /api/v1/admin/staff`.
- Getest (`backend/test/customer-profile.test.ts`): de onboarding met rolvelden geeft `400` en
  het aantal staffrijen blijft gelijk. Een nieuwe klant krijgt `403` op `/admin/session` en op
  `POST /admin/staff`. Owner en staff houden hun rol na een eigen onboarding.

### 19.2 E-mail: Clerk is de bron

- De API vertrouwt nooit een e-mailadres uit de request. Bij `GET /me` en `POST /me/onboarding`
  vraagt de server het primaire e-mailadres op bij Clerk (Backend API, met de server-secret).
  - Geverifieerd en anders dan de kopie: `customers.email` wordt bijgewerkt (audit `email_sync`,
    zonder adres).
  - Niet geverifieerd: de kopie blijft.
  - Clerk onbereikbaar: de kopie blijft en het portaal werkt verder (`emailSync: "unavailable"`).
- Een uitgeschakeld Clerk-account geeft `403 ACCOUNT_DISABLED`; een onbekende Clerk-user `401`.
- Onboarding vraagt een geverifieerd primair adres (`403 EMAIL_NOT_VERIFIED`, geen record).
- Bestaande aanvragen behouden het e-mailadres van hun snapshot.

### 19.3 Profiel en snapshots

- De klant komt altijd uit het token (`sub` → `customers.clerk_user_id`). Alle schrijfacties lopen
  in één transactie met `FOR UPDATE` op de klant, `expectedVersion` en één auditregel met alleen
  veldnamen.
- Wijzigingen aan het profiel raken bestaande aanvragen niet. De databanktrigger
  `booking_requests_snapshot_immutable` weigert elke update van de contact-, bedrijfs- en
  facturatiesnapshot (`restrict_violation`), ook via de admin-API.
- Btw-nummers worden alleen op syntax gecontroleerd. Er gaan geen gegevens naar VIES of naar
  andere externe diensten.
- Open privacybeslissingen: zie `DATABASE_DESIGN.md` §15.4.

## 20. Aanmelden in een modal, Nederlandse teksten en wachtwoordbeleid

### 20.1 Modal in plaats van een aanmeldpagina

- "Inloggen" (header, mobiel menu, boekingswizard) opent Clerks eigen modal over de huidige pagina:
  `openSignIn({ withSignUp: true })` via `useAuthModal` (`src/components/autowas/use-auth-modal.ts`)
  en `AuthModalButton` (`auth-modal.tsx`). Registreren gebeurt in dezelfde modal
  ("Geen account? Registreren"). "Registreren" in het mobiele menu opent `openSignUp`.
- Clerk regelt focus, Escape, de sluitknop, de achtergrond (niet bedienbaar zolang de modal open
  is) en het scrollen op kleine schermen. De achtergrond is donkerblauw (`appearance.elements`).
- Na aanmelden of registreren stuurt Clerk terug naar het terugkeeradres: standaard de pagina waar
  de bezoeker was, op `/admin` en `/account` die pagina zelf. Het adres gaat altijd door
  `safeReturnPath` (alleen interne paden, geen open redirect). Sluiten verandert niets.
- `/admin` en `/account` openen de modal één keer per afgemelde fase; daarna blijft de melding
  met een knop "Inloggen". "Opnieuw aanmelden" na een geweigerd token meldt af en keert terug naar
  dezelfde pagina, die de modal opent.
- `/sign-in/*` en `/sign-up/*` blijven bestaan als technische reserve (rechtstreekse links,
  tussenstappen van Clerk) en blijven `signInUrl`/`signUpUrl` van de `ClerkProvider`. Zo valt
  Clerk nooit terug op zijn gehoste Account Portal, die niet vertaald is.
- Waar de bezoeker na aanmelden belandt, is nooit autorisatie: `AdminGuard`, `AccountGuard` en de
  API controleren opnieuw. Een klant blijft op `/admin` "Je hebt geen toegang tot deze pagina." zien.

### 20.2 Nederlands (nl-BE)

- `@clerk/localizations` 4.29.6 (dezelfde release als `@clerk/react` 6.22.2, `@clerk/shared`
  ^4.54.0) levert `nlBE`. `src/lib/clerk-localization.ts` voegt daar toe: titels met
  "Autowascenter" in plaats van de Clerk-applicatienaam, en Nederlandse teksten voor meldingen die
  `nlBE` in het Engels laat (gelekt of niet-vertrouwd wachtwoord, te veel pogingen, verlopen link,
  wachtwoord gelijk aan e-mailadres, gebruikersmenu openen/sluiten). Beveiligingsfouten blijven
  zichtbaar; alleen de formulering verandert.
- De lokalisatie hangt aan de `ClerkProvider` (`localization`), dus ook de reservepagina's en het
  gebruikersmenu zijn Nederlands.

### 20.3 Wachtwoordbeleid (Development Instance)

- De verplichting van 15 tekens kwam uit Clerk zelf: `auth_password.min_length` stond op 15, de
  standaardwaarde van een nieuwe Clerk-applicatie. De website valideert wachtwoorden niet zelf
  (geen `minLength`, geen Zod-regel): Clerk is de enige autoriteit.
- Via de Clerk-plugin gezet: `min_length` 15 → 8. Ongewijzigd: geen verplichte hoofdletters,
  kleine letters, cijfers of speciale tekens; `min_zxcvbn_strength` 0; controle op gelekte
  wachtwoorden (HIBP) bij registratie én aanmelding; lockout na 10 pogingen voor 60 minuten.
- Bestaande wachtwoorden blijven geldig en niemand wordt afgemeld; de regel geldt voor nieuwe of
  gewijzigde wachtwoorden.
- Productie heeft nog geen Clerk-instance. Stel daar bij het aanmaken hetzelfde beleid in.

