# Back-up en herstel — PostgreSQL + media, versleuteld (F5.1, F5.2)

Status: **handmatig**, **versleuteld** back-up- en hersteltestsysteem, getest op de lokale
acceptatiestack met een **wegwerp-testsleutel**. Dit is **nog geen automatisch gepland
back-upsysteem**: geen planning, geen externe opslag, geen monitoring, geen bewaartermijn.
Bewaartermijn, RPO en RTO worden in een volgende operationele fase vastgelegd.

> **De echte eigenaarssleutel bestaat nog niet.** Zolang de eigenaar het eigen sleutelpaar niet
> heeft aangemaakt, geconfigureerd en zelf een back-up heeft ontsleuteld (§6), is er **geen
> productieklare sleutelconfiguratie** en weigert `npm run backup` te starten
> (`ENCRYPTION_NOT_CONFIGURED`).

Code: `backend/ops/backup/` (`backup.ts`, `verify.ts`, `restore.ts` uit F5.1; `encrypt.ts`,
`pack.ts`, `config.ts` uit F5.2; `common.ts`, `cli.ts`). Tests: `backend/test/backup.test.ts`,
`backend/test/backup-encryption.test.ts`. De code zit niet in het API-image (dat kopieert alleen
`backend/src`).

## 1. Architectuur

| Onderdeel | Waar | Gevonden in |
|---|---|---|
| Databank | service `postgres`, image `postgres:18.6-alpine`, databank `autowascenter_new`, bootstrapgebruiker `aw_new_owner`; rollen `aw_new_migrator` (DDL) en `aw_new_app` (DML) uit `deploy/postgres/init/01-roles.sh` | `deploy/compose.yaml` |
| Databankvolume | `<project>_postgres_data` op `/var/lib/postgresql` | idem |
| Media | volume `<project>_media_data`, alleen in `api` gemount op `/data/media` (`MEDIA_ROOT`); structuur `assets/<storage_key>/{thumb,standard,large}.webp` en `tmp/` | `deploy/compose.yaml`, `backend/src/media/storage.ts` |
| Verwijzingen | `app.media_assets.storage_key` + `app.media_asset_variants (variant, bytes)` | `backend/src/db/schema/content.ts` |
| Schrijvers | `api` (databank + media), `email-worker` (databank; in de acceptatiestack uitgeschakeld), eenmalige `migrate`/`media-cleanup`-runs. `web` schrijft niets | `deploy/compose.yaml` |
| Versleuteling | GnuPG (OpenPGP), publieke sleutel van de eigenaar; op deze pc GnuPG 2.4.7 van Git for Windows (`C:\Program Files\Git\usr\bin\gpg.exe`) | F5.2 |

Containers en volumes worden gevonden **op de Compose-labels** van het opgegeven project
(`autowascenter-acceptance`, `autowascenter-new`); er worden geen namen verondersteld.

### 1.1 OpenPGP-architectuur (F5.2)

- **Asymmetrisch.** Een back-up wordt versleuteld met de **publieke** sleutel van de eigenaar. Alleen
  de bijbehorende **privésleutel** (beschermd met een sterke passphrase) kan hem ontsleutelen. De
  machine die back-ups maakt, heeft de privésleutel **niet nodig** en hoort hem niet te hebben.
- **De hele bundel.** Dump, media-archief, bestandslijst, manifest en checksums worden eerst
  samen gecontroleerd (F5.1), dan in één tar verpakt en als geheel versleuteld. Ook bestandsnamen,
  paden, aantallen en checksums zijn dus beschermd.
- **Methode.** `gpg --encrypt --recipient <fingerprint>` met `--compress-algo none`. GnuPG kiest
  het algoritme uit de sleutelvoorkeuren; met een standaardsleutel van GnuPG 2.4 (ed25519 +
  cv25519) is dat **AES-256 met AEAD (OCB)**, met integriteitscontrole (een gewijzigd bestand wordt
  bij ontsleutelen geweigerd). Een symmetrisch (wachtwoord-)pakket wordt bij controle geweigerd.
