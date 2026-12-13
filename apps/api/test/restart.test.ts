import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { resolve, dirname, basename } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { database, migrate } from "@accadio/database";
import { provision } from "../src/service.js";
import { recoverUsingLocalApi } from "../src/local-control.js";
import { digest } from "../src/security.js";
import { createConnection } from "node:net";

test("local recovery handles stale locks and a running API without a second database connection", async () => {
  const scratch = resolve(".local");
  await mkdir(scratch, { recursive: true });
  const folder = await mkdtemp(resolve(scratch, "restart-test-"));
  const path = resolve(folder, "database");
  let child: ReturnType<typeof spawn> | undefined;
  try {
    const first = await database({ path });
    await migrate(first);
    const account = await first.transaction((tx) =>
      provision(
        tx,
        {
          username: "admin",
          displayName: "Recovery Admin",
          role: "owner",
          scopes: [],
        },
        null,
      ),
    );
    await assert.rejects(() => database({ path }), /already open/);
    await first.close();
    const exited = spawn(process.execPath, ["-e", "process.exit(0)"], {
      stdio: "ignore",
    });
    await once(exited, "exit");
    await writeFile(path + ".lock", String(exited.pid));
    const stale = await database({ path });
    assert.equal(
      (
        await stale.query("SELECT display_name FROM users WHERE id=$1", [
          account.id,
        ])
      ).rows[0].display_name,
      "Recovery Admin",
    );
    await stale.close();
    child = spawn(
      process.execPath,
      ["--import", "tsx", "apps/api/src/server.ts"],
      {
        env: {
          ...process.env,
          NODE_ENV: "test",
          DATABASE_URL: "",
          LOCAL_DATABASE_PATH: path,
          API_PORT: "0",
          APP_ORIGIN: "http://localhost:3000",
        },
        stdio: ["ignore", "ignore", "pipe", "ipc"],
      },
    );
    const ready = await Promise.race([
      once(child, "message"),
      new Promise<never>((_, reject) => {
        const timer = setTimeout(
          () => reject(new Error("Test API did not become ready.")),
          20000,
        );
        timer.unref();
      }),
    ]);
    const event = ready[0] as { address: string };
    assert(event.address);
    assert.equal((await fetch(event.address + "/api/v1/health")).status, 200);
    const control = JSON.parse(await readFile(path + ".admin.json", "utf8"));
    const denied = await new Promise<{ ok: boolean; token?: string }>(
      (resolve, reject) => {
        const socket = createConnection(control.endpoint);
        let input = "";
        socket.on("error", reject);
        socket.on("connect", () =>
          socket.write(
            JSON.stringify({
              command: "recover-admin",
              username: "admin",
              key: "incorrect",
            }) + "\n",
          ),
        );
        socket.on("data", (data) => {
          input += data.toString();
        });
        socket.on("end", () => resolve(JSON.parse(input)));
      },
    );
    assert.equal(denied.ok, false);
    assert.equal(denied.token, undefined);
    const recovered = await recoverUsingLocalApi(path, "admin");
    assert(recovered);
    assert.equal(recovered.purpose, "setup");
    await assert.rejects(
      () => recoverUsingLocalApi(path, "not.an.admin"),
      /Recovery requires/,
    );
    assert.equal(
      (await fetch(event.address + "/api/v1/health")).status,
      200,
      "API remains available during recovery",
    );
    const exit = once(child, "exit");
    child.send!("shutdown");
    await exit;
    const reopened = await database({ path });
    assert.equal(
      (
        await reopened.query(
          "SELECT user_id FROM credential_tokens WHERE token_hash=$1 AND consumed_at IS NULL",
          [digest(recovered.token)],
        )
      ).rows[0].user_id,
      account.id,
    );
    assert.equal(
      (await reopened.query("SELECT count(*) FROM roles")).rows[0].count,
      5,
    );
    await reopened.close();
  } finally {
    if (child?.connected) {
      const exit = once(child, "exit");
      child.send!("shutdown");
      await exit;
    }
    // Only the unique scratch directory created by this test may be removed.
    assert.equal(dirname(folder), scratch);
    assert(basename(folder).startsWith("restart-test-"));
    await rm(folder, { recursive: true, force: true });
  }
});
