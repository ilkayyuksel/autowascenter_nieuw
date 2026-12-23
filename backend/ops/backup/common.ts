/**
 * F5.1: shared parts of the manual backup, verification and restore test
 * (docs/OPERATIONS_BACKUP_RESTORE.md).
 *
 * Everything runs through the Docker CLI on the host. Database secrets never leave their
 * container: every database command runs as `docker exec … sh -c` and reads
 * `$POSTGRES_PASSWORD` inside the container, so no password appears in an argument, a log or a
 * file of the bundle. Nothing here reads `deploy/.env*`.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { chmod, mkdir, readFile } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export type RunOptions = {
  /** Streams this file into the command's stdin. */
  stdinFile?: string;
  /** Streams stdout into this new file (never overwrites, mode 0600) instead of collecting it. */
  stdoutFile?: string;
};
export type RunResult = { code: number; stdout: string; stderr: string };
/** Runs a command without a shell. Injected so the tests can simulate Docker. */
export type Runner = (
  command: string,
  args: readonly string[],
  options?: RunOptions,
) => Promise<RunResult>;

export class BackupError extends Error {
  readonly code: string;
  /** Technical report gathered until the failure (restore test), never personal data. */
  details: unknown = undefined;
  constructor(code: string, message: string) {
    super(message);
    this.name = "BackupError";
    this.code = code;
  }
}

export const spawnRunner: Runner = (command, args, options = {}) =>
  new Promise((resolvePromise, reject) => {
    const child = spawn(command, [...args], {
      stdio: [options.stdinFile ? "pipe" : "ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    const pending: Promise<void>[] = [];
    if (options.stdoutFile) {
      const out = createWriteStream(options.stdoutFile, { flags: "wx", mode: 0o600 });
      child.stdout!.pipe(out);
      pending.push(
        new Promise((done, failed) => {
          out.on("finish", done);
          out.on("error", failed);
        }),
      );
    } else {
      child.stdout!.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    }
    child.stderr!.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-16_000);
    });
    if (options.stdinFile) {
      const input = createReadStream(options.stdinFile);
      input.on("error", reject);
      // The command may exit before reading everything (e.g. on an error); that is its result.
      child.stdin!.on("error", () => {});
      input.pipe(child.stdin!);
    }
    child.on("error", reject);
    child.on("close", (code) => {
      Promise.all(pending).then(() => resolvePromise({ code: code ?? 1, stdout, stderr }), reject);
    });
  });

/** Last lines of a command's error output, for an error message (never contains secrets). */
export function tail(text: string, lines = 6): string {
  return text.trim().split(/\r?\n/).slice(-lines).join(" | ").slice(0, 600);
}

/** Runs and throws a BackupError with `code` when the command fails. */
export async function must(
  run: Runner,
  code: string,
  what: string,
  args: readonly string[],
  options?: RunOptions,
): Promise<RunResult> {
  const result = await run("docker", args, options);
  if (result.code !== 0) {
    throw new BackupError(code, `${what} failed (exit ${result.code}): ${tail(result.stderr)}`);
  }
  return result;
}

export async function sha256File(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/** The repository root (this file is backend/ops/backup/common.ts). */
export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** Default backup location: outside the repository, in the user's home directory. */
export const defaultBackupRoot = () => join(homedir(), "autowascenter-backups");

export function isInside(child: string, parent: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel === "" || (!rel.startsWith("..") && !rel.startsWith(sep) && !/^[a-zA-Z]:/.test(rel));
}

/**
 * Creates a backup folder readable by the current user only: mode 0700 on Linux/macOS, an ACL
 * without inheritance granting only the current user full control on Windows.
 */
export async function ensurePrivateDir(path: string, run: Runner = spawnRunner): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  if (process.platform === "win32") {
    const user = `${process.env["USERDOMAIN"] ? process.env["USERDOMAIN"] + "\\" : ""}${userInfo().username}`;
    const result = await run("icacls", [path, "/inheritance:r", "/grant:r", `${user}:(OI)(CI)F`]);
    if (result.code !== 0) {
      throw new BackupError(
        "PERMISSIONS_FAILED",
        `icacls failed: ${tail(result.stderr || result.stdout)}`,
      );
    }
  } else {
    await chmod(path, 0o700);
  }
}

/** UTC timestamp usable in a file name: 20261224T001502Z. */
export const stamp = (date: Date) =>
  date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");

// ---------------------------------------------------------------------------------------------
// Docker queries

export type ProjectContainer = {
  id: string;
  service: string;
  state: string;
  name: string;
  image: string;
};

