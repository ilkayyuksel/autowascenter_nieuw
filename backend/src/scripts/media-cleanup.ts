/**
 * F4.11: removes the files of replaced/deleted photos after the retention period, orphans of
 * unfinished uploads and stray temporary files (src/media/cleanup.ts).
 *
 *   npm run media:cleanup                 dry run: counts only, changes nothing
 *   npm run media:cleanup -- --apply      removes
 *   docker compose -f deploy/compose.yaml run --rm api node src/scripts/media-cleanup.ts --apply
 *
 * Needs DATABASE_URL (application role) and MEDIA_ROOT; MEDIA_ARCHIVE_RETENTION_DAYS (default 30).
 * Prints counts only, never file names or paths.
 */
import { readEnv, requireValue } from "../config/env.ts";
import { createDatabase } from "../db/client.ts";
import { cleanupMedia } from "../media/cleanup.ts";
import { LocalMediaStorage } from "../media/storage.ts";

const env = readEnv();
const apply = process.argv.includes("--apply");
const database = createDatabase(requireValue(env.DATABASE_URL, "DATABASE_URL"), { max: 2 });
const storage = new LocalMediaStorage(requireValue(env.MEDIA_ROOT, "MEDIA_ROOT"));
try {
  await storage.init();
  const report = await cleanupMedia(database.db, storage, {
    apply,
    archiveRetentionDays: env.MEDIA_ARCHIVE_RETENTION_DAYS,
  });
  console.log(JSON.stringify({ msg: "media.cleanup", ...report }));
} catch (error) {
  console.error("Media cleanup failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await database.close();
}
