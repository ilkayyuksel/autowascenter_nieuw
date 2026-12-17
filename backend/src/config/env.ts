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

/** PEM public key; a .env file or Compose may carry the line breaks as literal "\n". */
const pemPublicKey = z
  .string()
  .transform((value) => value.replace(/\\n/g, "\n").trim())
  .refine(
    (value) => /^-----BEGIN PUBLIC KEY-----[\s\S]+-----END PUBLIC KEY-----$/.test(value),
    "must be the PEM public key (-----BEGIN PUBLIC KEY----- … -----END PUBLIC KEY-----)",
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
    /**
     * Secret for HMACs: signed form start tokens and the pseudonymous client key of the daily
     * limit. At least 32 characters; required by the API server in production (F2.4).
     */
    REQUEST_SIGNING_SECRET: z.string().min(32, "must be at least 32 characters").optional(),
    /** Stored booking requests per client address and calendar day (F2.1: 20). */
    BOOKING_REQUESTS_PER_IP_PER_DAY: z.coerce.number().int().min(1).max(10_000).default(20),
    /** Minimum seconds between form start and submission (F2.1: 3). 0 disables the check. */
    FORM_MIN_FILL_SECONDS: z.coerce.number().int().min(0).max(3600).default(3),
    /** What a failed timing check does. F2.1: log only, never refuse ("log"). */
    FORM_TIMING_ACTION: z.enum(["log", "reject"]).default("log"),
    /** Lifetime of a signed form start token. */
    FORM_TOKEN_MAX_AGE_HOURS: z.coerce.number().int().min(1).max(168).default(24),
    /**
     * Clerk (F3.1). Without CLERK_JWT_KEY authentication is off: the public API works and every
     * bearer token gets 401. The PEM key is public; the secret key only serves the Backend API
     * lookups (customer linking, owner bootstrap) and is never sent to the website.
     */
    CLERK_JWT_KEY: pemPublicKey.optional(),
    /** Frontend API URL of the Clerk instance (the exact `iss` of its session tokens). */
    CLERK_ISSUER: z
      .string()
      .regex(/^https:\/\/[a-z0-9.-]+$/i, "must be https://<frontend-api-host> without a path")
      .optional(),
    /** Website origins allowed in the token's `azp` claim. */
    CLERK_AUTHORIZED_PARTIES: originList.optional(),
    /** Only when a JWT template sets `aud`; Clerk session tokens have none. */
    CLERK_AUDIENCE: z
      .string()
      .transform((value) =>
        value
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean),
      )
      .optional(),
    CLERK_SECRET_KEY: z
      .string()
      .regex(/^sk_(test|live)_[A-Za-z0-9]+$/, "must be a Clerk secret key (sk_test_… or sk_live_…)")
      .optional(),
  })
  .superRefine((env, ctx) => {
    const clerkParts = [env.CLERK_JWT_KEY, env.CLERK_ISSUER, env.CLERK_AUTHORIZED_PARTIES];
    if (clerkParts.some((part) => part !== undefined)) {
      for (const [name, part] of [
        ["CLERK_JWT_KEY", env.CLERK_JWT_KEY],
        ["CLERK_ISSUER", env.CLERK_ISSUER],
        ["CLERK_AUTHORIZED_PARTIES", env.CLERK_AUTHORIZED_PARTIES],
      ] as const) {
        if (part === undefined || (Array.isArray(part) && part.length === 0)) {
          ctx.addIssue({
            code: "custom",
            path: [name],
            message: "required together with the other CLERK_ settings",
          });
        }
      }
    }
    if (env.CLERK_AUTHORIZED_PARTIES?.includes("*")) {
      ctx.addIssue({
        code: "custom",
        path: ["CLERK_AUTHORIZED_PARTIES"],
        message: "'*' is not allowed",
      });
    }
    if (
      env.NODE_ENV === "production" &&
      env.CLERK_AUTHORIZED_PARTIES?.some((origin) => !origin.startsWith("https://"))
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["CLERK_AUTHORIZED_PARTIES"],
        message: "must be https:// in production",
      });
    }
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
  abuse: AbuseConfig;
  auth: AuthConfig;
}