- **Ontvanger vast.** De configuratie bevat de **volledige fingerprint** (40 tekens); een
  e-mailadres, naam of korte id wordt geweigerd (`INVALID_RECIPIENT`). Daardoor is de
  `--trust-model always` van gpg veilig: er kan niet stil naar een andere sleutel versleuteld worden.
- **Wat waar staat:**

| Wat | Waar | Nooit |
|---|---|---|
| Publieke sleutel | GnuPG-sleutelring op de back-upmachine (eventueel een eigen `gpgHome` met alleen die sleutel) | — |
| Configuratie (fingerprint, gpg-pad, back-upmap) | `%USERPROFILE%\.autowascenter\backup-config.json`, buiten Git | geen privésleutel, geen passphrase (velden zoals `passphrase` worden geweigerd) |
| Privésleutel | sleutelring van de eigenaar op een vertrouwde pc **en** een offline kopie (USB in een kluis) | niet in Git, code, Docker-image, applicatievolume, `.env`, logs, terminaluitvoer, chat of Claude Code |
| Passphrase | alleen in het hoofd/de wachtwoordkluis van de eigenaar; gpg-agent vraagt ze via een venster (pinentry) | nergens opgeslagen; nooit via deze tool |

## 2. Wat een back-up bevat

Resultaat van `npm run backup`: in `<outRoot>\<project>\`

| Bestand | Inhoud |
|---|---|
| `<project>-<UTC>.tar.gpg` | OpenPGP-versleutelde tar met de vijf bundelbestanden hieronder |
| `<project>-<UTC>.tar.gpg.sha256` | SHA-256 van het versleutelde bestand (bevat geen gevoelige gegevens) |

Inhoud van de tar (de F5.1-bundel, ongewijzigd):

| Bestand | Inhoud |
|---|---|
| `db.dump` | `pg_dump -Fc` van de volledige databank: schema's, tabellen, gegevens, constraints, indexen, triggers, functies, sequences, eigenaars en rechten |
| `media.tar` | het **volledige** mediavolume (`assets/` en `tmp/`) met mapstructuur, eigenaar, rechten en tijdstempels |
| `media-files.txt` | per bestand: SHA-256, uid, gid, modus, grootte, pad |
| `manifest.json` | UTC-tijden, project, containers, images, mediavolume en mountpad, gestopte services, Git-commit, PostgreSQL-(major)versie, databank, `pg_dump`-versie, **rijaantallen per tabel**, mediabestanden en bytes, controle van de mediaverwijzingen, grootte en SHA-256 per bestand |
| `SHA256SUMS` | SHA-256 van de vier andere bestanden |

Niet in de back-up: wachtwoorden en rolhashes. De rollen maakt het initscript bij een nieuwe
databank opnieuw aan, met nieuwe wachtwoorden.

## 3. Een versleutelde back-up maken

Voorwaarden: Docker, Node ≥ 22.18, GnuPG, de stack draait (minstens `postgres`), en een geldige
configuratie met de publieke sleutel (§6).

```powershell
cd F:\repo_autowascenter_nieuw\backend
npm run backup:key-check                                       # sleutel aanwezig en bruikbaar?
npm run backup -- --project autowascenter-acceptance           # [--config <bestand>]
```

Verloop:

1. **Eerst de sleutel**: GnuPG start, de fingerprint staat in de sleutelring, de sleutel is niet
   ingetrokken of verlopen en kan versleutelen. Anders stopt alles, vóór er iets gestopt of
   geschreven is (`PUBLIC_KEY_MISSING`, `PUBLIC_KEY_UNUSABLE`, `INVALID_RECIPIENT`,
   `ENCRYPTION_NOT_CONFIGURED`). Bestaat het doelbestand al: `DESTINATION_EXISTS`.
2. F5.1-back-up in een privé tussenmap `<outRoot>\.staging-…` (alleen de huidige gebruiker):
   containers zoeken, `api`/`email-worker` stoppen (PostgreSQL blijft draaien), rijen tellen, dump,
   bestandslijst, archief, opnieuw tellen (`INCONSISTENT` als er iets veranderde), schrijvers
   **altijd** herstarten, manifest en checksums, **volledige verificatie** (§4.1).
3. Verpakken in één tar en versleutelen naar een `.partial`-bestand. Gecontroleerd: gpg eindigde
   zonder fout, het resultaat is groter dan de klare tekst, het is een intact OpenPGP-bericht met
   uitsluitend de geconfigureerde sleutel als ontvanger, integriteitsbeschermd, zonder klare tekst.
4. Pas dan krijgt het bestand zijn eindnaam (via een hard link die faalt als de naam bestaat: nooit
   overschrijven) en wordt `.sha256` geschreven.
5. De tussenmap met de onversleutelde bundel wordt **altijd** verwijderd, ook na een fout. Er wordt
   nooit een onversleutelde back-up bewaard; er bestaat geen optie of terugval daarvoor.

Exitcode 0 = versleutelde, vooraf geverifieerde back-up; 1 = mislukt (`FAILED <CODE>: …`, zonder
sleutel- of persoonsgegevens); 3 = back-up geldig maar een gestopte container kon niet herstart
worden.

## 4. Controleren

### 4.1 Zonder privésleutel (op elke machine met de publieke sleutel)

```powershell
npm run backup:verify -- --encrypted <bestand.tar.gpg>
```

`.sha256` klopt, het bestand is een intact OpenPGP-bericht voor de geconfigureerde sleutel
(geen wachtwoordpakket, geen klare tekst). De inhoud is hiermee **niet** gecontroleerd.

### 4.2 Met ontsleuteling (alleen de eigenaar)

```powershell
npm run backup:verify -- --encrypted <bestand.tar.gpg> --decrypt
```

GnuPG vraagt de passphrase in een venster. Daarna de volledige F5.1-controle: alle vijf
bestanden, manifest volledig, SHA-256 van elk bestand, `pg_restore --list` (aantal tabellen),
`media.tar` = bestandslijst, geen ontbrekende mediabestanden. De ontsleutelde kopie staat alleen in
een privé tijdelijke map en wordt daarna verwijderd.

### 4.3 Onversleutelde F5.1-bundels

`npm run backup:verify -- --bundle <map>` en `npm run backup:restore-test -- --bundle <map>`
blijven werken voor de bestaande onversleutelde mappen (§9).

## 5. Geïsoleerde hersteltest

```powershell
npm run backup:restore-test -- --encrypted <bestand.tar.gpg>               # met API-controle
npm run backup:restore-test -- --encrypted <bestand.tar.gpg> --no-api
```

1. Controle van het versleutelde bestand (§4.1).
2. Sleutelcontrole: is er een privésleutel (`MISSING_PRIVATE_KEY`) en hoort die bij deze back-up
   (`WRONG_PRIVATE_KEY`)?
3. Ontsleutelen naar `<outRoot>\.decrypt-…` (alleen de huidige gebruiker). Geweigerd bij een
   verkeerde passphrase (`WRONG_PASSPHRASE`), geannuleerde invoer (`PASSPHRASE_CANCELLED`) of een
   beschadigd/gewijzigd bestand (`CORRUPT_BACKUP`, de integriteitscontrole van OpenPGP).
4. Strikt uitpakken: alleen de vijf bundelbestanden, alleen gewone bestanden, geen paden of links
   (`INVALID_ARCHIVE`).
5. De F5.1-hersteltest (ongewijzigd), in uitsluitend eigen resources met id `awrt-<utc>-<random>`
   en label `aw.restore-test`: `--internal` netwerk zonder hostpoort, nieuwe volumes, nieuwe
   PostgreSQL van dezelfde majorversie met het initscript en willekeurige wachtwoorden.
   - verificatie van de bundel (checksums, manifest, dump, media);
   - lege doelen (`TARGET_NOT_EMPTY`), bestaande namen geweigerd (`TARGET_EXISTS`);
   - `pg_restore --exit-on-error --single-transaction`;
   - zelfde rijaantallen per tabel, schema's `app` en `drizzle`;
   - media: SHA-256, eigenaar en modus per bestand gelijk; alle verwijzingen aanwezig;
   - API tegen het herstel: `/health/ready` 200, opslagmodule leest alle varianten byte-identiek,
     niet-gepubliceerde foto's 404, na publiceren **alleen in de tijdelijke kopie** alle media-URL's
     200 en byte-identiek, onbekende id 404.
6. Opruimen: alleen de eigen `awrt-*`-resources (na labelcontrole) en de ontsleutelde kopie.

Rapport (alleen aantallen en controles): `<outRoot>\<project>\restore-reports\`, ook bij een fout.
Een herstel naar de bestaande acceptatie- of productieomgeving gebeurt **nooit** automatisch.

## 6. Sleutel instellen — door de eigenaar zelf

Claude Code maakt, vraagt of bewaart de echte sleutel of passphrase niet. De eigenaar voert dit
zelf uit, bij voorkeur op een vertrouwde eigen pc, in **Git Bash** (die gebruikt dezelfde gpg):

```bash
# 1. Sleutelpaar: ed25519 (ondertekenen) + cv25519 (versleutelen). gpg vraagt de passphrase in
#    een venster: kies een lange, unieke zin en bewaar ze in een wachtwoordkluis.
gpg --quick-generate-key "Autowascenter back-up <e-mailadres eigenaar>" default default never

