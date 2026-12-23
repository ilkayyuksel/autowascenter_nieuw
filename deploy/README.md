# Deploy — nieuwe Autowascenter-stack

Deze map bevat de Docker-configuratie van de **nieuwe** website. Ze draait later op dezelfde
Contabo VPS (`62.171.143.194`) als de huidige productie, maar is daar volledig van gescheiden.

| Bestand | Doel |
|---|---|
| `web.Dockerfile` | Multi-stage image: Bun installeert (`bun.lock`), Vite bouwt met `NITRO_PRESET=node-server`, runtime is Node 22 met alleen `.output/` als non-root `node` |
| `api.Dockerfile` | Fastify-API (F2.3): Node 22 draait de TypeScript-bronnen rechtstreeks, alleen productie-dependencies, non-root `node`. Hetzelfde image voert ook migraties en de seed uit |
| `compose.yaml` | Basis. Compose-project **`autowascenter-new`**, alleen een privaat netwerk, **geen hostpoorten** |
| `compose.local.yaml` | Overlay voor een lokale test op je pc: website `127.0.0.1:3100`, API `127.0.0.1:3101`, databank `127.0.0.1:55432` |
| `compose.ingress.yaml` | Overlay voor later op de VPS: koppelt `web` aan het netwerk van de bestaande Caddy (naam uit de serverinventaris, `CADDY_NETWORK`) |

## Scheiding van de bestaande productie

- De bestaande stack heet `autowascenter` (zie `C:\Users\ilkay\Documents\autowascenter\deploy\docker-compose.yml`).
  Alles hier krijgt het voorvoegsel `autowascenter-new`: containers `autowascenter-new-web-1`,
  netwerk `autowascenter-new_internal`, image `autowascenter-new-web:local`, en de volumes
  `autowascenter-new_postgres_data` en `autowascenter-new_media_data` (F4.11: geüploade galerijfoto's,
  alleen in `api` op `/data/media`). Er wordt **geen** bestaand volume, netwerk of databank hergebruikt
  (ook niet `autowascenter_uploads_data` van de oude stack).
- Back-up: het media-volume hoort samen met de databank geback-upt te worden; een databankdump alleen
  mist de foto's. Handmatig hulpmiddel met verificatie en geïsoleerde hersteltest (F5.1):
  `docs/OPERATIONS_BACKUP_RESTORE.md`. Gebruik nooit `docker compose down -v`.
- Er wordt **geen tweede Caddy** gestart. De bestaande Caddy blijft de enige container op 80/443.
- `web`, `api` en `postgres` (en later `backup`) publiceren op de server **geen** hostpoort.
- Hardening van elke container: `read_only`, `tmpfs: /tmp`, `cap_drop: ALL`, `no-new-privileges`, non-root.

## Lokaal testen (zonder DNS, Caddy of certificaat)

Vereist Docker Desktop. Vanuit de root van de repository:

```powershell
# eenmalig: deploy/.env aanmaken vanuit deploy/.env.example met eigen, lange wachtwoorden
docker compose -f deploy/compose.yaml -f deploy/compose.local.yaml up -d --build
# migraties en catalogusseed: expliciet, nooit automatisch bij het starten van de API
docker compose -f deploy/compose.yaml -f deploy/compose.local.yaml run --rm migrate
docker compose -f deploy/compose.yaml -f deploy/compose.local.yaml run --rm migrate node src/scripts/seed.ts
# open http://127.0.0.1:3100            (website)
# curl http://127.0.0.1:3101/health/ready (API)
docker compose -f deploy/compose.yaml -f deploy/compose.local.yaml ps
docker compose -f deploy/compose.yaml -f deploy/compose.local.yaml down     # nooit "down -v"
```

**E-mail (F4.5).** De service `email-worker` verstuurt de mails uit `app.email_outbox` via
Hostinger SMTP. Vul daarvoor `AW_SMTP_PASS` (en zo nodig de andere `AW_SMTP_*`) in
`deploy/.env` in; alleen deze service krijgt ze. Zonder wachtwoord verstuurt hij niets en blijft
hij `unhealthy`; de formulieren werken wel en de mails wachten in de databank. Controle zonder
klanten te mailen:

```powershell
docker compose -f deploy/compose.yaml -f deploy/compose.local.yaml run --rm email-worker node src/scripts/email-verify.ts
```

