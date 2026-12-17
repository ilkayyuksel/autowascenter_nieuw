import type { Pool } from "pg";
import type { Database } from "../db/client.ts";
import type { Principal } from "../plugins/request-context.ts";

declare module "fastify" {
  interface FastifyInstance {
    /** Drizzle handle on the application role (DML only). */
    db: Database;
    /** Underlying connection pool, used for health checks. */
    pool: Pool;
  }
  interface FastifyRequest {
    /** Who is calling: a guest, or a verified Clerk user resolved by plugins/auth.ts (F3.1). */
    principal: Principal;
  }
}
