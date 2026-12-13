import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { database, migrate } from "@accadio/database";
import { createApp } from "../src/app.js";
import { provision } from "../src/service.js";
import { passwordHash } from "../src/security.js";
import { emptyBooking, type Role } from "@accadio/contracts";

test("factory management and Owner authority", async (t) => {
  const db = await database();
  await migrate(db);
  await migrate(db);
  const origin = "http://localhost:3000",
    app = await createApp(db, { origin });
  t.after(async () => {
    await app.close();
    await db.close();
  });
  const password = "Private ACCADIO management tests 2026!",
    hash = await passwordHash(password),
    ids: Record<string, string> = {};
  for (const role of [
    "owner",
    "admin",
    "packing",
    "production",
    "rider",
  ] as Role[]) {
    const result = await db.transaction((tx) =>
      provision(
        tx,
        { username: role, displayName: role, role, scopes: [] },
        null,
      ),
    );
    ids[role] = result.id;
    await db.query("UPDATE users SET status='active' WHERE id=$1", [result.id]);
    await db.query("UPDATE credentials SET password_hash=$1 WHERE user_id=$2", [
      hash,
      result.id,
    ]);
  }
  function client() {
    const jar: Record<string, string> = {};
    return {
      async send(
        path: string,
        method = "GET",
        payload?: unknown,
      ): Promise<any> {
        if (method !== "GET") await this.send("/auth/csrf");
        const r = await app.inject({
          url: "/api/v1" + path,
          method: method as any,
          headers: {
            cookie: Object.entries(jar)
              .map(([k, v]) => k + "=" + v)
              .join(";"),
            ...(method === "GET"
              ? {}
              : { origin, "x-csrf-token": jar.accadio_csrf }),
          },
          payload: method === "GET" ? undefined : payload || {},
        });
        for (const c of r.cookies) jar[c.name] = c.value;
        return r;
      },
    };
  }
  const ok = (r: any, status = 200) => {
      assert.equal(r.statusCode, status, r.body);
      return r.json();
    },
    owner = client(),
    admin = client();
  for (const [name, c] of [
    ["owner", owner],
    ["admin", admin],
  ] as const)
    ok(await c.send("/auth/sign-in", "POST", { username: name, password }));
  const context = (await db.query("SELECT * FROM business_context")).rows[0];
  await t.test(
    "Admin manages all operational employees without any branch grants",
    async () => {
      assert.equal(ok(await admin.send("/admin/users")).total, 3);
      assert.equal(ok(await owner.send("/admin/users")).total, 5);
      const catalog = ok(await admin.send("/admin/access-catalog"));
      assert.equal(catalog.scopes.length, 6);
      assert.equal(catalog.scopes[0].brand, "ACCADIO");
      assert(
        !catalog.roles.some((r: any) => ["owner", "admin"].includes(r.id)),
      );
      const newStaff = ok(
        await admin.send("/admin/users", "POST", {
          username: "new.packer",
          displayName: "New Packer",
          role: "packing",
        }),
        201,
      );
      assert(newStaff.setupUrl);
      ok(
        await admin.send("/admin/users/" + ids.production, "PATCH", {
          displayName: "Cake Maker",
        }),
      );
      ok(await admin.send("/admin/users/" + ids.production + "/reset", "POST"));
      ok(
        await admin.send("/admin/users/" + ids.production + "/access", "PUT", {
          role: "packing",
        }),
      );
      for (const target of [ids.owner, ids.admin])
        ok(await admin.send("/admin/users/" + target + "/reset", "POST"), 404);
      ok(
        await admin.send("/admin/users", "POST", {
          username: "escalation",
          displayName: "Blocked",
          role: "owner",
        }),
        403,
      );
      ok(
        await admin.send("/admin/users/" + ids.packing + "/access", "PUT", {
          role: "admin",
        }),
        403,
      );
      ok(
        await owner.send("/admin/users", "POST", {
          username: "new.admin",
          displayName: "Admin",
          role: "admin",
        }),
        201,
      );
    },
  );
  await t.test(
    "ACC context is automatic; foreign identifiers and new branch transfers are rejected",
    async () => {
      const draft = {
        ...emptyBooking(),
        brandId: context.brand_id,
        bookingBranchId: context.branch_id,
        fulfilmentBranchId: context.branch_id,
      };
      const order = ok(
        await admin.send("/orders", "POST", { requestId: randomUUID(), draft }),
        201,
      );
      ok(await owner.send("/orders/" + order.id));
      const options = ok(await admin.send("/orders/options"));
      assert.equal(options.scopes.length, 6);
      assert.equal(options.scopes[0].brand, "ACCADIO");
      ok(
        await admin.send("/orders", "POST", {
          requestId: randomUUID(),
          draft: { ...draft, type: "branch" },
        }),
        201,
      );
      ok(
        await admin.send("/orders", "POST", {
          requestId: randomUUID(),
          draft: { ...draft, brandId: randomUUID() },
        }),
        403,
      );
      ok(
        await owner.send("/admin/users", "POST", {
          username: "foreign.scope",
          displayName: "Blocked",
          role: "packing",
          scopes: [{ brandId: randomUUID(), branchId: context.branch_id }],
        }),
        422,
      );
      ok(
        await owner.send("/admin/users/" + ids.owner, "PATCH", {
          status: "suspended",
        }),
        409,
      );
      assert.equal(ok(await admin.send("/auth/session")).role, "admin");
    },
  );
});

