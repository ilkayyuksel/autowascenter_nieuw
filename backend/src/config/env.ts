import { z } from "zod";

const postgresUrl = z
  .string()
  .min(1)
  .refine((value) => /^postgres(ql)?:\/\//.test(value), "must be a postgres:// connection string");

/** SQL role name used in GRANT statements; restricted to plain identifiers. */
const roleName = z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/, "must be a plain lowercase role name");

/** Comma-separated list of exact origins (scheme + host + optional port). */
const originList = z
  .string()
  .transform((value) =>
    value
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean),
  )
  .refine(
    (origins) =>
      origins.every(
        (origin) => origin === "*" || /^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/i.test(origin),
      ),
    "must be a comma-separated list of origins such as https://autowascenter.be",
  );

const schema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    HOST: z.string().min(1).default("127.0.0.1"),
    PORT: z.coerce.number().int().min(0).max(65535).default(3001),
    LOG_LEVEL: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
      .default("info"),
    /** Application role (DML only). Required by the API server. */
    DATABASE_URL: postgresUrl.optional(),
    /** Migration role (DDL); used by db:migrate and db:seed only. */
    DATABASE_MIGRATOR_URL: postgresUrl.optional(),
    /** When set, db:migrate grants this role DML rights on schema `app` after migrating. */
    DB_APP_ROLE: roleName.optional(),
    /** Superuser connection to the maintenance database; tests create and drop a temporary database. */
    TEST_ADMIN_DATABASE_URL: postgresUrl.optional(),
    /** Browser origins allowed by CORS. Empty = no CORS headers (same origin behind Caddy). */
    CORS_ORIGIN: originList.default([]),
    /** IP addresses or CIDR ranges of the reverse proxy whose X-Forwarded-For is trusted. Never "true". */
    TRUST_PROXY: z
      .string()
      .regex(/^[0-9a-f.:/,\s]+$/i, "must list IP addresses or CIDR ranges")
      .optional(),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === "production" && env.CORS_ORIGIN.includes("*")) {
      ctx.addIssue({
        code: "custom",
        path: ["CORS_ORIGIN"],
        message: "'*' is not allowed in production",
      });
    }
  });

export type Env = z.infer<typeof schema>;

export function readEnv(source: NodeJS.ProcessEnv = process.env): Env {
  // An empty variable (`TRUST_PROXY=` in a .env file, `${VAR:-}` in Compose) means "not set".
  const present = Object.fromEntries(
    Object.entries(source).filter(([, value]) => value !== undefined && value.trim() !== ""),
  );
  const parsed = schema.safeParse(present);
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

/** Settings of the HTTP server, derived from the environment. */
export interface ServerConfig {
  nodeEnv: Env["NODE_ENV"];
  host: string;
  port: number;
  logLevel: Env["LOG_LEVEL"];
  corsOrigins: string[];
  trustProxy: string | false;
}

export function serverConfig(env: Env): ServerConfig {
  return {
    nodeEnv: env.NODE_ENV,
    host: env.HOST,
    port: env.PORT,
    logLevel: env.LOG_LEVEL,
    corsOrigins: env.CORS_ORIGIN,
    trustProxy: env.TRUST_PROXY?.trim() || false,
  };
}

/** What the start-up log may show: whether a secret is present, never its value. */
export function describeEnv(env: Env) {
  return {
    nodeEnv: env.NODE_ENV,
    databaseUrl: env.DATABASE_URL ? "present" : "missing",
    corsOrigins: env.CORS_ORIGIN.length,
    trustProxy: env.TRUST_PROXY ? "configured" : "off",
  };
}

export { roleName };
