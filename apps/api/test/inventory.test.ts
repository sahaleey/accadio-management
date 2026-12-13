import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { database, migrate } from "@accadio/database";
import { createApp } from "../src/app.js";
import { provision } from "../src/service.js";
import { passwordHash } from "../src/security.js";
import {
  emptyBooking,
  newCakeLine,
  stockQuantity,
  type Role,
} from "@accadio/contracts";

test("inventory quantities use exact base units", () => {
  assert.equal(stockQuantity("1.025", "g", "kg"), 1025);
  assert.equal(stockQuantity("0.125", "ml", "l"), 125);
  assert.equal(stockQuantity("25", "piece", "piece"), 25);
  for (const f of [
    () => stockQuantity("0.5", "piece", "piece"),
    () => stockQuantity("1", "ml", "kg"),
    () => stockQuantity("-1", "g", "g"),
    () => stockQuantity("0.0001", "g", "kg"),
  ])
    assert.throws(f);
});

test("ingredient inventory, recipes and maker-confirmed usage", async (t) => {
  const db = await database();
  await migrate(db);
  const origin = "http://localhost:3000",
    app = await createApp(db, { origin });
  t.after(async () => {
    await app.close();
    await db.close();
  });
  const password = "Inventory isolated test passphrase 2026!",
    hash = await passwordHash(password),
    ids: Record<string, string> = {};
  for (const [name, role] of [
    ["owner", "owner"],
    ["admin", "admin"],
    ["maker", "production"],
    ["other", "production"],
    ["packing", "packing"],
    ["rider", "rider"],
  ] as [string, Role][]) {
    const r = await db.transaction((tx) =>
      provision(
        tx,
        { username: name, displayName: name, role, scopes: [] },
        null,
      ),
    );
    ids[name] = r.id;
    await db.query("UPDATE users SET status='active' WHERE id=$1", [r.id]);
    await db.query("UPDATE credentials SET password_hash=$1 WHERE user_id=$2", [
      hash,
      r.id,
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
    people = Object.fromEntries(Object.keys(ids).map((n) => [n, client()]));
  for (const [name, c] of Object.entries(people))
    ok(
      await c.send("/auth/sign-in", "POST", {
        username: name,
        password,
        ...(name === "rider"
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
    );
  const catalog = async () => ok(await people.owner.send("/inventory"));
  const item = async (id: string) =>
    (await catalog()).items.find((i: any) => i.id === id);
  const purchase = async (id: string, q: number, more = {}) =>
    people.owner.send(`/inventory/items/${id}/movements`, "POST", {
      requestId: randomUUID(),
      expectedVersion: (await item(id)).version,
      kind: "purchase",
      quantity: q,
      notes: "Physical supplier delivery",
      supplier: "Test supplier",
      reference: "INV-001",
      confirmed: true,
      ...more,
    });
  let flour: string,
    milk: string,
    box: string,
    recipeId: string,
    order: any,
    base: string,
    planned: any;
  await t.test(
    "only management configures catalogue; creation starts at zero and retries do not duplicate",
    async () => {
      const input = {
        requestId: randomUUID(),
        name: "Cake flour",
        category: "ingredient",
        unit: "g",
        minimum: 500,
      };
      for (const name of ["maker", "packing", "rider"])
        ok(await people[name].send("/inventory/items", "POST", input), 403);
      const responses = await Promise.all([
        people.owner.send("/inventory/items", "POST", input),
        people.owner.send("/inventory/items", "POST", input),
      ]);
      flour = ok(responses[0]).id;
      assert.equal(ok(responses[1]).id, flour);
      ok(
        await people.owner.send("/inventory/items", "POST", {
          ...input,
          name: "Different item",
        }),
        409,
      );
      ok(
        await people.owner.send("/inventory/items", "POST", {
          ...input,
          requestId: randomUUID(),
          name: "cake flour",
        }),
        409,
      );
      milk = ok(
        await people.admin.send("/inventory/items", "POST", {
          requestId: randomUUID(),
          name: "Milk",
          category: "ingredient",
          unit: "ml",
          minimum: 100,
        }),
      ).id;
      box = ok(
        await people.owner.send("/inventory/items", "POST", {
          requestId: randomUUID(),
          name: "Cake boxes",
          category: "packaging",
          unit: "piece",
          minimum: 2,
        }),
      ).id;
      assert.equal((await item(flour)).stock, 0);
      ok(await people.packing.send("/inventory"), 403);
      ok(await people.rider.send("/inventory"), 403);
      ok(await people.maker.send("/inventory"));
    },
  );
  await t.test(
    "purchases, negative-stock prevention, stale physical counts and immutable history",
    async () => {
      const input = {
        requestId: randomUUID(),
        expectedVersion: (await item(flour)).version,
        kind: "purchase",
        quantity: 1000,
        notes: "Counted delivery",
        confirmed: true,
        supplier: "Supplier",
        reference: "F-001",
      };
      const a = ok(
        await people.owner.send(
          `/inventory/items/${flour}/movements`,
          "POST",
          input,
        ),
      );
      assert.equal(
        ok(
          await people.owner.send(
            `/inventory/items/${flour}/movements`,
            "POST",
            input,
          ),
        ).id,
        a.id,
      );
      assert.equal((await item(flour)).stock, 1000);
      ok(
        await people.owner.send(`/inventory/items/${flour}/movements`, "POST", {
          ...input,
          requestId: randomUUID(),
          kind: "count",
          quantity: 1000,
        }),
        409,
      );
      ok(await purchase(milk, 1000));
      ok(await purchase(box, 10));
      ok(await purchase(flour, 2000, { kind: "waste" }), 409);
      ok(await people.maker.send("/inventory/movements"), 403);
      assert.equal(
        ok(await people.admin.send("/inventory/movements")).total,
        3,
      );
      const current = await item(box),
        payload = {
          expectedVersion: current.version,
          kind: "count",
          quantity: 9,
          notes: "Physical shelf count",
          confirmed: true,
        };
      const attempts = await Promise.all([
        people.owner.send(`/inventory/items/${box}/movements`, "POST", {
          ...payload,
          requestId: randomUUID(),
        }),
        people.admin.send(`/inventory/items/${box}/movements`, "POST", {
          ...payload,
          requestId: randomUUID(),
        }),
      ]);
      assert.equal(attempts.filter((r) => r.statusCode === 200).length, 1);
      assert.equal(attempts.filter((r) => r.statusCode === 409).length, 1);
    },
  );
  await t.test(
    "recipes scale weight and quantity with upward rounding; packaging scales only by count",
    async () => {
      const input = {
        requestId: randomUUID(),
        name: "Vanilla sponge",
        flavour: "Vanilla",
        yieldGrams: 1000,
        active: true,
        items: [
          { itemId: flour, quantity: 400 },
          { itemId: milk, quantity: 100 },
          { itemId: box, quantity: 1 },
        ],
      };
      ok(
        await people.owner.send("/inventory/recipes", "POST", {
          ...input,
          items: [input.items[0], input.items[0]],
        }),
        422,
      );
      recipeId = ok(
        await people.owner.send("/inventory/recipes", "POST", input),
      ).id;
      const c = (await db.query("SELECT * FROM business_context")).rows[0];
      order = ok(
        await people.owner.send("/orders", "POST", {
          requestId: randomUUID(),
          draft: {
            ...emptyBooking(),
            type: "pickup",
            brandId: c.brand_id,
            bookingBranchId: c.branch_id,
            fulfilmentBranchId: c.branch_id,
            lines: [
              {
                ...newCakeLine(),
                quantity: 2,
                flavour: "Vanilla",
                weightLabel: "500 g",
                unitPricePaise: 50000,
              },
            ],
          },
        }),
        201,
      );
      const lineId = order.lines[0].id;
      await db.query(
        "UPDATE orders SET status='preparing',due_at=now(),submitted_by=$2,submitted_at=now(),accepted_by=$2,accepted_at=now() WHERE id=$1",
        [order.id, ids.owner],
      );
      await db.query(
        "INSERT INTO order_production_lines(line_id,order_id,state,assignee_id,assigned_by,assigned_at) VALUES($1,$2,'assigned',$3,$4,now())",
        [lineId, order.id, ids.maker, ids.owner],
      );
      base = `/orders/${order.id}/lines/${lineId}/ingredients`;
      planned = ok(
        await people.maker.send(base + "/plan", "POST", {
          recipeId,
          weightGrams: 500,
        }),
      );
      assert.equal(
        planned.items.find((i: any) => i.itemId === flour).expected,
        400,
      );
      assert.equal(
        planned.items.find((i: any) => i.itemId === box).expected,
        2,
      );
      const rounded = ok(
        await people.maker.send(base + "/plan", "POST", {
          recipeId,
          weightGrams: 333,
        }),
      );
      assert.equal(
        rounded.items.find((i: any) => i.itemId === flour).expected,
        267,
      );
      assert.equal((await item(flour)).stock, 1000);
      assert.equal(
        (await db.query("SELECT count(*) FROM inventory_usages")).rows[0].count,
        0,
      );
      ok(
        await people.other.send(base + "/plan", "POST", {
          recipeId,
          weightGrams: 500,
        }),
        403,
      );
    },
  );
  const usage = (more = {}) => ({
    requestId: randomUUID(),
    expectedVersion: order.version,
    recipeId,
    recipeVersion: planned.recipeVersion,
    weightGrams: 500,
    confirmed: true,
    actual: [
      { itemId: flour, used: 500, wasted: 50 },
      { itemId: milk, used: 100, wasted: 0 },
      { itemId: box, used: 2, wasted: 0 },
    ],
    ...more,
  });
  await t.test(
    "assigned maker confirms actual usage; insufficient ingredient rolls back every stock change",
    async () => {
      for (const who of ["owner", "admin", "packing", "rider", "other"])
        ok(await people[who].send(base, "POST", usage()), 403);
      ok(
        await people.maker.send(
          base,
          "POST",
          usage({
            actual: [
              { itemId: flour, used: 500, wasted: 0 },
              { itemId: milk, used: 10000, wasted: 0 },
              { itemId: box, used: 2, wasted: 0 },
            ],
          }),
        ),
        409,
      );
      assert.equal((await item(flour)).stock, 1000);
      assert.equal(
        (await db.query("SELECT count(*) FROM inventory_usages")).rows[0].count,
        0,
      );
      const input = usage(),
        res = await Promise.all([
          people.maker.send(base, "POST", input),
          people.maker.send(base, "POST", input),
        ]);
      assert.equal(ok(res[0]).id, ok(res[1]).id);
      assert.equal((await item(flour)).stock, 450);
      assert.equal((await item(milk)).stock, 900);
      assert.equal((await item(box)).stock, 7);
      const history = ok(await people.maker.send(base)).usages;
      assert.equal(history.length, 1);
      assert.equal(
        history[0].snapshot.actual.find((i: any) => i.itemId === flour).wasted,
        50,
      );
      const row = (
        await db.query("SELECT * FROM orders WHERE id=$1", [order.id])
      ).rows[0];
      order.version = row.version;
      assert.equal(row.status, "preparing");
      assert.equal(
        (
          await db.query(
            "SELECT state FROM order_production_lines WHERE order_id=$1",
            [order.id],
          )
        ).rows[0].state,
        "assigned",
      );
      ok(await people.maker.send(base, "POST", usage()), 422);
    },
  );
  await t.test(
    "recipe edits preserve old usage snapshots and require recalculation; additional batches need a reason",
    async () => {
      const r = (await catalog()).recipes[0];
      ok(
        await people.owner.send("/inventory/recipes/" + recipeId, "PUT", {
          requestId: randomUUID(),
          expectedVersion: r.version,
          name: r.name,
          flavour: r.flavour,
          yieldGrams: 1000,
          items: r.items.map((i: any) => ({
            itemId: i.itemId,
            quantity: i.itemId === flour ? 450 : i.quantity,
          })),
          active: true,
        }),
      );
      ok(
        await people.maker.send(
          base,
          "POST",
          usage({ notes: "Second test batch" }),
        ),
        409,
      );
      assert.equal(
        ok(await people.maker.send(base)).usages[0].snapshot.items.find(
          (i: any) => i.itemId === flour,
        ).expected,
        400,
      );
      planned = ok(
        await people.maker.send(base + "/plan", "POST", {
          recipeId,
          weightGrams: 500,
        }),
      );
      ok(
        await people.maker.send(
          base,
          "POST",
          usage({
            notes: "Correction batch after rework",
            actual: [
              { itemId: flour, used: 20, wasted: 0 },
              { itemId: milk, used: 10, wasted: 1 },
              { itemId: box, used: 0, wasted: 0 },
            ],
          }),
        ),
      );
      assert.equal((await item(flour)).stock, 430);
      assert.equal(ok(await people.maker.send(base)).usages.length, 2);
      const f = await item(flour);
      ok(
        await people.owner.send("/inventory/items/" + flour, "PUT", {
          requestId: randomUUID(),
          expectedVersion: f.version,
          name: f.name,
          minimum: 500,
          active: false,
        }),
      );
      ok(
        await people.maker.send(base + "/plan", "POST", {
          recipeId,
          weightGrams: 500,
        }),
        409,
      );
    },
  );
  await t.test(
    "an inactive ingredient does not prevent archiving its old recipe",
    async () => {
      const r = (await catalog()).recipes[0];
      ok(
        await people.owner.send("/inventory/recipes/" + recipeId, "PUT", {
          requestId: randomUUID(),
          expectedVersion: r.version,
          name: r.name,
          flavour: r.flavour,
          yieldGrams: r.yieldGrams,
          items: r.items.map((i: any) => ({
            itemId: i.itemId,
            quantity: i.quantity,
          })),
          active: false,
        }),
      );
      assert.equal((await catalog()).recipes[0].active, false);
    },
  );
  await t.test(
    "wastage and zero physical count remain auditable; recent password and suspended maker gates apply",
    async () => {
      ok(await purchase(box, 1, { kind: "waste", notes: "Damaged cake box" }));
      assert.equal((await item(box)).stock, 6);
      ok(
        await purchase(box, 0, {
          kind: "count",
          notes: "No boxes left after physical count",
        }),
      );
      assert.equal((await item(box)).stock, 0);
      await db.query(
        "UPDATE sessions SET reauthenticated_at=now()-interval '10 minutes' WHERE user_id=$1",
        [ids.admin],
      );
      ok(
        await people.admin.send("/inventory/items", "POST", {
          requestId: randomUUID(),
          name: "Sugar",
          category: "ingredient",
          unit: "g",
          minimum: 10,
        }),
        403,
      );
      await db.query("UPDATE users SET status='suspended' WHERE id=$1", [
        ids.maker,
      ]);
      ok(await people.maker.send(base, "POST", usage()), 401);
      const movements = ok(
        await people.owner.send("/inventory/movements"),
      ).movements;
      assert(
        movements.some(
          (m: any) =>
            m.kind === "production" &&
            m.wasted === 50 &&
            m.orderId === order.id,
        ),
      );
      assert(movements.some((m: any) => m.kind === "count" && m.balance === 0));
    },
  );
});