/** All containers of a Compose project, found by Compose's own labels. */
export async function projectContainers(run: Runner, project: string): Promise<ProjectContainer[]> {
  const result = await must(run, "DOCKER_UNAVAILABLE", "docker ps", [
    "ps",
    "-a",
    "--filter",
    `label=com.docker.compose.project=${project}`,
    "--format",
    '{{.ID}}\t{{.Label "com.docker.compose.service"}}\t{{.State}}\t{{.Names}}\t{{.Image}}',
  ]);
  return result.stdout
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => {
      const [id = "", service = "", state = "", name = "", image = ""] = line.split("\t");
      return { id, service, state, name, image };
    });
}

/** The project's volume with the given Compose key (e.g. media_data), or null. */
export async function projectVolume(run: Runner, project: string, key: string) {
  const result = await must(run, "DOCKER_UNAVAILABLE", "docker volume ls", [
    "volume",
    "ls",
    "--filter",
    `label=com.docker.compose.project=${project}`,
    "--filter",
    `label=com.docker.compose.volume=${key}`,
    "--format",
    "{{.Name}}",
  ]);
  const names = result.stdout.split(/\r?\n/).filter((n) => n.trim());
  if (names.length > 1) throw new BackupError("AMBIGUOUS_VOLUME", `More than one ${key} volume`);
  return names[0] ?? null;
}

// ---------------------------------------------------------------------------------------------
// Database helpers (run inside a PostgreSQL container; the password stays in the container)

const PSQL =
  'PGPASSWORD="$POSTGRES_PASSWORD" exec psql -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -X -At -v ON_ERROR_STOP=1 -F "|" -c "$AW_SQL"';

export async function psql(run: Runner, container: string, sql: string, code = "QUERY_FAILED") {
  const result = await must(run, code, "psql", [
    "exec",
    "-e",
    `AW_SQL=${sql}`,
    container,
    "sh",
    "-c",
    PSQL,
  ]);
  return result.stdout.split(/\r?\n/).filter((line) => line !== "");
}

/** Exact row counts of every table outside the system schemas (schema-qualified). */
export const TABLE_COUNTS_SQL = `SELECT n.nspname || '.' || c.relname,
  (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', n.nspname, c.relname), false, true, '')))[1]::text
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind = 'r' AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'
ORDER BY 1`;

export async function tableCounts(run: Runner, container: string) {
  const counts: Record<string, number> = {};
  for (const line of await psql(run, container, TABLE_COUNTS_SQL)) {
    const [table = "", count = ""] = line.split("|");
    counts[table] = Number(count);
  }
  return counts;
}

/** Every stored variant the database refers to: assets/<storage_key>/<variant>.webp. */
export const MEDIA_REFERENCES_SQL = `SELECT a.id, a.storage_key, a.status, v.variant, v.bytes
FROM app.media_assets a JOIN app.media_asset_variants v ON v.asset_id = a.id ORDER BY 2, 4`;

export type MediaReference = {
  assetId: string;
  storageKey: string;
  status: string;
  variant: string;
  bytes: number;
};

export async function mediaReferences(run: Runner, container: string): Promise<MediaReference[]> {
  return (await psql(run, container, MEDIA_REFERENCES_SQL)).map((line) => {
    const [assetId = "", storageKey = "", status = "", variant = "", bytes = "0"] = line.split("|");
    return { assetId, storageKey, status, variant, bytes: Number(bytes) };
  });
}

// ---------------------------------------------------------------------------------------------
// Media helpers (run in a throwaway container without network)

/** One line per file: `<sha256> <uid> <gid> <mode> <bytes> ./<path>`, sorted by path. */
export const MEDIA_LISTING_SCRIPT =
  'cd /data/media && find . -type f | LC_ALL=C sort | while IFS= read -r f; do s=$(sha256sum "$f" | cut -d" " -f1); st=$(stat -c "%u %g %a %s" "$f"); echo "$s $st $f"; done';

export type MediaFile = {
  sha256: string;
  uid: number;
  gid: number;
  mode: string;
  bytes: number;
  path: string;
};

export function parseListing(text: string): MediaFile[] {
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => {
      const match = /^([0-9a-f]{64}) (\d+) (\d+) ([0-7]+) (\d+) (\.\/.+)$/.exec(line);
      if (!match) throw new BackupError("INVALID_LISTING", "Unreadable media listing line");
      return {
        sha256: match[1]!,
        uid: Number(match[2]),
        gid: Number(match[3]),
        mode: match[4]!,
        bytes: Number(match[5]),
        path: match[6]!,
      };
    });
}

