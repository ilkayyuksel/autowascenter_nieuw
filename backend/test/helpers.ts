import { randomBytes } from "node:crypto";
import pg from "pg";
import { createDatabase } from "../src/db/client.ts";
import { runMigrations } from "../src/db/migrate.ts";
import { seedCatalog } from "../src/db/seed-catalog.ts";
import { readEnv } from "../src/config/env.ts";

/** Connection string with another database (and optionally another user). */
export function withDatabase(
  url: string,
  database: string,
  credentials?: { user: string; password: string },
) {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  if (credentials) {
    parsed.username = credentials.user;
    parsed.password = credentials.password;
  }
  return parsed.toString();
}

export function adminUrl(): string {
  const url = readEnv().TEST_ADMIN_DATABASE_URL;
  if (!url) {
    throw new Error(
      "TEST_ADMIN_DATABASE_URL is not set. Start the local database (deploy/compose.local.yaml) and see backend/.env.example.",
    );
  }
  return url;
}

/**
 * A fresh, empty database on the local server for one test file: migrated and (optionally)
 * seeded. It is dropped again by `drop()`; the real application database is never touched.
 */
export async function createTestDatabase(options: { seed?: boolean } = {}) {
  const admin = new pg.Client({ connectionString: adminUrl() });
  await admin.connect();
  const name = `aw_test_${randomBytes(6).toString("hex")}`;
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();

  const url = withDatabase(adminUrl(), name);
  const handle = createDatabase(url, { max: 5 });
  await runMigrations(handle.pool);
  if (options.seed !== false) await seedCatalog(handle.db);

  return {
    ...handle,
    name,
    url,
    async drop() {
      await handle.close();
      const cleanup = new pg.Client({ connectionString: adminUrl() });
      await cleanup.connect();
      await cleanup.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await cleanup.end();
    },
  };
}

/** Expects a PostgreSQL error with the given SQLSTATE (and optionally constraint name). */
export async function rejectsWith(promise: Promise<unknown>, state: string, constraint?: string) {
  try {
    await promise;
  } catch (error) {
    let current: unknown = error;
    while (current && typeof current === "object") {
      const { code, constraint: name } = current as { code?: unknown; constraint?: unknown };
      if (code === state && (constraint === undefined || name === constraint)) return;
      current = (current as { cause?: unknown }).cause;
    }
    throw new Error(
      `Expected SQLSTATE ${state}${constraint ? ` (${constraint})` : ""}, got: ${String(error)}`,
    );
  }
  throw new Error(`Expected SQLSTATE ${state}, but the statement succeeded`);
}

export const tomorrow = (now = new Date()) =>
  new Date(now.getTime() + 24 * 3600 * 1000).toISOString().slice(0, 10);