# 2. Fingerprint controleren (40 tekens; noteer ze)
gpg --fingerprint "Autowascenter back-up"

# 3. Publieke sleutel exporteren (mag gedeeld worden met de back-upmachine)
gpg --armor --export <FINGERPRINT> > autowascenter-backup-public.asc

# 5. Privésleutel en intrekkingscertificaat naar een OFFLINE medium (bv. USB-stick E:)
gpg --armor --export-secret-keys <FINGERPRINT> > /e/autowascenter-backup-PRIVATE.asc
cp ~/.gnupg/openpgp-revocs.d/<FINGERPRINT>.rev /e/
```

4. Configuratie op de back-upmachine, buiten Git, in
   `%USERPROFILE%\.autowascenter\backup-config.json` (voorbeeld:
   `backend/ops/backup/backup-config.example.json`):

```json
{
  "encryption": "required",
  "gpg": "C:\\Program Files\\Git\\usr\\bin\\gpg.exe",
  "gpgPathStyle": "msys",
  "gpgHome": null,
  "recipient": "<40 tekens fingerprint>",
  "outRoot": "C:\\Users\\<gebruiker>\\autowascenter-backups"
}
```

   - `gpgHome: null` = de standaard sleutelring (`~/.gnupg`). Wie de back-upmachine strikt zonder
     privésleutel wil, importeert alleen de publieke sleutel in een aparte map
     (`gpg --homedir /c/Users/<gebruiker>/.autowascenter/gnupg-public --import autowascenter-backup-public.asc`)
     en zet die map in `gpgHome`. Ontsleutelen gebeurt dan met een tweede configuratie zonder
     `gpgHome` (`--config <bestand>`) op de pc met de privésleutel.
   - `gpgPathStyle: "msys"` is nodig voor de gpg van Git for Windows (die geen `C:\`-paden voor
     zijn agent aanvaardt); voor een andere gpg `"native"`.
   - `encryption` moet `"required"` zijn; elke andere waarde wordt geweigerd.

6. Testen:

```powershell
npm run backup:key-check
npm run backup -- --project autowascenter-acceptance
npm run backup:verify -- --encrypted <bestand.tar.gpg> --decrypt         # passphrase in venster
npm run backup:restore-test -- --encrypted <bestand.tar.gpg>
```

Pas wanneer de eigenaar dit met de eigen sleutel met succes heeft uitgevoerd, is de sleutelconfiguratie
klaar voor gebruik.

**Alleen voor tests:** `--passphrase-file <bestand>` laat gpg de passphrase uit een bestand lezen
(loopback). Dat is uitsluitend bedoeld voor geautomatiseerde tests met een **wegwerpsleutel**;
gebruik het nooit met de echte sleutel. Een passphrasebestand in de repository wordt geweigerd.

## 7. Verlies of diefstal van de privésleutel

- **Verlies:** zonder privésleutel (of zonder passphrase) is een versleutelde back-up **niet meer
  te herstellen**. Niemand, ook Claude Code niet, kan dat omzeilen. Daarom: offline kopie van de
  privésleutel op een apart medium op een andere plek, passphrase in een wachtwoordkluis, en de
  offline kopie jaarlijks testen met `verify --decrypt`.
- Bij verlies: meteen een **nieuw** sleutelpaar maken (§6), de configuratie op de nieuwe
  fingerprint zetten en meteen een nieuwe back-up maken. Oudere back-ups zijn dan verloren.
- **Diefstal of vermoeden van misbruik:** het intrekkingscertificaat importeren
  (`gpg --import <FINGERPRINT>.rev`), een nieuw sleutelpaar maken, de configuratie aanpassen, een
  nieuwe back-up maken, en beslissen wat met oude back-ups gebeurt (wie het bestand én de sleutel
  heeft, kan ze lezen).

## 8. Waarom nooit onversleuteld extern

Een back-up bevat alle klantgegevens (namen, e-mail, telefoon, adressen, aanvragen) en foto's.
Een onversleutelde kopie op een cloudopslag, USB-stick of in een e-mail is bij verlies of inbraak
een datalek. Alleen het versleutelde `.tar.gpg` (met `.sha256`) mag later naar externe opslag, en
alleen nadat de eigenaar de eigen sleutel heeft ingesteld en getest. Externe opslag zelf is nog
niet ingericht.

## 9. Bestaande onversleutelde back-ups (F5.1)

In `C:\Users\ilkay\autowascenter-backups\autowascenter-acceptance\` staan twee **onversleutelde**
test-back-ups uit F5.1 (`autowascenter-acceptance-20261223T232254Z` en `…T232809Z`, plus
`restore-reports`). Ze bevatten gegevens van de acceptatieomgeving en zijn bewust **niet**
gemigreerd, hernoemd, gewijzigd of verwijderd.

- Ze mogen **alleen op deze beveiligde pc** blijven (map met rechten voor de huidige gebruiker).
- Ze mogen **niet** naar externe opslag, USB of cloud gekopieerd worden.
- De eigenaar kan ze op eigen beslissing verwijderen; Claude Code doet dat niet.
- `verify --bundle` en `restore-test --bundle` werken er nog op.

## 10. Herstellen naar een nieuwe omgeving (toekomstige procedure)

Nog niet uitgevoerd op een server. Altijd naar een **nieuwe, lege** omgeving:

1. Verplichte controles (§11).
2. `verify --encrypted … --decrypt` en een geslaagde `restore-test` van **dezelfde** back-up.
3. Ontsleutelen door de eigenaar naar een privémap
   (`gpg --output bundle.tar --decrypt <bestand.tar.gpg>`, dan `tar -xf bundle.tar` in een lege map),
   en `verify --bundle <map>`.
4. Nieuw Compose-project met nieuwe volumes en eigen `.env`, alleen `postgres` starten tot
   `healthy` (het initscript maakt de rollen).
5. Databank: `docker exec -i <nieuw>-postgres-1 sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" pg_restore -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" --exit-on-error --single-transaction' < db.dump`
   (geen `migrate` vooraf).