export async function mediaListing(run: Runner, image: string, volume: string, code: string) {
  const result = await must(run, code, "media listing", [
    "run",
    "--rm",
    "--network",
    "none",
    "-v",
    `${volume}:/data/media:ro`,
    image,
    "sh",
    "-c",
    MEDIA_LISTING_SCRIPT,
  ]);
  return { text: result.stdout, files: parseListing(result.stdout) };
}

/** Every referenced variant must exist on the volume with the size the database recorded. */
export function checkReferences(references: MediaReference[], files: MediaFile[]) {
  const byPath = new Map(files.map((f) => [f.path, f]));
  const referenced = new Set<string>();
  let missingFiles = 0;
  let sizeMismatches = 0;
  for (const ref of references) {
    const path = `./assets/${ref.storageKey}/${ref.variant}.webp`;
    referenced.add(path);
    const file = byPath.get(path);
    if (!file) missingFiles++;
    else if (file.bytes !== ref.bytes) sizeMismatches++;
  }
  return {
    assets: new Set(references.map((r) => r.storageKey)).size,
    activeAssets: new Set(references.filter((r) => r.status === "active").map((r) => r.storageKey))
      .size,
    variants: references.length,
    missingFiles,
    sizeMismatches,
    unreferencedFiles: files.filter((f) => !referenced.has(f.path)).length,
  };
}

// ---------------------------------------------------------------------------------------------
// Bundle layout

export const BUNDLE_FORMAT = "autowascenter-backup/1";
export const DATA_FILES = ["db.dump", "media.tar", "media-files.txt"] as const;
export const MANIFEST = "manifest.json";
export const SUMS = "SHA256SUMS";

export type Manifest = {
  format: string;
  complete: boolean;
  createdAt: string;
  finishedAt: string;
  source: {
    project: string;
    postgresContainer: string;
    postgresImage: string;
    apiImage: string | null;
    mediaVolume: string;
    mediaMountPath: string;
    stoppedServices: string[];
  };
  git: { commit: string; dirty: boolean };
  postgres: {
    serverVersion: string;
    major: number;
    database: string;
    bootstrapUser: string;
    dumpFormat: "custom";
    pgDumpVersion: string;
    tables: Record<string, number>;
  };
  media: {
    archive: "media.tar";
    archiveFormat: "tar";
    archiveRoot: string;
    listing: "media-files.txt";
    fileCount: number;
    totalBytes: number;
    references: ReturnType<typeof checkReferences>;
  };
  files: Record<string, { bytes: number; sha256: string }>;
};

/** Required manifest paths; a bundle missing any of them is incomplete. */
export const REQUIRED_MANIFEST_FIELDS: readonly (readonly string[])[] = [
  "format",
  "complete",
  "createdAt",
  "finishedAt",
  "source.project",
  "source.postgresImage",
  "source.mediaVolume",
  "source.mediaMountPath",
  "git.commit",
  "postgres.serverVersion",
  "postgres.major",
  "postgres.database",
  "postgres.bootstrapUser",
  "postgres.dumpFormat",
  "postgres.tables",
  "media.archive",
  "media.archiveRoot",
  "media.listing",
  "media.fileCount",
  "media.totalBytes",
  "media.references",
]
  .map((path) => path.split("."))
  .concat(DATA_FILES.map((file) => ["files", file]));

export function missingManifestFields(manifest: unknown): string[] {
  return REQUIRED_MANIFEST_FIELDS.filter((path) => {
    let value: unknown = manifest;
    for (const part of path) {
      if (value === null || typeof value !== "object" || !(part in value)) return true;
      value = (value as Record<string, unknown>)[part];
    }
    return value === null || value === undefined || value === "";
  }).map((path) => path.join("."));
}

export async function readManifest(dir: string): Promise<Manifest> {
  let manifest: unknown;
  try {
    manifest = JSON.parse(await readFile(join(dir, MANIFEST), "utf8"));
  } catch {
    throw new BackupError("INCOMPLETE_MANIFEST", "manifest.json is missing or not valid JSON");
  }
  const missing = missingManifestFields(manifest);
  if (missing.length > 0) {
    throw new BackupError("INCOMPLETE_MANIFEST", `manifest.json lacks: ${missing.join(", ")}`);
  }
  const m = manifest as Manifest;
  if (m.format !== BUNDLE_FORMAT || m.complete !== true) {
    throw new BackupError("INCOMPLETE_MANIFEST", "manifest.json is not a complete bundle manifest");
  }
  return m;
}
