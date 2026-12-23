# Media-opslag en galerij — Autowascenter (F4.11)

De eigenaar uploadt foto's in het adminpaneel (tab **Galerij**). De API controleert elke foto,
zet ze om naar WebP en bewaart ze op een eigen Docker-volume. De publieke pagina `/galerij` toont
de gepubliceerde foto's via de API. Er is geen codewijziging, Lovable-sync of nieuwe deployment
nodig om een foto toe te voegen, te verbergen of te vervangen.

## 1. Overzicht

```
Browser (eigenaar)                        API-container (node, uid 1000)              Volume media_data
─────────────────                         ─────────────────────────────              ───────────────────
POST /api/v1/admin/media  ──stream──▶  tmp/<uuid>.upload (max. 15 MB, SHA-256)   ─▶  /data/media/tmp
  multipart, veld "file"               signatuur + sharp-header + volledige decode
                                       3 × WebP (thumb/standard/large), geen EXIF  ─▶  /data/media/assets/<key>/
                                       transactie: media_assets + varianten + audit
POST /api/v1/admin/gallery { imageAssetId, titel, alt, … }

Bezoeker
GET /galerij (website, SSR) ──▶ API GET /api/v1/gallery (alleen gepubliceerd)
<img srcset> ──▶ API GET /api/v1/media/<assetId>/<variant> (alleen gepubliceerd + actief)
```

| Onderdeel | Plaats |
|---|---|
| Validatie en omzetting | `backend/src/media/images.ts` |
| Bestandsopslag (paden, schrijven, lezen) | `backend/src/media/storage.ts` |
| Upload, ontdubbeling, publieke levering | `backend/src/services/media.service.ts` |
| Galerijbeheer (koppelen, vervangen, archiveren, volgorde) | `backend/src/services/admin-content.service.ts` |
| Routes | `backend/src/routes/admin/media.ts`, `routes/public.ts`, `routes/media-file.ts` |
| Opruimtaak | `backend/src/media/cleanup.ts`, `src/scripts/media-cleanup.ts` |
| Admin-UI | `src/components/autowas/admin/gallery.tsx`, `src/lib/gallery-upload.ts` |
| Publieke pagina | `src/routes/galerij.tsx`, `src/components/autowas/gallery.tsx`, `src/lib/public-gallery.ts`, `src/lib/gallery-data.ts` |

## 2. Opslag: Docker named volume

- Volume `autowascenter-new_media_data` (projectnaam `autowascenter-new`), apart van
  `autowascenter-new_postgres_data`. Het heeft niets te maken met de volumes van het oude project
  `autowascenter` (zoals `autowascenter_uploads_data`); die worden niet gebruikt of aangeraakt.
- Gemount op `/data/media` **alleen in de API-container**. De web-, migrate- en
  e-mailworker-containers hebben geen toegang; er is geen hostpoort en geen directory listing.
- De API draait als `node` (uid 1000) met `read_only: true`, `cap_drop: ALL` en
  `no-new-privileges`. Het volume is de enige schrijfbare plek naast `/tmp` (tmpfs). De map is
  `0750` en eigendom van `node` (`deploy/api.Dockerfile`); bestanden zijn `0640`, tijdelijke
  uploads `0600`.
- `MEDIA_ROOT=/data/media` (compose). Zonder `MEDIA_ROOT` start de API zonder uploads: de upload
  antwoordt `503 MEDIA_UNAVAILABLE` en de galerij toont alleen vaste beelden.
- Lokaal getest (F4.11): een foto blijft identiek beschikbaar (zelfde SHA-256) na het opnieuw
  aanmaken van de API-container (nieuwe container-ID) en na `stop`/`start` van het hele project.

Indeling:

```
/data/media/assets/<storage-key>/thumb.webp
                                 standard.webp
                                 large.webp
/data/media/tmp/<uuid>.upload        (alleen tijdens een upload; daarna altijd verwijderd)
```

`<storage-key>` is een UUID die de server zelf genereert. De originele bestandsnaam, een pad uit
het verzoek of het MIME-type van de browser komt nooit in een pad. Elk pad wordt opgebouwd in
`storage.ts` en gecontroleerd op ligging binnen de root.

## 3. Uploadregels

