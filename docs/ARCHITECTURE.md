# Architectuur — nieuwe Autowascenter

Deze repository (de Lovable-repository) is de enige plek voor nieuwe ontwikkeling. De oude
repository (`C:\Users\ilkay\Documents\autowascenter`) is uitsluitend read-only referentie.

## Doelbeeld

```
Bestaande Caddy (enige container op 80/443, ongewijzigd tot een goedgekeurde fase)
  └─ (later) gedeeld ingress-netwerk ─► autowascenter-new
                                          ├─ web       TanStack Start SSR op Node (F1: klaar)
                                          ├─ api       Fastify + Drizzle            (later)
                                          ├─ postgres  eigen volume, nooit publiek  (later)
                                          └─ backup    pg_dump naar eigen volume    (later)
```

## Vastgelegde beslissingen

- **Runtime**: Node 22 met de Nitro-preset `node-server`, gekozen via `NITRO_PRESET` buiten Lovable.
  `vite.config.ts` blijft de Lovable-config; in Lovable zelf bouwt de editor zoals voorheen.
- **Afbeeldingen**: `public/media/*.<hash>.webp`, immutable gecachet via `nitro.config.ts`.
  Een afbeelding vervangen = nieuwe bestandsnaam. Geen `/__l5e/`-paden in productie.
- **Authenticatie (latere fase)**: Clerk. `ClerkProvider` in de frontend, **geen** globale
  `clerkMiddleware()` (die liet in de spike elke publieke pagina falen zonder secret, en dwong bij
  een development-instantie een redirect af). De publieke site rendert zonder Clerk-secret.
  De frontend stuurt het sessietoken als `Authorization: Bearer`; de API verifieert het zelf.
  Geen Auth0 in deze repository; Auth0 blijft alleen voor de oude productie.
- **Gescheiden data**: eigen PostgreSQL en volumes onder project `autowascenter-new`. De databank
  van de oude site wordt niet automatisch gebruikt.

## Behandelingsduur (vereiste voor de backend- en adminfases)

De zaakvoerder heeft de duur nog niet bepaald. Daarom:

- Het datamodel bewaart een duur in minuten **per dienst en voertuigcategorie, optioneel per
  locatie** (`serviceDurations` in `src/lib/booking.ts`), en die mag
  ontbreken. Ontbrekend = **niet geconfigureerd**, nooit een standaardwaarde.
- Niemand vult een duur in met een verzonnen waarde: niet in seeds, niet in de frontend, niet als
  fallback in code.
- Een selectie met een dienst zonder geldige duur krijgt **geen** automatische tijdslotbevestiging;
  de API weigert dan een automatisch bevestigde boeking (de boeking kan hoogstens als aanvraag
  zonder bevestigd tijdslot verder, als de business dat later zo beslist).
- Het adminpaneel laat de duur per dienst × voertuigcategorie instellen en toont duidelijk welke
  combinaties nog niet geconfigureerd zijn.
- De ingestelde duur wordt getoond in het adminpaneel en, waar relevant, in de boekingswizard en
  de afspraakdetails.
