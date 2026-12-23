# Back-up en herstel — PostgreSQL + media (F5.1)

Status: **handmatig** back-up- en hersteltestsysteem, getest op de lokale acceptatiestack.
Dit is **nog geen automatisch gepland back-upsysteem**: er is geen planning, geen externe opslag,
geen monitoring en geen bewaartermijn. Bewaartermijn, RPO en RTO worden in een volgende
operationele fase vastgelegd.

Code: `backend/ops/backup/` (`backup.ts`, `verify.ts`, `restore.ts`, `common.ts`, `cli.ts`).
Tests: `backend/test/backup.test.ts`. De code zit niet in het API-image (dat kopieert alleen
`backend/src`).

## 1. Architectuur

| Onderdeel | Waar | Gevonden in |
|---|---|---|
| Databank | service `postgres`, image `postgres:18.6-alpine`, databank `autowascenter_new`, bootstrapgebruiker `aw_new_owner`; rollen `aw_new_migrator` (DDL) en `aw_new_app` (DML) uit `deploy/postgres/init/01-roles.sh` | `deploy/compose.yaml` |
| Databankvolume | `<project>_postgres_data` op `/var/lib/postgresql` | idem |
| Media | volume `<project>_media_data`, alleen in `api` gemount op `/data/media` (`MEDIA_ROOT`); structuur `assets/<storage_key>/{thumb,standard,large}.webp` en `tmp/` | `deploy/compose.yaml`, `backend/src/media/storage.ts` |
| Verwijzingen | `app.media_assets.storage_key` + `app.media_asset_variants (variant, bytes)` | `backend/src/db/schema/content.ts` |
| Schrijvers | `api` (databank + media), `email-worker` (databank; in de acceptatiestack uitgeschakeld), eenmalige `migrate`/`media-cleanup`-runs. `web` schrijft niets (leest via de API) | `deploy/compose.yaml` |

Voor de acceptatiestack is `<project>` = `autowascenter-acceptance`, voor de lokale
ontwikkelstack `autowascenter-new`. Het hulpmiddel zoekt containers en volumes **op de
Compose-labels** van het opgegeven project; het veronderstelt geen namen.

## 2. Wat een back-up bevat

Elke back-up is één map `<project>-<UTC-tijd>` (bv. `autowascenter-acceptance-20261223T232254Z`):

