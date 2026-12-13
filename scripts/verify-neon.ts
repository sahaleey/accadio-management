// Runs real HTTP, Postgres and storage operations only on an explicit disposable verification branch.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { database } from "@accadio/database";
import { emptyBooking, newCakeLine } from "@accadio/contracts";
import { createApp } from "../apps/api/src/app.js";
import { neonAssets } from "../apps/api/src/neon-assets.js";
import { provision } from "../apps/api/src/service.js";
import { passwordHash } from "../apps/api/src/security.js";
import sharp from "sharp";

const envFile = process.argv[2];
if (!envFile || !existsSync(envFile))
  throw new Error(
    "Pass the private env file pulled for a disposable Neon verification branch.",
  );
process.loadEnvFile(envFile);
if (
  !process.env.DATABASE_URL ||
  !new URL(process.env.DATABASE_URL).hostname.endsWith(".neon.tech")
)
  throw new Error(
    "A real Neon DATABASE_URL is required; local fallback is forbidden.",
  );
if (
  !process.env.NEON_BRANCH?.startsWith("accadio-verify-") ||
  !process.env.NEON_BRANCH_ID ||
  !process.env.AWS_ENDPOINT_URL_S3?.includes(process.env.NEON_BRANCH_ID)
)
  throw new Error(
    "Verification only runs on accadio-verify-* branches with matching branch-scoped storage credentials.",
  );
const db = await database({ url: process.env.DATABASE_URL });
assert.equal(db.kind, "postgres");
const assets = neonAssets(process.env.NEON_STORAGE_BUCKET || "uploads");
const origin = "http://localhost:3000";
const app = await createApp(db, {
  origin,
  assets,
  codeSecret: "ab".repeat(32),
  backgroundCleanup: false,
});
const probe = randomUUID() + ".webp";
let address: string;
try {
  const units = (
    await db.query("SELECT * FROM receiving_branches ORDER BY brand_id")
  ).rows;
  assert(units.length >= 2, "Receiving branches must already be migrated.");
  const password = "Neon verification " + randomUUID() + "!";
  const hash = await passwordHash(password);
  const suffix = randomUUID().slice(0, 8);
  for (const [username, role, workplace] of [
    ["verify.owner." + suffix, "owner", units[0].factory_id],
    ["verify.foreign." + suffix, "admin", units[1].branch_id],
  ] as const) {
    const created = await db.transaction((tx) =>
      provision(
        tx,
        {
          username,
          displayName: "Disposable Neon verification",
          role,
          workplaceId: workplace,
          scopes: [],
        },
        null,
      ),
    );
    await db.query("UPDATE users SET status='active' WHERE id=$1", [
      created.id,
    ]);
    await db.query("UPDATE credentials SET password_hash=$1 WHERE user_id=$2", [
      hash,
      created.id,
    ]);
  }
  address = await app.listen({ host: "127.0.0.1", port: 0 });
  const client = () => {
    const jar: Record<string, string> = {};
    const send = async (
      path: string,
      method = "GET",
      payload?: unknown,
    ): Promise<Response> => {
      if (method !== "GET") await send("/auth/csrf");
      const response = await fetch(address + "/api/v1" + path, {
        method,
        headers: {
          Cookie: Object.entries(jar)
            .map(([k, v]) => `${k}=${v}`)
            .join(";"),
          ...(method === "GET"
            ? {}
            : {
                Origin: origin,
                "X-CSRF-Token": jar.accadio_csrf,
                "Content-Type": "application/json",
              }),
        },
        body: method === "GET" ? undefined : JSON.stringify(payload || {}),
      });
      for (const cookie of response.headers.getSetCookie()) {
        const [name, ...parts] = cookie.split(";")[0].split("=");
        jar[name] = parts.join("=");
      }
      return response;
    };
    return { send };
  };
  const owner = client(),
    foreign = client();
  for (const [person, username] of [
    [owner, "verify.owner." + suffix],
    [foreign, "verify.foreign." + suffix],
  ] as const)
    assert.equal(
      (await person.send("/auth/sign-in", "POST", { username, password }))
        .status,
      200,
    );
  console.log("PASS: real HTTP sign-in, CSRF and Postgres-backed sessions");
  const created = await owner.send("/orders", "POST", {
    requestId: randomUUID(),
    draft: {
      ...emptyBooking(),
      brandId: units[0].brand_id,
      bookingBranchId: units[0].branch_id,
      fulfilmentBranchId: units[0].factory_id,
      customerName: "Disposable storage verification",
      lines: [
        {
          ...newCakeLine(),
          flavour: "Vanilla",
          quantity: 1,
          weightLabel: "1 kg",
          unitPricePaise: 10000,
        },
      ],
    },
  });
  assert.equal(created.status, 201);
  let order = await created.json();
  const image = await sharp({
    create: { width: 32, height: 32, channels: 3, background: "#235b45" },
  })
    .png()
    .withMetadata()
    .toBuffer();
  const uploaded = await owner.send(`/orders/${order.id}/assets`, "POST", {
    requestId: randomUUID(),
    expectedVersion: order.version,
    mime: "image/png",
    data: image.toString("base64"),
  });
  assert.equal(uploaded.status, 200);
  order = await uploaded.json();
  assert.equal(order.assets.length, 1);
  const photo = order.assets[0];
  const path = photo.url.replace("/api/v1", "");
  const read = await owner.send(path);
  assert.equal(read.status, 200);
  const bytes = Buffer.from(await read.arrayBuffer());
  const meta = await sharp(bytes).metadata();
  assert.equal(meta.format, "webp");
  assert.equal(meta.exif, undefined);
  const row = (
    await db.query("SELECT storage_key FROM order_assets WHERE id=$1", [
      photo.id,
    ])
  ).rows[0];
  assert.deepEqual(await assets.read(row.storage_key), bytes);
  assert.equal((await foreign.send(path)).status, 404);
  assert.equal((await fetch(address + "/api/v1" + path)).status, 401);
  const anonymous = await fetch(
    `${process.env.AWS_ENDPOINT_URL_S3}/${process.env.NEON_STORAGE_BUCKET || "uploads"}/accadio/${row.storage_key}`,
  );
  assert([401, 403, 404].includes(anonymous.status));
  console.log(
    "PASS: reference upload, normalized private object, database reference, authenticated download and cross-branch/anonymous denial",
  );
  await assets.write(probe, bytes);
  await assert.rejects(
    assets.write(probe, Buffer.from("replacement")),
    "Storage must honor conditional writes.",
  );
  assert.deepEqual(await assets.read(probe), bytes);
  await assets.remove(probe);
  await assert.rejects(assets.read(probe));
  console.log(
    "PASS: storage overwrite prevention, byte integrity and deletion",
  );
  console.log(
    "Neon end-to-end verification passed on disposable branch: " +
      process.env.NEON_BRANCH,
  );
} finally {
  await assets.remove(probe).catch(() => {});
  await app.close();
  await db.close();
}
