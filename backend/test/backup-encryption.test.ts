/**
 * F5.2: encrypted backups with REAL GnuPG and throwaway keys generated for this test only (random
 * passphrase, temporary GnuPG homes, deleted afterwards). Docker is simulated (backup-fixtures.ts).
 * Skipped with a message when no GnuPG is installed.
 */
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { runBackup } from "../ops/backup/backup.ts";
import {
  BackupError,
  repoRoot,
  sha256File,
  spawnRunner,
  type Runner,
} from "../ops/backup/common.ts";
import {
  GIT_GPG,
  gpgPath,
  loadConfig,
  parseConfig,
  type BackupConfig,
} from "../ops/backup/config.ts";
import {
  decryptBackup,
  encryptBundle,
  inspectEncrypted,
  runEncryptedBackup,
} from "../ops/backup/encrypt.ts";
import { BUNDLE_FILES, packBundle, unpackBundle } from "../ops/backup/pack.ts";
import { verifyBundle } from "../ops/backup/verify.ts";
import { API, PROJECT, baseScenario, fakeDocker, sha } from "./backup-fixtures.ts";

const GPG = process.platform === "win32" && existsSync(GIT_GPG) ? GIT_GPG : "gpg";
const available = (() => {
  try {
    return spawnSync(GPG, ["--version"]).status === 0;
  } catch {
    return false;
  }
})();
const style = parseConfig({ encryption: "required", gpg: GPG, recipient: "0".repeat(40) });
const gpgconf =
  GPG === "gpg" ? "gpgconf" : join(dirname(GPG), basename(GPG).replace(/^gpg/, "gpgconf"));

let root: string;
const homes: Record<"owner" | "other" | "publicOnly", string> = {
  owner: "",
  other: "",
  publicOnly: "",
};
let passphrase: string;
let wrongPassphrase: string;
let fingerprint: string;

function gpgSync(home: string, args: string[]) {
  const result = spawnSync(
    GPG,
    ["--homedir", gpgPath(style, home), "--batch", "--no-tty", ...args],
    {
      encoding: "utf8",
    },
  );
  if (result.status !== 0)
    throw new Error(`test gpg failed: ${args[0]} ${result.stderr.slice(-200)}`);
  return result.stdout;
}

async function newHome(name: string) {
  const home = join(root, name);
  await mkdir(home, { mode: 0o700 });
  // Loopback for the throwaway passphrase file; no passphrase caching between tests.
  await writeFile(
    join(home, "gpg-agent.conf"),
    "allow-loopback-pinentry\ndefault-cache-ttl 0\nmax-cache-ttl 0\n",
  );
  return home;
}

function generateKey(
  home: string,
  passFile: string,
  name = "Autowascenter backup TEST key (throwaway)",
) {
  gpgSync(home, [
    "--pinentry-mode",
    "loopback",
    "--passphrase-file",
    gpgPath(style, passFile),
    "--quick-generate-key",
    name,
    "default",
    "default",
    "1d",
  ]);
  return gpgSync(home, ["--with-colons", "--list-keys"])
    .split(/\r?\n/)
    .find((l) => l.startsWith("fpr"))!
    .split(":")[9]!;
}

let out: string;
const config = (home = homes.owner, extra: Record<string, unknown> = {}): BackupConfig =>
  parseConfig({
    encryption: "required",
    gpg: GPG,
    gpgHome: home,
    recipient: fingerprint,
    outRoot: out,
    ...extra,
  });
/** Docker (and git/icacls) simulated, gpg real. */
const runner =
  (docker = fakeDocker(baseScenario())): Runner =>
  (command, args, options) =>
    command === "docker" || command === "git" || command === "icacls"
      ? docker.run(command, args, options)
      : spawnRunner(command, args, options);
const AT = new Date("2026-12-24T10:00:00Z");
const target = () => join(out, PROJECT, `${PROJECT}-20261224T100000Z.tar.gpg`);
const leftovers = async () =>
  (await readdir(out)).filter((n) => n.startsWith(".staging-") || n.startsWith(".decrypt-"));
