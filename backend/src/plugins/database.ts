import fp from "fastify-plugin";
import { createDatabase } from "../db/client.ts";

export interface DatabasePluginOptions {
  /** Connection string of the application role. */
  connectionString?: string;
  /** An existing handle (tests); its lifecycle stays with the caller unless `closeOnShutdown`. */
  database?: ReturnType<typeof createDatabase>;
  closeOnShutdown?: boolean;
}

/** Decorates `app.db` and `app.pool`; closes the pool when the server shuts down. */
export const databasePlugin = fp<DatabasePluginOptions>(
  async (app, options) => {
    const handle =
      options.database ??
      (options.connectionString
        ? createDatabase(options.connectionString, { max: 10 })
        : undefined);
    if (!handle) throw new Error("databasePlugin needs a connection string or a database handle");
    // An idle client can lose its connection (database restart); log it instead of crashing.
    handle.pool.on("error", (error) =>
      app.log.warn({ err: { message: error.message } }, "database.pool_error"),
    );
    app.decorate("db", handle.db);
    app.decorate("pool", handle.pool);
    if (options.closeOnShutdown ?? !options.database) {
      app.addHook("onClose", async () => {
        await handle.close();
      });
    }
  },
  { name: "database" },
);
