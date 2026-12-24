/**
 * Local Clerk DEVELOPMENT setup (F3.3). Run on the development PC, from the repository root:
 *
 *   node ops/clerk-dev-setup.mjs                 keys → ignored .env files, then start the stack
 *   node ops/clerk-dev-setup.mjs --config-only   keys only, leaves Docker alone
 *
 * Also the way to renew the keys: rotate them in the Clerk Dashboard and run it again.
 *
 * - Signs in to and links the official Clerk CLI, and reads the development keys straight into
 *   memory (`env pull --print`); they are written only to the Git-ignored .env files.
 * - Refuses production keys, another application, and keys that do not belong together.
 * - Never prints a value. The report (ops/clerk-dev-setup.log, ignored by Git) holds statuses only.
 * - Never migrates, seeds, deletes data or volumes, commits or pushes.
 */
import { spawnSync } from "node:child_process";
import { createPublicKey } from "node:crypto";
import { existsSync, readFileSync, statfsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Public identifiers of "Autowascenter Development"; not secrets.
const APP_ID = "app_3NjwNOih8hWPbo3ky2H2PMWSFul";
const PUBLISHABLE_KEY = "pk_test_Y29ycmVjdC1hc3AtNTE0OC5jbGVyay5hY2NvdW50cy5kZXYk";
// The address the website is opened at; must equal the token's azp exactly.
const AUTHORIZED_PARTIES = "http://localhost:3100";
// The same official package; npx only when bunx cannot run it.
const RUNNERS = ["bunx clerk@latest", "npx -y clerk@latest"];
const MIN_FREE_GB = 10;

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const reportFile = join(root, "ops", "clerk-dev-setup.log");
const report = [];
const note = (line) => {
  report.push(line);
  console.log(line);
};
const heading = (title) => note(`\n== ${title}`);

class Stop extends Error {}
const stop = (message) => {
  throw new Stop(message);
};

/** Constant command lines only; the shell finds bunx.exe as well as bunx.cmd on Windows. */
const shell = (command) =>
  spawnSync(command, {
    cwd: root,
    shell: true,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, NODE_OPTIONS: "", NO_COLOR: "1" },
  });