| Bestand | Inhoud |
|---|---|
| `db.dump` | `pg_dump -Fc` (custom format) van de volledige databank: alle schema's (`app`, `drizzle`, `public`), tabellen, gegevens, constraints, indexen, triggers, functies, sequences, eigenaars en rechten. Herstelbaar met `pg_restore` |
| `media.tar` | tar van de **volledige** volumewortel (`assets/` en `tmp/`), met mapstructuur, eigenaar (uid/gid), rechten en tijdstempels |
| `media-files.txt` | per bestand: SHA-256, uid, gid, modus, grootte, pad (alleen UUID's en variantnamen, geen persoonsgegevens) |
| `manifest.json` | formaat, `complete: true`, start- en eindtijd (UTC), project, containers, images (Postgres en API), mediavolume en mountpad, gestopte services, Git-commit (+ of er niet-gecommitte wijzigingen waren), PostgreSQL-versie en majorversie, databank- en bootstrapgebruikersnaam, `pg_dump`-versie, **rijaantallen per tabel**, aantal mediabestanden en bytes, controle van de mediaverwijzingen, grootte en SHA-256 van elk databestand |
| `SHA256SUMS` | SHA-256 van `manifest.json`, `db.dump`, `media.tar`, `media-files.txt` (formaat van `sha256sum`) |

Niet in de back-up: wachtwoorden en rolhashes (geen `pg_dumpall --globals`). De rollen maakt het
initscript bij een nieuwe databank opnieuw aan, met nieuwe wachtwoorden.

## 3. Een handmatige back-up maken

Voorwaarden: Docker, Node ≥ 22.18 op de machine, de stack draait (minstens `postgres`).

```powershell
cd F:\repo_autowascenter_nieuw\backend
npm run backup -- --project autowascenter-acceptance            # standaardmap
npm run backup -- --project autowascenter-acceptance --out D:\aw-backups
```

Verloop:

1. Zoekt de draaiende `postgres`-container en het `media_data`-volume van het project. Weigert als
   een van beide ontbreekt, en weigert als er een andere draaiende service van het project is
   (bv. een `migrate`-run): die eerst laten eindigen.
2. Maakt `.<naam>.partial` aan; bestaat de map of de eindmap al, dan stopt het (er wordt nooit
   iets overschreven).
3. Stopt de schrijvers `api` en `email-worker` (`docker stop`, niet verwijderen). PostgreSQL blijft
   draaien. De website blijft bereikbaar maar toont tijdens de back-up de melding dat de catalogus
   niet beschikbaar is.
4. Telt alle rijen, leest de mediaverwijzingen, maakt de dump, de bestandslijst en het archief
   (volume **alleen-lezen** gemount, container zonder netwerk), en telt de rijen opnieuw: zijn ze
   veranderd, dan wordt de back-up geweigerd (`INCONSISTENT`).
5. Start **altijd** opnieuw wat het stopte, ook na een fout.
6. Schrijft manifest en checksums, **verifieert** de bundel (§4) en geeft pas dan de map haar
   eindnaam. Bij elke fout wordt de `.partial`-map verwijderd; er blijft dus nooit een halve
   back-up achter.

Wachtwoorden: elk databankcommando loopt als `docker exec … sh -c` en leest `$POSTGRES_PASSWORD`
**binnen** de container. Het hulpmiddel leest geen `.env`-bestand en geen wachtwoord verschijnt in
een argument, een log of de bundel.

Uitvoer: alleen technische samenvattingen (aantallen, bytes, checksums). Exitcode 0 = geverifieerde
back-up; 1 = mislukt (`FAILED <CODE>: …`); 3 = back-up geldig maar een gestopte container kon niet
herstart worden (meteen nakijken).

## 4. Integriteitscontrole

```powershell
npm run backup:verify -- --bundle C:\Users\<gebruiker>\autowascenter-backups\autowascenter-acceptance\<map>
```

Controleert, en weigert bij de eerste fout:

1. alle vijf bestanden bestaan (`MISSING_FILE`);
2. het manifest is volledig en `complete: true` (`INCOMPLETE_MANIFEST`);
3. de SHA-256 van elk bestand klopt met `SHA256SUMS` én met het manifest, inclusief grootte
   (`CHECKSUM_MISMATCH`);
4. `db.dump` begint met `PGDMP` en `pg_restore --list` (zelfde Postgres-image, zonder netwerk) leest
   het archief; het aantal `TABLE DATA`-items is gelijk aan het aantal tabellen in het manifest en
   schema `app` is aanwezig (`INVALID_DUMP`);
5. `media.tar` bevat precies de bestanden uit `media-files.txt`, en aantallen en bytes kloppen met
   het manifest (`MEDIA_MISMATCH`);
6. bij de back-up ontbrak geen enkel bestand waarnaar de databank verwijst, en geen grootte week af.

Een back-up die hier niet slaagt, is geen back-up.

## 5. Geïsoleerde hersteltest

```powershell
npm run backup:restore-test -- --bundle <bundelmap>                # met API-controle
npm run backup:restore-test -- --bundle <bundelmap> --no-api       # alleen databank en media
```

Alles wat de test aanmaakt krijgt één gegenereerde id `awrt-<utc>-<random>` in de naam en het
label `aw.restore-test=<id>`:

- netwerk `<id>-net` met `--internal` (geen verkeer naar buiten, geen hostpoort, geen Caddy);
- nieuwe volumes `<id>-pgdata` en `<id>-media` (bestaande volumes zijn nooit een doel; bestaat een
  van de namen al, dan stopt de test met `TARGET_EXISTS`);
- container `<id>-postgres` met het Postgres-image uit het manifest en het initscript van het
  project, met **nieuwe willekeurige wachtwoorden** in een tijdelijk bestand (0600) dat na de test
  verwijderd wordt;
- container `<id>-api` met het API-image uit het manifest (read-only, zonder capabilities).

Stappen en controles:

1. de bundel slaagt voor §4;
2. dezelfde PostgreSQL-majorversie; databank en mediavolume zijn leeg (`TARGET_NOT_EMPTY`);
3. `pg_restore --exit-on-error --single-transaction` eindigt zonder fouten;
4. schema's `app` en `drizzle` bestaan en **elke tabel heeft hetzelfde aantal rijen** als in het
   manifest;
5. `media.tar` wordt uitgepakt; per bestand zijn SHA-256, eigenaar, modus en grootte identiek aan
   `media-files.txt`;
6. elke verwijzing uit de herstelde databank wijst naar een aanwezig bestand van de juiste grootte,
   en de verwijzingscontrole is identiek aan die van de back-up;
7. de API start tegen de herstelde databank en het herstelde volume:
   - `/health/ready` geeft 200;
   - de **eigen opslagmodule van de API** (`LocalMediaStorage.readVariant`, dezelfde code die elke
     mediarespons levert) leest elke variant, byte-identiek;
   - zoals hersteld: gepubliceerde foto's geven 200, niet-gepubliceerde geven **404** (de
     publicatieregel is mee hersteld);
   - daarna, **alleen in de tijdelijke kopie**, worden de items van actieve foto's gepubliceerd en
     moet elke media-URL 200 `image/webp` geven, byte-identiek aan het bestand; een onbekende id
     geeft 404;
