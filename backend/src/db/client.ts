import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "./schema/index.ts";

export function createDatabase(connectionString: string, options: { max?: number } = {}) {
  const pool = new pg.Pool({
    connectionString,
    max: options.max ?? 10,
    // Fail fast instead of hanging requests (and health checks) when the database is unreachable.
    connectionTimeoutMillis: 5_000,
    statement_timeout: 15_000,
    application_name: "autowascenter-backend",
  });
  const db = drizzle(pool, { schema });
  return { db, pool, close: () => pool.end() };
}

export type Database = ReturnType<typeof createDatabase>["db"];
/** A database handle or an open transaction: repositories accept both. */
export type Executor = Database | Parameters<Parameters<Database["transaction"]>[0]>[0];
