# Autowascenter backend (F2.2 databank, F2.3 publieke API)

PostgreSQL 18 schema, migrations and catalogue seed with Drizzle, and the public Fastify REST API
(`/api/v1`, see `docs/API_SPECIFICATION.md`). Business rules live in `../packages/domain` and
are shared with the website. Node 22.18 runs the TypeScript sources directly; there is no build.

```bash
# 1. Local database (127.0.0.1:55432 only)
cp deploy/.env.example deploy/.env          # from the repository root; set real passwords
docker compose -f deploy/compose.yaml -f deploy/compose.local.yaml up -d postgres

# 2. Backend
cd backend
cp .env.example .env                        # same passwords as deploy/.env
npm ci
npm run db:migrate                          # migrations + grants for aw_new_app (never on start-up)
npm run db:seed                             # idempotent catalogue seed
npm run dev                                 # API on http://127.0.0.1:3001 (watch mode)
npm test                                    # temporary database per test file
npm run typecheck
```

`npm start` runs `src/server.ts` without watch and without reading `.env` (the container passes
real environment variables). Try it:

```bash
curl http://127.0.0.1:3001/health/ready
curl "http://127.0.0.1:3001/api/v1/travel-zones/lookup?postcode=9100"
curl -X POST http://127.0.0.1:3001/api/v1/quotes -H "content-type: application/json" \
  -d '{"location":"on_site","postcode":"9000","vehicle":"suv","services":["interior","exterior","seats"]}'
```

| Path | Content |
|---|---|
| `src/app.ts`, `src/server.ts` | app factory (testable with `inject`), server entry with graceful shutdown |
| `src/config/env.ts` | validated environment (values are never logged) |
| `src/plugins/` | database, request ID + principal, helmet/CORS, rate limits, error handler |
| `src/http/` | error model, domain → HTTP mapping, input helpers |
| `src/schemas/public.ts` | strict request schemas |
| `src/services/`, `src/routes/` | catalogue, quotes, booking requests, enquiries; health and `/api/v1` routes |
| `src/db/schema/` | Drizzle tables in schema `app` |
| `drizzle/` | `0000_initial_schema.sql` (generated), `0001_integrity.sql` (hand-written) |
| `src/db/seed-catalog.ts` | inserts missing catalogue rows only, never updates |
| `src/repositories/` | catalogue loader and transactional booking-request functions |
| `test/` | `node --test` suites: domain rules, PostgreSQL integration, HTTP API |

Authentication (F3.1): Clerk session tokens are verified networkless (`src/auth/`,
`src/plugins/auth.ts`); without a token a request is a guest. Customer endpoints live under
`/api/v1/me`, the admin guard under `/api/v1/admin` (CRUD follows in F3.2). The first owner is
created locally with `npm run admin:bootstrap-owner`. See `docs/AUTHENTICATION_AND_SECURITY.md`
§10–§16, `docs/API_SPECIFICATION.md` §9 and `docs/BACKEND_ARCHITECTURE.md` §14.