8. opruimen: alleen de containers, het netwerk en de volumes van deze run, en alleen na controle
   van het label. Nooit `prune`, nooit een bestaand volume.

Het rapport (alleen aantallen en controles, geen persoonsgegevens) komt in
`<backupmap>\<project>\restore-reports\`, ook als de test mislukt.

## 6. Locatie en beveiliging

- Standaard: `%USERPROFILE%\autowascenter-backups\<project>\` (Linux: `~/autowascenter-backups/`),
  buiten de repository en buiten elk Docker-volume. Een `--out` binnen de repository wordt
  geweigerd (`DESTINATION_IN_REPOSITORY`).
- Rechten: op Windows zet het hulpmiddel op de hoofdmap een ACL zonder overerving met **alleen de
  huidige gebruiker** (volledig beheer); op Linux/macOS mode `0700` voor mappen en `0600` voor
  bestanden.
- `.gitignore` sluit `autowascenter-backups/`, `*.dump`, `*.partial/`, `media.tar`,
  `media-files.txt` en `restore-reports/` uit.
- **Encryptie: de lokale back-ups zijn NIET versleuteld.** `gpg` is op deze pc beschikbaar (Git
  for Windows), maar er bestaat nog geen sleutelpaar van de eigenaar en geen afspraak over
  sleutelbeheer; een wachtwoord of sleutel in de repository is uitgesloten. Daarom: **een back-up
  mag deze pc niet verlaten** (geen cloud, geen USB-stick, geen e-mail) tot een volgende fase
  versleuteling met de publieke sleutel van de eigenaar (`gpg --encrypt -r …`) en externe opslag
  vastlegt.
- Een back-up bevat klantgegevens (namen, e-mail, telefoon, adressen, aanvragen) en foto's.
  Behandel hem als productiegegevens. Verwijder oude test-back-ups zelf; er is nog geen
  bewaartermijn.

## 7. Herstellen naar een nieuwe omgeving (toekomstige procedure)

Nog niet uitgevoerd op een server. Bedoelde volgorde, altijd naar een **nieuwe, lege** omgeving:

1. Verplichte veiligheidscontroles (§8).
2. `npm run backup:verify -- --bundle <map>` en een geslaagde `restore-test` van dezelfde bundel.
3. Nieuw Compose-project met nieuwe volumes en eigen `.env` (nieuwe wachtwoorden):
   `docker compose -p <nieuw> --env-file <env> -f deploy/compose.yaml up -d postgres`; wachten
   tot `healthy` (het initscript maakt de rollen).
4. Databank: `docker exec -i <nieuw>-postgres-1 sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" pg_restore -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" --exit-on-error --single-transaction' < db.dump`.
   **Geen** `migrate` vóór de restore (de dump bevat het schema en de migratietabel).
