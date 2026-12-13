// Disposable browser-QA fixture. Uses only an in-memory database and cannot use Neon.
import { randomUUID } from "node:crypto";
import { database, migrate } from "@accadio/database";
import { createApp } from "../src/app.js";
import { provision } from "../src/service.js";
import { passwordHash } from "../src/security.js";
import { mkdir, mkdtemp } from "node:fs/promises";
import { resolve } from "node:path";
if (process.env.NODE_ENV === "production")
  throw new Error("Browser QA fixtures are development-only.");
const port = Number(process.env.QA_API_PORT || 4000);
const origin = process.env.QA_ORIGIN || "http://localhost:3000";
if (
  !Number.isInteger(port) ||
  port < 1024 ||
  port > 65535 ||
  !/^http:\/\/localhost:\d+$/.test(origin)
)
  throw new Error(
    "QA fixture requires a localhost origin and unprivileged port.",
  );
const db = await database();
await migrate(db);
const context = (
  await db.query("SELECT brand_id,branch_id FROM business_context")
).rows[0];
const brand = context.brand_id,
  branch = context.branch_id;
for (const [username, role, name] of [
  ["qa.owner", "owner", "Preview Owner"],
  ["qa.accadio", "admin", "ACCADIO Branch Admin"],
  ["qa.caramello", "admin", "Caramello Branch Admin"],
  ["qa.lavanya", "admin", "Lavanya Branch Admin"],
  ["qa.admin", "admin", "Preview Admin"],
  ["qa.packing", "packing", "Preview Packer"],
  ["qa.review", "packing", "Preview Verifier"],
  ["qa.production", "production", "Preview Maker"],
  ["qa.rider", "rider", "Preview Rider"],
] as const)
  await db.transaction(async (tx) => {
    const account = await provision(
      tx,
      {
        username,
        displayName: name,
        role,
        workplaceId: ["qa.accadio", "qa.caramello", "qa.lavanya"].includes(
          username,
        )
          ? (
              await tx.query(
                "SELECT r.branch_id FROM receiving_branches r JOIN brands b ON b.id=r.brand_id WHERE b.code=$1",
                [username.slice(3)],
              )
            ).rows[0].branch_id
          : branch,
        scopes: [{ brandId: brand, branchId: branch }],
      },
      null,
    );
    await tx.query(`UPDATE users SET status='active' WHERE id=$1`, [
      account.id,
    ]);
    await tx.query("UPDATE credentials SET password_hash=$1 WHERE user_id=$2", [
      await passwordHash("Local preview passphrase 2026!"),
      account.id,
    ]);
    await tx.query(
      "UPDATE credential_tokens SET consumed_at=now() WHERE user_id=$1",
      [account.id],
    );
    return account.id;
  });
await mkdir(resolve(".local"), { recursive: true });
const assetsRoot = await mkdtemp(resolve(".local", "preview-assets-"));
const app = await createApp(db, {
  origin,
  assetsRoot,
});
app.addHook("onClose", () => db.close());
process.on("SIGTERM", () => {
  void app.close();
});
process.on("SIGINT", () => {
  void app.close();
});
process.on("message", (message) => {
  if (message === "shutdown")
    void app.close().then(() => process.disconnect?.());
});
await app.listen({ host: "127.0.0.1", port });
console.log(
  "Disposable browser QA API is ready. No persistent accounts are affected.",
);
