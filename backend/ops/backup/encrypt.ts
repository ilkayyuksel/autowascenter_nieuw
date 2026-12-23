/**
 * F5.2: OpenPGP encryption of complete backup bundles (docs/OPERATIONS_BACKUP_RESTORE.md §6–§8).
 *
 * Backup: the F5.1 bundle (dump, media archive, listing, manifest, SHA256SUMS) is created and
 * verified in a private staging folder, packed into one tar and encrypted with gpg to the owner's
 * PUBLIC key only (asymmetric; AES-256 with integrity protection, chosen by GnuPG from the key's
 * preferences). Only the finished `<project>-<utc>.tar.gpg` and its `.sha256` are kept; the
 * plaintext staging folder is always removed. The private key is never needed for a backup.
 *
 * Restore: the encrypted file is checked (checksum, OpenPGP structure, recipient), decrypted with
 * the owner's private key (gpg-agent/pinentry asks for the passphrase) into a private temporary
 * folder, unpacked strictly and handed to the F5.1 verification and restore test. The plaintext
 * is removed afterwards. No key material or passphrase ever passes through this code; error
 * messages carry no key ids, user ids or file contents.
 */
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { link, mkdir, readFile, rm, stat, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { runBackup, type BackupResult } from "./backup.ts";
import {
  BackupError,
  ensurePrivateDir,
  isInside,
  repoRoot,
  sha256File,
  stamp,
  type Runner,
} from "./common.ts";
import { gpgPath, type BackupConfig } from "./config.ts";
import { packBundle, unpackBundle } from "./pack.ts";

export const ENCRYPTED_SUFFIX = ".tar.gpg";

/** gpg's error output without user ids, e-mail addresses or key ids. */
export function sanitizeGpg(text: string): string {
  return text
    .replace(/"[^"]*"/g, '"…"')
    .replace(/<[^>]*@[^>]*>/g, "<…>")
    .replace(/\b[0-9A-F]{16,}\b/gi, "…")
    .trim()
    .split(/\r?\n/)
    .slice(-3)
    .join(" | ")
    .slice(0, 300);
}

function gpgArgs(config: BackupConfig, args: string[]): string[] {
  return [
    ...(config.gpgHome ? ["--homedir", gpgPath(config, config.gpgHome)] : []),
    "--batch",
    "--no-tty",
    "--no-greeting",
    ...args,
  ];
}

async function gpg(run: Runner, config: BackupConfig, args: string[]) {
  try {
    return await run(config.gpg, gpgArgs(config, args));
  } catch {
    throw new BackupError("GPG_UNAVAILABLE", `GnuPG could not be started (${config.gpg})`);
  }
}

export type PublicKey = { fingerprint: string; encryptionKeyIds: string[] };

/** The configured public key must exist, be valid and able to encrypt. */
export async function publicKey(run: Runner, config: BackupConfig): Promise<PublicKey> {
  const version = await gpg(run, config, ["--version"]);
  if (version.code !== 0)
    throw new BackupError("GPG_UNAVAILABLE", `GnuPG did not run (${config.gpg})`);
  const list = await gpg(run, config, [
    "--with-colons",
    "--fixed-list-mode",
    "--list-keys",
    config.recipient,
  ]);
  if (list.code !== 0) {
    throw new BackupError(
      "PUBLIC_KEY_MISSING",
      "The configured public backup key is not in the GnuPG keyring; import it first",
    );
  }
  const lines = list.stdout.split(/\r?\n/).map((l) => l.split(":"));
  const primary = lines.find((f) => f[0] === "pub");
  const primaryFpr = lines.find((f) => f[0] === "fpr")?.[9];
  const fingerprints = lines.filter((f) => f[0] === "fpr").map((f) => f[9]);
  if (!primary || !fingerprints.includes(config.recipient)) {
    throw new BackupError(
      "PUBLIC_KEY_MISSING",
      "The configured fingerprint does not match a key in the keyring",
    );
  }
  if (primaryFpr !== config.recipient) {
    throw new BackupError("INVALID_RECIPIENT", "Use the primary key's fingerprint as recipient");
  }
  if (["r", "e", "i", "d", "n"].includes(primary[1] ?? "") || !(primary[11] ?? "").includes("E")) {
    throw new BackupError(
      "PUBLIC_KEY_UNUSABLE",
      "The public backup key is revoked, expired or cannot encrypt",
    );
  }
  const encryptionKeyIds = lines
    .filter(
      (f) =>
        (f[0] === "pub" || f[0] === "sub") &&
        (f[11] ?? "").includes("e") &&
        !["r", "e", "i"].includes(f[1] ?? ""),
    )
    .map((f) => f[4]!.toUpperCase());
  if (encryptionKeyIds.length === 0) {
    throw new BackupError(
      "PUBLIC_KEY_UNUSABLE",
      "The public backup key has no valid encryption subkey",
    );
  }
  return { fingerprint: config.recipient, encryptionKeyIds };
}

/** Structure of an encrypted file, read without any private key. */
export async function inspectPackets(run: Runner, config: BackupConfig, file: string) {
  const result = await gpg(run, config, ["--list-only", "--list-packets", gpgPath(config, file)]);
  const recipients = [
    ...result.stdout.matchAll(/:pubkey enc packet: .*keyid ([0-9A-F]{16})/gi),
  ].map((m) => m[1]!.toUpperCase());
  const protectedData =
    /:aead encrypted packet:/.test(result.stdout) ||
    /:encrypted data packet:[\s\S]*?mdc_method: 2/.test(result.stdout);
  const symmetric = /:symkey enc packet:/.test(result.stdout);
  const literal = /:literal data packet:/.test(result.stdout);
  if (result.code !== 0 || recipients.length === 0 || !protectedData || symmetric || literal) {
    throw new BackupError(
      "CORRUPT_BACKUP",
      "The file is not an intact OpenPGP public-key encrypted backup",
    );
  }
  return { recipients };
}

export type EncryptedInfo = { file: string; bytes: number; sha256: string; recipients: string[] };

/** Checks an encrypted backup without decrypting: checksum file, OpenPGP structure, recipient. */
export async function inspectEncrypted(
  run: Runner,
  config: BackupConfig,
  file: string,
): Promise<EncryptedInfo> {
  if (!file.endsWith(ENCRYPTED_SUFFIX) || !existsSync(file)) {
    throw new BackupError("MISSING_FILE", "No encrypted backup (.tar.gpg) at the given path");
  }
  let expected: string;
  try {
    expected = (await readFile(`${file}.sha256`, "utf8")).trim().split(/\s+/)[0] ?? "";
  } catch {
    throw new BackupError("MISSING_FILE", "The checksum file (.tar.gpg.sha256) is missing");
  }
  const sha256 = await sha256File(file);
  if (sha256 !== expected) {
    throw new BackupError(
      "CORRUPT_BACKUP",
      "The encrypted backup does not match its checksum file",
    );
  }
  const { recipients } = await inspectPackets(run, config, file);
  const key = await publicKey(run, config);
  if (!recipients.some((r) => key.encryptionKeyIds.includes(r))) {
    throw new BackupError(
      "WRONG_RECIPIENT",
      "The backup is not encrypted to the configured backup key",
    );
  }
  return { file, bytes: (await stat(file)).size, sha256, recipients };
}

/** Encrypts a verified bundle folder into `target` (+ `.sha256`); never overwrites, no plaintext left. */
export async function encryptBundle(
  run: Runner,
  config: BackupConfig,
  bundleDir: string,
  target: string,
  workDir: string,
): Promise<EncryptedInfo> {
  const sidecar = `${target}.sha256`;
  if (existsSync(target) || existsSync(sidecar)) {
    throw new BackupError(
      "DESTINATION_EXISTS",
      `${basename(target)} already exists; nothing was overwritten`,
    );
  }
  const plainTar = join(workDir, "bundle.tar");
  const partial = join(
    dirname(target),
    `.${basename(target)}.${randomBytes(4).toString("hex")}.partial`,
  );
  const created: string[] = [];
  try {
    await packBundle(bundleDir, plainTar);
    const result = await gpg(run, config, [
      "--trust-model",
      "always",
      "--compress-algo",
      "none",
      "--recipient",
      config.recipient,
      "--output",
      gpgPath(config, partial),
      "--encrypt",
      gpgPath(config, plainTar),
    ]);
    if (result.code !== 0 || !existsSync(partial)) {
      throw new BackupError(
        "ENCRYPTION_FAILED",
        `gpg could not encrypt the backup (exit ${result.code}): ${sanitizeGpg(result.stderr)}`,
      );
    }
    const plainBytes = (await stat(plainTar)).size;
    const bytes = (await stat(partial)).size;
    if (bytes <= plainBytes)
      throw new BackupError("ENCRYPTION_FAILED", "Encrypted output is incomplete");
    const { recipients } = await inspectPackets(run, config, partial);
    const key = await publicKey(run, config);
    if (!recipients.every((r) => key.encryptionKeyIds.includes(r))) {
      throw new BackupError("ENCRYPTION_FAILED", "Encrypted output has an unexpected recipient");
    }
    const sha256 = await sha256File(partial);
    // Final names only now, and never over an existing file (link fails if the target exists).
    try {
      await link(partial, target);
    } catch {
      throw new BackupError(
        "DESTINATION_EXISTS",
        `${basename(target)} already exists; nothing was overwritten`,
      );
    }
    created.push(target);
    await writeFile(sidecar, `${sha256}  ${basename(target)}\n`, { flag: "wx", mode: 0o600 });
    created.push(sidecar);
    return { file: target, bytes, sha256, recipients };
  } catch (error) {
    for (const file of created) await rm(file, { force: true });
    throw error;
  } finally {
    await rm(partial, { force: true });
    await rm(plainTar, { force: true });
  }
}

export type EncryptedBackupResult = BackupResult & { encrypted: EncryptedInfo };

/**
 * Backup + encryption. The key is checked BEFORE anything is stopped or written; the plaintext
 * bundle exists only in a private staging folder that is always removed.
 */
export async function runEncryptedBackup(
  run: Runner,
  options: { project: string; config: BackupConfig; now?: () => Date },
): Promise<EncryptedBackupResult> {
  const { config, project } = options;
  const now = options.now ?? (() => new Date());
  await publicKey(run, config);
  await ensurePrivateDir(config.outRoot, run);
  const projectDir = join(config.outRoot, project);
  await mkdir(projectDir, { recursive: true, mode: 0o700 });
  const at = now();
  const target = join(projectDir, `${project}-${stamp(at)}${ENCRYPTED_SUFFIX}`);
  if (existsSync(target) || existsSync(`${target}.sha256`)) {
    throw new BackupError(
      "DESTINATION_EXISTS",
      `${basename(target)} already exists; nothing was overwritten`,
    );
  }
  const staging = join(config.outRoot, `.staging-${stamp(at)}-${randomBytes(4).toString("hex")}`);
  await mkdir(staging, { mode: 0o700 });
  try {
    let first = true;
    const bundle = await runBackup(run, {
      project,
      outRoot: staging,
      now: () => {
        if (first) {
          first = false;
          return at;
        }
        return now();
      },
    });
    const encrypted = await encryptBundle(run, config, bundle.dir, target, staging);
    return { ...bundle, dir: dirname(target), encrypted };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export type Decrypted = { dir: string; cleanup: () => Promise<void> };

/**
 * Decrypts into a private temporary folder under the backup root and unpacks the bundle there.
 * `passphraseFile` is ONLY for automated tests with a throwaway key; the owner's passphrase is
 * asked by gpg-agent's pinentry and never passes through this code.
 */
export async function decryptBackup(
  run: Runner,
  config: BackupConfig,
  file: string,
  options: { passphraseFile?: string } = {},
): Promise<Decrypted> {
  const { recipients } = await inspectEncrypted(run, config, file);

  const secret = await gpg(run, config, [
    "--with-colons",
    "--fixed-list-mode",
    "--list-secret-keys",
  ]);
  const secretIds = secret.stdout
    .split(/\r?\n/)
    .map((l) => l.split(":"))
    .filter((f) => f[0] === "sec" || f[0] === "ssb")
    .map((f) => f[4]!.toUpperCase());
  if (secretIds.length === 0) {
    throw new BackupError(
      "MISSING_PRIVATE_KEY",
      "No private key is available to decrypt this backup",
    );
  }
  if (!recipients.some((r) => secretIds.includes(r))) {
    throw new BackupError(
      "WRONG_PRIVATE_KEY",
      "The available private key does not match this backup",
    );
  }
  if (options.passphraseFile && isInside(options.passphraseFile, repoRoot)) {
    throw new BackupError(
      "CONFIG_INVALID",
      "A passphrase file must never be inside the repository",
    );
  }

  await ensurePrivateDir(config.outRoot, run);
  const work = join(
    config.outRoot,
    `.decrypt-${stamp(new Date())}-${randomBytes(4).toString("hex")}`,
  );
  await mkdir(work, { mode: 0o700 });
  const cleanup = () => rm(work, { recursive: true, force: true });
  try {
    const plainTar = join(work, "bundle.tar");
    const status = join(work, "gpg.status");
    const result = await gpg(run, config, [
      "--status-file",
      gpgPath(config, status),
      ...(options.passphraseFile
        ? [
            "--pinentry-mode",
            "loopback",
            "--passphrase-file",
            gpgPath(config, options.passphraseFile),
          ]
        : []),
      "--output",
      gpgPath(config, plainTar),
      "--decrypt",
      gpgPath(config, file),
    ]);
    const lines = existsSync(status) ? (await readFile(status, "utf8")).split(/\r?\n/) : [];
    const has = (word: string) => lines.some((l) => l.startsWith(`[GNUPG:] ${word}`));
    const ok =
      result.code === 0 &&
      has("DECRYPTION_OKAY") &&
      has("GOODMDC") &&
      !has("BADMDC") &&
      !has("DECRYPTION_FAILED");
    if (!ok) {
      await rm(plainTar, { force: true });
      const pkError = lines.find((l) => l.startsWith("[GNUPG:] ERROR pkdecrypt_failed"));
      const code = Number(pkError?.split(" ").pop() ?? "0") & 0xffff;
      if (has("BAD_PASSPHRASE") || code === 11) {
        throw new BackupError("WRONG_PASSPHRASE", "The passphrase for the private key is wrong");
      }
      if (code === 99 || (has("PINENTRY_LAUNCHED") && !has("DECRYPTION_KEY"))) {
        throw new BackupError("PASSPHRASE_CANCELLED", "No passphrase was given");
      }
      if (has("NO_SECKEY") && !has("BEGIN_DECRYPTION")) {
        throw new BackupError(
          "WRONG_PRIVATE_KEY",
          "The private key could not be used for this backup",
        );
      }
      throw new BackupError(
        "CORRUPT_BACKUP",
        "Decryption failed: the backup is damaged or was altered",
      );
    }
    const bundle = join(work, "bundle");
    await mkdir(bundle, { mode: 0o700 });
    await unpackBundle(plainTar, bundle);
    await unlink(plainTar);
    await rm(status, { force: true });
    return { dir: bundle, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
