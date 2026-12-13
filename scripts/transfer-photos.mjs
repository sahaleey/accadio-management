import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { get, put } from "@vercel/blob";
import { neonAssets } from "../apps/api/src/neon-assets.ts";
for (const name of [".env.local", ".env"])
  if (existsSync(name)) process.loadEnvFile(name);
const folder = process.argv.slice(2).find((arg) => !arg.startsWith("--"));
if (!folder)
  throw new Error(
    "Usage: npm run assets:transfer -- PRIVATE_EXPORT_FOLDER [--apply]",
  );
const manifest = JSON.parse(
  await readFile(resolve(folder, "manifest.json"), "utf8"),
);
if (manifest.format !== 1 || !manifest.verifiedLocalRestore)
  throw new Error("Verified export required.");
const sha = (value) => createHash("sha256").update(value).digest("hex");
const files = [];
for (const [name, expected] of Object.entries(manifest.files)) {
  if (!/^(?:proof-)?[a-f0-9-]+\.webp$/.test(name))
    throw new Error("Invalid asset name.");
  const bytes = await readFile(resolve(folder, "private-assets", name));
  if (bytes.length !== expected.bytes || sha(bytes) !== expected.sha256)
    throw new Error("Local photo integrity check failed.");
  files.push({ name, bytes, hash: expected.sha256 });
}
if (!process.argv.includes("--apply")) {
  console.log(
    `${files.length} private photos verified. Dry run only; no uploads. Use --apply after connecting private Neon object storage or Blob.`,
  );
  process.exit(0);
}
const token = process.env.BLOB_READ_WRITE_TOKEN;
const storage = process.env.AWS_ENDPOINT_URL_S3
  ? neonAssets(process.env.NEON_STORAGE_BUCKET || "uploads")
  : undefined;
if (!token && !storage)
  throw new Error(
    "Configure private Neon storage credentials or BLOB_READ_WRITE_TOKEN on the operator machine.",
  );
try {
  for (const file of files) {
    if (storage) {
      let existing;
      try {
        existing = await storage.read(file.name);
      } catch (error) {
        if (
          error.name !== "NoSuchKey" &&
          error.$metadata?.httpStatusCode !== 404
        )
          throw error;
      }
      if (existing) {
        if (sha(existing) !== file.hash)
          throw new Error("Existing remote photo differs; refusing overwrite.");
      } else {
        await storage.write(file.name, file.bytes);
        if (sha(await storage.read(file.name)) !== file.hash)
          throw new Error("Remote photo verification failed.");
      }
      continue;
    }
    const path = "accadio/" + file.name;
    const existing = await get(path, {
      token,
      access: "private",
      useCache: false,
    });
    if (existing?.statusCode === 200) {
      if (
        sha(Buffer.from(await new Response(existing.stream).arrayBuffer())) !==
        file.hash
      )
        throw new Error("Existing remote photo differs; refusing overwrite.");
    } else {
      await put(path, file.bytes, {
        token,
        access: "private",
        addRandomSuffix: false,
        allowOverwrite: false,
        contentType: "image/webp",
      });
      const saved = await get(path, {
        token,
        access: "private",
        useCache: false,
      });
      if (
        saved?.statusCode !== 200 ||
        sha(Buffer.from(await new Response(saved.stream).arrayBuffer())) !==
          file.hash
      )
        throw new Error("Remote photo verification failed.");
    }
  }
  console.log(
    `${files.length} private photos transferred and verified. No existing photos were overwritten.`,
  );
} catch {
  console.error(
    "Private photo transfer stopped. Previously uploaded files remain private; inspect configuration and retry. Existing files are never overwritten.",
  );
  process.exitCode = 1;
}
