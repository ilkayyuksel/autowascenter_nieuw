/**
 * F5.1: manual, consistent backup of one Compose project's PostgreSQL database and media volume
 * into one verified bundle (docs/OPERATIONS_BACKUP_RESTORE.md).
 *
 *  1. Finds the project's running `postgres` container and its `media_data` volume by Compose
 *     labels (no names are assumed) and refuses unknown running services of the project.
 *  2. Stops the writers (`api`, `email-worker`); PostgreSQL keeps running for the dump.
 *  3. Records row counts and the database's media references, dumps with `pg_dump -Fc`, lists
 *     every media file with its SHA-256 and archives the volume with tar (read-only mount).
 *  4. Restarts exactly the containers it stopped, also when a step failed.
 *  5. Writes manifest.json and SHA256SUMS, verifies the bundle and only then renames the
 *     `.partial` folder to its final name. A failed run leaves no partial folder behind.
 */
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  BUNDLE_FORMAT,
  BackupError,
  DATA_FILES,
  MANIFEST,
  SUMS,
  checkReferences,
  defaultBackupRoot,
  ensurePrivateDir,
  isInside,
  mediaListing,
  mediaReferences,
  must,
  projectContainers,
  projectVolume,
  psql,
  repoRoot,
  sha256File,
  stamp,
  tableCounts,
  tail,
  type Manifest,
  type Runner,
} from "./common.ts";
import { verifyBundle } from "./verify.ts";

/** Services that write to the database or the media volume and are stopped during a backup. */
export const WRITER_SERVICES = ["api", "email-worker"];
/** Services that may keep running: the database itself and the website (reads through the API). */
const ALLOWED_RUNNING = new Set(["postgres", "web", ...WRITER_SERVICES]);
/** The old production project on the VPS: this tool never touches it. */
const FORBIDDEN_PROJECTS = new Set(["autowascenter"]);

const PG_DUMP =
  'PGPASSWORD="$POSTGRES_PASSWORD" exec pg_dump -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc';

export type BackupOptions = {
  project: string;
  /** Root folder for bundles; default ~/autowascenter-backups. Never inside the repository. */
  outRoot?: string;
  now?: () => Date;
};

export type BackupResult = {
  dir: string;
  manifest: Manifest;
  checks: Record<string, string>;
  /** Containers that could not be started again (the bundle itself is valid). */
  restartFailures: string[];
};

async function pathExists(path: string) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function gitState(run: Runner) {
  const head = await run("git", ["-C", repoRoot, "rev-parse", "HEAD"]);
  const status = await run("git", [
    "-C",
    repoRoot,
    "status",
    "--porcelain",
    "--untracked-files=no",
  ]);
  return {
    commit: head.code === 0 ? head.stdout.trim() : "unknown",
    dirty: status.code !== 0 || status.stdout.trim() !== "",
  };
}

async function restart(run: Runner, names: string[]) {
  const failures: string[] = [];
  for (const name of names) {
    const result = await run("docker", ["start", name]);
    if (result.code !== 0) failures.push(`${name}: ${tail(result.stderr)}`);
  }
  return failures;
}

