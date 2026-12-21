/**
 * A minimal JSON line logger for the e-mail worker and CLI. Callers pass only ids, codes and
 * counts; there is no field for addresses or content.
 */
import type { WorkerLogger } from "./worker.ts";

const line = (level: string, fields: Record<string, unknown>, msg: string) =>
  JSON.stringify({
    level,
    time: new Date().toISOString(),
    service: "email-worker",
    msg,
    ...fields,
  });

export const jsonLogger: WorkerLogger = {
  info: (fields, msg) => console.log(line("info", fields, msg)),
  warn: (fields, msg) => console.warn(line("warn", fields, msg)),
  error: (fields, msg) => console.error(line("error", fields, msg)),
};