/** Clerk settings of the API (F3.1). */
export interface AuthConfig {
  /** null: authentication not configured (all bearer tokens get 401). */
  verifier: {
    jwtKey: string;
    issuer: string;
    authorizedParties: string[];
    audience: string[];
  } | null;
  /** Backend API key for customer linking and the owner bootstrap; null: those return 503. */
  secretKey: string | null;
}

export function authConfig(env: Env): AuthConfig {
  return {
    verifier:
      env.CLERK_JWT_KEY && env.CLERK_ISSUER && env.CLERK_AUTHORIZED_PARTIES?.length
        ? {
            jwtKey: env.CLERK_JWT_KEY,
            issuer: env.CLERK_ISSUER,
            authorizedParties: env.CLERK_AUTHORIZED_PARTIES,
            audience: env.CLERK_AUDIENCE ?? [],
          }
        : null,
    secretKey: env.CLERK_SECRET_KEY ?? null,
  };
}

/** Abuse protection beyond the per-route rate limits (F2.4). */
export interface AbuseConfig {
  /** null: a random secret per process (development and tests only). */
  signingSecret: string | null;
  bookingRequestsPerDay: number;
  minFillSeconds: number;
  timingAction: "log" | "reject";
  formTokenMaxAgeSeconds: number;
}

export const defaultAbuseConfig: AbuseConfig = {
  signingSecret: null,
  bookingRequestsPerDay: 20,
  minFillSeconds: 3,
  timingAction: "log",
  formTokenMaxAgeSeconds: 24 * 3600,
};

export function serverConfig(env: Env): ServerConfig {
  // Only the API server needs the secret; migrations and the seed run without it.
  if (env.NODE_ENV === "production" && !env.REQUEST_SIGNING_SECRET) {
    throw new Error("Invalid environment: REQUEST_SIGNING_SECRET: is required in production");
  }
  return {
    nodeEnv: env.NODE_ENV,
    host: env.HOST,
    port: env.PORT,
    logLevel: env.LOG_LEVEL,
    corsOrigins: env.CORS_ORIGIN,
    trustProxy: env.TRUST_PROXY?.trim() || false,
    auth: authConfig(env),
    abuse: {
      signingSecret: env.REQUEST_SIGNING_SECRET ?? null,
      bookingRequestsPerDay: env.BOOKING_REQUESTS_PER_IP_PER_DAY,
      minFillSeconds: env.FORM_MIN_FILL_SECONDS,
      timingAction: env.FORM_TIMING_ACTION,
      formTokenMaxAgeSeconds: env.FORM_TOKEN_MAX_AGE_HOURS * 3600,
    },
  };
}

/** What the start-up log may show: whether a secret is present, never its value. */
export function describeEnv(env: Env) {
  return {
    nodeEnv: env.NODE_ENV,
    databaseUrl: env.DATABASE_URL ? "present" : "missing",
    corsOrigins: env.CORS_ORIGIN.length,
    trustProxy: env.TRUST_PROXY ? "configured" : "off",
    requestSigningSecret: env.REQUEST_SIGNING_SECRET ? "present" : "missing",
    bookingRequestsPerDay: env.BOOKING_REQUESTS_PER_IP_PER_DAY,
    formTiming: `${env.FORM_TIMING_ACTION} < ${env.FORM_MIN_FILL_SECONDS}s`,
    clerkAuth: env.CLERK_JWT_KEY ? "configured" : "disabled",
    clerkAuthorizedParties: env.CLERK_AUTHORIZED_PARTIES?.length ?? 0,
    clerkSecretKey: env.CLERK_SECRET_KEY
      ? env.CLERK_SECRET_KEY.startsWith("sk_live_")
        ? "present (production instance)"
        : "present (development instance)"
      : "missing",
  };
}

export { roleName };