6. Media: `docker run --rm -i --network none -v <nieuw>_media_data:/data/media postgres:18.6-alpine tar -xpf - -C /data/media < media.tar`.
7. Rijaantallen vergelijken met `manifest.json`, `api` en `web` starten, `/health/ready` en galerij
   controleren; daarna de ontsleutelde kopie verwijderen. Pas dan verkeer omleiden.

## 11. Verplichte controles vóór elke herstelactie

- Het bestand slaagt voor `verify --encrypted --decrypt` en de hersteltest van **dezelfde** back-up
  is geslaagd.
- Het doel is aantoonbaar nieuw en leeg; nooit `autowascenter` (oude productie) of een draaiend
  project. Geen `docker compose down -v`, geen `docker volume rm` van bestaande volumes, geen
  `prune`.
- Dezelfde PostgreSQL-majorversie als in het manifest.
- Toestemming van de eigenaar voor elke herstelactie buiten een tijdelijke testomgeving.
- De ontsleutelde kopie wordt na afloop verwijderd.

## 12. Locatie en beveiliging

- Standaard `%USERPROFILE%\autowascenter-backups\<project>\` (`outRoot` in de configuratie),
  buiten de repository en buiten elk Docker-volume; een map binnen de repository wordt geweigerd.
- Op Windows zet het hulpmiddel op `outRoot` een ACL zonder overerving met alleen de huidige
  gebruiker; op Linux/macOS `0700`/`0600`. Tussen- en ontsleutelmappen staan onder `outRoot`.
- `.gitignore` sluit back-ups, dumps, archieven, `*.gpg`, `*.asc`, `*.key`, `*.pgp` en
  `backup-config.json` uit.
- Verwijderen van de onversleutelde tussenbestanden gebeurt met een gewone verwijderactie. Op een
  SSD is dat geen gegarandeerde fysieke wissing; volledige schijfversleuteling (BitLocker) op de
  back-upmachine wordt aangeraden.

## 13. Fouten herkennen

| Code | Betekenis |
|---|---|
| `ENCRYPTION_NOT_CONFIGURED`, `CONFIG_INVALID` | geen of ongeldige configuratie (§6) |
| `GPG_UNAVAILABLE` | gpg niet gevonden of start niet |
| `INVALID_RECIPIENT` | geen volledige fingerprint, of niet die van de hoofdsleutel |
| `PUBLIC_KEY_MISSING`, `PUBLIC_KEY_UNUSABLE` | publieke sleutel niet in de sleutelring, ingetrokken, verlopen of zonder versleutelsleutel |
| `MISSING_DATABASE_CONTAINER`, `MISSING_MEDIA_VOLUME`, `UNEXPECTED_WRITER` | project niet klaar voor een back-up |
| `FORBIDDEN_PROJECT`, `DESTINATION_IN_REPOSITORY` | beveiliging: oude productieproject of map in de repository |
| `DESTINATION_EXISTS` | er bestaat al een back-up met die naam; niets overschreven |
| `STOP_FAILED`, `DUMP_FAILED`, `MEDIA_ARCHIVE_FAILED`, `INCONSISTENT` | back-upstap mislukt; tussenmap verwijderd, schrijvers herstart |
| `PACK_FAILED`, `ENCRYPTION_FAILED` | verpakken of versleutelen mislukt; geen klare tekst, geen half bestand achtergelaten |
| `MISSING_FILE`, `CORRUPT_BACKUP`, `WRONG_RECIPIENT` | versleuteld bestand ontbreekt, is beschadigd/gewijzigd of voor een andere sleutel |
| `MISSING_PRIVATE_KEY`, `WRONG_PRIVATE_KEY`, `WRONG_PASSPHRASE`, `PASSPHRASE_CANCELLED` | ontsleutelen niet mogelijk |
| `INVALID_ARCHIVE` | de ontsleutelde inhoud is geen geldige bundel |
| `INCOMPLETE_MANIFEST`, `CHECKSUM_MISMATCH`, `INVALID_DUMP`, `MEDIA_MISMATCH` | bundel onvolledig of beschadigd: niet gebruiken |
| `TARGET_EXISTS`, `TARGET_NOT_EMPTY`, `VERSION_MISMATCH` | hersteltest weigert een bestaand, niet-leeg of verkeerd doel |
| `RESTORE_FAILED`, `RESTORE_MISMATCH`, `API_CHECK_FAILED` | herstel of controle mislukt; zie het rapport |

## 14. Beperkingen

- Handmatig: geen planning, geen externe kopie, geen monitoring of melding bij mislukking.
- De echte eigenaarssleutel is nog niet ingesteld (§6); alleen met wegwerp-testsleutels getest.
- De interactieve passphrase-invoer (pinentry-venster) is niet geautomatiseerd getest; de tests
  gebruiken loopback met een wegwerp-passphrase.
- Korte onderbreking: `api` (en `email-worker`) zijn tijdens de back-up enkele seconden gestopt.
- Tijdens de back-up staat de onversleutelde bundel kort in een privé tussenmap op schijf.
- Alleen getest op de lokale acceptatiestack (Windows, Docker Desktop), niet op de VPS of Linux.
- Bewaartermijn, RPO en RTO zijn nog niet bepaald.

## 15. Uitgevoerde tests

Zie `docs/ACCEPTANCE_TEST_REPORT.md` §9 (F5.1) en §10 (F5.2).
