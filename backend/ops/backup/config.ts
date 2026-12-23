/**
 * F5.2: backup configuration, read from a JSON file OUTSIDE the repository
 * (default `%USERPROFILE%\.autowascenter\backup-config.json`, or AW_BACKUP_CONFIG, or --config).
 * It holds only public information: the GnuPG program, the PUBLIC key's fingerprint, an optional
 * GnuPG home and the backup folder. Never a private key or a passphrase.
 *
 * `encryption` must be "required": there is no setting, default or fallback that stores an
 * unencrypted backup. Example: backend/ops/backup/backup-config.example.json.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { BackupError, defaultBackupRoot, isInside, repoRoot } from "./common.ts";

export type BackupConfig = {
  encryption: "required";
  /** GnuPG executable. */
  gpg: string;
  /**
   * How paths are passed to gpg: "msys" for Git for Windows' gpg (/c/Users/…; it cannot run its
   * agent with C:\ paths), "native" otherwise.
   */
  gpgPathStyle: "msys" | "native";
  /** GnuPG home with the owner's PUBLIC key; null = gpg's own default (~/.gnupg). */
  gpgHome: string | null;
  /** Full fingerprint (40 hex characters) of the owner's public backup key. */
  recipient: string;
  /** Where encrypted backups are written; outside the repository. */
  outRoot: string;
};

export const GIT_GPG = "C:\\Program Files\\Git\\usr\\bin\\gpg.exe";

export const defaultConfigPath = () =>
  process.env["AW_BACKUP_CONFIG"] || join(homedir(), ".autowascenter", "backup-config.json");

const defaultGpg = () => (process.platform === "win32" && existsSync(GIT_GPG) ? GIT_GPG : "gpg");

/** A full v4 (40 hex) or v5 (64 hex) fingerprint; short ids, e-mail addresses or names are refused. */
export function normalizeFingerprint(value: unknown): string {
  const text = typeof value === "string" ? value.replace(/\s+/g, "").toUpperCase() : "";
  if (!/^([0-9A-F]{40}|[0-9A-F]{64})$/.test(text)) {
    throw new BackupError(
      "INVALID_RECIPIENT",
      "recipient must be the full fingerprint (40 hex characters) of the backup public key",
    );
  }
  return text;
}

export function parseConfig(raw: unknown): BackupConfig {
  if (!raw || typeof raw !== "object") {
    throw new BackupError("CONFIG_INVALID", "The backup configuration is not a JSON object");
  }
  const c = raw as Record<string, unknown>;
  if (c["encryption"] !== "required") {
    throw new BackupError(
      "CONFIG_INVALID",
      'encryption must be "required": unencrypted backups are not supported',
    );
  }
  const known = new Set([
    "encryption",
    "gpg",
    "gpgPathStyle",
    "gpgHome",
    "recipient",
    "outRoot",
    "$comment",
  ]);
  const unknown = Object.keys(c).filter((k) => !known.has(k));
  if (unknown.length > 0) {
    // Refuses e.g. a "passphrase" or "privateKey" field outright.
    throw new BackupError("CONFIG_INVALID", `Unknown configuration fields: ${unknown.join(", ")}`);
  }
  const gpg = typeof c["gpg"] === "string" && c["gpg"] ? c["gpg"] : defaultGpg();
  const style =
    c["gpgPathStyle"] === "msys" || c["gpgPathStyle"] === "native"
      ? c["gpgPathStyle"]
      : process.platform === "win32" && /[\\/]usr[\\/]bin[\\/]gpg(\.exe)?$/i.test(gpg)
        ? "msys"
        : "native";
  const gpgHome = typeof c["gpgHome"] === "string" && c["gpgHome"] ? resolve(c["gpgHome"]) : null;
  const outRoot = resolve(
    typeof c["outRoot"] === "string" && c["outRoot"] ? c["outRoot"] : defaultBackupRoot(),
  );
  if (isInside(outRoot, repoRoot)) {
    throw new BackupError("DESTINATION_IN_REPOSITORY", "outRoot must be outside the repository");
  }
  if (gpgHome && isInside(gpgHome, repoRoot)) {
    throw new BackupError("CONFIG_INVALID", "gpgHome must be outside the repository");
  }
  return {
    encryption: "required",
    gpg,
    gpgPathStyle: style,
    gpgHome,
    recipient: normalizeFingerprint(c["recipient"]),
    outRoot,
  };
}

export async function loadConfig(path = defaultConfigPath()): Promise<BackupConfig> {
  if (!isAbsolute(path)) path = resolve(path);
  if (isInside(path, repoRoot)) {
    throw new BackupError(
      "CONFIG_INVALID",
      "The backup configuration must be stored outside the repository",
    );
  }
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    throw new BackupError(
      "ENCRYPTION_NOT_CONFIGURED",
      `No backup configuration at ${path}. Set up the owner's public key first (docs/OPERATIONS_BACKUP_RESTORE.md §6).`,
    );
  }
  try {
    return parseConfig(JSON.parse(text));
  } catch (error) {
    if (error instanceof BackupError) throw error;
    throw new BackupError("CONFIG_INVALID", "The backup configuration is not valid JSON");
  }
}

/** A path as this gpg understands it (Git for Windows' gpg wants /c/Users/…). */
export function gpgPath(config: Pick<BackupConfig, "gpgPathStyle">, path: string): string {
  if (config.gpgPathStyle !== "msys") return path;
  const absolute = resolve(path);
  const match = /^([a-zA-Z]):[\\/](.*)$/.exec(absolute);
  return match
    ? `/${match[1]!.toLowerCase()}/${match[2]!.replace(/\\/g, "/")}`
    : absolute.replace(/\\/g, "/");
}