| Regel | Waarde |
|---|---|
| Wie | alleen de **eigenaar** (`gallery:manage`; staff heeft dat recht niet, ongewijzigd sinds F3.1) |
| Formaten | JPEG, PNG, WebP; bepaald uit de **bestandssignatuur** én de decoder, nooit uit extensie of `Content-Type` |
| Geweigerd | SVG, HTML, JavaScript, PDF, uitvoerbare bestanden, GIF, AVIF/HEIC, willekeurige binaire data → `415 MEDIA_UNSUPPORTED_TYPE` |
| Grootte | max. **15 MB** per origineel → `413 MEDIA_TOO_LARGE` (de stream stopt bij de limiet) |
| Afmetingen | min. 200 px per zijde, max. 12 000 px per zijde en 50 megapixel → `422 MEDIA_DIMENSIONS` (gecontroleerd op de header, vóór het decoderen) |
| Beschadigd | onleesbaar of afgebroken bestand → `422 MEDIA_UNREADABLE` (`failOn: "error"`) |
| Multipart | precies één deel met de naam `file`; geen andere velden of tweede bestand → `400 MEDIA_MISSING` |
| Rate limit | 30 uploads per 10 minuten per IP (`mediaUploads`) |
| Gelijktijdig | één decode tegelijk per API-proces; libvips zonder cache |

Decompressiebommen: een bestand van enkele bytes dat 900 megapixel claimt wordt geweigerd op basis
van de header. Het decoderen gebeurt daarna nog eens met `limitInputPixels` als tweede grens.

## 4. Verwerking en varianten

- Elke geldige upload wordt **opnieuw gecodeerd** door sharp (libvips) naar WebP. De EXIF-oriëntatie
  wordt toegepast, daarna valt alle metadata weg: EXIF, GPS, XMP, IPTC en eventuele data achter de
  afbeelding komen niet in de opgeslagen bestanden.
- Varianten (beeldverhouding behouden, nooit vergroot):

| Variant | Langste zijde | Kwaliteit | Gebruik |
|---|---|---|---|
| `thumb` | 480 px | 74 | admin-preview, kleine schermen |
| `standard` | 1280 px | 80 | standaard `src` op de website |
| `large` | 2048 px | 82 | grote schermen / hoge pixeldichtheid (`srcset`) |

- Het **origineel wordt niet bewaard**: het staat alleen tijdens de controle in `tmp/` en wordt
  daarna altijd verwijderd, ook bij een fout. Er is geen concrete reden om originelen (met hun
  GPS-gegevens) te bewaren.
- Ontdubbeling: de SHA-256 van het origineel is uniek in `media_assets`. Dezelfde foto opnieuw
  uploaden geeft `200` met `duplicate: true` en hetzelfde asset (een gearchiveerd asset wordt
  daarbij opnieuw actief); er wordt niets dubbel opgeslagen.

## 5. Volgorde bij een upload (geen half werk)

1. Stream naar `tmp/` met telling en hash.
2. Zelfde hash bekend → bestaand asset terug.
3. Controle en omzetting (sectie 3 en 4).
4. Varianten schrijven onder een nieuwe sleutel (eerst `<key>.partial/`, dan hernoemen).
5. Eén transactie: actieve eigenaar opnieuw gecontroleerd, `media_assets`, `media_asset_variants`
   en één auditregel.

Mislukt stap 5 (databankfout), dan worden de bestanden van stap 4 meteen verwijderd. Mislukt stap 4
(schijf vol, geen rechten), dan komt er geen databankrij (`503 MEDIA_STORAGE_FAILED`, zonder
interne foutdetails). Crasht het proces tussen 4 en 5, dan blijft een map zonder rij achter; de
opruimtaak verwijdert die. Beide foutpaden zijn getest.

## 6. Publieke levering

- `GET /api/v1/gallery`: alleen `published` items, in volgorde, met `src`, `srcset` (480/1280/2048 w),
  breedte en hoogte. `Cache-Control: public, no-cache` plus ETag (F4.14): elke lezer vraagt de API
  opnieuw, een ongewijzigde lijst kost alleen een `304`.
- `GET /api/v1/media/:assetId/:variant`: alleen een geldige UUID en `thumb|standard|large`. Het
  bestand wordt alleen geleverd als het asset **actief** is en door een **gepubliceerd** item
  getoond wordt; anders `404` met `Cache-Control: no-store` (F4.14: een 404 wordt nergens
  bewaard). Een verborgen, vervangen of verwijderde foto is dus niet meer publiek bereikbaar, ook
  niet met een bekende id.
- Headers: `Content-Type: image/webp` (vast, niet afgeleid), `X-Content-Type-Options: nosniff`,
  `Content-Disposition: inline`, CSP `default-src 'none'`,
  `Cache-Control: public, max-age=86400`, ETag (304), `Cross-Origin-Resource-Policy: cross-origin`
  (de website mag de foto tonen, ook lokaal op een andere poort).
- Een foto verandert nooit onder dezelfde id: vervangen maakt een nieuw asset met een nieuwe URL.
  Een nieuwe foto staat daardoor nooit achter een oude browsercache, en oude bytes kunnen nooit
  onder de nieuwe URL verschijnen.
