import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { productionConfig } from "../src/production-config.js";
import {
  localAssets,
  privateBlobAssets,
  type AssetStore,
} from "../src/asset-store.js";
import { codeDigest, consumeDeliveryCode } from "../src/rider-safety.js";
import { webhookSms } from "../src/sms.js";
import { pruneUnusedProofs } from "../src/proofs.js";
import Fastify from "fastify";
import { createNodeHandler } from "../src/node-handler.js";

test("serverless bridge reuses initialization and forwards complete JSON, cookies, paths and delayed responses", async () => {
  const app = Fastify();
  app.post("/api/v1/echo", async (req, reply) => {
    await new Promise((resolve) => setTimeout(resolve, 25));
    reply.header("Set-Cookie", "test=value; Secure; HttpOnly; Path=/");
    return { body: req.body, cookie: req.headers.cookie, path: req.url };
  });
  let initialized = 0;
  const handler = createNodeHandler(async () => {
    initialized++;
    await app.ready();
    return app;
  });
  const server = createServer((req, res) => {
    void handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const port = (server.address() as { port: number }).port;
    await Promise.all(
      [1, 2].map(async (n) => {
        const response = await fetch(
          `http://127.0.0.1:${port}/api/v1/echo?q=${n}`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Cookie: "session=private",
            },
            body: JSON.stringify({ n }),
          },
        );
        assert.equal(response.status, 200);
        assert.match(response.headers.get("set-cookie")!, /Secure; HttpOnly/);
        assert.deepEqual(await response.json(), {
          body: { n },
          cookie: "session=private",
          path: `/api/v1/echo?q=${n}`,
        });
      }),
    );
    assert.equal(initialized, 1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await app.close();
  }
});

test("production configuration rejects unsafe URLs and missing durable services without exposing secrets", () => {
  const env = {
    APP_ORIGIN: "https://app.example.com",
    DATABASE_URL:
      "postgresql://u:private@db.example.com/accadio?sslmode=verify-full",
    DELIVERY_CODE_SECRET: "a".repeat(64),
    VERCEL: "1",
    BLOB_READ_WRITE_TOKEN: "private",
    CRON_SECRET: "b".repeat(32),
  };
  assert.deepEqual(productionConfig(env), []);
  for (const changed of [
    { APP_ORIGIN: "http://app.example.com" },
    { APP_ORIGIN: "https://app.example.com/" },
    { DATABASE_URL: "postgresql://u:private@db.example.com/accadio" },
    { DELIVERY_CODE_SECRET: "weak" },
    { BLOB_READ_WRITE_TOKEN: "" },
    { CRON_SECRET: "" },
  ]) {
    const errors = productionConfig({ ...env, ...changed });
    assert(errors.length > 0);
    assert(!errors.join().includes("u:private"));
  }
});
test("private storage preserves bytes, rejects path traversal and never overwrites an existing photo", async () => {
  const dir = await mkdtemp(join(tmpdir(), "accadio-assets-"));
  const store = localAssets(dir),
    key = "aabbcc.webp",
    bytes = Buffer.from("test photo");
  try {
    await store.write(key, bytes);
    assert.deepEqual(await store.read(key), bytes);
    await assert.rejects(store.write(key, Buffer.from("replacement")));
    assert.throws(() => store.read("../secret.webp"));
    await store.remove(key);
    await store.remove(key);
    await assert.rejects(store.read(key));
  } finally {
    await rm(dir, { recursive: true });
  }
});
test("Blob storage uses private access and deterministic names on every operation", async () => {
  const calls: any[] = [];
  const bytes = Buffer.from("private image");
  const store = privateBlobAssets("server-only", {
    put: async (...args: any[]) => {
      calls.push(args);
      return {} as any;
    },
    get: async (...args: any[]) => {
      calls.push(args);
      return { statusCode: 200, stream: new Response(bytes).body! } as any;
    },
    del: async (...args: any[]) => {
      calls.push(args);
    },
  } as any);
  await store.write("aabb.webp", bytes);
  assert.deepEqual(await store.read("aabb.webp"), bytes);
  await store.remove("aabb.webp");
  assert(calls.every((c) => c[0] === "accadio/aabb.webp"));
  assert.equal(calls[0][2].access, "private");
  assert.equal(calls[0][2].allowOverwrite, false);
  assert.equal(calls[1][1].access, "private");
  assert.equal(calls[1][1].useCache, false);
});
test("delivery verification accepts the same persistent key across API instances and rejects another key", async () => {
  const key = "a".repeat(64);
  const hash = codeDigest("id", "123456", key);
  let consumed = false;
  const connection = {
    query: async (sql: string) => {
      if (sql.startsWith("SELECT"))
        return { rows: [{ id: "id", code_hash: hash }] };
      if (sql.startsWith("UPDATE")) consumed = true;
      return { rows: [] };
    },
  };
  await assert.rejects(
    consumeDeliveryCode(
      connection,
      "order",
      "assignment",
      1,
      "123456",
      "b".repeat(64),
    ),
  );
  assert.equal(consumed, false);
  await consumeDeliveryCode(
    connection,
    "order",
    "assignment",
    1,
    "123456",
    key,
  );
  assert.equal(consumed, true);
});
test("SMS bridge sends only to the booked recipient with authentication and refuses provider errors", async () => {
  let status = 202,
    received: any;
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    received = { headers: req.headers, body: JSON.parse(body) };
    res.writeHead(status);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const port = (server.address() as { port: number }).port;
    const sender = webhookSms(`http://127.0.0.1:${port}`, "test-token");
    const message = {
      to: "+910000000000",
      body: "test code",
      idempotencyKey: "test-request",
    };
    await sender(message);
    assert.deepEqual(received.body, message);
    assert.equal(received.headers.authorization, "Bearer test-token");
    assert.equal(received.headers["idempotency-key"], message.idempotencyKey);
    status = 500;
    await assert.rejects(sender(message), /SMS delivery request failed/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
test("failed remote deletion keeps expired proof metadata so retention retries", async () => {
  const queries: string[] = [];
  const db = {
    query: async (sql: string) => {
      queries.push(sql);
      return {
        rows: sql.startsWith("SELECT")
          ? [{ id: "id", storage_key: "proof-aabb.webp" }]
          : [],
      };
    },
  };
  let errors = 0;
  const store: AssetStore = {
    write: async () => {},
    read: async () => Buffer.alloc(0),
    remove: async () => {
      throw Error("offline");
    },
  };
  assert.equal(await pruneUnusedProofs(db, store, () => errors++), 0);
  assert.equal(errors, 1);
  assert.equal(queries.length, 1);
  store.remove = async () => {};
  assert.equal(await pruneUnusedProofs(db, store), 1);
  assert(queries.at(-1)!.startsWith("DELETE"));
});
