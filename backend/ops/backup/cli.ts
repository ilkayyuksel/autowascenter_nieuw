/**
 * F5.1/F5.2: command line for backups, verification, restore tests and the key check.
 * Prints only technical summaries (counts, checksums, names): never row contents, key material,
 * user ids or passphrases.
 *
 *   node ops/backup/cli.ts backup --project <name> [--config <file>]          (always encrypted)
 *   node ops/backup/cli.ts verify --encrypted <file.tar.gpg> [--decrypt] [--config <file>]
 *   node ops/backup/cli.ts verify --bundle <folder>                            (F5.1, unencrypted)
 *   node ops/backup/cli.ts restore-test --encrypted <file.tar.gpg> [--api-image <image> | --no-api]
 *   node ops/backup/cli.ts restore-test --bundle <folder>                      (F5.1, unencrypted)
 *   node ops/backup/cli.ts key-check [--config <file>]
 *
 * `--passphrase-file <file>` (decrypting commands) exists ONLY for tests with a throwaway key;
 * never use it with the owner's key. See docs/OPERATIONS_BACKUP_RESTORE.md.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { BackupError, ensurePrivateDir, spawnRunner, stamp } from "./common.ts";
import { loadConfig } from "./config.ts";
import { decryptBackup, inspectEncrypted, publicKey, runEncryptedBackup } from "./encrypt.ts";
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
  const configFile = option(args, "--config");
  const config = () => loadConfig(configFile ? resolve(configFile) : undefined);
  const passphraseFile = option(args, "--passphrase-file");
  const decryptOptions = passphraseFile ? { passphraseFile: resolve(passphraseFile) } : {};

  if (command === "key-check") {
    const c = await config();
    const key = await publicKey(spawnRunner, c);
    print("recipient (public key fingerprint)", key.fingerprint);
    print("public key", `present, valid, ${key.encryptionKeyIds.length} encryption key(s)`);
    print("backup folder", c.outRoot);
    console.log("KEY OK (encryption possible)");
    return 0;
  }

  if (command === "backup") {
    if (option(args, "--out")) {
      throw new BackupError(
        "CONFIG_INVALID",
        "--out is not supported; set outRoot in the backup configuration",
      );
    }
    const project = option(args, "--project") ?? "";
    const result = await runEncryptedBackup(spawnRunner, { project, config: await config() });
    const m = result.manifest;
    print("encrypted backup", result.encrypted.file);
    print("checksum file", `${result.encrypted.file}.sha256`);
    print("encrypted", `${result.encrypted.bytes} bytes sha256 ${result.encrypted.sha256}`);
    print("created (UTC)", m.createdAt);
    print("git", `${m.git.commit}${m.git.dirty ? " (uncommitted changes)" : ""}`);
    print(
      "postgres",
      `${m.postgres.serverVersion}, ${Object.keys(m.postgres.tables).length} tables, ${Object.values(m.postgres.tables).reduce((a, b) => a + b, 0)} rows`,
    );
    print(
      "media",
      `${m.media.fileCount} files, ${m.media.totalBytes} bytes from ${m.source.mediaVolume}`,
    );
    print("references", m.media.references);
    print("stopped and restarted", m.source.stoppedServices);
    for (const [name, value] of Object.entries(result.checks))
      print(`check (before encryption) ${name}`, value);
    print("plaintext staging", "removed");
    if (result.restartFailures.length > 0) {
      console.error(`WARNING: could not restart: ${result.restartFailures.join("; ")}`);
      return 3;
    }
    console.log("ENCRYPTED BACKUP OK (verified before encryption)");
    return 0;
  }

  if (command === "verify") {
    const encrypted = option(args, "--encrypted");
    if (encrypted) {
      const c = await config();
      const info = await inspectEncrypted(spawnRunner, c, resolve(encrypted));
      print(
        "encrypted file",
        `${info.bytes} bytes, sha256 ok, OpenPGP structure ok, encrypted to the configured key`,
      );
      if (!args.includes("--decrypt")) {
        console.log("ENCRYPTED FILE OK (contents not decrypted; add --decrypt to check them)");
        return 0;
      }
      const decrypted = await decryptBackup(spawnRunner, c, resolve(encrypted), decryptOptions);
      try {
        const { checks } = await verifyBundle(decrypted.dir, spawnRunner);
        for (const [name, value] of Object.entries(checks)) print(`check ${name}`, value);
      } finally {
        await decrypted.cleanup();
      }
      print("decrypted copy", "removed");
      console.log("ENCRYPTED BACKUP OK (decrypted and verified)");
      return 0;
    }
    const bundle = resolve(option(args, "--bundle") ?? "");
    const { checks } = await verifyBundle(bundle, spawnRunner);
    for (const [name, value] of Object.entries(checks)) print(`check ${name}`, value);
    console.log("BUNDLE OK (unencrypted F5.1 bundle)");
    return 0;
  }

  if (command === "restore-test") {
    const encrypted = option(args, "--encrypted");
    const source = resolve(encrypted ?? option(args, "--bundle") ?? "");
    const apiImage = args.includes("--no-api") ? null : option(args, "--api-image");
    let report;
    let failure: unknown = null;
    let decrypted: Awaited<ReturnType<typeof decryptBackup>> | null = null;
    let outRoot = dirname(dirname(source));
    try {
      let bundle = source;
      if (encrypted) {
        const c = await config();
        outRoot = c.outRoot;
        decrypted = await decryptBackup(spawnRunner, c, source, decryptOptions);
        bundle = decrypted.dir;
      }
      report = await runRestoreTest(spawnRunner, {
        bundle,
        ...(apiImage !== undefined ? { apiImage } : {}),
      });
    } catch (error) {
      failure = error;
    } finally {
      if (decrypted) await decrypted.cleanup();
    }
    // The report (counts and checks only) is kept next to the project's backups.
    const reports = join(dirname(source), "restore-reports");
    await ensurePrivateDir(outRoot);
    await mkdir(reports, { recursive: true, mode: 0o700 });
    const file = join(reports, `${basename(source)}--restore-${stamp(new Date())}.json`);
    const failed = failure instanceof BackupError ? failure : null;
    const body = {
      ...((report ?? failed?.details ?? { error: String(failure) }) as object),
      source: basename(source),
      encrypted: Boolean(encrypted),
      decryptedCopyRemoved: Boolean(decrypted),
    };
    await writeFile(file, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    const shown = (report ?? failed?.details) as
      { checks?: Record<string, string>; cleanup?: string[] } | undefined;
    if (encrypted && decrypted)
      print("decrypt", "ok (integrity protected, decrypted copy removed afterwards)");
    for (const [name, value] of Object.entries(shown?.checks ?? {})) print(`check ${name}`, value);
    if (shown?.cleanup) print("cleanup", shown.cleanup);
    print("report", file);
    if (failure) throw failure;
    console.log("RESTORE TEST OK");
    return 0;
  }

  console.error(
    "Usage: node ops/backup/cli.ts backup --project <name> | verify (--encrypted <file> [--decrypt] | --bundle <folder>) | restore-test (--encrypted <file> | --bundle <folder>) [--api-image <image> | --no-api] | key-check   [--config <file>]",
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
