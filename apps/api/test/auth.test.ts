import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { database, migrate, type Database } from "@accadio/database";
import { createApp } from "../src/app.js";
import { passwordHash, digest } from "../src/security.js";
import { provision } from "../src/service.js";
import { safeDestination, type Role } from "@accadio/contracts";

test("authentication and access against isolated PostgreSQL", async (t) => {
  // PGlite runs the actual Postgres engine; no live application connection is used.
  const db = await database();
  await migrate(db);
  await migrate(db);
  const origin = "http://localhost:3000";
  const app = await createApp(db, { origin });
  t.after(async () => {
    await app.close();
    await db.close();
  });
  const context = (
    await db.query("SELECT brand_id,branch_id FROM business_context")
  ).rows[0];
  const brand = context.brand_id,
    branch = context.branch_id;
  const scopes = [{ brandId: brand, branchId: branch }];
  const password = "A private test passphrase 2026!";
  const encoded = await passwordHash(password);
  const identities: Record<string, string> = {};
  for (const role of ["owner", "packing", "production", "rider"] as Role[]) {
    const result = await db.transaction((tx) =>
      provision(
        tx,
        { username: role, displayName: "Test " + role, role, scopes },
        null,
      ),
    );
    await db.query(`UPDATE users SET status='active' WHERE id=$1`, [result.id]);
    await db.query("UPDATE credentials SET password_hash=$1 WHERE user_id=$2", [
      encoded,
      result.id,
    ]);
    await db.query(
      "UPDATE credential_tokens SET consumed_at=now() WHERE user_id=$1",
      [result.id],
    );
    identities[role === "owner" ? "admin" : role] = result.id;
  }
  function client() {
    const jar: Record<string, string> = {};
    async function send(
      url: string,
      method = "GET",
      body?: unknown,
      customHeaders: Record<string, string> = {},
    ) {
      if (method !== "GET") await send("/auth/csrf");
      const response = await app.inject({
        url: "/api/v1" + url,
        method: method as "GET" | "POST" | "PATCH" | "PUT",
        headers: {
          cookie: Object.entries(jar)
            .map(([k, v]) => k + "=" + v)
            .join(";"),
          ...(method === "GET"
            ? {}
            : {
                origin,
                "content-type": "application/json",
                "x-csrf-token": jar.accadio_csrf,
              }),
          ...customHeaders,
        },
        payload: method === "GET" ? undefined : body || {},
      });
      for (const value of response.cookies) {
        if (value.maxAge === 0) delete jar[value.name];
        else jar[value.name] = value.value;
      }
      return response;
    }
    return {
      send,
      jar,
      login: (username: string) =>
        send("/auth/sign-in", "POST", {
          username,
          password,
          ...(username.toLowerCase() === "rider"
            ? {
                location: {
                  latitude: 10,
                  longitude: 76,
                  accuracy: 10,
                  observedAt: new Date().toISOString(),
                },
              }
            : {}),
        }),
    };
  }
  const admin = client(),
    packing = client(),
    production = client(),
    rider = client();
  async function ok(
    response: Awaited<ReturnType<typeof admin.send>>,
    status = 200,
  ) {
    assert.equal(response.statusCode, status, response.body);
    return response.body ? response.json() : null;
  }
  await t.test(
    "four individual identities, minimal responses and direct API authorization",
    async () => {
      for (const [role, person] of Object.entries({
        owner: admin,
        packing,
        production,
        rider,
      })) {
        const value = await ok(await person.login(role.toUpperCase()));
        assert.equal(value.role, role);
        assert.equal(value.homePath, "/" + role);
        assert.equal(value.scopes.length, 6);
        assert.equal(JSON.stringify(value).includes("password_hash"), false);
        assert.equal(JSON.stringify(value).includes("sessionId"), false);
        await ok(await person.send("/workspaces/" + role));
        for (const other of ["admin", "packing", "production", "rider"].filter(
          (item) => item !== role,
        ))
          await ok(await person.send("/workspaces/" + other), 403);
      }
      for (const person of [packing, production, rider])
        await ok(await person.send("/admin/users"), 403);
      await ok(await client().send("/admin/users"), 401);
      const value = (await admin.send("/auth/session")).json();
      assert(value.permissions.includes("fleet.manage"));
      assert(!value.permissions.includes("production.record"));
      assert(
        !(await production.send("/auth/session"))
          .json()
          .permissions.includes("payments.report"),
      );
    },
  );
  await t.test(
    "CSRF, origin rejection, password input and opaque cookies",
    async () => {
      await ok(
        await admin.send(
          "/auth/sign-out",
          "POST",
          {},
          { "x-csrf-token": "invalid" },
        ),
        403,
      );
      await ok(
        await admin.send(
          "/auth/sign-out",
          "POST",
          {},
          { origin: "https://untrusted.invalid" },
        ),
        403,
      );
      const result = await admin.login("owner");
      await ok(result);
      assert.match(result.headers["set-cookie"]!.toString(), /HttpOnly/);
      assert.match(result.headers["set-cookie"]!.toString(), /SameSite=Lax/);
      assert(/^[a-f0-9]{64}$/.test(admin.jar.accadio_session));
      const stored = (
        await db.query("SELECT token_hash FROM sessions WHERE token_hash=$1", [
          digest(admin.jar.accadio_session),
        ])
      ).rows[0];
      assert(stored);
      assert.notEqual(stored.token_hash, admin.jar.accadio_session);
      const one = await client().send("/auth/sign-in", "POST", {
        username: "not-a-user",
        password,
      });
      const two = await client().send("/auth/sign-in", "POST", {
        username: "packing",
        password: "incorrect",
      });
      assert.equal(one.statusCode, 401);
      assert.equal(two.statusCode, 401);
      assert.equal(one.json().message, two.json().message);
      await ok(
        await client().send("/auth/sign-in", "POST", {
          username: "packing",
          password: " " + password,
        }),
        401,
      );
    },
  );
  await t.test(
    "provisioning, duplicate usernames and concurrent one-time setup",
    async () => {
      const result = await ok(
        await admin.send("/admin/users", "POST", {
          username: "new.employee",
          displayName: "New Employee",
          role: "packing",
          scopes,
        }),
        201,
      );
      await ok(
        await admin.send("/admin/users", "POST", {
          username: "NEW.EMPLOYEE",
          displayName: "Duplicate",
          role: "rider",
          scopes,
        }),
        409,
      );
      const token = new URLSearchParams(
        new URL(result.setupUrl).hash.slice(1),
      ).get("token");
      const responses = await Promise.all([
        client().send("/auth/password/setup", "POST", { token, password }),
        client().send("/auth/password/setup", "POST", { token, password }),
      ]);
      assert.deepEqual(
        responses.map((value) => value.statusCode).sort(),
        [200, 410],
      );
      const person = client();
      await ok(await person.login("new.employee"));
      assert.equal(
        (await person.send("/auth/session")).json().displayName,
        "New Employee",
      );
      await ok(
        await admin.send("/admin/users", "POST", {
          username: "bad.scope",
          displayName: "Wrong branch",
          role: "rider",
          scopes: [{ brandId: randomUUID(), branchId: branch }],
        }),
        422,
      );
      assert.equal(
        (await db.query(`SELECT id FROM users WHERE username='bad.scope'`)).rows
          .length,
        0,
        "invalid scope transaction must roll back",
      );
    },
  );
  await t.test(
    "role changes revoke sessions and staff receive ACCADIO access automatically",
    async () => {
      await ok(
        await admin.send(
          "/admin/users/" + identities.packing + "/access",
          "PUT",
          { role: "production", scopes: [] },
        ),
      );
      await ok(await packing.send("/auth/session"), 401);
      await ok(await packing.login("packing"));
      const current = (await packing.send("/auth/session")).json();
      assert.equal(current.role, "production");
      assert.equal(current.homePath, "/production");
      await ok(await packing.send("/workspaces/production"));
      await ok(await packing.send("/admin/users"), 403);
    },
  );
  await t.test(
    "reset cannot reactivate suspended staff and deactivation revokes access",
    async () => {
      const result = await ok(
        await admin.send("/admin/users/" + identities.rider + "/reset", "POST"),
      );
      const token = new URLSearchParams(
        new URL(result.setupUrl).hash.slice(1),
      ).get("token");
      await ok(
        await admin.send("/admin/users/" + identities.rider, "PATCH", {
          status: "suspended",
        }),
      );
      await ok(await rider.send("/auth/session"), 401);
      await ok(
        await client().send("/auth/password/reset", "POST", {
          token,
          password: "Another private test passphrase!",
        }),
        410,
      );
      const failed = await client().login("rider");
      assert.equal(failed.statusCode, 401);
      assert.equal(failed.json().code, "INVALID_CREDENTIALS");
      assert.equal(
        (
          await db.query("SELECT status FROM users WHERE id=$1", [
            identities.rider,
          ])
        ).rows[0].status,
        "suspended",
      );
    },
  );
  await t.test("recent authentication gates staff mutations", async () => {
    await db.query(
      `UPDATE sessions SET reauthenticated_at=now()-interval '10 minutes' WHERE token_hash=$1`,
      [digest(admin.jar.accadio_session)],
    );
    const failed = await admin.send(
      "/admin/users/" + identities.production + "/reset",
      "POST",
    );
    assert.equal(failed.statusCode, 403);
    assert.equal(failed.json().code, "REAUTH_REQUIRED");
    await ok(await admin.send("/auth/reauthenticate", "POST", { password }));
    await ok(
      await admin.send(
        "/admin/users/" + identities.production + "/reset",
        "POST",
      ),
    );
  });
  await t.test(
    "last active Owner protection is atomic under competing changes",
    async () => {
      await ok(
        await admin.send(
          "/admin/users/" + identities.admin + "/access",
          "PUT",
          { role: "packing", scopes },
        ),
        409,
      );
      const result = await ok(
        await admin.send("/admin/users", "POST", {
          username: "second.admin",
          displayName: "Second Admin",
          role: "owner",
          scopes,
        }),
        201,
      );
      const token = new URLSearchParams(
        new URL(result.setupUrl).hash.slice(1),
      ).get("token");
      await ok(
        await client().send("/auth/password/setup", "POST", {
          token,
          password,
        }),
      );
      const second = client();
      await ok(await second.login("second.admin"));
      const attempts = await Promise.all([
        admin.send("/admin/users/" + identities.admin, "PATCH", {
          status: "suspended",
        }),
        second.send("/admin/users/" + result.id, "PATCH", {
          status: "suspended",
        }),
      ]);
      assert.equal(
        attempts.filter((value) => value.statusCode === 200).length,
        1,
      );
      assert.equal(
        attempts.filter((value) => value.statusCode === 409).length,
        1,
      );
      assert.equal(
        (
          await db.query(
            `SELECT id FROM users WHERE role_id='owner' AND status='active'`,
          )
        ).rows.length,
        1,
      );
      // Restore for later test setup via isolated DB fixture.
      await db.query(`UPDATE users SET status='active' WHERE id=$1`, [
        identities.admin,
      ]);
      await ok(await admin.login("owner"));
    },
  );
  await t.test(
    "expiry, logout, password change and reset invalidate prior sessions",
    async () => {
      await db.query(
        `UPDATE sessions SET idle_expires_at=now()-interval '1 second' WHERE token_hash=$1`,
        [digest(production.jar.accadio_session)],
      );
      await ok(await production.send("/auth/session"), 401);
      await ok(await production.login("production"));
      const old = production.jar.accadio_session;
      await ok(await production.send("/auth/sign-out", "POST"), 204);
      assert.equal(production.jar.accadio_session, undefined);
      const response = await app.inject({
        url: "/api/v1/auth/session",
        headers: { cookie: "accadio_session=" + old },
      });
      assert.equal(response.statusCode, 401);
      await ok(await production.login("production"));
      const second = client();
      await ok(await second.login("production"));
      await ok(
        await production.send("/auth/password/change", "POST", {
          currentPassword: password,
          newPassword: "A different production password!",
        }),
      );
      await ok(await second.send("/auth/session"), 401);
      const reset = await ok(
        await admin.send(
          "/admin/users/" + identities.production + "/reset",
          "POST",
        ),
      );
      const token = new URLSearchParams(
        new URL(reset.setupUrl).hash.slice(1),
      ).get("token");
      await ok(
        await client().send("/auth/password/reset", "POST", {
          token,
          password,
        }),
      );
      await ok(
        await client().send("/auth/password/reset", "POST", {
          token,
          password,
        }),
        410,
      );
      const fresh = client();
      await ok(await fresh.login("production"));
      await ok(await fresh.send("/auth/sign-out-all", "POST"), 204);
      await ok(await fresh.send("/auth/session"), 401);
      const expired = await ok(
        await admin.send(
          "/admin/users/" + identities.production + "/reset",
          "POST",
        ),
      );
      const expiredToken = new URLSearchParams(
        new URL(expired.setupUrl).hash.slice(1),
      ).get("token")!;
      await db.query(
        `UPDATE credential_tokens SET expires_at=now()-interval '1 second' WHERE token_hash=$1`,
        [digest(expiredToken)],
      );
      await ok(
        await client().send("/auth/password/reset", "POST", {
          token: expiredToken,
          password,
        }),
        410,
      );
    },
  );
  await t.test("shared account throttling and clean audit data", async () => {
    await db.query("DELETE FROM auth_rate_limits");
    const responses = await Promise.all(
      Array.from({ length: 13 }, () =>
        client().send("/auth/sign-in", "POST", {
          username: "unknown.account",
          password: "wrong password",
        }),
      ),
    );
    assert.equal(
      responses.filter((value) => value.statusCode === 429).length,
      1,
    );
    const history = (await db.query("SELECT metadata FROM audit_events")).rows;
    assert(history.length > 0);
    assert(!JSON.stringify(history).includes(password));
    assert(!JSON.stringify(history).includes("token="));
  });
});

test("redirects are restricted to the signed-in role and safe local routes", () => {
  const user = {
    role: "packing" as const,
    scopes: [
      {
        brandId: "brand",
        branchId: "branch",
        brand: "Brand",
        branch: "Branch",
      },
    ],
  };
  for (const value of [
    "https://evil.invalid",
    "//evil.invalid",
    "/\\evil.invalid",
    "/admin",
    "/packing/../admin",
    "/packing%2f..%2fadmin",
    "/packing\n",
  ])
    assert.equal(safeDestination(value, user), "/packing");
  assert.equal(safeDestination("/account", user), "/account");
  assert.equal(
    safeDestination("/packing?view=queue", user),
    "/packing?view=queue",
  );
});