Zie `docs/EMAIL_CONFIGURATION.md`.

De poorten zijn aan `127.0.0.1` gebonden: alleen bereikbaar vanaf je eigen pc. De API verbindt
als `aw_new_app` (alleen DML); `migrate` gebruikt `aw_new_migrator` en staat in het profiel
`tools`, zodat `up` hem nooit start.

**Acceptatietest (F4.13).** `compose.acceptance.yaml` start een volledig gescheiden kopie
(project `autowascenter-acceptance`, poorten 3200/3201/55433, eigen volumes en images, geen
e-mailworker) met `deploy/.env.acceptance` (door Git genegeerd). Gebruik altijd `-p
autowascenter-acceptance` en controleer eerst met `config`; de exacte commando's staan bovenaan
het bestand en in `docs/ACCEPTANCE_TEST_REPORT.md`.

Zonder Docker:

```powershell
bun install --frozen-lockfile
bun run build:node        # NITRO_PRESET=node-server vite build
$env:PORT=3100; bun run start
```

## Later op de VPS (niet in F1)

1. De serverinventaris uitvoeren (hieronder) en de **echte** naam van het Caddy-netwerk overnemen.
2. Beslissen hoe Caddy de nieuwe containers bereikt. **Let op:** in de huidige productiestack zitten
   Caddy, de oude API en de oude PostgreSQL samen op één netwerk (`internal` van project
   `autowascenter`). Een nieuwe container aan dát netwerk koppelen geeft hem netwerktoegang tot de
   oude databank. Veiliger is een apart ingress-netwerk waaraan alleen Caddy en de nieuwe `web`/`api`
   hangen. Dat vraagt een (goedgekeurde) wijziging aan de bestaande Caddy-container.
3. Een Caddy-route voor een testhost toevoegen: een aparte, expliciet goedgekeurde wijziging.

```sh
CADDY_NETWORK=<naam uit inventaris> docker compose -f deploy/compose.yaml -f deploy/compose.ingress.yaml config
```

## Serverinventaris (read-only)

Script: `ops/server-inventory-readonly.sh`. Het **leest alleen**: compose-projecten, containers,
mounts, volumes, netwerken, images, de Caddyfile van de draaiende Caddy, luisterende poorten,
firewallstatus, de oude repository-checkout, en het databaseschema met rijaantallen binnen
`BEGIN READ ONLY … ROLLBACK`. Waarden van omgevingsvariabelen en `.env` worden nooit getoond
(alleen namen); verbindingsstrings worden gemaskeerd. Het start, stopt, wijzigt of verwijdert niets.

### Vanaf een Windows-pc (PowerShell, ingebouwde OpenSSH)

Vervang `<gebruiker>` door je SSH-gebruiker op de VPS. Gebruik je een andere SSH-poort, voeg dan
`-P <poort>` toe aan `scp` en `-p <poort>` aan `ssh`.

```powershell
# 1. In de root van deze repository: script naar de server kopiëren
scp .\ops\server-inventory-readonly.sh <gebruiker>@62.171.143.194:/tmp/server-inventory-readonly.sh

# 2. Aanmelden op de server
ssh <gebruiker>@62.171.143.194
```

Op de server:

```sh
# 3. Uitvoeren (sudo is nodig voor docker en `ufw status`). Staat de oude repository niet in
#    /srv/autowascenter, geef dan het pad mee: sudo REPO=/pad/naar/autowascenter sh ...
sudo sh /tmp/server-inventory-readonly.sh > /tmp/inventory.txt 2>&1
exit
```

Terug op de pc:

```powershell
# 4. Resultaat ophalen (inventory*.txt staat in .gitignore en wordt dus nooit gecommit)
scp <gebruiker>@62.171.143.194:/tmp/inventory.txt .\inventory.txt

# 5. Tijdelijke bestanden op de server opruimen (het rapport beschrijft je infrastructuur)
ssh <gebruiker>@62.171.143.194 "rm /tmp/server-inventory-readonly.sh /tmp/inventory.txt"
```

Kijk `inventory.txt` na vóór je het deelt. Het bevat geen wachtwoorden, maar wel
containernamen, netwerknamen, de Caddyfile en rijaantallen.
