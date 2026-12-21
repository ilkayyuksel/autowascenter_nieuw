# E-mailconfiguratie — Autowascenter (F4.5)

Alle publieke formulieren (contact, offerte bedrijven, cadeaubon, detailing-boekingsaanvraag)
gaan naar de Fastify-API, worden in PostgreSQL opgeslagen en krijgen in **dezelfde transactie**
twee e-mailtaken in `app.email_outbox`. Een aparte e-mailworker verstuurt ze via de mailbox
`info@autowascenter.be` bij Hostinger. Er is geen e-mailmarketing, geen tracking en er staan
geen externe afbeeldingen in de mails.

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as API (Fastify)
  participant P as PostgreSQL
  participant W as email-worker
  participant S as smtp.hostinger.com
  B->>A: POST /form-tokens (bij openen formulier)
  B->>A: POST /enquiries/* of /booking-requests (+ Idempotency-Key, formToken)
  A->>P: BEGIN · aanvraag · 2× email_outbox · COMMIT
  A-->>B: 201 {reference} (pas na COMMIT)
  W->>P: claim (FOR UPDATE SKIP LOCKED)
  W->>S: SMTP over TLS (465) of STARTTLS (587)
  W->>P: sent / retry met back-off / failed
```

## 1. Waarom een outbox

- **Geen verlies:** een aanvraag is opgeslagen of niet; als ze opgeslagen is, staan de mails
  zeker in de wachtrij. Een SMTP-storing laat het formulier nooit mislukken en de klant ziet
  nooit een SMTP-fout.
- **Geen dubbele aanvraag door e-mail:** de API praat niet met SMTP, dus een trage mailserver
  vertraagt het formulier niet.
- **Minste rechten:** alleen de worker kent het SMTP-wachtwoord. De API en de website krijgen
  het niet. Dit wijkt bewust af van "API krijgt SMTP-credentials" in de opdracht: de API heeft
  ze niet nodig, en een lek in de publieke API kan zo de mailbox niet misbruiken.

## 2. Formulieren → mails

| Formulier | Endpoint | Interne mail (naar `SMTP_NOTIFICATION_TO`, Reply-To = klant) | Bevestiging aan de klant |
|---|---|---|---|
| Contact | `POST /api/v1/enquiries/contact` | `contact_internal` | `contact_confirmation`: "Wij hebben je bericht goed ontvangen en nemen contact met je op." |
| Offerte bedrijven | `POST /api/v1/enquiries/business-quote` | `business_quote_internal` | `business_quote_confirmation`: "Wij hebben je offerteaanvraag ontvangen en bekijken je aanvraag." |
| Cadeaubon | `POST /api/v1/enquiries/gift-card` | `gift_card_internal` (meldt: niets betaald, geen code aangemaakt) | `gift_card_confirmation`: "Wij hebben je aanvraag ontvangen. Dit is nog geen betaalde of aangemaakte cadeaubon." |
| Detailing-boekingsaanvraag | `POST /api/v1/booking-requests` | `booking_internal` | `booking_confirmation`: "Wij hebben je boekingsaanvraag ontvangen. Je afspraak is nog niet definitief bevestigd. We nemen contact met je op." en "Dit is een boekingsaanvraag, geen definitief bevestigde afspraak." |

- Afzender altijd `Autowascenter <info@autowascenter.be>` (`SMTP_FROM_NAME` / `SMTP_FROM_EMAIL`).
- Interne mails gaan **alleen** naar het vaste `SMTP_NOTIFICATION_TO`; een formulier kan geen
  ontvanger kiezen. Het klantadres staat enkel in `Reply-To`, zodat "Antwoorden" de klant bereikt.
- De bevestiging gaat naar het e-mailadres uit het formulier. Wie een vreemd adres invult, stuurt
  die persoon hoogstens één neutrale bevestiging; de rate limit (5 per 10 min) en de daglimiet
  (20 per IP) begrenzen dat.
- De carwash blijft walk-in: er is geen carwashformulier en geen carwashreservatie.
- Honeypot, validatiefout, te snel ingediend formulier (`422`), `409 PRICE_CHANGED`,
  `DUPLICATE_REQUEST` en een idempotente replay maken **geen** mail aan.

## 3. Sjablonen (`backend/src/email/templates.ts`)

- Nederlands, responsive HTML (tabellayout, max. 600 px, navy/blauw/wit) plus een
  platte-tekstversie in elke mail.
- Alle invoer wordt ge-escaped (`& < > " ' \``). Onderwerpen en namen in headers gaan door
  `headerText`: CR, LF, andere controletekens en U+2028/2029 worden verwijderd, lengte begrensd.
  Adressen moeten één eenvoudig adres zijn (`plainAddress`), anders wordt niet verzonden
  (`INVALID_TO` / `INVALID_REPLYTO`, permanent).
- Geen afbeeldingen, geen trackingpixels, geen trackinglinks; Nodemailer met
  `disableUrlAccess` en `disableFileAccess`, header `Auto-Submitted: auto-generated`.
- Prijzen in de boekingsmail komen uit de opgeslagen aanvraag (servertotaal), niet uit de browser.

## 4. Configuratie

### 4.1 `backend/.env` (lokaal, niet in Git)

```dotenv
SMTP_HOST=smtp.hostinger.com
SMTP_PORT=465
SMTP_SECURE=true
SMTP_USER=info@autowascenter.be
SMTP_PASS=                      # zelf invullen, nooit in Git of chat
SMTP_FROM_EMAIL=info@autowascenter.be
SMTP_FROM_NAME=Autowascenter
SMTP_NOTIFICATION_TO=info@autowascenter.be
# optioneel: EMAIL_WORKER_POLL_SECONDS=10, EMAIL_MAX_ATTEMPTS=10
```

| Poort | `SMTP_SECURE` | Werking |
|---|---|---|
| 465 (standaard) | `true` | impliciete TLS vanaf de eerste byte |
| 587 (alternatief) | `false` | STARTTLS **verplicht** (`requireTLS`); zonder STARTTLS stopt de verbinding vóór AUTH |

Andere combinaties (465 + false, 587 + true) weigert `env.ts`. Certificaten worden altijd
gecontroleerd (`rejectUnauthorized` blijft aan, TLS ≥ 1.2, SNI = `SMTP_HOST`).

### 4.2 `deploy/.env` (Docker, niet in Git)

Dezelfde waarden met prefix `AW_SMTP_` (`AW_SMTP_HOST`, `AW_SMTP_PORT`, `AW_SMTP_SECURE`,
`AW_SMTP_USER`, `AW_SMTP_PASS`, `AW_SMTP_FROM_EMAIL`, `AW_SMTP_FROM_NAME`,
`AW_SMTP_NOTIFICATION_TO`). `deploy/compose.yaml` geeft ze **alleen** aan de service
`email-worker`, als runtime-omgevingsvariabelen. Niet aan `web`, niet aan `api`, niet aan
`postgres` (die krijgt sinds F4.5 alleen zijn eigen wachtwoorden in plaats van heel
`deploy/.env`), en nooit als build-argument. Geen enkele SMTP-variabele begint met `VITE_`; de
websitebuild bevat er geen.

### 4.3 Wachtwoord invullen

Open `backend/.env` en/of `deploy/.env` in je editor en vul `SMTP_PASS=` / `AW_SMTP_PASS=` in
met het wachtwoord van de mailbox `info@autowascenter.be` (hPanel → E-mails → beheren). Plak het
nergens anders. Bevat het wachtwoord `#`, spaties of aanhalingstekens, zet het dan tussen enkele
aanhalingstekens.

## 5. Controleren

```powershell
cd backend
npm run email:verify                  # verbinding + TLS + login, verstuurt niets
npm run email:verify -- --send-test   # één testbericht, uitsluitend naar SMTP_NOTIFICATION_TO
```

Uitvoer: alleen of elke stap gelukt is en een korte foutcode (`EAUTH_535`, `ESOCKET`,
`ETIMEDOUT`, …), nooit gebruikersnaam, wachtwoord of de tekst van de server. Exit-code `2` =
configuratie onvolledig (de ontbrekende **namen** worden getoond), `1` = SMTP-fout.

In Docker:

```powershell
docker compose -f deploy/compose.yaml -f deploy/compose.local.yaml run --rm email-worker node src/scripts/email-verify.ts
```

## 6. Worker

- Start lokaal: `cd backend; npm run email:worker`. In Docker: service `email-worker` (zelfde
  image als de API, ander commando; niet-root `node`, read-only, `cap_drop: ALL`,
  `no-new-privileges`, alleen netwerk `internal`, geen poorten).
- Elke `EMAIL_WORKER_POLL_SECONDS` (10 s) claimt de worker tot 20 taken met
  `UPDATE … WHERE id IN (SELECT … FOR UPDATE SKIP LOCKED)`: meerdere workers nemen nooit dezelfde
  taak. Een geclaimde taak is 120 s vergrendeld; crasht de worker, dan neemt een volgende ronde
  ze over.
- **Message-ID** wordt bij het aanmaken van de taak vastgelegd (`<uuid@autowascenter.be>`) en
  bij elke poging hergebruikt: een herhaalde verzending na een crash is voor mailprogramma's
  dezelfde mail.
- **Back-off:** 60 s × 2^(poging−1), maximaal 6 uur, tot `EMAIL_MAX_ATTEMPTS` (10, ±17 uur in
  totaal). Permanente fouten (SMTP 5xx, ongeldig adres) gaan meteen naar `failed`.
  Authenticatiefouten worden opnieuw geprobeerd (een gewijzigd wachtwoord kan hersteld worden).
- **Gezondheid:** na elke geslaagde ronde schrijft de worker `/tmp/email-worker.heartbeat`;
  de healthcheck eist een heartbeat jonger dan 60 s. Zonder volledige SMTP-configuratie
  verstuurt hij niets, logt elke 10 minuten `email.not_configured` (met alleen de namen van de
  ontbrekende variabelen) en blijft **unhealthy**. De taken wachten in de databank.
- **Logs** (JSON): `email.sent`, `email.failed_attempt` met `jobId`, `template`, `attempt`,
  `code`, `outcome`. Nooit adressen, namen, inhoud of credentials.
- De outbox bevat zelf geen persoonsgegevens of inhoud: de mail wordt bij verzending opgebouwd
  uit de aanvraag. Verwijdering van een aanvraag verwijdert ook haar taken (`ON DELETE CASCADE`).

## 7. SMTP-storing en beheer

Tijdens een storing blijven formulieren werken; taken staan op `pending` met een latere
`next_attempt_at`. Na herstel gaan ze vanzelf de deur uit. Overzicht:

```sql
SELECT status, template, count(*) FROM app.email_outbox GROUP BY 1, 2 ORDER BY 1, 2;
SELECT id, template, attempts, last_error, next_attempt_at FROM app.email_outbox
 WHERE status = 'failed' ORDER BY created_at DESC LIMIT 50;
```

Mislukte taken opnieuw proberen (na het oplossen van de oorzaak):

```sql
UPDATE app.email_outbox
   SET status = 'pending', attempts = 0, next_attempt_at = now(), last_error = NULL
 WHERE status = 'failed' AND created_at > now() - interval '7 days';
```

## 8. Bezorgbaarheid (SPF, DKIM, DMARC) — door jou te controleren

In F4.5 is **niets** aan DNS, MX, SPF, DKIM, DMARC of de Hostinger-account gewijzigd. Controleer
in hPanel (E-mails → domein → DNS / Deliverability):

- **MX** wijst naar Hostinger (`mx1.hostinger.com`, `mx2.hostinger.com`).
- **SPF**: één TXT-record `v=spf1 include:_spf.mail.hostinger.com ~all` (geen tweede SPF-record).
- **DKIM**: het `hostingermail-…._domainkey`-record dat hPanel aanbiedt, ingeschakeld.
- **DMARC**: TXT op `_dmarc.autowascenter.be`, om te beginnen `v=DMARC1; p=none; rua=mailto:…`,
  later `quarantine`.

Zonder geldige SPF/DKIM kunnen bevestigingen bij klanten in spam belanden. Pas records alleen aan
na een eigen beslissing.

## 9. Tests

`backend/test/email.test.ts` draait op een echte tijdelijke PostgreSQL-databank (minimale
app-rol) met een nep-transport en een nep-SMTP-server: outbox per formulier, geen mail bij
fouten/replays/honeypot/`PRICE_CHANGED`, inhoud en verplichte zinnen, Reply-To, escaping,
CRLF-injectie, storing en herstel, back-off, permanente fouten, maximum aan pogingen, overname na
crash met dezelfde Message-ID, `SKIP LOCKED`, geen geheimen in logs en foutmeldingen, geen AUTH
zonder STARTTLS op 587. Frontend: `src/test/public-forms.test.tsx`,
`src/test/booking-submit.test.tsx`, `src/test/booking-wizard.test.tsx`.
