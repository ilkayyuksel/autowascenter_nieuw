import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema/index.ts",
  out: "./drizzle",
  schemaFilter: ["app"],
  // Only `drizzle-kit migrate`/`push` need a database; `generate` and `check` work offline.
  // Migrations are applied with `npm run db:migrate` (src/scripts/migrate.ts) instead.
  dbCredentials: { url: process.env["DATABASE_MIGRATOR_URL"] ?? "" },
  strict: true,
  verbose: true,
});
