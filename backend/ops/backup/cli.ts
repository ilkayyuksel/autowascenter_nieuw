/**
 * F5.1: command line for the manual backup, verification and restore test.
 * Prints only technical summaries (counts, checksums, names): never row contents or secrets.
 *
 *   node ops/backup/cli.ts backup --project autowascenter-acceptance [--out <folder>]
 *   node ops/backup/cli.ts verify --bundle <bundle folder>
 *   node ops/backup/cli.ts restore-test --bundle <bundle folder> [--api-image <image> | --no-api]
 *
 * See docs/OPERATIONS_BACKUP_RESTORE.md.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { runBackup } from "./backup.ts";
import { BackupError, ensurePrivateDir, spawnRunner, stamp } from "./common.ts";
import { runRestoreTest } from "./restore.ts";
import { verifyBundle } from "./verify.ts";

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

const print = (label: string, value: unknown) =>
  console.log(`${label}: ${typeof value === "string" ? value : JSON.stringify(value)}`);

async function main(argv: string[]) {
  const [command, ...args] = argv;
  if (command === "backup") {
    const project = option(args, "--project") ?? "";
    const out = option(args, "--out");
    const result = await runBackup(spawnRunner, { project, ...(out ? { outRoot: out } : {}) });
    const m = result.manifest;
    print("bundle", result.dir);
    print("created (UTC)", m.createdAt);
    print("git", `${m.git.commit}${m.git.dirty ? " (uncommitted changes)" : ""}`);
    print(
      "postgres",
      `${m.postgres.serverVersion} (${m.postgres.pgDumpVersion}), ${Object.keys(m.postgres.tables).length} tables, ${Object.values(m.postgres.tables).reduce((a, b) => a + b, 0)} rows`,
    );
    print(
      "media",
      `${m.media.fileCount} files, ${m.media.totalBytes} bytes from ${m.source.mediaVolume}`,
    );
    print("references", m.media.references);
    print("stopped and restarted", m.source.stoppedServices);
    for (const [name, entry] of Object.entries(m.files))
      print(`file ${name}`, `${entry.bytes} bytes sha256 ${entry.sha256}`);
    for (const [name, value] of Object.entries(result.checks)) print(`check ${name}`, value);
    if (result.restartFailures.length > 0) {
      console.error(`WARNING: could not restart: ${result.restartFailures.join("; ")}`);
      return 3;
    }
    console.log("BACKUP OK (verified)");
    return 0;
  }
  if (command === "verify") {
    const bundle = resolve(option(args, "--bundle") ?? "");
    const { checks } = await verifyBundle(bundle, spawnRunner);
    for (const [name, value] of Object.entries(checks)) print(`check ${name}`, value);
    console.log("BUNDLE OK");
    return 0;
  }
  if (command === "restore-test") {
    const bundle = resolve(option(args, "--bundle") ?? "");
    const apiImage = args.includes("--no-api") ? null : option(args, "--api-image");
    let report;
    let failure: unknown = null;
    try {
      report = await runRestoreTest(spawnRunner, {
        bundle,
        ...(apiImage !== undefined ? { apiImage } : {}),
      });
    } catch (error) {
      failure = error;
    }
    // The report (counts and checks only) is kept next to the project's bundles, not inside one.
    const reports = join(dirname(bundle), "restore-reports");
    await ensurePrivateDir(dirname(dirname(bundle)));
    await mkdir(reports, { recursive: true, mode: 0o700 });
    const file = join(reports, `${basename(bundle)}--restore-${stamp(new Date())}.json`);
    const failed = failure instanceof BackupError ? failure : null;
    const body = report ?? failed?.details ?? { bundle, error: String(failure) };
    await writeFile(file, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    const shown = (report ?? failed?.details) as
      { checks?: Record<string, string>; cleanup?: string[] } | undefined;
    for (const [name, value] of Object.entries(shown?.checks ?? {})) print(`check ${name}`, value);
    if (shown?.cleanup) print("cleanup", shown.cleanup);
    print("report", file);
    if (failure) throw failure;
    console.log("RESTORE TEST OK");
    return 0;
  }
  console.error(
    "Usage: node ops/backup/cli.ts backup --project <name> [--out <folder>] | verify --bundle <folder> | restore-test --bundle <folder> [--api-image <image> | --no-api]",
  );
  return 2;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error: unknown) => {
    const code = error instanceof BackupError ? error.code : "UNEXPECTED";
    console.error(`FAILED ${code}: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  },
);
