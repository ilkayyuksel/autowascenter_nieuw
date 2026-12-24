<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.

## What Lovable manages

Rules outside this block are the project's own. Change the pieces below in
Lovable, not by hand. With the [Lovable MCP](https://mcp.lovable.dev)
connected, `send_message` asks Lovable to do it; otherwise ask the user to
use the editor.

- **Database.** Do not add or edit `supabase/migrations/` or `drizzle/`.
  Ask Lovable to change the schema.
- **Generated files.** Do not edit a file whose header says it is automatically
  generated.
- **AI gateway.** Keep model calls on Lovable's gateway, and keep
  `LOVABLE_API_KEY` out of browser code.
- **Connectors.** Lovable provides native connectors. `list_connectors` shows
  which are enabled; `get_connector_setup_url` only returns the dashboard link. When a
  connector is enabled, calls go through the connector gateway and need
  `LOVABLE_API_KEY`. When Lovable does not provide one, users can bring their
  own key and store it in Secrets.
- **Secrets.** Lovable manages them. Do not put secret values in the repo.
<!-- LOVABLE:END -->

## Project architecture
- Use TanStack file routes for Autowascenter pages and shared React presentation modules in `src/components/autowas`; keeps page composition and navigation independently maintainable.
- Keep site service rules and SEO in `src/lib/autowas.ts`. The booking catalogue (cents incl. VAT), quote calculation, combination rules, on-site minimum, postcode zones, duration precedence and status transitions live once in `packages/domain/src` (pure TypeScript, no dependencies); `src/lib/booking.ts` is a thin adapter that keeps its exports and euro amounts. Website and backend must never get a second implementation.
- Keep the website on ephemeral demo state, without authentication, persistence or payments, until a phase wires it to the API; external production integrations are intentionally deferred.
- Keep the backend in `backend/` with its own npm `package.json`, Drizzle schema in schema `app` under `backend/src/db/schema`, and migrations in `backend/drizzle/` (generated `0000`, hand-written `0001` for exclusion and triggers); the root `drizzle/` stays Lovable's. The catalogue seed only inserts missing rows and never overwrites admin changes; durations and detailing work hours are never seeded.
- Keep the Fastify API in `backend/src` (`app.ts` factory, `server.ts` entry, `plugins/`, `services/`, `routes/`); it never migrates on start-up and never trusts a client total, customer ID or status. It imports `src/lib/site.ts`, `demo-validation.ts` and `commercial.ts` (and `deploy/api.Dockerfile` copies exactly those), so they must keep relative `.ts` imports without `@/` aliases or browser-only code.
- Keep PostgreSQL on the Compose `internal` network without host ports in `deploy/compose.yaml`; only `deploy/compose.local.yaml` binds `127.0.0.1:55432`. Passwords live only in the ignored `deploy/.env` and `backend/.env`.
- Define the automotive palette and responsive composition in semantic CSS tokens in `src/styles.css`; avoids divergent page styling.
- Mark example offers, generated imagery and demo account/admin interactions visibly; no simulated content should be mistaken for live business data.

- Keep the six-step detailing request wizard in `src/components/autowas/booking.tsx` and its draft, step validation and hand-off text in `src/lib/booking-request.ts`; pricing, zones and combination rules stay in `booking.ts` (`bookingQuote`, `selectionBlock`, `allowedSelection`). F4.16: step 3 offers only start times from `GET /api/v1/availability` (one engine: `packages/domain/src/availability.ts` + `backend/src/repositories/availability.ts`; owner-set durations, `detailing_work_hours`, `business_settings.slot_interval_minutes`, one team shared by both locations, Europe/Brussels); never invent or cache slots, clear the slot when an earlier choice changes (`withChange`), and on `409 SLOT_UNAVAILABLE` refetch. A chosen slot is reserved (same transaction, exclusion constraint), never called confirmed; only status `confirmed` is an appointment. No travel times, buffers or lead time until the owner configures them. F4.12: a signed-in visitor's profile (`GET /api/v1/me`, `useBookingProfile`) fills only empty fields once per Clerk user (`applyProfile`), never overwrites typed or restored values, proposes only the default service address (never the billing address), and the stored draft names its owner so another account never sees it; the API resolves the booker's customer record itself (customer, owner or staff, completed registration required) and takes company/billing data only from the database.
- Render the dedicated admin shell only on `/admin`, suppressing public navigation/footer without gating Outlet; operations workspace stays visually separate from the customer portal.
- Customer portal (F4.9): `/account` renders only below `AccountGuard` (`components/autowas/account.tsx`) and reads/writes only `/api/v1/me` through the `admin-api.ts` client with prefix `/api/v1/me`; the server resolves the customer from the Clerk user on every request, customers cancel only via `POST /me/booking-requests/:reference/cancel` → `booking-lifecycle.service.ts` (requested, under_review, accepted), and a confirmed appointment is never cancellable online. No customer ID in requests, no browser storage, no demo records.
- Customer profile (F4.10): Clerk owns sign-in, password and the primary e-mail; PostgreSQL owns the business profile (`customers.account_type`, `customer_companies`, structured `customer_addresses` with one default billing and one default service address). Registration is Clerk sign-up plus one `POST /api/v1/me/onboarding`; `/account` shows only the onboarding form until it is complete. Schemas live in `demo-validation.ts` (strict, shared with the website); public registration only ever creates customers. The server copies the e-mail only from Clerk and only when verified. New booking requests snapshot account type, company and billing address, and the DB trigger keeps those snapshots immutable; see `docs/DATABASE_DESIGN.md` §15.
- Keep workspace tabs, reservation search/filter/sort and agenda view/date in optional route search params; navigation is shareable without resetting each workspace's ephemeral data.
- Gallery media (F4.11): photos reach the server only through `POST /api/v1/admin/media` (owner, `gallery:manage`), are checked by signature and sharp, re-encoded to WebP variants without metadata and stored only in the API's `media_data` volume (`backend/src/media/`); the database keeps no paths, the browser keeps previews only as object URLs, and the public site reads `/api/v1/gallery` and `/api/v1/media/:assetId/:variant`. Replace/delete archive first; only `media-cleanup` removes files. Back up the media volume together with the database; see `docs/MEDIA_STORAGE.md`.

- Keep commercial demo validation in `src/lib/commercial.ts` and UI in `src/components/autowas/commercial.tsx`; explicit demo outcomes prevent simulated submissions from looking delivered.
- Keep the fixed regional directory and unique copy in `src/lib/regions.ts` behind `/detailing/$stad`; unknown cities return not-found and unconfirmed zones return on-request, never zero.
- Share detailing service prices with `src/lib/booking.ts` on regional pages; consistent tariffs avoid conflicting prices.
- Keep the shared page intro in `src/components/autowas/page-intro.tsx`; avoids cyclic imports between public pages, commercial UI and regional pages.

- Treat the uploaded price board as the pricing source in `autowas.ts` and `packages/domain/src/initial-catalog.ts`; do not invent scaling factors or round listed tariffs.
- Use shared schemas in `demo-validation.ts` for booking/profile/admin input; future API handlers must reuse validation server-side.
- Keep carwash formulas in `components/autowas/formulas.tsx`; shared homepage and carwash presentation prevents circular imports.
- Keep the categorized detailing price board in `components/autowas/detail-prices.tsx` and homepage showcase sections in `showcase.tsx`; both read prices from `booking.ts` only.
- Treatment durations live in `serviceDurations` in `booking.ts` (minutes per service, vehicle and optional location), with `durationMinutes` on each service as the owner's default; all stay empty or `null` until the owner supplies them; missing duration must block any confirmed-appointment claim. The booking draft is kept in sessionStorage only so it survives a future Clerk redirect.

- Serve site images from `public/media/` with a content hash in the file name and reference them from `media` in `src/lib/autowas.ts`; Lovable `/__l5e/` asset paths do not exist on the self-hosted server.
- Build the self-hosted image with `NITRO_PRESET=node-server` (`deploy/web.Dockerfile`) and leave the target in `vite.config.ts` to the Lovable config; Lovable builds and the VPS build then share one configuration.
- Keep `nitro.config.ts` limited to response headers; it applies to every build target.
- Keep the self-hosted stack under Compose project `autowascenter-new` in `deploy/`, without host ports in `compose.yaml`; it must never collide with the existing `autowascenter` production stack or start a second Caddy.
- Backups (F5.1, F5.2): one manual tool in `backend/ops/backup/` (`npm run backup`, `backup:key-check`, `backup:verify`, `backup:restore-test`, see `docs/OPERATIONS_BACKUP_RESTORE.md`) backs up PostgreSQL (`pg_dump -Fc`) and the `media_data` volume together, found by Compose labels, with the writers (`api`, `email-worker`) stopped and always restarted. Every new backup is one OpenPGP file (`.tar.gpg` + `.sha256`) encrypted with the owner's public key (full fingerprint in `~/.autowascenter/backup-config.json`, outside Git, `encryption: "required"`); there is no unencrypted fallback, and the plain bundle exists only in a private staging dir that is always removed. The private key and passphrase never enter the repo, code, images, volumes, `.env` files, logs or the chat; `--passphrase-file` is for throwaway test keys only. Bundles live outside the repository (`~/autowascenter-backups`, current user only), are verified before encryption, get their final name only after encryption succeeded and are never overwritten. Restore tests decrypt to a private temp dir, run only in labelled `awrt-*` resources on an `--internal` network and remove only those and the decrypted copy; never the project `autowascenter`, never an existing volume, never `prune`. The two unencrypted F5.1 test backups stay untouched on this PC.
- Run end-to-end acceptance tests only in Compose project `autowascenter-acceptance` (`deploy/compose.acceptance.yaml`, ignored `deploy/.env.acceptance`, ports 3200/3201/55433, no e-mail worker); results live in `docs/ACCEPTANCE_TEST_REPORT.md`, and `down -v` is only ever run with that exact project name.
- Treat a missing treatment duration as not configured, never as a default value; see `docs/ARCHITECTURE.md`.
- Use Clerk via `ClerkProvider` without a global `clerkMiddleware()` when authentication is added; public pages must render without a Clerk secret.
- Clerk (F3.1): the website gets only the publishable key, at runtime from `src/lib/clerk-config.ts`; the API verifies tokens in `backend/src/auth/` and takes roles only from active `staff_members` rows through `auth/permissions.ts`, never from token claims, metadata or request data; customer linking requires Clerk's verified primary e-mail address.
- Admin API (F3.2): every `/api/v1/admin` route must be listed in `adminRoutePermissions` (`backend/src/routes/admin.ts`) with a permission from `auth/permissions.ts`, or the server refuses to start; booking changes go only through `booking-lifecycle.service.ts`, other mutations through `services/admin-support.ts` (re-check of active staff in the transaction, `expectedVersion`, one audit row without personal data).
- Admin access (F4.1): `/admin` renders only below the one `AdminGuard` (`components/autowas/admin-access.tsx`), after `GET /api/v1/admin/session` returned owner or staff for the current Clerk session; any other answer keeps it closed. F4.14: the side-effect-free `GET /api/v1/me/access` probe is asked first so customers never trigger an expected 403; it grants nothing, and `/admin/session` plus every admin route keep answering 403 for non-staff. Sections stay `?tab=` and are filtered with `adminTabPermissions` in `src/lib/admin-access.ts`, which must mirror `adminRoutePermissions`; sign-in return paths go through `safeReturnPath` only.
- E-mail (F4.5): public forms post only to the API (`src/lib/public-api.ts`, `components/autowas/form-submit.tsx`), never mailto/WhatsApp; success only after the API stored the request. Mails go solely through `app.email_outbox`, written in the same transaction, and the `email-worker` (`backend/src/email/`); only the worker gets `SMTP_*`/`AW_SMTP_*` at runtime, never the API, the website, `VITE_` names or build arguments. See `docs/EMAIL_CONFIGURATION.md`.
- Live catalogue (F4.7): public prices, services, zones, postcode rules, business details and opening hours come only from the public API through the root loader (`src/lib/site-data.ts` → `src/lib/public-site.ts`, context in `components/autowas/site-data.tsx`, model `createBookingModel` in `src/lib/booking.ts`); never show a stored or seeded price when the catalogue is unavailable, render `CatalogUnavailable` instead. `initialCatalog` may appear only in `src/lib/demo-catalog.ts` (marked admin/portal demos) and tests; the web server reaches the API via `API_INTERNAL_ORIGIN`.
- Admin UI (F4.8): `/admin` reads and writes only through the admin API with the one client in `src/lib/admin-api.ts` (fresh Clerk Bearer token, 401 retry then sign-out, typed errors) and the screens in `components/autowas/admin/`; nothing is persisted in the browser, every change is refetched after the API confirmed it, and "confirmed" is shown only when the API returns it. No free slots, no price defaults or duration defaults, promotions never applied to prices, gallery uploads only via the media API (F4.11); see `docs/BACKEND_ARCHITECTURE.md` §18.