- F4.14: de webserver bewaart de galerij niet meer 30 s. Hij vraagt bij elke pagina de API met de
  ETag van het vorige antwoord (`src/lib/gallery-data.ts`); na een vervanging toont de volgende
  pagina meteen de nieuwe URL's. Een mislukte lading wordt nooit bewaard. Krijgt een al geladen
  pagina toch een 404 op een afbeelding (vervangen terwijl de pagina openstond), dan laadt de
  galerij haar gegevens één keer opnieuw (`useReloadOnBrokenImage`, nooit in een lus). Een verborgen
  foto verdwijnt dus bij de volgende pagina uit de lijst; een browser die de bytes al had, toont ze
  hoogstens tot een dag lang uit zijn eigen cache op een pagina die nog openstaat.
- Admin-preview: `GET /api/v1/admin/media/:assetId/:variant` (eigenaar, `private, no-store`), ook voor
  niet-gepubliceerde foto's. De UI haalt die met het sessietoken op als blob.
- De vijf vaste beelden in `public/media/` (sfeer- en designbeelden van de website) blijven
  ongewijzigd. Een galerij-item kan zo'n vast beeld blijven tonen (`imagePath`); een upload
  vervangt ze niet.

## 7. Beheer, retentie en verwijderen

| Actie | Gevolg |
|---|---|
| Verbergen (`published: false`) | meteen weg uit `/api/v1/gallery` en de media-route; bestanden blijven |
| Vervangen (`imageAssetId` wijzigt) | nieuw asset gekoppeld; het oude wordt in dezelfde transactie **gearchiveerd** als geen ander item het gebruikt |
| Item verwijderen | item weg; zijn asset wordt gearchiveerd als niets anders het gebruikt |
| Gearchiveerd asset | wordt nooit geleverd en kan niet opnieuw gekoppeld worden (opnieuw uploaden herstelt het via de hash) |
| Fysiek verwijderen | alleen via de opruimtaak, na de bewaartermijn |

De databank beschermt een asset dat nog in gebruik is: de foreign key van `gallery_items`
weigert het verwijderen (`ON DELETE RESTRICT`). Er bestaat geen endpoint dat een pad of
bestandsnaam uit een request verwijdert.

**Opruimtaak** (handmatig of later via cron, nooit tijdens een request):

```
docker compose -f deploy/compose.yaml run --rm --no-deps api node src/scripts/media-cleanup.ts           # droog: alleen tellen
docker compose -f deploy/compose.yaml run --rm --no-deps api node src/scripts/media-cleanup.ts --apply   # uitvoeren
```

1. Weesassets (geüpload maar nooit aan een item gekoppeld, ouder dan 24 uur) → gearchiveerd.
2. Gearchiveerde assets ouder dan `MEDIA_ARCHIVE_RETENTION_DAYS` (standaard **30 dagen**) die
   nergens gebruikt worden → rij verwijderd (met auditregel, actor `system`), daarna de bestanden.
3. Mappen zonder rij (ouder dan 1 uur) → verwijderd.
4. Achtergebleven tijdelijke uploads (ouder dan 1 uur) → verwijderd.

De uitvoer bevat alleen aantallen, nooit bestandsnamen of paden.

## 8. Back-up en herstel

Een **databankback-up alleen is niet voldoende**: `media_assets` verwijst naar bestanden op het
volume, en zonder het volume tonen de items een 404. Back-up daarom altijd beide, kort na elkaar,
eerst de databank:

```
# 1. Databank (zie DATABASE_DESIGN.md §11.7)
docker compose -f deploy/compose.yaml exec -T postgres sh -c \
  'pg_dump -Fc -U "$POSTGRES_USER" -d "$POSTGRES_DB"' > backup/db-$(date +%F).dump
# 2. Media-volume (alleen-lezen gemount in een tijdelijke container)
docker run --rm -v autowascenter-new_media_data:/data/media:ro -v "$PWD/backup":/backup alpine \
  tar -czf /backup/media-$(date +%F).tgz -C /data/media assets
```

Herstel: eerst de databank, daarna de map `assets` terug in het volume (met eigenaar `1000:1000`),
dan de opruimtaak **droog** draaien. Ze meldt mappen zonder rij (back-up van het volume is nieuwer
dan de databank) en gearchiveerde assets. Een rij zonder bestanden (volume ouder dan de databank)
geeft een 404 voor die foto; upload ze opnieuw of herstel een recentere volumeback-up. De
geautomatiseerde back-up (`backup_data`) is een latere fase.

## 9. Privacy en open punten

- Foto's van klantwagens zijn alleen toegelaten als "Klantresultaat" met geregistreerde
  toestemming (databankregel uit F3.2). Nummerplaten of personen op foto's worden niet
  automatisch herkend of vervaagd: dat blijft een verantwoordelijkheid bij het uploaden.
- GPS- en EXIF-gegevens worden altijd verwijderd; originelen worden niet bewaard.
- Geen externe opslag of CDN in deze fase. Een latere overstap naar object storage vervangt
  alleen `storage.ts` (zelfde interface `MediaStorage`).