/** The last lines of a failure, without URL parameters, keys, tokens or e-mail addresses. */
const reason = (result) =>
  `${result.stderr ?? ""}\n${result.error?.message ?? ""}`
    .replace(/\x1b\[[0-9;]*m/g, "")
    .replace(/(https?:\/\/[^\s?#]+)[?#]\S*/g, "$1?…")
    .replace(/\S+@\S+\.\S+/g, "<e-mail>")
    .replace(/[\w-]{24,}/g, "<weggelaten>")
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .slice(-8)
    .join("\n");
const run = (file, args, options = {}) =>
  spawnSync(file, args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 1 << 26,
    ...options,
  });
const git = (...args) => {
  const result = run("git", args);
  return result.status === 0 ? result.stdout.trimEnd() : `(git-fout ${result.status})`;
};

function gitReport() {
  heading("Git");
  const branch = git("branch", "--show-current");
  note(`branch: ${branch}`);
  note(`status:\n${git("status", "--short") || "(schoon)"}`);
  note(`log:\n${git("log", "--oneline", "-8")}`);
  note(`remote: ${git("remote", "get-url", "origin").replace(/\/\/[^@/]*@/, "//***@")}`);
  note(`voor op origin/main: ${git("rev-list", "--count", "origin/main..main")}`);
  if (branch !== "main") stop("Je staat niet op main.");
}

function pullKeys() {
  heading("Clerk CLI");
  const clerk = RUNNERS.find((runner) => {
    const version = shell(`${runner} --version`);
    note(`${runner}: ${version.status === 0 ? version.stdout.trim() : `FOUT\n${reason(version)}`}`);
    return version.status === 0;
  });
  if (!clerk) stop("De Clerk CLI start niet.");
  const attempt = (args, message) => {
    const result = shell(`${clerk} ${args}`);
    if (result.status !== 0) {
      note(reason(result));
      stop(message);
    }
    return result.stdout;
  };
  if (shell(`${clerk} whoami`).status !== 0) {
    note("Niet aangemeld: je browser opent om je bij Clerk aan te melden.");
    attempt("auth login", "Aanmelden bij Clerk mislukt.");
  }
  note("aangemeld: ja");
  attempt(`link --app ${APP_ID}`, "Koppelen aan Autowascenter Development mislukt.");
  note(`gekoppeld aan: ${APP_ID}`);
  const pulled = attempt(
    `env pull --app ${APP_ID} --instance dev --print`,
    "Ophalen van de development-sleutels mislukt.",
  );
  const keys = [
    ...pulled.matchAll(/^\s*(?:export\s+)?\w+=["']?([ps]k_\w+?_[\w+/=-]+)["']?\s*$/gm),
  ].map((match) => match[1]);
  if (keys.some((key) => /^[ps]k_live_/.test(key)))
    stop("Productiesleutel ontvangen; niets geschreven.");
  const secretKey = keys.find((key) => /^sk_test_[A-Za-z0-9]+$/.test(key));
  if (!secretKey) stop("Geen geldige development Secret Key ontvangen.");
  if (keys.find((key) => key.startsWith("pk_test_")) !== PUBLISHABLE_KEY) {
    stop("De CLI geeft sleutels van een andere applicatie; niets geschreven.");
  }
  return secretKey;
}

async function getJson(url, headers) {
  const response = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) stop(`${new URL(url).host} antwoordt met ${response.status}.`);
  return response.json();
}

/** The signing key as the instance publishes it, cross-checked with the secret key's instance. */
async function verificationKey(secretKey) {
  heading("Verificatiesleutel");
  // A publishable key is the base64 of the instance's Frontend API host followed by "$".
  const host = Buffer.from(PUBLISHABLE_KEY.slice("pk_test_".length), "base64").toString();
  if (!/^[a-z0-9-]+\.clerk\.accounts\.dev\$$/.test(host)) stop("Geen development-instance.");
  const issuer = `https://${host.slice(0, -1)}`;
  const published = (await getJson(`${issuer}/.well-known/jwks.json`)).keys ?? [];
  const own =
    (
      await getJson("https://api.clerk.com/v1/jwks", {
        authorization: `Bearer ${secretKey}`,
      })
    ).keys ?? [];
  const matching = published.filter((a) => own.some((b) => a.kid === b.kid && a.n === b.n));
  if (matching.length !== 1 || matching[0].kty !== "RSA") {
    stop(`Verwacht precies één RSA-sleutel van deze instance, gevonden: ${matching.length}.`);
  }
  const key = createPublicKey({ key: matching[0], format: "jwk" });
  note(`issuer: ${issuer}`);
  note(`RSA ${key.asymmetricKeyDetails.modulusLength} bits; Secret Key hoort bij deze instance`);
  const pem = key.export({ type: "spki", format: "pem" }).trim().replace(/\r?\n/g, "\\n");
  return { issuer, pem };
}

/** Sets the given variables and leaves every other line of the file byte for byte as it was. */
function mergeEnv(content, values) {
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const names = Object.keys(values);
  const nameOf = (line) => /^\uFEFF?\s*(?:export\s+)?([A-Za-z_]\w*)\s*=/.exec(line)?.[1];
  const seen = new Set();
  const lines = (content === "" ? [] : content.split(/\r?\n/)).flatMap((line) => {
    const name = nameOf(line);
    if (!name || !names.includes(name)) return [line];
    if (seen.has(name)) return []; // a duplicate would win over the value set here
    seen.add(name);
    return [`${name}=${values[name]}`];
  });
  while (lines.at(-1) === "") lines.pop();
  for (const name of names) if (!seen.has(name)) lines.push(`${name}=${values[name]}`);
  return lines.join(eol) + eol;
}

function writeEnvFiles({ secretKey, issuer, pem }) {
  heading("Environmentbestanden");
  const api = (prefix) => ({
    [`${prefix}CLERK_JWT_KEY`]: pem,
    [`${prefix}CLERK_ISSUER`]: issuer,
    [`${prefix}CLERK_AUTHORIZED_PARTIES`]: AUTHORIZED_PARTIES,
    [`${prefix}CLERK_SECRET_KEY`]: secretKey,
  });
  const targets = [
    [".env.local", { VITE_CLERK_PUBLISHABLE_KEY: PUBLISHABLE_KEY }],
    ["backend/.env", api("")],
    ["deploy/.env", { AW_CLERK_PUBLISHABLE_KEY: PUBLISHABLE_KEY, ...api("AW_") }],
  ];
  // Check everything first, so a refusal leaves no half-written set.
  for (const [file] of targets) {
    if (run("git", ["check-ignore", "-q", file]).status !== 0) stop(`${file} is niet genegeerd.`);
    if (git("ls-files", "--", file)) stop(`${file} staat in Git.`);
    if (file !== ".env.local" && !existsSync(join(root, file))) {
      stop(`${file} ontbreekt; maak het eerst aan vanuit ${file}.example.`);
    }
  }
  for (const [file, values] of targets) {
    const path = join(root, file);
    writeFileSync(path, mergeEnv(existsSync(path) ? readFileSync(path, "utf8") : "", values));
    const written = readFileSync(path, "utf8").split(/\r?\n/);
    for (const [name, value] of Object.entries(values)) {
      const line = written.find((entry) => entry.startsWith(`${name}=`));
      note(
        `${file} ${name}: ${!line ? "ONTBREEKT" : line === `${name}=${value}` ? "AANWEZIG" : "ONGELDIG"}`,
      );
    }
  }
}

const compose = ["compose", "-f", "deploy/compose.yaml", "-f", "deploy/compose.local.yaml"];
const status = async (url) => {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(5_000) })).status;
  } catch {
    return "geen antwoord";
  }
};
/** One number from the local database; "?" when the table does not exist yet. */
const count = (query) => {
  const command = `PGPASSWORD="$POSTGRES_PASSWORD" psql -U aw_new_owner -d autowascenter_new -tAc "${query}"`;
  const result = run("docker", [...compose, "exec", "-T", "postgres", "sh", "-c", command]);
  return result.status === 0 ? result.stdout.trim() : "?";
};

