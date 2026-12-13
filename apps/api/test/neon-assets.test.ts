import test from "node:test";
import assert from "node:assert/strict";
import { neonAssets } from "../src/neon-assets.js";
import { productionConfig } from "../src/production-config.js";

test("Neon adapter scopes keys, signs server-side, prevents replacement and handles bytes and deletion", async () => {
  const calls: any[] = [];
  const bytes = Buffer.from("private reference image");
  const client = {
    send: async (command: any) => {
      calls.push(command);
      return command.constructor.name === "GetObjectCommand"
        ? { Body: { transformToByteArray: async () => bytes } }
        : {};
    },
  };
  const store = neonAssets("uploads", client as any);
  await store.write("abcd.webp", bytes);
  assert.deepEqual(await store.read("abcd.webp"), bytes);
  await store.remove("abcd.webp");
  assert.deepEqual(
    calls.map((c) => c.constructor.name),
    ["PutObjectCommand", "GetObjectCommand", "DeleteObjectCommand"],
  );
  assert(
    calls.every(
      (c) =>
        c.input.Bucket === "uploads" && c.input.Key === "accadio/abcd.webp",
    ),
  );
  assert.equal(calls[0].input.IfNoneMatch, "*");
  assert.equal(calls[0].input.CacheControl, "private, no-store");
  await assert.rejects(store.write("../secret.webp", bytes));
  await assert.rejects(store.read("../secret.webp"));
  await assert.rejects(store.remove("../secret.webp"));
  assert.equal(calls.length, 3);
});

test("production accepts complete Neon storage without Vercel Blob and rejects partial or insecure credentials", () => {
  const env = {
    APP_ORIGIN: "https://accadio.example.com",
    DATABASE_URL: "postgresql://u:p@db.example.com/accadio?sslmode=verify-full",
    DELIVERY_CODE_SECRET: "a".repeat(64),
    CRON_SECRET: "b".repeat(32),
    VERCEL: "1",
    AWS_ENDPOINT_URL_S3: "https://branch.storage.example.com",
    AWS_REGION: "us-east-2",
    AWS_ACCESS_KEY_ID: "server-key",
    AWS_SECRET_ACCESS_KEY: "server-secret",
  };
  assert.deepEqual(productionConfig(env), []);
  assert(productionConfig({ ...env, AWS_SECRET_ACCESS_KEY: "" }).length);
  assert(
    productionConfig({
      ...env,
      AWS_ENDPOINT_URL_S3: "http://insecure.example.com",
    }).length,
  );
});
