import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { database, migrate } from "@accadio/database";
import { createApp } from "../src/app.js";
import { provision } from "../src/service.js";
import { passwordHash } from "../src/security.js";
import type { DashboardData, Role } from "@accadio/contracts";

test("role dashboards: financial definitions, IST periods and private workspaces", async (t) => {
  const db = await database();
  await migrate(db);
  const origin = "http://localhost:3000",
    app = await createApp(db, { origin });
  t.after(async () => {
    await app.close();
    await db.close();
  });
  const hash = await passwordHash("Dashboard tests private passphrase 2026!");
  const ids: Record<string, string> = {};
  for (const role of [
    "owner",
    "admin",
    "packing",
    "production",
    "rider",
    "other.rider",
  ]) {
    const account = await db.transaction((tx) =>
      provision(
        tx,
        {
          username: role,
          displayName: role,
          role: role === "other.rider" ? "rider" : (role as Role),
          scopes: [],
        },
        null,
      ),
    );
    ids[role] = account.id;
    await db.query("UPDATE users SET status='active' WHERE id=$1", [
      account.id,
    ]);
    await db.query("UPDATE credentials SET password_hash=$1 WHERE user_id=$2", [
      hash,
      account.id,
    ]);
  }
  const context = (await db.query("SELECT * FROM business_context")).rows[0];
  const today = (
    await db.query(
      `SELECT to_char(now() AT TIME ZONE 'Asia/Kolkata','YYYY-MM-DD') AS today`,
    )
  ).rows[0].today;
  const start = Date.parse(today + "T00:00:00+05:30");
  const at = (days: number) => new Date(start + days * 86400000).toISOString();
  const foreignBrand = randomUUID(),
    foreignBranch = randomUUID();
  await db.query(
    "INSERT INTO brands(id,code,name) VALUES($1,'foreign','Other company')",
    [foreignBrand],
  );
  await db.query(
    "INSERT INTO branches(id,code,name) VALUES($1,'foreign','Other company')",
    [foreignBranch],
  );
  await db.query(
    "INSERT INTO brand_branches(brand_id,branch_id) VALUES($1,$2)",
    [foreignBrand, foreignBranch],
  );

  async function order(
    status: string,
    type = "pickup",
    price = 10000,
    quantity = 1,
    time = at(0),
    foreign = false,
  ) {
    const id = randomUUID(),
      line = randomUUID(),
      check = randomUUID(),
      number = "TEST-" + id.slice(0, 8);
    const brand = foreign ? foreignBrand : context.brand_id,
      branch = foreign ? foreignBranch : context.branch_id;
    const accepted = !["draft", "submitted"].includes(status),
      completed = status === "completed";
    await db.query(
      `INSERT INTO orders(id,number,order_sequence,brand_id,booking_branch_id,fulfilment_branch_id,type,status,created_by,updated_by,submitted_by,submitted_at,due_at,accepted_by,accepted_at,completed_by,completed_at,customer_name) VALUES($1,$2,nextval('order_reference_seq'),$3,$4,$4,$5,$6,$7,$7,$7,$8,$8,$9,$10,$11,$12,'Private customer')`,
      [
        id,
        number,
        brand,
        branch,
        type,
        status,
        ids.packing,
        time,
        accepted ? ids.production : null,
        accepted ? time : null,
        completed ? ids.packing : null,
        completed ? time : null,
      ],
    );
    await db.query(
      "INSERT INTO order_lines(id,order_id,position,flavour,quantity,unit_price_paise) VALUES($1,$2,0,'Chocolate Truffle',$3,$4)",
      [line, id, quantity, price],
    );
    if (accepted) {
      await db.query(
        `INSERT INTO order_packing_checks(id,order_id,revision,checked_by,specification_checked,inscription_checked,packaging_checked,batches_checked,verified_by,verified_at) VALUES($1,$2,1,$3,true,true,true,true,$4,$5)`,
        [check, id, ids.packing, ids.admin, time],
      );
      if (type === "pickup" && completed)
        await db.query(
          `INSERT INTO order_handovers(order_id,revision,type,packing_check_id,receiver_name,receiver_capacity,recorded_by,occurred_at,items_checked,packaging_checked,receiver_confirmed) VALUES($1,1,'pickup',$2,'Customer','customer',$3,$4,true,true,true)`,
          [id, check, ids.packing, time],
        );
    }
    return { id, line, check, number, time };
  }
  async function assign(
    o: Awaited<ReturnType<typeof order>>,
    riderId: string,
    delivered = false,
  ) {
    const id = randomUUID();
    await db.query(
      `INSERT INTO order_dispatch_assignments(id,order_id,rider_id,assigned_by,revision,packing_check_id,vehicle,collectible_paise,recipient_checked,transport_checked,custody_by,custody_at,received_from,trip_started_at,arrived_at,delivered_at,receiver_name) VALUES($1,$2,$3,$4,1,$5,'QA vehicle',0,true,true,$6,$7,$8,$7,$7,$9,$10)`,
      [
        id,
        o.id,
        riderId,
        ids.packing,
        o.check,
        delivered ? riderId : null,
        delivered ? o.time : null,
        delivered ? "Packing" : null,
        delivered ? o.time : null,
        delivered ? "Customer" : null,
      ],
    );
    return id;
  }
  async function receipt(
    orderId: string,
    amount: number,
    status = "verified",
    method = "cash",
    time = at(0),
  ) {
    const id = randomUUID();
    await db.query(
      `INSERT INTO order_receipts(id,order_id,method,amount_paise,reference,reported_by,reported_at,status,reviewed_by,reviewed_at,rejection_reason) VALUES($1,$2,$3,$4,($1::uuid)::text,$5,$6,$7,$8,$9,$10)`,
      [
        id,
        orderId,
        method,
        amount,
        ids.rider,
        time,
        status,
        status === "pending" ? null : ids.admin,
        status === "pending" ? null : time,
        status === "rejected" ? "Review rejected" : null,
      ],
    );
    return id;
  }
  const sold = await order("delivered", "delivery", 12500, 2),
    assignment = await assign(sold, ids.rider, true);
  await db.query(
    "UPDATE orders SET delivery_charge_paise=500,discount_paise=1000 WHERE id=$1",
    [sold.id],
  );
  await receipt(sold.id, 5000);
  await receipt(sold.id, 6000, "pending", "upi");
  const cashReceipt = await receipt(sold.id, 7000, "rejected");
  const collection = randomUUID();
  await db.query(
    "INSERT INTO rider_collections(id,order_id,assignment_id,rider_id,receipt_id,request_id,payload_hash) VALUES($1,$2,$3,$4,$5,$6,'qa')",
    [collection, sold.id, assignment, ids.rider, cashReceipt, randomUUID()],
  );
  await db.query(
    "INSERT INTO rider_cash_settlements(id,collection_id,received_by,amount_paise,request_id,payload_hash) VALUES($1,$2,$3,2000,$4,'qa')",
    [randomUUID(), collection, ids.owner, randomUUID()],
  );
  await order(
    "completed",
    "pickup",
    10000,
    3,
    new Date(start - 1).toISOString(),
  );
  await order("completed", "pickup", 10000, 1, at(-9));
  await order("completed", "pickup", 10000, 1, at(-40));
  const foreign = await order("completed", "pickup", 999999, 1, at(0), true);
  await order("draft", "pickup", 99999999);
  const submission = await order("submitted");
  const preparing = await order("preparing");
  await db.query(
    `INSERT INTO order_production_lines(line_id,order_id,state,assignee_id,assigned_by,assigned_at) VALUES($1,$2,'assigned',$3,$4,now())`,
    [preparing.line, preparing.id, ids.production, ids.admin],
  );
  const pickup = await order("ready");
  await db.query(
    "UPDATE order_packing_checks SET verified_by=NULL,verified_at=NULL WHERE order_id=$1",
    [pickup.id],
  );
  const other = await order("assigned", "delivery"),
    otherAssignment = await assign(other, ids["other.rider"]);
  const otherReceipt = await receipt(other.id, 9000, "pending");
  await db.query(
    "INSERT INTO rider_collections(id,order_id,assignment_id,rider_id,receipt_id,request_id,payload_hash) VALUES($1,$2,$3,$4,$5,$6,'qa')",
    [
      randomUUID(),
      other.id,
      otherAssignment,
      ids["other.rider"],
      otherReceipt,
      randomUUID(),
    ],
  );
  await db.query(
    "INSERT INTO inventory_items(id,name,normalized_name,category,unit,stock,minimum,created_by) VALUES($1,'Flour','flour','ingredient','g',2,10,$2)",
    [randomUUID(), ids.owner],
  );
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
  const clients: Record<string, ReturnType<typeof client>> = {};
  for (const name of Object.keys(ids)) {
    const c = (clients[name] = client());
    const r = await c.send("/auth/sign-in", "POST", {
      username: name,
      password: "Dashboard tests private passphrase 2026!",
      ...(name.includes("rider")
        ? {
            location: {
              latitude: 10,
              longitude: 76,
              accuracy: 10,
              observedAt: new Date().toISOString(),
            },
          }
        : {}),
    });
    assert.equal(r.statusCode, 200, r.body);
  }
  const read = async (role: string, range = "today") => {
    const r = await clients[role].send("/dashboard?range=" + range);
    assert.equal(r.statusCode, 200, r.body);
    return r.json() as DashboardData;
  };
  const metric = (data: DashboardData, label: string) => {
    const m = data.metrics.find((m) => m.label === label);
    assert(m, label);
    return m.value;
  };
  await t.test(
    "management totals do not multiply sales by receipt count or count drafts and foreign orders",
    async () => {
      const d = await read("owner");
      assert.equal(d.role, "owner");
      assert.equal(metric(d, "Fulfilled sales"), 24500);
      assert.equal(metric(d, "Cakes sold"), 2);
      assert.equal(metric(d, "Verified payments"), 5000);
      assert.equal(metric(d, "Customer balances"), 69500);
      assert.equal(metric(d, "Rider cash held"), 14000);
      assert.equal(d.sales!.pendingPaise, 15000);
      assert.equal(d.sales!.trend[0].date, today);
      assert.equal(d.sales!.products[0].amountPaise, 25000);
      assert.equal(d.sales!.discountPaise, 1000);
      assert.equal(d.sales!.deliveryPaise, 500);
      assert.equal(d.stock!.lowCount, 1);
      assert(!JSON.stringify(d).includes(foreign.number));
      assert(d.team!.some((r) => r.role === "owner"));
      assert(
        !(await read("admin")).team!.some((r) =>
          ["owner", "admin"].includes(r.role),
        ),
      );
    },
  );
  await t.test(
    "IST midnight is inclusive and yesterday belongs only to longer periods",
    async () => {
      assert.equal(metric(await read("owner", "7d"), "Fulfilled sales"), 54500);
      assert.equal(
        metric(await read("owner", "30d"), "Fulfilled sales"),
        64500,
      );
      assert.equal((await read("owner", "7d")).period.through, today);
    },
  );
  await t.test(
    "production and Packing see operational summaries without management financial data",
    async () => {
      const p = await read("production"),
        k = await read("packing");
      for (const d of [p, k]) {
        assert.equal(d.sales, undefined);
        assert.equal(d.team, undefined);
        assert(!d.metrics.some((m) => m.money));
      }
      assert.equal(metric(p, "My open cake lines"), 1);
      assert.equal(metric(p, "Awaiting acceptance"), 1);
      assert(p.queue.some((o) => o.id === preparing.id));
      assert(p.queue.some((o) => o.id === submission.id));
      assert(!p.queue.some((o) => o.description.includes("Private customer")));
      assert.equal(
        metric(k, "For my verification"),
        0,
        "Packing cannot independently verify its own check",
      );
      assert.equal(k.stock, undefined);
    },
  );
  await t.test(
    "rider summaries and drilldowns are restricted to the signed-in rider",
    async () => {
      const d = await read("rider"),
        o = await read("other.rider");
      assert.equal(metric(d, "Cash to hand over"), 5000);
      assert.equal(metric(o, "Cash to hand over"), 9000);
      assert.equal(metric(d, "Delivered"), 1);
      assert.equal(metric(o, "Delivered"), 0);
      assert.equal(d.sales, undefined);
      assert.equal(d.team, undefined);
      assert.equal(d.stock, undefined);
      assert(!JSON.stringify(d).includes(other.number));
      assert(o.queue.some((q) => q.id === other.id));
      assert(!o.queue.some((q) => q.id === sold.id));
    },
  );
  await t.test(
    "authentication, strict query validation and revoked access",
    async () => {
      assert.equal((await client().send("/dashboard")).statusCode, 401);
      assert.equal(
        (await clients.rider.send("/dashboard?role=owner")).statusCode,
        422,
      );
      assert.equal(
        (await clients.owner.send("/dashboard?range=all")).statusCode,
        422,
      );
      await db.query("UPDATE users SET status='suspended' WHERE id=$1", [
        ids.production,
      ]);
      assert.equal(
        (await clients.production.send("/dashboard")).statusCode,
        401,
      );
    },
  );
});