export async function runBackup(run: Runner, options: BackupOptions): Promise<BackupResult> {
  const { project } = options;
  const now = options.now ?? (() => new Date());
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(project)) {
    throw new BackupError("INVALID_PROJECT", "Give the Compose project name with --project");
  }
  if (FORBIDDEN_PROJECTS.has(project)) {
    throw new BackupError("FORBIDDEN_PROJECT", `Project ${project} is never touched by this tool`);
  }
  const outRoot = resolve(options.outRoot ?? defaultBackupRoot());
  if (isInside(outRoot, repoRoot)) {
    throw new BackupError(
      "DESTINATION_IN_REPOSITORY",
      "Backups must be stored outside the repository",
    );
  }

  // 1. What exists, found by Compose labels.
  const containers = await projectContainers(run, project);
  const postgres = containers.find((c) => c.service === "postgres" && c.state === "running");
  if (!postgres) {
    throw new BackupError(
      "MISSING_DATABASE_CONTAINER",
      `No running postgres container in project ${project}`,
    );
  }
  const mediaVolume = await projectVolume(run, project, "media_data");
  if (!mediaVolume) {
    throw new BackupError("MISSING_MEDIA_VOLUME", `No media_data volume in project ${project}`);
  }
  const unexpected = containers.filter(
    (c) => c.state === "running" && !ALLOWED_RUNNING.has(c.service),
  );
  if (unexpected.length > 0) {
    throw new BackupError(
      "UNEXPECTED_WRITER",
      `Unexpected running containers (finish them first): ${unexpected.map((c) => c.name).join(", ")}`,
    );
  }

  // 2. A new, unique, private destination; never overwrite.
  const projectRoot = join(outRoot, project);
  await ensurePrivateDir(outRoot, run);
  await mkdir(projectRoot, { recursive: true, mode: 0o700 });
  const startedAt = now();
  const name = `${project}-${stamp(startedAt)}`;
  const finalDir = join(projectRoot, name);
  const partial = join(projectRoot, `.${name}.partial`);
  if ((await pathExists(finalDir)) || (await pathExists(partial))) {
    throw new BackupError(
      "DESTINATION_EXISTS",
      `Backup ${name} already exists; nothing was overwritten`,
    );
  }
  await mkdir(partial, { mode: 0o700 });

  const stopped: string[] = [];
  let restartFailures: string[] = [];
  try {
    let tables: Record<string, number>;
    let references: Awaited<ReturnType<typeof mediaReferences>>;
    let listing: Awaited<ReturnType<typeof mediaListing>>;
    let serverVersion: string;
    let database: string;
    let bootstrapUser: string;
    let pgDumpVersion: string;
    try {
      [serverVersion = ""] = await psql(run, postgres.name, "SHOW server_version");
      [database = "", bootstrapUser = ""] = (
        await psql(run, postgres.name, "SELECT current_database(), current_user")
      )[0]!.split("|");
      pgDumpVersion = (
        await must(run, "DUMP_FAILED", "pg_dump --version", [
          "exec",
          postgres.name,
          "pg_dump",
          "--version",
        ])
      ).stdout.trim();

      // 3. Quiesce: stop the writers, keep PostgreSQL running.
      for (const writer of containers.filter(
        (c) => WRITER_SERVICES.includes(c.service) && c.state === "running",
      )) {
        await must(run, "STOP_FAILED", `docker stop ${writer.name}`, [
          "stop",
          "--time",
          "30",
          writer.name,
        ]);
        stopped.push(writer.name);
      }

      // 4. Snapshot.
      tables = await tableCounts(run, postgres.name);
      references = await mediaReferences(run, postgres.name);
      await must(run, "DUMP_FAILED", "pg_dump", ["exec", postgres.name, "sh", "-c", PG_DUMP], {
        stdoutFile: join(partial, "db.dump"),
      });
      listing = await mediaListing(run, postgres.image, mediaVolume, "MEDIA_ARCHIVE_FAILED");
      await writeFile(join(partial, "media-files.txt"), listing.text, { mode: 0o600, flag: "wx" });
      await must(
        run,
        "MEDIA_ARCHIVE_FAILED",
        "media archive",
        [
          "run",
          "--rm",
          "--network",
          "none",
          "-v",
          `${mediaVolume}:/data/media:ro`,
          postgres.image,
          "tar",
          "-C",
          "/data/media",
          "-cf",
          "-",
          ".",
        ],
        { stdoutFile: join(partial, "media.tar") },
      );
      // Nothing may have changed while the writers were stopped.
      const after = await tableCounts(run, postgres.name);
      if (JSON.stringify(after) !== JSON.stringify(tables)) {
        throw new BackupError("INCONSISTENT", "Row counts changed during the backup; repeat it");
      }
    } finally {
      // 5. Always start again what was stopped, also after an error.
      restartFailures = await restart(run, stopped);
    }

    const references_ = checkReferences(references, listing.files);
    const files: Manifest["files"] = {};
    for (const file of DATA_FILES) {
      const path = join(partial, file);
      files[file] = { bytes: (await stat(path)).size, sha256: await sha256File(path) };
    }
    const apiContainer = containers.find((c) => c.service === "api");
    const manifest: Manifest = {
      format: BUNDLE_FORMAT,
      complete: true,
      createdAt: startedAt.toISOString(),
      finishedAt: now().toISOString(),
      source: {
        project,
        postgresContainer: postgres.name,
        postgresImage: postgres.image,
        apiImage: apiContainer?.image ?? null,
        mediaVolume,
        mediaMountPath: "/data/media",
        stoppedServices: stopped,
      },
      git: await gitState(run),
      postgres: {
        serverVersion,
        major: Number.parseInt(serverVersion, 10),
        database,
        bootstrapUser,
        dumpFormat: "custom",
        pgDumpVersion,
        tables,
      },
      media: {
        archive: "media.tar",
        archiveFormat: "tar",
        archiveRoot: ". (the volume root, mounted at /data/media)",
        listing: "media-files.txt",
        fileCount: listing.files.length,
        totalBytes: listing.files.reduce((sum, f) => sum + f.bytes, 0),
        references: references_,
      },
      files,
    };
    await writeFile(join(partial, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`, {
      mode: 0o600,
      flag: "wx",
    });
    const sums: string[] = [];
    for (const file of [MANIFEST, ...DATA_FILES]) {
      sums.push(`${await sha256File(join(partial, file))}  ${file}`);
    }
    await writeFile(join(partial, SUMS), `${sums.join("\n")}\n`, { mode: 0o600, flag: "wx" });

    // 6. Only a verified bundle gets its final name.
    const { checks } = await verifyBundle(partial, run);
    await rename(partial, finalDir);
    return { dir: finalDir, manifest, checks, restartFailures };
  } catch (error) {
    await rm(partial, { recursive: true, force: true });
    if (restartFailures.length > 0 && error instanceof Error) {
      error.message += ` | ALSO: could not restart ${restartFailures.join("; ")}`;
    }
    throw error;
  }
}
