import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { attachDatabasePool } from "@vercel/functions";
import { readFile, readdir, mkdir, open, unlink } from "node:fs/promises";
import { resolve, dirname } from "node:path";

export interface Connection {
  query(sql: string, values?: any[]): Promise<{ rows: Record<string, any>[] }>;
}
export interface Database extends Connection {
  transaction<T>(fn: (db: Connection) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  kind: "postgres" | "pglite";
}
function processIsAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}
async function acquireLocalLock(lockPath: string) {
  try {
    return await open(lockPath, "wx");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  // Serialize stale-lock reclamation. Never unlink a live or unrecognized owner.
  let reclaim;
  try {
    reclaim = await open(lockPath + ".reclaim", "wx");
  } catch {
    throw new Error(
      "Another local database process is starting. Try again shortly.",
    );
  }
  try {
    let owner: string;
    try {
      owner = await readFile(lockPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        return await open(lockPath, "wx");
      throw error;
    }
    if (
      !/^[1-9]\d*$/.test(owner.trim()) ||
      processIsAlive(Number(owner.trim()))
    )
      throw new Error(
        "This local database is already open. Use Admin recovery through the running local API, or stop its API before running other database commands.",
      );
    await unlink(lockPath);
    return await open(lockPath, "wx");
  } finally {
    await reclaim.close();
    await unlink(lockPath + ".reclaim");
  }
}
export async function database(
  options: { url?: string; path?: string } = {},
): Promise<Database> {
  if (options.url) {
    const pool = new pg.Pool({
      connectionString: options.url,
      max: 3,
      connectionTimeoutMillis: 10000,
      idleTimeoutMillis: 30000,
    });
    if (process.env.VERCEL === "1") attachDatabasePool(pool);
    return {
      kind: "postgres",
      query: async (sql, values) => pool.query(sql, values),
      transaction: async (fn) => {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          const result = await fn({
            query: async (sql, values) => client.query(sql, values),
          });
          await client.query("COMMIT");
          return result;
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        } finally {
          client.release();
        }
      },
      close: () => pool.end(),
    };
  }
  if (options.path) await mkdir(dirname(options.path), { recursive: true });
  let release = async () => {};
  if (options.path) {
    const lockPath = options.path + ".lock";
    const handle = await acquireLocalLock(lockPath);
    await handle.writeFile(String(process.pid));
    release = async () => {
      await handle.close();
      await unlink(lockPath);
    };
  }
  const lite = new PGlite(options.path);
  try {
    await lite.waitReady;
  } catch {
    await release();
    throw new Error(
      "The local PostgreSQL database could not be opened. Its files have been preserved. Inspect the local database before restarting; never reset a database containing real records.",
    );
  }
  let closed = false;
  return {
    kind: "pglite",
    query: async (sql, values) => lite.query<Record<string, any>>(sql, values),
    transaction: (fn) =>
      lite.transaction((tx) =>
        fn({
          query: (sql, values) => tx.query<Record<string, any>>(sql, values),
        }),
      ),
    close: async () => {
      if (closed) return;
      closed = true;
      try {
        await lite.close();
      } finally {
        await release();
      }
    },
  };
}
export async function migrate(db: Database) {
  const directory = resolve(import.meta.dirname, "../migrations");
  const files = (await readdir(directory))
    .filter((file) => /^\d+_[a-z0-9_]+\.sql$/.test(file))
    .sort((a, b) => Number(a.split("_")[0]) - Number(b.split("_")[0]));
  if (
    new Set(files.map((file) => Number(file.split("_")[0]))).size !==
    files.length
  )
    throw new Error("Migration versions must be unique.");
  await db.transaction(async (tx) => {
    // A relation lock serializes concurrent migration/bootstrap/access writers on real Postgres.
    await tx.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
    );
    await tx.query("LOCK TABLE schema_migrations IN EXCLUSIVE MODE");
    for (const file of files) {
      const version = Number(file.split("_")[0]);
      const exists = await tx.query(
        "SELECT version FROM schema_migrations WHERE version=$1",
        [version],
      );
      if (exists.rows.length) continue;
      const sql = await readFile(resolve(directory, file), "utf8");
      for (const statement of sql.split("-- statement"))
        if (statement.trim()) await tx.query(statement);
      await tx.query("INSERT INTO schema_migrations(version) VALUES ($1)", [
        version,
      ]);
    }
  });
}
