/**
 * F5.1/F5.2: a simulated Docker CLI for the backup tests (backup.test.ts, backup-encryption.test.ts).
 * It records every call and answers like Docker and PostgreSQL would for a tiny data set.
 */
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import {
  MEDIA_LISTING_SCRIPT,
  MEDIA_REFERENCES_SQL,
  TABLE_COUNTS_SQL,
  type RunOptions,
  type Runner,
} from "../ops/backup/common.ts";

export const PROJECT = "aw-test";
export const PG = "aw-test-postgres-1";
export const API = "aw-test-api-1";
export const KEY = "34eda4c7-832f-4edf-98a3-4273c5e2e11b";
export const ASSET = "0b5f6b2e-3c1d-4a8e-9f00-1234567890ab";
export const sha = (text: string) => createHash("sha256").update(text).digest("hex");
export const VARIANTS = [
  ["large", 300],
  ["standard", 200],
  ["thumb", 100],
] as const;
export const LISTING = VARIANTS.map(
  ([variant, bytes]) => `${sha(variant)} 1000 1000 640 ${bytes} ./assets/${KEY}/${variant}.webp`,
).join("\n");
export const TABLES =
  "app.booking_requests|6\napp.media_asset_variants|3\napp.media_assets|1\ndrizzle.__drizzle_migrations|9";

export type Scenario = {
  containers: string[];
  volume: string | null;
  failDump?: boolean;
  failArchive?: boolean;
  countsAfter?: string;
  /** restore test: objects in the target database, existing names */
  targetObjects?: string;
  existing?: string[];
};
export const baseScenario = (): Scenario => ({
  containers: [
    `c1\tpostgres\trunning\t${PG}\tpostgres:18.6-alpine`,
    `c2\tapi\trunning\t${API}\taw-test-api:local`,
    `c3\tweb\trunning\taw-test-web-1\taw-test-web:local`,
  ],
  volume: "aw-test_media_data",
});

/** A Docker CLI stand-in: records every call and answers like Docker would. */
export function fakeDocker(scenario: Scenario) {
  const calls: string[][] = [];
  let tableQueries = 0;
  const created = new Set<string>();
  const run: Runner = async (command, args, options: RunOptions = {}) => {
    calls.push([command, ...args]);
    const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
    const fail = (stderr: string) => ({ code: 1, stdout: "", stderr });
    const write = async (data: string | Buffer) => {
      await writeFile(options.stdoutFile!, data, { flag: "wx" });
      return ok();
    };
    if (command === "git") return ok(args.includes("rev-parse") ? "abc123\n" : "");
    if (command === "icacls") return ok();
    const a = args.join(" ");
    if (args[0] === "ps") return ok(scenario.containers.join("\n"));
    if (args[0] === "volume" && args[1] === "ls") return ok(scenario.volume ?? "");
    if (args[0] === "exec" && args[1] === "-e") {
      const sql = args[2]!.slice("AW_SQL=".length);
      if (sql === "SHOW server_version") return ok("18.6\n");
      if (sql.startsWith("SELECT current_database()"))
        return ok("autowascenter_new|aw_new_owner\n");
      if (sql === TABLE_COUNTS_SQL) {
        tableQueries++;
        return ok(tableQueries > 1 && scenario.countsAfter ? scenario.countsAfter : TABLES);
      }
      if (sql === MEDIA_REFERENCES_SQL) {
        return ok(VARIANTS.map(([v, b]) => `${ASSET}|${KEY}|active|${v}|${b}`).join("\n"));
      }
      if (sql.startsWith("SELECT count(*) FROM pg_class"))
        return ok(`${scenario.targetObjects ?? "0"}\n`);
      return fail(`unexpected sql ${sql.slice(0, 40)}`);
    }
    if (a.includes("pg_dump --version")) return ok("pg_dump (PostgreSQL) 18.6\n");
    if (args[0] === "stop" || args[0] === "start") return ok();
    if (a.includes("exec pg_dump")) {
      return scenario.failDump
        ? fail("pg_dump: error: connection failed")
        : write("PGDMP-fake-dump");
    }
    if (args.includes(MEDIA_LISTING_SCRIPT)) return ok(`${LISTING}\n`);
    if (a.includes("-cf - .")) {
      return scenario.failArchive ? fail("tar: read error") : write(Buffer.alloc(2048, 1));
    }
    if (a.includes("pg_restore --list")) {
      await readFile(options.stdinFile!);
      const toc = ["1; 2615 16390 SCHEMA - app aw_new_migrator"];
      TABLES.split("\n").forEach((line, i) => {
        const [table = ""] = line.split("|");
        const [schema, name] = table.split(".");
        toc.push(`${100 + i}; 0 0 TABLE DATA ${schema} ${name} aw_new_migrator`);
      });
      return ok(toc.join("\n"));
    }
    if (a.includes("tar -tf -")) {
      return ok(
        [
          "./",
          "./assets/",
          `./assets/${KEY}/`,
          ...VARIANTS.map(([v]) => `./assets/${KEY}/${v}.webp`),
        ].join("\n"),
      );
    }
    // Restore test resources.
    if (args[1] === "inspect" && args[2] === "--format") {
      const name = args[4]!;
      return created.has(name)
        ? ok(`${name.split("-").slice(0, 3).join("-")}\n`)
        : fail("No such object");
    }
    if (args[1] === "inspect") {
      return (scenario.existing ?? []).includes(args[2]!) ? ok("[]") : fail("No such object");
    }
    if ((args[0] === "network" || args[0] === "volume") && args[1] === "create") {
      created.add(args.at(-1)!);
      return ok();
    }
    if (args[0] === "run" && args[1] === "-d") {
      created.add(args[3]!);
      return ok("container-id");
    }
    if (a.includes("pg_isready")) return ok();
    if (args[0] === "rm" || args[1] === "rm") return ok();
    return fail(`unexpected docker call: ${a.slice(0, 80)}`);
  };
  return { run, calls };
}