const rejectsWith = (promise: Promise<unknown>, code: string) =>
  assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof BackupError, String(error));
    assert.equal(error.code, code, error.message);
    return true;
  });

/** A plain F5.1 bundle (simulated data) to encrypt directly. */
async function plainBundle() {
  const docker = fakeDocker(baseScenario());
  const staging = join(out, ".plain");
  const result = await runBackup(docker.run, { project: PROJECT, outRoot: staging, now: () => AT });
  return { dir: result.dir, docker };
}

describe("encrypted backups (F5.2)", { skip: available ? false : "GnuPG is not installed" }, () => {
  before(async () => {
    root = await mkdtemp(join(tmpdir(), "aw-gpg-test-"));
    passphrase = join(root, "test-passphrase");
    wrongPassphrase = join(root, "wrong-passphrase");
    await writeFile(passphrase, randomBytes(24).toString("hex"), { mode: 0o600 });
    await writeFile(wrongPassphrase, randomBytes(24).toString("hex"), { mode: 0o600 });
    homes.owner = await newHome("owner");
    homes.other = await newHome("other");
    homes.publicOnly = await newHome("public-only");
    fingerprint = generateKey(homes.owner, passphrase);
    const publicKey = join(root, "public.asc");
    await writeFile(publicKey, gpgSync(homes.owner, ["--armor", "--export", fingerprint]));
    for (const home of [homes.other, homes.publicOnly])
      gpgSync(home, ["--import", gpgPath(style, publicKey)]);
    generateKey(homes.other, passphrase, "Other TEST key (throwaway)"); // a different private key
  });
  after(async () => {
    for (const home of Object.values(homes)) {
      if (home) spawnSync(gpgconf, ["--homedir", gpgPath(style, home), "--kill", "all"]);
    }
    await rm(root, { recursive: true, force: true });
  });
  beforeEach(async () => {
    out = await mkdtemp(join(tmpdir(), "aw-enc-out-"));
  });
  afterEach(async () => {
    await rm(out, { recursive: true, force: true });
  });

  test("encrypts the complete bundle; only .tar.gpg and .sha256 remain, no plaintext", async () => {
    const docker = fakeDocker(baseScenario());
    const result = await runEncryptedBackup(runner(docker), {
      project: PROJECT,
      config: config(),
      now: () => AT,
    });
    assert.equal(result.encrypted.file, target());
    assert.deepEqual((await readdir(join(out, PROJECT))).sort(), [
      basename(target()),
      `${basename(target())}.sha256`,
    ]);
    assert.deepEqual(await leftovers(), []);
    const bytes = await readFile(target());
    for (const marker of [
      "PGDMP",
      "manifest.json",
      "SHA256SUMS",
      "media-files.txt",
      "ustar",
      "./assets/",
    ]) {
      assert.equal(bytes.includes(Buffer.from(marker)), false, `plaintext ${marker} visible`);
    }
    assert.equal(
      (await readFile(`${target()}.sha256`, "utf8")).split(" ")[0],
      await sha256File(target()),
    );
    const info = await inspectEncrypted(spawnRunner, config(), target());
    assert.equal(info.sha256, result.encrypted.sha256);
    // The writers were stopped and started again as in F5.1.
    assert.ok(docker.calls.some((c) => c.join(" ") === `docker start ${API}`));
  });

  test("decrypts to exactly the original bundle, which passes the F5.1 verification", async () => {
    const { dir, docker } = await plainBundle();
    const work = await mkdtemp(join(out, "work-"));
    await mkdir(join(out, PROJECT), { recursive: true });
    await encryptBundle(spawnRunner, config(), dir, target(), work);
    const decrypted = await decryptBackup(spawnRunner, config(), target(), {
      passphraseFile: passphrase,
    });
    try {
      assert.deepEqual((await readdir(decrypted.dir)).sort(), [...BUNDLE_FILES].sort());
      for (const name of BUNDLE_FILES) {
        assert.equal(
          await sha256File(join(decrypted.dir, name)),
          await sha256File(join(dir, name)),
          name,
        );
      }
      assert.equal(
        (await verifyBundle(decrypted.dir, docker.run)).checks["sha256"],
        "ok (4 files)",
      );
    } finally {
      await decrypted.cleanup();
    }
    assert.deepEqual(await leftovers(), []);
  });

  test("refuses: wrong private key, missing private key, wrong passphrase; nothing decrypted is left", async () => {
    await runEncryptedBackup(runner(), { project: PROJECT, config: config(), now: () => AT });
    await rejectsWith(
      decryptBackup(spawnRunner, config(homes.other), target(), { passphraseFile: passphrase }),
      "WRONG_PRIVATE_KEY",
    );
    await rejectsWith(
      decryptBackup(spawnRunner, config(homes.publicOnly), target(), {
        passphraseFile: passphrase,
      }),
      "MISSING_PRIVATE_KEY",
    );
    await rejectsWith(
      decryptBackup(spawnRunner, config(), target(), { passphraseFile: wrongPassphrase }),
      "WRONG_PASSPHRASE",
    );
    assert.deepEqual(await leftovers(), []);
  });

  test("a damaged encrypted file is refused, by its checksum and by OpenPGP's integrity check", async () => {
    await runEncryptedBackup(runner(), { project: PROJECT, config: config(), now: () => AT });
    const bytes = await readFile(target());
    const middle = Math.floor(bytes.length / 2);
    bytes[middle] = bytes[middle]! ^ 0xff;
    await writeFile(target(), bytes);
    await rejectsWith(inspectEncrypted(spawnRunner, config(), target()), "CORRUPT_BACKUP");
    // Even with a matching checksum file, decryption detects the change.
    await writeFile(`${target()}.sha256`, `${await sha256File(target())}  x\n`);
    await rejectsWith(
      decryptBackup(spawnRunner, config(), target(), { passphraseFile: passphrase }),
      "CORRUPT_BACKUP",
    );
    assert.deepEqual(await leftovers(), []);
  });

  test("a bundle with a wrong checksum or an invalid manifest is refused after decryption", async () => {
    for (const [tamper, code] of [
      [
        async (dir: string) => {
          const sums = await readFile(join(dir, "SHA256SUMS"), "utf8");
          await writeFile(
            join(dir, "SHA256SUMS"),
            sums.replace(/^[0-9a-f]{64}(?= {2}db\.dump)/m, "0".repeat(64)),
          );
        },
        "CHECKSUM_MISMATCH",
      ],
      [
        async (dir: string) => {
          const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
          delete manifest.postgres.tables;
          const text = `${JSON.stringify(manifest)}\n`;
          await writeFile(join(dir, "manifest.json"), text);
          const sums = await readFile(join(dir, "SHA256SUMS"), "utf8");
          await writeFile(
            join(dir, "SHA256SUMS"),
            sums.replace(/^[0-9a-f]{64}(?= {2}manifest\.json)/m, sha(text)),
          );
        },
        "INCOMPLETE_MANIFEST",
      ],
    ] as const) {
      const { dir, docker } = await plainBundle();
      await tamper(dir);
      await mkdir(join(out, PROJECT), { recursive: true });
      await encryptBundle(spawnRunner, config(), dir, target(), await mkdtemp(join(out, "work-")));
      const decrypted = await decryptBackup(spawnRunner, config(), target(), {
        passphraseFile: passphrase,
      });
      try {
        await rejectsWith(verifyBundle(decrypted.dir, docker.run), code);
      } finally {
        await decrypted.cleanup();
      }
      await rm(join(out, ".plain"), { recursive: true });
      await rm(join(out, PROJECT), { recursive: true });
    }
  });

  test("a missing public key or an invalid recipient stops BEFORE anything is stopped or written", async () => {
    const docker = fakeDocker(baseScenario());
    const unknown = config(homes.owner, { recipient: "A".repeat(40) });
    await rejectsWith(
      runEncryptedBackup(runner(docker), { project: PROJECT, config: unknown, now: () => AT }),
      "PUBLIC_KEY_MISSING",
    );
    assert.equal(docker.calls.length, 0);
    assert.deepEqual(await readdir(out), []);
    for (const recipient of [
      "eigenaar@example.com",
      "Autowascenter backup",
      fingerprint.slice(-16),
      "",
    ]) {
      assert.throws(
        () => config(homes.owner, { recipient }),
        (e: BackupError) => e.code === "INVALID_RECIPIENT",
      );
    }
  });

  test("never overwrites an existing encrypted backup", async () => {
    await mkdir(join(out, PROJECT), { recursive: true });
    await writeFile(target(), "existing");
    const docker = fakeDocker(baseScenario());
    await rejectsWith(
      runEncryptedBackup(runner(docker), { project: PROJECT, config: config(), now: () => AT }),
      "DESTINATION_EXISTS",
    );
    assert.equal(await readFile(target(), "utf8"), "existing");
    assert.ok(!docker.calls.some((c) => c[1] === "stop"));
    assert.deepEqual(await leftovers(), []);
  });

  test("an encryption error leaves no plaintext, no partial and no final file", async () => {
    const docker = fakeDocker(baseScenario());
    const base = runner(docker);
    // gpg writes its output but then fails (e.g. disk full while writing).
    const failing: Runner = async (command, args, options) => {
      const result = await base(command, args, options);
      return args.includes("--encrypt")
        ? { ...result, code: 2, stderr: "gpg: write error: No space left" }
        : result;
    };
    await rejectsWith(
      runEncryptedBackup(failing, { project: PROJECT, config: config(), now: () => AT }),
      "ENCRYPTION_FAILED",
    );
    assert.deepEqual(await readdir(join(out, PROJECT)), []);
    assert.deepEqual(await leftovers(), []);
    assert.ok(docker.calls.some((c) => c.join(" ") === `docker start ${API}`));
  });

  test("the configuration is strict and never stored in the repository", async () => {
    assert.throws(
      () => parseConfig({ encryption: "optional", recipient: fingerprint }),
      (e: BackupError) => e.code === "CONFIG_INVALID",
    );
    assert.throws(
      () => parseConfig({ recipient: fingerprint }),
      (e: BackupError) => e.code === "CONFIG_INVALID",
    );
    assert.throws(
      () => parseConfig({ encryption: "required", recipient: fingerprint, passphrase: "x" }),
      (e: BackupError) => e.code === "CONFIG_INVALID",
    );
    assert.throws(
      () =>
        parseConfig({
          encryption: "required",
          recipient: fingerprint,
          outRoot: join(repoRoot, "backups"),
        }),
      (e: BackupError) => e.code === "DESTINATION_IN_REPOSITORY",
    );
    await rejectsWith(loadConfig(join(out, "missing.json")), "ENCRYPTION_NOT_CONFIGURED");
    await rejectsWith(loadConfig(join(repoRoot, "backup-config.json")), "CONFIG_INVALID");
  });

  test("unpacking accepts only the five bundle files and never writes outside the target", async () => {
    const { dir } = await plainBundle();
    const tar = join(out, "bundle.tar");
    await packBundle(dir, tar);
    const target1 = await mkdtemp(join(out, "unpack-"));
    await unpackBundle(tar, target1);
    assert.deepEqual((await readdir(target1)).sort(), [...BUNDLE_FILES].sort());
    // Rename an entry to a path outside the folder (header checksum fixed up): refused.
    const bytes = await readFile(tar);
    bytes.write("../evil.txt\0\0\0\0", 0, "utf8");
    bytes.fill(0x20, 148, 156);
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += bytes[i]!;
    bytes.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "utf8");
    await writeFile(tar, bytes);
    await rejectsWith(unpackBundle(tar, await mkdtemp(join(out, "unpack-"))), "INVALID_ARCHIVE");
    assert.equal(existsSync(join(out, "evil.txt")), false);
  });
});