test("migration restores receiving branches without deleting credentials or historical orders", async (t) => {
  const db = await database();
  t.after(() => db.close());
  const directory = new URL(
    "../../../packages/database/migrations/",
    import.meta.url,
  );
  await db.query(
    "CREATE TABLE schema_migrations(version integer PRIMARY KEY,applied_at timestamptz NOT NULL DEFAULT now())",
  );
  for (const file of (await readdir(directory))
    .filter((f) => /^\d+_.*\.sql$/.test(f) && Number(f.split("_")[0]) <= 11)
    .sort()) {
    for (const sql of (await readFile(new URL(file, directory), "utf8")).split(
      "-- statement",
    ))
      if (sql.trim()) await db.query(sql);
    await db.query("INSERT INTO schema_migrations(version) VALUES($1)", [
      Number(file.split("_")[0]),
    ]);
  }
  const branch = randomUUID(),
    acc = randomUUID(),
    other = randomUUID(),
    owner = randomUUID(),
    unit = randomUUID();
  await db.query(
    "INSERT INTO branches(id,code,name) VALUES($1,'local','Old kitchen')",
    [branch],
  );
  for (const [id, code] of [
    [acc, "accadio"],
    [other, "caramello"],
  ]) {
    await db.query("INSERT INTO brands(id,code,name) VALUES($1,$2,$2)", [
      id,
      code,
    ]);
    await db.query(
      "INSERT INTO brand_branches(brand_id,branch_id) VALUES($1,$2)",
      [id, branch],
    );
  }
  for (const [id, name, role] of [
    [owner, "admin", "owner"],
    [unit, "caramello.admin", "admin"],
  ]) {
    await db.query(
      "INSERT INTO users(id,username,username_normalized,display_name,role_id,status) VALUES($1,$2,$2,$2,$3,'active')",
      [id, name, role],
    );
    await db.query(
      "INSERT INTO credentials(user_id,password_hash) VALUES($1,'unchanged-password-hash')",
      [id],
    );
  }
  const historical = randomUUID();
  await db.query(
    "INSERT INTO orders(id,number,order_sequence,brand_id,booking_branch_id,fulfilment_branch_id,type,created_by,updated_by) VALUES($1,'HISTORICAL',1,$2,$3,$3,'pickup',$4,$4)",
    [historical, other, branch, owner],
  );
  await migrate(db);
  const retired = (await db.query("SELECT * FROM users WHERE id=$1", [unit]))
    .rows[0];
  assert.equal(retired.status, "active");
  assert.equal(retired.retired_unit_account, false);
  assert.equal(
    (
      await db.query("SELECT password_hash FROM credentials WHERE user_id=$1", [
        unit,
      ])
    ).rows[0].password_hash,
    "unchanged-password-hash",
  );
  assert.equal(
    (await db.query("SELECT brand_id FROM orders WHERE id=$1", [historical]))
      .rows[0].brand_id,
    other,
  );
  assert.equal(
    (await db.query("SELECT active FROM brands WHERE id=$1", [other])).rows[0]
      .active,
    true,
  );
  assert.equal(
    (
      await db.query("SELECT * FROM effective_user_scopes WHERE user_id=$1", [
        owner,
      ])
    ).rows.length,
    6,
  );
  assert.equal(
    (await db.query("SELECT role_id FROM users WHERE id=$1", [owner])).rows[0]
      .role_id,
    "owner",
  );
});
