/**
 * F5.1: full restore test of a bundle in a completely isolated, temporary environment
 * (docs/OPERATIONS_BACKUP_RESTORE.md §5).
 *
 * Everything it creates carries one generated id (`awrt-<utc>-<random>`) in its name and the label
 * `aw.restore-test=<id>`: an `--internal` network (no outside traffic, no host port), a fresh
 * PostgreSQL container of the bundle's image with the project's own init script (same roles,
 * new random passwords), a new database volume and a new media volume. Existing volumes are never
 * a target. Afterwards it removes exactly those resources, after checking their label.
 *
 * Checks: empty target, pg_restore without errors, schemas and row counts equal to the manifest,
 * every media file with the same SHA-256 (and owner and mode), every database reference present,
 * and the API image itself serving the restored files (health and media endpoints).
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BackupError,
  checkReferences,
  mediaListing,
  mediaReferences,
  must,
  psql,
  repoRoot,
  stamp,
  tableCounts,
  tail,
  type Runner,
} from "./common.ts";
import { verifyBundle } from "./verify.ts";

const LABEL = "aw.restore-test";

const PG_RESTORE =
  'PGPASSWORD="$POSTGRES_PASSWORD" exec pg_restore -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" --exit-on-error --single-transaction';
const PG_READY = 'pg_isready -q -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"';

/**
 * Run inside the restored API container with the API's own storage module (the code that serves
 * every media response): reads each referenced variant and hashes it.
 */
const STORAGE_CHECK = `
const { LocalMediaStorage } = await import("/app/backend/src/media/storage.ts");
const { createHash } = await import("node:crypto");
const storage = new LocalMediaStorage("/data/media");
const out = [];
for (const [key, variant] of REFS) {
  const file = await storage.readVariant(key, variant);
  if (!file) { out.push({ key, variant, found: false }); continue; }
  const hash = createHash("sha256");
  for await (const chunk of file.stream) hash.update(chunk);
  out.push({ key, variant, found: true, bytes: file.bytes, sha256: hash.digest("hex") });
}
console.log(JSON.stringify(out));
`;

/** Run inside the restored API container: health, gallery, every published and given media URL. */
const API_CHECK = `
const base = "http://127.0.0.1:3001";
const { createHash } = await import("node:crypto");
const out = { health: null, gallery: null, media: [] };
const ready = await fetch(base + "/health/ready");
out.health = ready.status;
const gallery = await fetch(base + "/api/v1/gallery");
const items = gallery.ok ? (await gallery.json()).data : [];
out.gallery = { status: gallery.status, items: items.length };
const urls = new Set(typeof EXTRA === "undefined" ? [] : EXTRA);
for (const item of items) for (const image of [item.image, item.afterImage]) {
  if (!image) continue;
  for (const src of [image.src, image.thumb, ...(image.srcset ?? []).map((s) => s.src)])
    if (src.startsWith("/api/v1/media/")) urls.add(src);
}
for (const url of [...urls].sort()) {
  const response = await fetch(base + url);
  const body = Buffer.from(await response.arrayBuffer());
  out.media.push({ url, status: response.status, type: response.headers.get("content-type"),
    bytes: body.length, sha256: createHash("sha256").update(body).digest("hex") });
}
const missing = await fetch(base + "/api/v1/media/00000000-0000-4000-8000-000000000000/standard");
out.unknownMedia = missing.status;
console.log(JSON.stringify(out));
`;

export type RestoreOptions = {
  bundle: string;
  /** API image for the endpoint check; default the image recorded in the manifest. */
  apiImage?: string | null;
  now?: () => Date;
  /** Seconds to wait for PostgreSQL and the API. */
  waitSeconds?: number;
  sleep?: (ms: number) => Promise<void>;
};

export type RestoreReport = {
  id: string;
  bundle: string;
  startedAt: string;
  finishedAt: string;
  postgresImage: string;
  checks: Record<string, string>;
  tables: { compared: number; mismatches: string[] };
  media: { files: number; bytes: number; mismatches: string[] };
  references: ReturnType<typeof checkReferences>;
  api: {
    image: string | null;
    health: number | null;
    gallery: { status: number; items: number } | null;
    mediaChecked: number;
    mediaMismatches: string[];
    unknownMedia: number | null;
    storageRead: number;
    publishedAsRestored: number;
    unpublishedRefusedAsRestored: number;
    publishedInTemporaryCopy: number;
    galleryItemsAsRestored: number;
  } | null;
  cleanup: string[];
};

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function waitFor(
  check: () => Promise<boolean>,
  seconds: number,
  sleep: (ms: number) => Promise<void>,
) {
  for (let i = 0; i < seconds; i++) {
    if (await check()) return true;
    await sleep(1000);
  }
  return false;
}

