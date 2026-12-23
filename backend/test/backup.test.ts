/**
 * F5.1: backup, verification and restore test (backend/ops/backup) against a simulated Docker
 * CLI. The real end-to-end run against the acceptance stack is documented in
 * docs/OPERATIONS_BACKUP_RESTORE.md; these tests cover the failure paths and the guards.
 */
import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBackup } from "../ops/backup/backup.ts";
import { BackupError, repoRoot, type Runner } from "../ops/backup/common.ts";
import { runRestoreTest } from "../ops/backup/restore.ts";
import { verifyBundle } from "../ops/backup/verify.ts";
import {
  API,
  PROJECT,
  TABLES,
  baseScenario,
  fakeDocker,
  sha,
  type Scenario,
} from "./backup-fixtures.ts";

let out: string;
beforeEach(async () => {
  out = await mkdtemp(join(tmpdir(), "aw-backup-test-"));
});
afterEach(async () => {
  await rm(out, { recursive: true, force: true });
});

const backup = (scenario: Scenario, at = new Date("2026-12-24T10:00:00Z")) => {
  const docker = fakeDocker(scenario);
  return {
    docker,
    result: runBackup(docker.run, { project: PROJECT, outRoot: out, now: () => at }),
  };
};
const projectEntries = async () =>
  existsSync(join(out, PROJECT)) ? await readdir(join(out, PROJECT)) : [];
const rejectsWith = async (promise: Promise<unknown>, code: string) => {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof BackupError, String(error));
    assert.equal(error.code, code, error.message);
    return true;
  });
};

describe("backup (F5.1)", () => {
  test("creates a verified bundle, stops only the writers and starts them again", async () => {
    const { docker, result } = backup(baseScenario());
    const done = await result;
    assert.match(done.dir, /aw-test-20261224T100000Z$/);
    assert.deepEqual((await readdir(done.dir)).sort(), [
      "SHA256SUMS",
      "db.dump",
      "manifest.json",
      "media-files.txt",
      "media.tar",
    ]);
    assert.deepEqual(await projectEntries(), ["aw-test-20261224T100000Z"]);
    const m = done.manifest;
    assert.equal(m.complete, true);
    assert.equal(m.createdAt, "2026-12-24T10:00:00.000Z");
    assert.equal(m.git.commit, "abc123");
    assert.equal(m.postgres.major, 18);
    assert.equal(m.source.mediaVolume, "aw-test_media_data");
    assert.equal(m.media.fileCount, 3);
    assert.equal(m.media.totalBytes, 600);
    assert.deepEqual(m.media.references, {
      assets: 1,
      activeAssets: 1,
      variants: 3,
      missingFiles: 0,
      sizeMismatches: 0,
      unreferencedFiles: 0,
    });
    assert.deepEqual(m.source.stoppedServices, [API]);
    const verbs = docker.calls
      .filter((c) => c[1] === "stop" || c[1] === "start")
      .map((c) => c.slice(1).join(" "));
    assert.deepEqual(verbs, [`stop --time 30 ${API}`, `start ${API}`]);
    // web and postgres keep running; a password is only ever read inside the container.
    for (const arg of docker.calls.flat().filter((x) => x.includes("PGPASSWORD"))) {
      assert.ok(arg.includes('PGPASSWORD="$POSTGRES_PASSWORD"'), arg);
    }
    assert.equal((await verifyBundle(done.dir, docker.run)).checks["files"], "ok");
  });

  test("refuses a project without a running database container; nothing is created", async () => {
    const scenario = baseScenario();
    scenario.containers = scenario.containers.filter((c) => !c.includes("postgres"));
    const { docker, result } = backup(scenario);
    await rejectsWith(result, "MISSING_DATABASE_CONTAINER");
    assert.deepEqual(await projectEntries(), []);
    assert.ok(!docker.calls.some((c) => c[1] === "stop"));
  });

  test("refuses a project without a media volume", async () => {
    const { result } = backup({ ...baseScenario(), volume: null });
    await rejectsWith(result, "MISSING_MEDIA_VOLUME");
    assert.deepEqual(await projectEntries(), []);
  });

  test("a failed database export removes the partial bundle and restarts the writers", async () => {
    const { docker, result } = backup({ ...baseScenario(), failDump: true });
    await rejectsWith(result, "DUMP_FAILED");
    assert.deepEqual(await projectEntries(), []);
    assert.ok(docker.calls.some((c) => c.join(" ") === `docker start ${API}`));
  });

  test("a failed media archive removes the partial bundle and restarts the writers", async () => {
    const { docker, result } = backup({ ...baseScenario(), failArchive: true });
    await rejectsWith(result, "MEDIA_ARCHIVE_FAILED");
    assert.deepEqual(await projectEntries(), []);
    assert.ok(docker.calls.some((c) => c.join(" ") === `docker start ${API}`));
  });

  test("data that changes during the backup is refused", async () => {
    const { result } = backup({ ...baseScenario(), countsAfter: TABLES.replace("|6", "|7") });
    await rejectsWith(result, "INCONSISTENT");
    assert.deepEqual(await projectEntries(), []);
  });

  test("never overwrites an existing backup", async () => {
    const first = await backup(baseScenario()).result;
    const before = await readFile(join(first.dir, "manifest.json"), "utf8");
    await rejectsWith(backup(baseScenario()).result, "DESTINATION_EXISTS");
    assert.equal(await readFile(join(first.dir, "manifest.json"), "utf8"), before);
    assert.deepEqual(await projectEntries(), ["aw-test-20261224T100000Z"]);
  });

  test("refuses other running services, the old production project and a folder in the repository", async () => {
    const busy = baseScenario();
    busy.containers.push("c9\tmigrate\trunning\taw-test-migrate-run-1\taw-test-api:local");
    await rejectsWith(backup(busy).result, "UNEXPECTED_WRITER");
    const docker = fakeDocker(baseScenario());
    await rejectsWith(
      runBackup(docker.run, { project: "autowascenter", outRoot: out }),
      "FORBIDDEN_PROJECT",
    );
    await rejectsWith(
      runBackup(docker.run, { project: PROJECT, outRoot: join(repoRoot, "backups") }),
      "DESTINATION_IN_REPOSITORY",
    );
    assert.equal(existsSync(join(repoRoot, "backups")), false);
  });
});