5. Media: `docker run --rm -i --network none -v <nieuw>_media_data:/data/media postgres:18.6-alpine tar -xpf - -C /data/media < media.tar`.
6. Rijaantallen vergelijken met `manifest.json`, daarna `api` en `web` starten en
   `/health/ready` en de galerij controleren.
7. Pas daarna verkeer omleiden. Nooit herstellen over een bestaande databank of een bestaand
   volume.

## 8. Verplichte controles vóór elke herstelactie

- De bundel slaagt voor `verify` en de hersteltest van **dezelfde** bundel is geslaagd.
- Het doel is aantoonbaar nieuw en leeg (nieuw projectnaam, nieuwe volumes); nooit
  `autowascenter` (oude productie) of een draaiend project.
- Geen `docker compose down -v`, geen `docker volume rm` van bestaande volumes, geen `prune`.
- Dezelfde PostgreSQL-majorversie als in het manifest.
- Toestemming van de eigenaar voor elke herstelactie buiten een tijdelijke testomgeving.

## 9. Fouten herkennen

| Code | Betekenis |
|---|---|
| `MISSING_DATABASE_CONTAINER` / `MISSING_MEDIA_VOLUME` | project niet gestart, verkeerde projectnaam of volume ontbreekt |
| `UNEXPECTED_WRITER` | een andere service van het project draait (bv. `migrate`) |
| `FORBIDDEN_PROJECT` / `DESTINATION_IN_REPOSITORY` | beveiliging: oude productieprojectnaam of map in de repository |
| `DESTINATION_EXISTS` | er bestaat al een back-up met die naam; niets overschreven |
| `STOP_FAILED`, `DUMP_FAILED`, `MEDIA_ARCHIVE_FAILED` | stap mislukt; partial verwijderd, schrijvers herstart |
| `INCONSISTENT` | gegevens veranderden tijdens de back-up; opnieuw proberen |
| `MISSING_FILE`, `INCOMPLETE_MANIFEST`, `CHECKSUM_MISMATCH`, `INVALID_DUMP`, `MEDIA_MISMATCH` | bundel onvolledig of beschadigd: niet gebruiken |
| `TARGET_EXISTS`, `TARGET_NOT_EMPTY`, `VERSION_MISMATCH` | hersteltest weigert een bestaand, niet-leeg of verkeerd doel |
| `RESTORE_FAILED`, `RESTORE_MISMATCH`, `API_CHECK_FAILED` | herstel of controle mislukt; zie het rapport in `restore-reports` |

## 10. Beperkingen

- Handmatig: geen planning, geen externe kopie, geen monitoring of melding bij mislukking.
- Niet versleuteld (§6).
- Korte onderbreking: `api` (en `email-worker`) zijn tijdens de back-up gestopt (enkele seconden
  bij de huidige gegevens).
- Alleen getest op de lokale acceptatiestack (Windows, Docker Desktop). Niet op de VPS uitgevoerd.
- Het mediavolume en de databank worden **samen** geback-upt; een databankdump alleen is
  onvoldoende (`docs/MEDIA_STORAGE.md` §8).
- Bewaartermijn, RPO en RTO zijn nog niet bepaald.

## 11. Uitgevoerde test (F5.1, 24 december 2026, acceptatiestack)

Zie `docs/ACCEPTANCE_TEST_REPORT.md` §9 voor de resultaten.
