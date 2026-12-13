/**
 * Catalogue seed: npm run db:seed (after npm run db:migrate). Safe to run repeatedly; it only adds
 * missing rows and never overwrites admin changes. It contains no customer data.
 */
import { createDatabase } from "../db/client.ts";
import { seedCatalog } from "../db/seed-catalog.ts";
import { readEnv, requireValue } from "../config/env.ts";

const env = readEnv();
const { db, close } = createDatabase(
  requireValue(env.DATABASE_MIGRATOR_URL, "DATABASE_MIGRATOR_URL"),
  { max: 1 },
);
try {
  const report = await seedCatalog(db);
  for (const [table, count] of Object.entries(report.inserted))
    console.log(`${table}: ${count} inserted`);
  console.log(`service_offers in database: ${report.totalOffers}`);
} catch (error) {
  console.error("Seed failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await close();
}
