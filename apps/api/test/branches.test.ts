import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { database, migrate } from "@accadio/database";
import { createApp } from "../src/app.js";
import { provision } from "../src/service.js";
import { passwordHash } from "../src/security.js";
import { emptyBooking, newCakeLine, type Role } from "@accadio/contracts";
test("three receiving branches feed one factory with isolated branch administration", async (t) => {
  const db = await database();
  await migrate(db);
  const origin = "http://localhost:3000",
    app = await createApp(db, { origin });
  t.after(async () => {
    await app.close();
    await db.close();
  });
  const branches = (
      await db.query("SELECT * FROM receiving_branches ORDER BY brand_id")
    ).rows,
    hash = await passwordHash("Isolated receiving branch tests 2026!"),
    password = "Isolated receiving branch tests 2026!",
    users: Record<string, string> = {};
  async function seed(name: string, role: Role, workplaceId?: string) {
    const r = await db.transaction((tx) =>
      provision(
        tx,
        { username: name, displayName: name, role, workplaceId, scopes: [] },
        null,
      ),
    );
    users[name] = r.id;
    await db.query("UPDATE users SET status='active' WHERE id=$1", [r.id]);
    await db.query("UPDATE credentials SET password_hash=$1 WHERE user_id=$2", [
      hash,
      r.id,
    ]);
  }
  await seed("owner", "owner");
  await seed("maker", "production");
  for (let i = 0; i < 3; i++) {
    await seed("admin" + i, "admin", branches[i].branch_id);
    await seed("clerk" + i, "packing", branches[i].branch_id);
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
  const people = Object.fromEntries(
      Object.keys(users).map((n) => [n, client()]),
    ),
    ok = (r: any, status = 200) => {
      assert.equal(r.statusCode, status, r.body);
      return r.json();
    };
  for (const [username, c] of Object.entries(people))
    ok(await c.send("/auth/sign-in", "POST", { username, password }));
  const orders = [] as any[];
  for (let i = 0; i < 3; i++) {
    const b = branches[i],
      c = people["admin" + i];
    assert.equal(ok(await c.send("/admin/users")).total, 1);
    assert.equal(
      ok(await c.send("/admin/access-catalog")).workplaces.length,
      1,
    );
    const draft = {
      ...emptyBooking(),
      brandId: b.brand_id,
      bookingBranchId: b.branch_id,
      fulfilmentBranchId: b.factory_id,
      type: "pickup",
      customerName: "Branch customer " + i,
      dueDate: "2026-12-30",
      dueTime: "14:30",
      lines: [
        {
          ...newCakeLine(),
          flavour: "Vanilla",
          weightLabel: "1 kg",
          unitPricePaise: 10000,
        },
      ],
    };
    let o = ok(
      await c.send("/orders", "POST", { requestId: randomUUID(), draft }),
      201,
    );
    o = ok(
      await c.send("/orders/" + o.id + "/submit", "POST", {
        requestId: randomUUID(),
        expectedVersion: o.version,
      }),
    );
    orders.push(o);
    ok(
      await c.send("/orders", "POST", {
        requestId: randomUUID(),
        draft: { ...draft, fulfilmentBranchId: b.branch_id },
      }),
      403,
    );
    ok(await c.send("/inventory"), 403);
  }
  assert.equal(ok(await people.owner.send("/orders")).total, 3);
  assert.equal(ok(await people.maker.send("/orders")).total, 3);
  ok(await people.maker.send("/inventory"));
  for (let i = 0; i < 3; i++) {
    const c = people["admin" + i],
      foreign = orders[(i + 1) % 3];
    assert.equal(ok(await c.send("/orders")).total, 1);
    ok(await c.send("/orders/" + foreign.id), 404);
    ok(
      await c.send(
        "/admin/users/" + users["clerk" + ((i + 1) % 3)] + "/reset",
        "POST",
      ),
      404,
    );
    ok(await c.send("/admin/users/" + users.maker + "/reset", "POST"), 404);
    ok(
      await c.send("/admin/users", "POST", {
        username: "cross." + i,
        displayName: "Blocked",
        role: "packing",
        workplaceId: branches[i].factory_id,
      }),
      403,
    );
    ok(
      await c.send("/orders/" + orders[i].id + "/production/accept", "POST", {
        requestId: randomUUID(),
        expectedVersion: orders[i].version,
      }),
      403,
    );
    ok(
      await people.maker.send(
        "/orders/" + orders[i].id + "/production/accept",
        "POST",
        { requestId: randomUUID(), expectedVersion: orders[i].version },
      ),
    );
  }
  const catalog = ok(await people.owner.send("/admin/access-catalog"));
  assert.equal(
    catalog.workplaces.filter((w: any) => w.kind === "branch").length,
    3,
  );
  assert.equal(
    catalog.workplaces.filter((w: any) => w.kind === "factory").length,
    1,
  );
});
