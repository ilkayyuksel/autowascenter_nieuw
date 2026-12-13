import { z } from "zod";

const postgresUrl = z
  .string()
  .min(1)
  .refine((value) => /^postgres(ql)?:\/\//.test(value), "must be a postgres:// connection string");

/** SQL role name used in GRANT statements; restricted to plain identifiers. */
const roleName = z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/, "must be a plain lowercase role name");

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  /** Application role (DML only). */
  DATABASE_URL: postgresUrl.optional(),
  /** Migration role (DDL); used by db:migrate and db:seed only. */
  DATABASE_MIGRATOR_URL: postgresUrl.optional(),
  /** When set, db:migrate grants this role DML rights on schema `app` after migrating. */
  DB_APP_ROLE: roleName.optional(),
  /** Superuser connection to the maintenance database; tests create and drop a temporary database. */
  TEST_ADMIN_DATABASE_URL: postgresUrl.optional(),
});

export type Env = z.infer<typeof schema>;

export function readEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    // Never echo values: they may contain passwords.
    const fields = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
    throw new Error(`Invalid environment: ${fields.join("; ")}`);
  }
  return parsed.data;
}

export function requireValue<T>(value: T | undefined, name: string): T {
  if (value === undefined) throw new Error(`${name} is not set (see backend/.env.example)`);
  return value;
}

export { roleName };
