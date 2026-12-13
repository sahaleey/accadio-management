// Offline-only export. Never opens or modifies the original database.
import {
  cp,
  mkdir,
  open,
  readFile,
  readdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve, relative, isAbsolute } from "node:path";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { pgDump } from "@electric-sql/pglite-tools/pg_dump";

const root = resolve(import.meta.dirname, "..");
if (existsSync(resolve(root, ".env")))
  process.loadEnvFile(resolve(root, ".env"));
const local = resolve(root, ".local");
const source = resolve(
  root,
  process.env.LOCAL_DATABASE_PATH || ".local/database",
);
const assets = resolve(
  root,
  process.env.PRIVATE_ASSET_DIR || ".local/private-assets",
);
if (process.env.DATABASE_URL || process.env.BLOB_READ_WRITE_TOKEN)
  throw new Error(
    "Export requires the offline local database and local photos. Remove remote service variables from this operator session first.",
  );
for (const path of [source, assets]) {
  const child = relative(local, path);
  if (!child || child.startsWith("..") || isAbsolute(child))
    throw new Error(
      "Automatic export only supports paths inside this workspace's .local directory.",
    );
}
if (!existsSync(source))
  throw new Error("No local database found; nothing was created.");
const output = resolve(
  local,
  "neon-export-" + new Date().toISOString().replace(/[:.]/g, "-"),
);
const lock = await open(source + ".lock", "wx").catch(() => {
  throw new Error(
    "Stop the local API cleanly before exporting. Its database lock has been preserved.",
  );
});
try {
  await lock.writeFile(String(process.pid));
  await mkdir(output, { recursive: false, mode: 0o700 });
  await cp(source, resolve(output, "database-backup"), {
    recursive: true,
    errorOnExist: true,
    force: false,
  });
  if (existsSync(assets))
    await cp(assets, resolve(output, "private-assets"), {
      recursive: true,
      errorOnExist: true,
      force: false,
    });
} finally {
  await lock.close();
  await unlink(source + ".lock");
}
const snapshot = new PGlite(resolve(output, "database-backup"));
const restored = new PGlite();
const quote = (s) => '"' + s.replaceAll('"', '""') + '"';
const sha = (b) => createHash("sha256").update(b).digest("hex");
async function tables(pg) {
  return (
    await pg.query(
      "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename",
    )
  ).rows.map((r) => r.tablename);
}
async function fingerprint(pg, names) {
  const result = {};
  for (const name of names) {
    // Sort raw JSON in SQL, preserving timestamp/date/bigint representations.
    const rows = (
      await pg.query(
        `SELECT row_to_json(t)::text AS value FROM public.${quote(name)} t ORDER BY row_to_json(t)::text`,
      )
    ).rows;
    result[name] = {
      rows: rows.length,
      sha256: sha(rows.map((r) => r.value).join("\n")),
    };
  }
  return result;
}
try {
  await snapshot.waitReady;
  const names = await tables(snapshot);
  const before = await fingerprint(snapshot, names);
  const dump = await pgDump({
    pg: snapshot,
    args: ["--no-owner", "--no-acl", "--schema=public"],
  });
  // Neon and a fresh PGlite database already provide the public schema.
  const sql = (await dump.text()).replace(
    /^CREATE SCHEMA public;$/m,
    "CREATE SCHEMA IF NOT EXISTS public;",
  );
  await writeFile(resolve(output, "accadio.sql"), sql, {
    flag: "wx",
    mode: 0o600,
  });
  await restored.waitReady;
  try {
    await restored.exec(sql);
  } catch {
    throw new Error(
      "Isolated SQL restore failed. Private export retained for inspection; no source records were changed.",
    );
  }
  await restored.exec("SET search_path TO public;");
  assert.deepEqual(await tables(restored), names);
  assert.deepEqual(await fingerprint(restored, names), before);
  const files = {};
  if (existsSync(resolve(output, "private-assets"))) {
    for (const file of await readdir(resolve(output, "private-assets"))) {
      if (!/^(?:proof-)?[a-f0-9-]+\.webp$/.test(file))
        throw new Error(
          "Unrecognized private photo filename; inspect backup before transfer.",
        );
      const bytes = await readFile(resolve(output, "private-assets", file));
      files[file] = { bytes: bytes.length, sha256: sha(bytes) };
    }
  }
  const referenced = (
    await snapshot.query(
      "SELECT storage_key FROM order_assets WHERE deleted_at IS NULL UNION SELECT storage_key FROM handover_proofs",
    )
  ).rows;
  for (const row of referenced)
    if (!files[row.storage_key])
      throw new Error(
        "A referenced private photo is missing. Backup retained; resolve this before importing.",
      );
  const manifest = {
    format: 1,
    verifiedLocalRestore: true,
    dumpSha256: sha(sql),
    tables: before,
    files,
  };
  await writeFile(
    resolve(output, "manifest.json"),
    JSON.stringify(manifest, null, 2),
    { flag: "wx", mode: 0o600 },
  );
  console.log(
    "Offline export and isolated restore verified. Original data unchanged.\nPrivate output: " +
      output,
  );
  console.log(
    "Contains personal data and password hashes. Keep private; do not commit or upload publicly.",
  );
} finally {
  await restored.close();
  await snapshot.close();
}
