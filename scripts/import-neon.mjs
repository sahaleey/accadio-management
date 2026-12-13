// Explicit operator tool; dry-run unless --apply. Only a completely empty Neon database is accepted.
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import pg from "pg";

for (const name of [".env.local", ".env"])
  if (existsSync(name)) process.loadEnvFile(name);
const folder = process.argv.slice(2).find((arg) => !arg.startsWith("--"));
if (!folder)
  throw new Error(
    "Usage: npm run db:import:neon -- PRIVATE_EXPORT_FOLDER [--apply]",
  );
const manifest = JSON.parse(
  await readFile(resolve(folder, "manifest.json"), "utf8"),
);
const sql = await readFile(resolve(folder, "accadio.sql"), "utf8");
const sha = (value) => createHash("sha256").update(value).digest("hex");
if (
  manifest.format !== 1 ||
  !manifest.verifiedLocalRestore ||
  sha(sql) !== manifest.dumpSha256
)
  throw new Error("Export manifest or dump integrity check failed.");
if (!process.argv.includes("--apply")) {
  console.log(
    "Verified export. Dry run only; no remote connection or changes. Use --apply only with a new, empty Neon database.",
  );
  process.exit(0);
}
let url;
try {
  url = new URL(
    process.env.DATABASE_DIRECT_URL || process.env.DATABASE_URL_UNPOOLED || "",
  );
} catch {
  throw new Error("Set DATABASE_DIRECT_URL privately.");
}
if (
  !url.hostname.endsWith(".neon.tech") ||
  url.hostname.includes("-pooler") ||
  url.searchParams.get("sslmode") !== "verify-full"
)
  throw new Error(
    "Import requires a direct Neon connection with sslmode=verify-full.",
  );
const client = new pg.Client({
  connectionString: url.href,
  connectionTimeoutMillis: 15000,
});
const quote = (s) => '"' + s.replaceAll('"', '""') + '"';
try {
  await client.connect();
  await client.query("BEGIN");
  const existing = await client.query(
    "SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind IN('r','p','v','m','S','f') LIMIT 1",
  );
  if (existing.rows.length)
    throw new Error(
      "Destination is not empty. Existing data has been preserved; use a new Neon database.",
    );
  await client.query(sql);
  await client.query("SET search_path TO public; SET TIME ZONE 'UTC';");
  for (const [name, expected] of Object.entries(manifest.tables)) {
    const result = await client.query(
      `SELECT row_to_json(t)::text AS value FROM public.${quote(name)} t ORDER BY row_to_json(t)::text`,
    );
    if (
      result.rows.length !== expected.rows ||
      sha(result.rows.map((r) => r.value).join("\n")) !== expected.sha256
    )
      throw new Error(
        "Imported data fingerprint mismatch; transaction will be rolled back.",
      );
  }
  // Moving hosts requires fresh sign-in and newly requested delivery codes.
  // Credential hashes, order records and audit history remain intact.
  await client.query(
    "UPDATE sessions SET revoked_at=now() WHERE revoked_at IS NULL",
  );
  await client.query(
    "UPDATE rider_shifts SET ended_at=now() WHERE ended_at IS NULL",
  );
  await client.query(
    "UPDATE delivery_codes SET invalidated_at=now() WHERE consumed_at IS NULL AND invalidated_at IS NULL",
  );
  await client.query("DELETE FROM local_sms_inbox");
  await client.query("DELETE FROM auth_rate_limits");
  await client.query("COMMIT");
  console.log(
    "Neon import verified and committed. Passwords and business data preserved; previous sessions and delivery codes invalidated.",
  );
} catch (error) {
  await client.query("ROLLBACK").catch(() => {});
  console.error(
    "Import stopped without committing changes. " +
      (error.code ? "Database error code: " + error.code : error.message),
  );
  process.exitCode = 1;
} finally {
  await client.end();
}
