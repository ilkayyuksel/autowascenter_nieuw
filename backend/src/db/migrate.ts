import { fileURLToPath } from "node:url";
import type pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { roleName } from "../config/env.ts";

export const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));

/** Applies all pending migrations. Running it twice is harmless. */
export async function runMigrations(pool: pg.Pool): Promise<void> {
  await migrate(drizzle(pool), { migrationsFolder });
}

/**
 * Least privilege for the application role: data access in schema `app` only. No DDL, no
 * TRUNCATE, no UPDATE/DELETE on the append-only history tables and no DELETE of booking requests or
 * their items. Idempotent.
 */
export async function grantApplicationRole(pool: pg.Pool, role: string): Promise<void> {
  const name = roleName.parse(role);
  const statements = [
    `GRANT USAGE ON SCHEMA app TO ${name}`,
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA app TO ${name}`,
    `REVOKE UPDATE, DELETE, TRUNCATE ON app.booking_status_events, app.audit_log FROM ${name}`,
    // Requests and their items are never deleted by the application (F2.4).
    `REVOKE DELETE ON app.booking_requests, app.booking_request_items FROM ${name}`,
    `REVOKE TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA app FROM ${name}`,
    `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA app TO ${name}`,
  ];
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const statement of statements) await client.query(statement);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