async function startStack() {
  heading("Docker (project autowascenter-new)");
  const disk = statfsSync(root);
  const freeGb = (disk.bavail * disk.bsize) / 1024 ** 3;
  note(`vrije schijfruimte: ${freeGb.toFixed(1)} GB`);
  if (freeGb < MIN_FREE_GB) {
    stop(
      `Maak eerst minstens ${MIN_FREE_GB} GB vrij; een volle schijf kan de databank beschadigen.`,
    );
  }
  if (run("docker", ["info"]).status !== 0) stop("Docker draait niet. Start Docker Desktop.");
  const config = run("docker", [...compose, "config", "-q"]);
  note(`compose config: ${config.status === 0 ? "OK" : "FOUT"}`);
  if (config.status !== 0) stop("De Compose-configuratie is ongeldig.");
  const up = run("docker", [...compose, "up", "-d", "--build"], {
    stdio: "inherit",
  });
  note(`build en start: ${up.status === 0 ? "OK" : "FOUT"}`);

  let ready;
  for (let attempt = 0; attempt < 20; attempt++) {
    ready = await status("http://127.0.0.1:3101/health/ready");
    if (ready === 200) break;
    await new Promise((resolve) => setTimeout(resolve, 3_000));
  }
  note(`/health/live: ${await status("http://127.0.0.1:3101/health/live")}`);
  note(`/health/ready: ${ready}`);
  note(`website: ${await status("http://localhost:3100/")}`);
  const ps = run("docker", [...compose, "ps", "-a", "--format", "{{.Service}}: {{.Status}}"]);
  note(ps.stdout.trim());
  const journal = JSON.parse(
    readFileSync(join(root, "backend/drizzle/meta/_journal.json"), "utf8"),
  );
  const applied = count("SELECT count(*) FROM drizzle.__drizzle_migrations");
  note(`migraties toegepast: ${applied} van ${journal.entries.length}`);
  note(`klantrecords: ${count("SELECT count(*) FROM app.customers")}`);
  const owners = "SELECT count(*) FROM app.staff_members WHERE role = 'owner' AND active";
  note(`actieve owners: ${count(owners)}`);
  if (up.status !== 0) stop("De stack is niet volledig gestart.");
}

async function main() {
  let failed = false;
  note(`Clerk Development setup, ${new Date().toISOString()}, Node ${process.version}`);
  try {
    gitReport();
    const secretKey = pullKeys();
    writeEnvFiles({ secretKey, ...(await verificationKey(secretKey)) });
    if (!process.argv.includes("--config-only")) await startStack();
    heading("KLAAR");
  } catch (error) {
    failed = true;
    // Only our own messages are safe to show; anything else is reduced to its type.
    heading(
      `GESTOPT: ${error instanceof Stop ? error.message : `${error?.name} ${error?.code ?? ""}`}`,
    );
  }
  writeFileSync(reportFile, `${report.join("\n")}\n`);
  console.log(`\nVerslag zonder geheime waarden: ${reportFile}`);
  process.exitCode = failed ? 1 : 0;
}

await main();
