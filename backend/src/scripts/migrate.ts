/**
 * Explicit migration step (never on API start-up):
 *   npm run db:migrate            (reads backend/.env locally)
 * Uses DATABASE_MIGRATOR_URL (the migrator role) and, when DB_APP_ROLE is set, grants that role
 * its DML rights afterwards.
 */
import { createDatabase } from "../db/client.ts";
import { grantApplicationRole, runMigrations } from "../db/migrate.ts";
import { readEnv, requireValue } from "../config/env.ts";

const env = readEnv();
const { pool, close } = createDatabase(
  requireValue(env.DATABASE_MIGRATOR_URL, "DATABASE_MIGRATOR_URL"),
  { max: 1 },
);
try {
  await runMigrations(pool);
  console.log("Migrations applied.");
  if (env.DB_APP_ROLE) {
    await grantApplicationRole(pool, env.DB_APP_ROLE);
    console.log(`Privileges granted to ${env.DB_APP_ROLE}.`);
  }
} catch (error) {
  console.error("Migration failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await close();
}
