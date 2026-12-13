# Autowascenter backend (F2.2)

PostgreSQL 18 schema, migrations and catalogue seed with Drizzle. There is no HTTP server yet
(Fastify follows in a later phase). Business rules live in `../packages/domain` and are shared
with the website.

```bash
# 1. Local database (127.0.0.1:55432 only)
cp deploy/.env.example deploy/.env          # from the repository root; set real passwords
docker compose -f deploy/compose.yaml -f deploy/compose.local.yaml up -d postgres

# 2. Backend
cd backend
cp .env.example .env                        # same passwords as deploy/.env
npm ci
npm run db:migrate                          # migrations + grants for aw_new_app
npm run db:seed                             # idempotent catalogue seed
npm test                                    # temporary database per test file
npm run typecheck
```

| Path | Content |
|---|---|
| `src/db/schema/` | Drizzle tables in schema `app` |
| `drizzle/` | `0000_initial_schema.sql` (generated), `0001_integrity.sql` (hand-written) |
| `src/db/seed-catalog.ts` | inserts missing catalogue rows only, never updates |
| `src/repositories/` | catalogue loader and transactional booking-request functions |
| `test/` | `node --test` suites (domain rules and PostgreSQL integration) |

See `docs/DATABASE_DESIGN.md` and `docs/BACKEND_ARCHITECTURE.md`.