export async function runRestoreTest(run: Runner, options: RestoreOptions): Promise<RestoreReport> {
  const now = options.now ?? (() => new Date());
  const sleep = options.sleep ?? defaultSleep;
  const wait = options.waitSeconds ?? 120;
  const startedAt = now();

  // 0. Only a fully verified bundle is restored.
  const { manifest, checks: bundleChecks } = await verifyBundle(options.bundle, run);
  const image = manifest.source.postgresImage;
  const apiImage = options.apiImage === undefined ? manifest.source.apiImage : options.apiImage;

  const id = `awrt-${stamp(startedAt).toLowerCase()}-${randomBytes(3).toString("hex")}`;
  const names = {
    network: `${id}-net`,
    pgVolume: `${id}-pgdata`,
    mediaVolume: `${id}-media`,
    postgres: `${id}-postgres`,
    api: `${id}-api`,
  };
  const checks: Record<string, string> = {
    bundle: Object.values(bundleChecks).length + " checks ok",
  };
  const created: { kind: "container" | "network" | "volume"; name: string }[] = [];
  const temp = await mkdtemp(join(tmpdir(), "aw-restore-"));
  const report: RestoreReport = {
    id,
    bundle: options.bundle,
    startedAt: startedAt.toISOString(),
    finishedAt: "",
    postgresImage: image,
    checks,
    tables: { compared: 0, mismatches: [] },
    media: { files: 0, bytes: 0, mismatches: [] },
    references: {
      assets: 0,
      activeAssets: 0,
      variants: 0,
      missingFiles: 0,
      sizeMismatches: 0,
      unreferencedFiles: 0,
    },
    api: null,
    cleanup: [],
  };

  try {
    // 1. Every target is new: none of the generated names may exist.
    for (const [kind, name] of [
      ["network", names.network],
      ["volume", names.pgVolume],
      ["volume", names.mediaVolume],
      ["container", names.postgres],
      ["container", names.api],
    ] as const) {
      const found = await run("docker", [
        kind === "container" ? "container" : kind,
        "inspect",
        name,
      ]);
      if (found.code === 0)
        throw new BackupError("TARGET_EXISTS", `${kind} ${name} already exists`);
    }

    // 2. Isolated resources, all labelled with the id.
    await must(run, "RESTORE_SETUP_FAILED", "network create", [
      "network",
      "create",
      "--internal",
      "--label",
      `${LABEL}=${id}`,
      names.network,
    ]);
    created.push({ kind: "network", name: names.network });
    for (const volume of [names.pgVolume, names.mediaVolume]) {
      await must(run, "RESTORE_SETUP_FAILED", "volume create", [
        "volume",
        "create",
        "--label",
        `${LABEL}=${id}`,
        volume,
      ]);
      created.push({ kind: "volume", name: volume });
    }

    // Fresh passwords for this test only, in a private temp file passed with --env-file.
    const secret = () => randomBytes(24).toString("hex");
    const appPassword = secret();
    const pgEnv = join(temp, "postgres.env");
    await writeFile(
      pgEnv,
      [
        `POSTGRES_PASSWORD=${secret()}`,
        `AW_MIGRATOR_PASSWORD=${secret()}`,
        `AW_APP_PASSWORD=${appPassword}`,
        `POSTGRES_DB=${manifest.postgres.database}`,
        `POSTGRES_USER=${manifest.postgres.bootstrapUser}`,
        "POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256 --auth-local=scram-sha-256",
        "",
      ].join("\n"),
      { mode: 0o600 },
    );

    // 3. Empty PostgreSQL of the bundle's image, initialised with the project's init script.
    await must(run, "RESTORE_SETUP_FAILED", "postgres start", [
      "run",
      "-d",
      "--name",
      names.postgres,
      "--label",
      `${LABEL}=${id}`,
      "--network",
      names.network,
      "--env-file",
      pgEnv,
      "-v",
      `${names.pgVolume}:/var/lib/postgresql`,
      "-v",
      `${join(repoRoot, "deploy", "postgres", "init")}:/docker-entrypoint-initdb.d:ro`,
      image,
    ]);
    created.push({ kind: "container", name: names.postgres });
    const ready = await waitFor(
      async () => (await run("docker", ["exec", names.postgres, "sh", "-c", PG_READY])).code === 0,
      wait,
      sleep,
    );
    if (!ready)
      throw new BackupError("RESTORE_SETUP_FAILED", "Temporary PostgreSQL did not become ready");
    const [version = ""] = await psql(run, names.postgres, "SHOW server_version");
    if (Number.parseInt(version, 10) !== manifest.postgres.major) {
      throw new BackupError(
        "VERSION_MISMATCH",
        `Target is PostgreSQL ${version}, bundle ${manifest.postgres.major}`,
      );
    }
    checks["target version"] = `PostgreSQL ${version}`;

    // 4. The targets must be empty.
    const [userObjects = "1"] = await psql(
      run,
      names.postgres,
      `SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%' AND c.relkind IN ('r', 'p', 'v', 'm', 'S')`,
    );
    if (userObjects !== "0")
      throw new BackupError("TARGET_NOT_EMPTY", "The target database is not empty");
    const mediaContent = await must(run, "RESTORE_SETUP_FAILED", "media volume check", [
      "run",
      "--rm",
      "--network",
      "none",
      "-v",
      `${names.mediaVolume}:/data/media`,
      image,
      "sh",
      "-c",
      "ls -A /data/media | wc -l",
    ]);
    if (mediaContent.stdout.trim() !== "0")
      throw new BackupError("TARGET_NOT_EMPTY", "The target media volume is not empty");
    checks["empty targets"] = "ok";

    // 5. Database restore, one transaction, stop on the first error.
    await must(
      run,
      "RESTORE_FAILED",
      "pg_restore",
      ["exec", "-i", names.postgres, "sh", "-c", PG_RESTORE],
      {
        stdinFile: join(options.bundle, "db.dump"),
      },
    );
    checks["pg_restore"] = "ok (exit 0, --exit-on-error --single-transaction)";

    const restored = await tableCounts(run, names.postgres);
    const expected = manifest.postgres.tables;
    for (const table of new Set([...Object.keys(expected), ...Object.keys(restored)])) {
      if (restored[table] !== expected[table]) {
        report.tables.mismatches.push(
          `${table}: expected ${expected[table]}, got ${restored[table]}`,
        );
      }
    }
    report.tables.compared = Object.keys(expected).length;
    const schemas = await psql(
      run,
      names.postgres,
      "SELECT nspname FROM pg_namespace WHERE nspname IN ('app', 'drizzle') ORDER BY 1",
    );
    if (schemas.join(",") !== "app,drizzle")
      report.tables.mismatches.push(`schemas: ${schemas.join(",")}`);
    if (report.tables.mismatches.length > 0) {
      throw new BackupError(
        "RESTORE_MISMATCH",
        `Row counts differ: ${report.tables.mismatches.slice(0, 5).join("; ")}`,
      );
    }
    checks["row counts"] = `ok (${report.tables.compared} tables equal)`;

    // 6. Media restore into the new volume, owners and modes preserved.
    await must(
      run,
      "RESTORE_FAILED",
      "media restore",
      [
        "run",
        "--rm",
        "-i",
        "--network",
        "none",
        "-v",
        `${names.mediaVolume}:/data/media`,
        image,
        "tar",
        "-xpf",
        "-",
        "-C",
        "/data/media",
      ],
      { stdinFile: join(options.bundle, "media.tar") },
    );
    const listing = await mediaListing(run, image, names.mediaVolume, "RESTORE_FAILED");
    const source = (await readFile(join(options.bundle, "media-files.txt"), "utf8"))
      .split(/\r?\n/)
      .filter(Boolean);
    const target = listing.text.split(/\r?\n/).filter(Boolean);
    const sourceSet = new Set(source);
    for (const line of target)
      if (!sourceSet.has(line))
        report.media.mismatches.push(`unexpected or changed: ${line.slice(-60)}`);
    const targetSet = new Set(target);
    for (const line of source)
      if (!targetSet.has(line))
        report.media.mismatches.push(`missing or changed: ${line.slice(-60)}`);
    report.media.files = listing.files.length;
    report.media.bytes = listing.files.reduce((sum, f) => sum + f.bytes, 0);
    if (report.media.mismatches.length > 0) {
      throw new BackupError(
        "RESTORE_MISMATCH",
        `Media differs: ${report.media.mismatches.slice(0, 3).join("; ")}`,
      );
    }
    checks["media sha256"] = `ok (${report.media.files} files, sha256, owner and mode equal)`;

    // 7. Every reference of the restored database points to a restored file of the right size.
    report.references = checkReferences(await mediaReferences(run, names.postgres), listing.files);
    if (report.references.missingFiles !== 0 || report.references.sizeMismatches !== 0) {
      throw new BackupError("RESTORE_MISMATCH", "Restored database refers to missing media files");
    }
    if (JSON.stringify(report.references) !== JSON.stringify(manifest.media.references)) {
      throw new BackupError("RESTORE_MISMATCH", "Media references differ from the backup");
    }
    checks["media references"] =
      `ok (${report.references.variants} variants of ${report.references.assets} assets)`;

    // 8. The application itself, against the restored database and volume.
    if (apiImage) {
      const apiEnv = join(temp, "api.env");
      await writeFile(
        apiEnv,
        [
          "NODE_ENV=production",
          "HOST=0.0.0.0",
          "PORT=3001",
          "LOG_LEVEL=warn",
          `DATABASE_URL=postgres://aw_new_app:${appPassword}@${names.postgres}:5432/${manifest.postgres.database}`,
          `REQUEST_SIGNING_SECRET=${secret()}`,
          "MEDIA_ROOT=/data/media",
          "",
        ].join("\n"),
        { mode: 0o600 },
      );
      await must(run, "API_CHECK_FAILED", "api start", [
        "run",
        "-d",
        "--name",
        names.api,
        "--label",
        `${LABEL}=${id}`,
        "--network",
        names.network,
        "--env-file",
        apiEnv,
        "--read-only",
        "--tmpfs",
        "/tmp",
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges:true",
        "-v",
        `${names.mediaVolume}:/data/media`,
        apiImage,
      ]);
      created.push({ kind: "container", name: names.api });
      const apiReady = await waitFor(
        async () => {
          const probe = await run("docker", [
            "exec",
            names.api,
            "node",
            "-e",
            "fetch('http://127.0.0.1:3001/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))",
          ]);
          return probe.code === 0;
        },
        wait,
        sleep,
      );
      if (!apiReady) {
        const logs = await run("docker", ["logs", "--tail", "20", names.api]);
        throw new BackupError(
          "API_CHECK_FAILED",
          `API did not become ready: ${tail(logs.stderr + logs.stdout)}`,
        );
      }
      const references = await mediaReferences(run, names.postgres);
      const keyById = new Map(references.map((r) => [r.assetId, r.storageKey]));
      const fileByPath = new Map(listing.files.map((f) => [f.path, f]));
      const activeUrls = references
        .filter((r) => r.status === "active")
        .map((r) => `/api/v1/media/${r.assetId}/${r.variant}`);
      const runScript = async (fileName: string, body: string) => {
        const scriptFile = join(temp, fileName);
        await writeFile(scriptFile, body, { mode: 0o600 });
        const result = await must(
          run,
          "API_CHECK_FAILED",
          fileName,
          ["exec", "-i", names.api, "node", "--input-type=module", "-"],
          { stdinFile: scriptFile },
        );
        return JSON.parse(result.stdout.trim().split(/\r?\n/).pop() ?? "null") as unknown;
      };
      type ApiCheck = {
        health: number;
        gallery: { status: number; items: number };
        media: { url: string; status: number; type: string; bytes: number; sha256: string }[];
        unknownMedia: number;
      };
      const expectedFor = (url: string) => {
        const [, , , , assetId = "", variant = ""] = url.split("/");
        return fileByPath.get(`./assets/${keyById.get(assetId)}/${variant}.webp`);
      };

      // 8a. The serving code's own storage module reads every referenced variant.
      const stored = (await runScript(
        "storage-check.mjs",
        `const REFS = ${JSON.stringify(references.map((r) => [r.storageKey, r.variant]))};\n${STORAGE_CHECK}`,
      )) as { key: string; variant: string; found: boolean; bytes?: number; sha256?: string }[];
      const storageMismatches = stored
        .filter((s) => {
          const file = fileByPath.get(`./assets/${s.key}/${s.variant}.webp`);
          return !s.found || !file || file.sha256 !== s.sha256 || file.bytes !== s.bytes;
        })
        .map((s) => `${s.key}/${s.variant}`);

      // 8b. HTTP as restored: published photos are served, unpublished ones stay 404.
      const before = (await runScript(
        "api-check.mjs",
        `const EXTRA = ${JSON.stringify(activeUrls)};\n${API_CHECK}`,
      )) as ApiCheck;
      const published = new Set(before.media.filter((m) => m.status === 200).map((m) => m.url));
      const gateViolations = before.media
        .filter((m) => m.status !== 200 && m.status !== 404)
        .map((m) => m.url);

      // 8c. Only in this temporary copy: publish the items of active photos, so every active file
      //     is read through the public HTTP path too. The source data is never touched.
      const [publishedNow = "0"] = await psql(
        run,
        names.postgres,
        "WITH u AS (UPDATE app.gallery_items SET published = true WHERE NOT published AND image_asset_id IN (SELECT id FROM app.media_assets WHERE status = 'active') RETURNING 1) SELECT count(*) FROM u",
      );
      const after = (await runScript(
        "api-check-published.mjs",
        `const EXTRA = ${JSON.stringify(activeUrls)};\n${API_CHECK}`,
      )) as ApiCheck;
      const mediaMismatches: string[] = [];
      for (const entry of after.media) {
        const file = expectedFor(entry.url);
        if (
          entry.status !== 200 ||
          entry.type !== "image/webp" ||
          !file ||
          file.sha256 !== entry.sha256
        ) {
          mediaMismatches.push(`${entry.url}: ${entry.status}`);
        }
      }
      report.api = {
        image: apiImage,
        health: after.health,
        gallery: after.gallery,
        mediaChecked: after.media.length,
        mediaMismatches: [
          ...mediaMismatches,
          ...storageMismatches.map((m) => `storage ${m}`),
          ...gateViolations.map((u) => `gate ${u}`),
        ],
        unknownMedia: after.unknownMedia,
        storageRead: stored.length,
        publishedAsRestored: published.size,
        unpublishedRefusedAsRestored: before.media.filter((m) => m.status === 404).length,
        publishedInTemporaryCopy: Number(publishedNow),
        galleryItemsAsRestored: before.gallery.items,
      };
      if (
        before.health !== 200 ||
        after.health !== 200 ||
        after.gallery.status !== 200 ||
        report.api.mediaMismatches.length > 0 ||
        after.unknownMedia !== 404 ||
        stored.length !== references.length ||
        after.media.length < activeUrls.length
      ) {
        throw new BackupError(
          "API_CHECK_FAILED",
          `API check failed: ${JSON.stringify(report.api)}`,
        );
      }
      checks["api"] =
        `ok (health 200; storage module read ${stored.length} variants byte-identical; as restored ${before.gallery.items} published items, ${report.api.unpublishedRefusedAsRestored} unpublished URLs 404; after publishing ${publishedNow} item(s) in the temporary copy ${after.media.length} media URLs 200 and byte-identical; unknown id 404)`;
    } else {
      checks["api"] = "not run (no API image recorded or given)";
    }
    return report;
  } catch (error) {
    report.checks["failed"] = error instanceof Error ? error.message : String(error);
    const failure =
      error instanceof BackupError ? error : new BackupError("RESTORE_FAILED", String(error));
    failure.details = report;
    throw failure;
  } finally {
    // 9. Remove exactly what this run created, after checking the label.
    for (const item of [...created].reverse()) {
      const label = await run("docker", [
        item.kind === "container" ? "container" : item.kind,
        "inspect",
        "--format",
        `{{index .${item.kind === "container" ? "Config.Labels" : "Labels"} "${LABEL}"}}`,
        item.name,
      ]);
      if (label.code !== 0 || label.stdout.trim() !== id) {
        report.cleanup.push(`skipped ${item.kind} ${item.name} (label does not match)`);
        continue;
      }
      const removed = await run(
        "docker",
        item.kind === "container" ? ["rm", "-f", "-v", item.name] : [item.kind, "rm", item.name],
      );
      report.cleanup.push(
        `${removed.code === 0 ? "removed" : "FAILED to remove"} ${item.kind} ${item.name}`,
      );
    }
    await rm(temp, { recursive: true, force: true });
    report.finishedAt = now().toISOString();
  }
}