describe("verification (F5.1)", () => {
  test("a changed file fails the checksum check", async () => {
    const { docker, result } = backup(baseScenario());
    const done = await result;
    await writeFile(join(done.dir, "media.tar"), Buffer.alloc(2048, 2));
    await rejectsWith(verifyBundle(done.dir, docker.run), "CHECKSUM_MISMATCH");
  });

  test("an incomplete manifest is refused, even with matching checksums", async () => {
    const { docker, result } = backup(baseScenario());
    const done = await result;
    const manifest = JSON.parse(await readFile(join(done.dir, "manifest.json"), "utf8"));
    delete manifest.postgres.major;
    delete manifest.files["media.tar"];
    const text = `${JSON.stringify(manifest)}\n`;
    await writeFile(join(done.dir, "manifest.json"), text);
    const sums = (await readFile(join(done.dir, "SHA256SUMS"), "utf8")).replace(
      /^[0-9a-f]{64}(?= {2}manifest\.json)/m,
      sha(text),
    );
    await writeFile(join(done.dir, "SHA256SUMS"), sums);
    await assert.rejects(verifyBundle(done.dir, docker.run), (error: BackupError) => {
      assert.equal(error.code, "INCOMPLETE_MANIFEST");
      assert.match(error.message, /postgres\.major/);
      assert.match(error.message, /files\.media\.tar/);
      return true;
    });
  });

  test("a missing bundle file is refused", async () => {
    const { docker, result } = backup(baseScenario());
    const done = await result;
    await rm(join(done.dir, "db.dump"));
    await rejectsWith(verifyBundle(done.dir, docker.run), "MISSING_FILE");
  });
});

describe("restore test (F5.1)", () => {
  test("refuses a non-empty target and removes only what it created", async () => {
    const done = await backup(baseScenario()).result;
    const tempsBefore = (await readdir(tmpdir())).filter((n) => n.startsWith("aw-restore-")).sort();
    const docker = fakeDocker({ ...baseScenario(), targetObjects: "12" });
    let report: { id: string; cleanup: string[] } | undefined;
    await assert.rejects(
      runRestoreTest(docker.run, { bundle: done.dir, sleep: async () => {} }),
      (error: BackupError) => {
        assert.equal(error.code, "TARGET_NOT_EMPTY");
        report = error.details as typeof report;
        return true;
      },
    );
    assert.ok(report);
    // Never pg_restore or tar into a non-empty target.
    assert.ok(!docker.calls.some((c) => c.join(" ").includes("pg_restore -h")));
    assert.ok(!docker.calls.some((c) => c.includes("-xpf")));
    const removals = docker.calls
      .filter((c) => c[1] === "rm" || c[2] === "rm")
      .map((c) => c.at(-1)!);
    assert.deepEqual(
      removals.sort(),
      [
        `${report!.id}-media`,
        `${report!.id}-net`,
        `${report!.id}-pgdata`,
        `${report!.id}-postgres`,
      ].sort(),
    );
    assert.ok(report!.cleanup.every((line) => line.startsWith("removed")));
    // The temporary folder with the generated passwords is gone.
    const tempsAfter = (await readdir(tmpdir())).filter((n) => n.startsWith("aw-restore-")).sort();
    assert.deepEqual(tempsAfter, tempsBefore);
  });

  test("never reuses an existing container, network or volume", async () => {
    const done = await backup(baseScenario()).result;
    const docker = fakeDocker(baseScenario());
    // Make every generated name "exist".
    const run: Runner = async (command, args, options) =>
      args[1] === "inspect" && !args.includes("--format")
        ? { code: 0, stdout: "[]", stderr: "" }
        : docker.run(command, args, options);
    await assert.rejects(
      runRestoreTest(run, { bundle: done.dir, sleep: async () => {} }),
      (error: BackupError) => {
        assert.equal(error.code, "TARGET_EXISTS");
        return true;
      },
    );
    assert.ok(
      !docker.calls.some(
        (c) =>
          c[2] === "create" || (c[1] === "run" && c[2] === "-d") || c[1] === "rm" || c[2] === "rm",
      ),
    );
  });

  test("refuses a bundle that does not verify", async () => {
    const done = await backup(baseScenario()).result;
    await writeFile(join(done.dir, "db.dump"), "PGDMP-tampered");
    const docker = fakeDocker(baseScenario());
    await rejectsWith(runRestoreTest(docker.run, { bundle: done.dir }), "CHECKSUM_MISMATCH");
    assert.ok(!docker.calls.some((c) => c[2] === "create"));
  });
});
