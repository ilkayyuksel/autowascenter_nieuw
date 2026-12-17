/**
 * One-time bootstrap of the first owner (F3.1). A deliberate local action; there is no HTTP route
 * for it and no way to make oneself an administrator through the website or the API.
 *
 *   npm run admin:bootstrap-owner -- --clerk-user-id user_… --display-name "Naam" \
 *     --confirm user_…
 *
 * Needs DATABASE_URL and CLERK_SECRET_KEY (backend/.env, never in Git). The Clerk user must exist,
 * must not be banned or locked and must have a verified primary e-mail address. Works only while
 * no active owner exists; afterwards owners manage staff through the admin API (F3.2).
 * `--confirm` repeats the user id, so a pasted command cannot run by accident.
 */
import { parseArgs } from "node:util";
import { isClerkUserId } from "../auth/clerk-verifier.ts";
import { createClerkIdentityProvider } from "../auth/identity.ts";
import { readEnv, requireValue } from "../config/env.ts";
import { createDatabase } from "../db/client.ts";
import { DomainError } from "../repositories/errors.ts";
import { bootstrapOwner } from "../services/staff.service.ts";

const usage =
  'Usage: npm run admin:bootstrap-owner -- --clerk-user-id user_… --display-name "Naam" --confirm user_…';

const messages: Record<string, string> = {
  OWNER_EXISTS: "An active owner already exists. Nothing changed.",
  UNKNOWN_CLERK_USER: "Clerk does not know this user id. Nothing changed.",
  ACCOUNT_DISABLED: "This Clerk user is banned or locked. Nothing changed.",
  EMAIL_NOT_VERIFIED: "This Clerk user has no verified primary e-mail address. Nothing changed.",
  IDENTITY_UNAVAILABLE: "Clerk could not be reached or rejected the secret key. Nothing changed.",
  PROFILE_INVALID: "The display name must have 1 to 80 characters. Nothing changed.",
};

const { values } = parseArgs({
  options: {
    "clerk-user-id": { type: "string" },
    "display-name": { type: "string" },
    confirm: { type: "string" },
  },
  strict: true,
});
const clerkUserId = values["clerk-user-id"];
const displayName = values["display-name"];
if (!clerkUserId || !displayName || !isClerkUserId(clerkUserId)) {
  console.error(usage);
  process.exit(2);
}
if (values.confirm !== clerkUserId) {
  console.error("--confirm must repeat the Clerk user id exactly. Nothing changed.");
  process.exit(2);
}

const env = readEnv();
const { db, close } = createDatabase(requireValue(env.DATABASE_URL, "DATABASE_URL"), { max: 1 });
try {
  const identity = createClerkIdentityProvider(
    requireValue(env.CLERK_SECRET_KEY, "CLERK_SECRET_KEY"),
  );
  const { staffMember, created } = await bootstrapOwner(db, identity, { clerkUserId, displayName });
  console.log(
    `${created ? "Created" : "Activated"} owner ${staffMember.displayName} (${staffMember.id}).`,
  );
} catch (error) {
  if (error instanceof DomainError && messages[error.code]) {
    console.error(messages[error.code]);
  } else {
    console.error("Bootstrap failed:", error instanceof Error ? error.message : error);
  }
  process.exitCode = 1;
} finally {
  await close();
}
