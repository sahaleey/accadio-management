import sharp from "sharp";
import { mkdtemp } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { database, migrate } from "@accadio/database";
import { createApp } from "../src/app.js";
import { provision } from "../src/service.js";
import { passwordHash } from "../src/security.js";
import { emptyBooking, newCakeLine, type Role } from "@accadio/contracts";

test("scoped reports, customer receivables and legacy filter parity", async (t) => {
  const db = await database();
  await migrate(db);
  const origin = "http://localhost:3000",
    assetsRoot = await mkdtemp(resolve(".local/reports-test-")),
    app = await createApp(db, { origin, assetsRoot });
  t.after(async () => {
    await app.close();
    await db.close();
  });
  const units = (
      await db.query(
        "SELECT r.*,b.code FROM receiving_branches r JOIN brands b ON b.id=r.brand_id ORDER BY b.code",
      )
    ).rows,
    own = units[0],
    foreign = units[1];
  const password = "Private printable document tests 2026!",
    hash = await passwordHash(password),
    ids: Record<string, string> = {};
  for (const [name, role, workplace] of [
    ["owner", "owner", own.factory_id],
    ["factory.admin", "admin", own.factory_id],
    ["packer", "packing", own.factory_id],
    ["verifier", "packing", own.factory_id],
    ["maker", "production", own.factory_id],
    ["branch.admin", "admin", own.branch_id],
    ["foreign.admin", "admin", foreign.branch_id],
    ["rider", "rider", own.branch_id],
    ["other.rider", "rider", own.branch_id],
  ] as [string, Role, string][]) {
    const r = await db.transaction((tx) =>
      provision(
        tx,
        {
          username: name,
          displayName: name,
          role,
          workplaceId: workplace,
          scopes: [],
        },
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
  const people = Object.fromEntries(Object.keys(ids).map((n) => [n, client()])),
    ok = (r: any, status = 200) => {
      assert.equal(r.statusCode, status, r.body);
      return r.json();
    };
  for (const [username, c] of Object.entries(people))
    ok(
      await c.send("/auth/sign-in", "POST", {
        username,
        password,
        ...(username.includes("rider")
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
  let phone = 0;
  async function fixture(
    status = "delivered",
    type = "pickup",
    day = "2026-12-15",
    time = "12:00",
    price = 10000,
    qty = 1,
    other = false,
    weight = "1 kg",
  ) {
    const unit = other ? foreign : own,
      o = ok(
        await people.owner.send("/orders", "POST", {
          requestId: randomUUID(),
          draft: {
            ...emptyBooking(),
            type,
            brandId: unit.brand_id,
            bookingBranchId: unit.branch_id,
            fulfilmentBranchId: unit.factory_id,
            customerName: "Report " + randomUUID(),
            customerPhone: "900000" + String(++phone).padStart(4, "0"),
            recipientPhone: "9876543210",
            deliveryAddress: "PRIVATE ADDRESS",
            internalNotes: "PRIVATE FINANCE NOTE",
            dueDate: day,
            dueTime: time,
            deliveryChargePaise: 500,
            discountPaise: 250,
            lines: [
              {
                ...newCakeLine(),
                flavour: "Vanilla",
                quantity: qty,
                unitPricePaise: price,
                weightLabel: weight,
                inscription: "PRIVATE INSCRIPTION",
              },
            ],
          },
        }),
        201,
      );
    if (status !== "draft")
      await db.query(
        "UPDATE orders SET status=$1,submitted_by=$2,submitted_at=now(),accepted_by=CASE WHEN $1='submitted' THEN NULL ELSE $3::uuid END,accepted_at=CASE WHEN $1='submitted' THEN NULL ELSE now() END,completed_by=CASE WHEN $1='completed' THEN $2::uuid ELSE NULL END,completed_at=CASE WHEN $1='completed' THEN now() ELSE NULL END WHERE id=$4",
        [status, ids.owner, ids.maker, o.id],
      );
    if (!["draft", "submitted"].includes(status))
      await db.query(
        "INSERT INTO order_production_lines(line_id,order_id,state,assignee_id,assigned_by,assigned_at,batch,ingredients,maker_id,released_at,released_revision,specification_checked,inscription_checked,finish_checked) VALUES($1,$2,'released',$3,$4,now(),'BATCH','INGREDIENTS',$3,now(),1,true,true,true)",
        [o.lines[0].id, o.id, ids.maker, ids.owner],
      );
    return { ...o, price: price * qty + 250 };
  }
  async function receipt(
    o: any,
    amount: number,
    status = "verified",
    method = "cash",
  ) {
    const id = randomUUID();
    await db.query(
      "INSERT INTO order_receipts(id,order_id,method,amount_paise,reference,reported_by,status,reviewed_by,reviewed_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,CASE WHEN $8::uuid IS NULL THEN NULL ELSE now() END)",
      [
        id,
        o.id,
        method,
        amount,
        randomUUID(),
        ids.packer,
        status,
        status === "pending" ? null : ids.owner,
      ],
    );
    return id;
  }
  async function assign(o: any, riderId: string) {
    const check = randomUUID(),
      id = randomUUID();
    await db.query(
      "INSERT INTO order_packing_checks(id,order_id,revision,checked_by,specification_checked,inscription_checked,packaging_checked,batches_checked,verified_by,verified_at) VALUES($1,$2,1,$3,true,true,true,true,$4,now())",
      [check, o.id, ids.packer, ids.verifier],
    );
    await db.query(
      "INSERT INTO order_dispatch_assignments(id,order_id,rider_id,assigned_by,revision,packing_check_id,vehicle,collectible_paise,recipient_checked,transport_checked) VALUES($1,$2,$3,$4,1,$5,'TEST',0,true,true)",
      [id, o.id, riderId, ids.packer, check],
    );
    return id;
  }
  const a = await fixture(
      "delivered",
      "pickup",
      "2026-12-15",
      "23:59",
      10000,
      2,
    ),
    b = await fixture("completed", "branch", "2026-12-16", "00:00", 30000),
    foreignOrder = await fixture(
      "delivered",
      "pickup",
      "2026-12-15",
      "12:00",
      40000,
      1,
      true,
    ),
    submitted = await fixture(
      "submitted",
      "delivery",
      "2026-12-15",
      "10:00",
      5000,
    ),
    draft = await fixture("draft", "pickup", "2026-12-15", "10:00", 7000),
    riderOrder = await fixture(
      "assigned",
      "delivery",
      "2026-12-15",
      "14:30",
      1000,
      2,
    ),
    anotherRiderOrder = await fixture(
      "assigned",
      "delivery",
      "2026-12-15",
      "14:30",
      2000,
    );
  await receipt(a, 5000);
  await receipt(a, 2000, "pending");
  await receipt(b, b.price);
  const assignment = await assign(riderOrder, ids.rider);
  await assign(anotherRiderOrder, ids["other.rider"]);
  const report = (who: string, q = "") =>
      people[who].send("/reports?from=2026-12-15&until=2026-12-15" + q),
    dues = (who: string, q = "") => people[who].send("/receivables" + q);
  await t.test(
    "IST date boundaries, all-page totals and role-specific financial allowlists",
    async () => {
      ok(await client().send("/reports"), 401);
      const all = ok(await report("owner"));
      assert.equal(all.total, 6);
      assert.equal(all.totals.cakeUnits, 8);
      assert.equal(all.totals.fulfilled, 2);
      assert.equal(
        all.finance.fulfilledValuePaise,
        a.price + foreignOrder.price,
      );
      assert.equal(all.finance.verifiedPaise, 5000);
      assert.equal(all.finance.pendingPaise, 2000);
      assert(!all.rows.some((r: any) => r.id === b.id));
      const branch = ok(await report("branch.admin"));
      assert.equal(branch.total, 5);
      assert(!branch.rows.some((r: any) => r.id === foreignOrder.id));
      assert(branch.rows.some((r: any) => r.id === draft.id));
      const production = ok(await report("maker"));
      assert.equal(production.total, 5);
      assert(!production.rows.some((r: any) => r.id === draft.id));
      for (const secret of [
        "finance",
        "totalPaise",
        "customerName",
        "customerPhone",
        "PRIVATE ADDRESS",
        "PRIVATE INSCRIPTION",
        "PRIVATE FINANCE",
      ])
        assert(!JSON.stringify(production).includes(secret));
      assert(!("finance" in ok(await report("packer"))));
      assert.equal(
        ok(await people.owner.send("/reports?from=2026-12-16&until=2026-12-16"))
          .totals.completed,
        1,
      );
      ok(
        await people.owner.send("/reports?from=2026-12-16&until=2026-12-15"),
        422,
      );
      ok(await people.owner.send("/reports?from=2026-02-30"), 422);
      ok(await people.owner.send("/reports?status=constructor"), 422);
    },
  );
  await t.test(
    "receivables include uncollected deliveries and pending payments never reduce balances",
    async () => {
      const d = ok(await dues("branch.admin"));
      assert.equal(d.total, 1);
      assert.equal(d.rows[0].id, a.id);
      assert.equal(d.rows[0].duePaise, a.price - 5000);
      assert.equal(d.totals.pendingPaise, 2000);
      assert.equal(d.rows[0].customerPhone, a.booking.customerPhone);
      assert.equal(ok(await dues("owner")).total, 2);
      assert.equal(ok(await dues("foreign.admin")).total, 1);
      for (const who of ["rider", "maker", "packer"]) ok(await dues(who), 403);
      assert.equal(
        ok(
          await dues(
            "owner",
            "?q=" + encodeURIComponent(a.booking.customerPhone),
          ),
        ).total,
        1,
      );
      assert.equal(
        ok(await dues("branch.admin", "?brandId=" + foreign.brand_id)).total,
        0,
      );
    },
  );
  await t.test(
    "branch, type, exact weight and due-time filters work in reports and Production queues",
    async () => {
      assert.equal(
        ok(await report("owner", "&type=delivery&dueBy=14%3A30&weight=1%20KG"))
          .total,
        3,
      );
      assert.equal(
        ok(await report("branch.admin", "&brandId=" + foreign.brand_id)).total,
        0,
      );
      const q = ok(
        await people.maker.send(
          "/orders?from=2026-12-15&until=2026-12-16&type=branch&weight=1%20kg&dueBy=00%3A00",
        ),
      );
      assert.equal(q.total, 1);
      assert.equal(q.orders[0].id, b.id);
      assert.equal(
        ok(await people.maker.send("/orders?type=branch&weight=2%20kg")).total,
        0,
      );
      ok(await people.maker.send("/orders?dueBy=25%3A00"), 422);
      ok(
        await people.maker.send("/orders?from=2026-12-16&until=2026-12-15"),
        422,
      );
    },
  );
  await t.test(
    "Rider reports expose own assignments and own cash-activity counts without business prices",
    async () => {
      let r = ok(await report("rider"));
      assert.equal(r.total, 1);
      assert.equal(r.rows[0].id, riderOrder.id);
      assert(!JSON.stringify(r).includes("Paise"));
      assert.equal(r.riderActivity.collections, 0);
      const receiptId = await receipt(riderOrder, 1000, "pending");
      await db.query(
        "INSERT INTO rider_collections(id,order_id,assignment_id,rider_id,receipt_id,request_id,payload_hash) VALUES($1,$2,$3,$4,$5,$6,$7)",
        [
          randomUUID(),
          riderOrder.id,
          assignment,
          ids.rider,
          receiptId,
          randomUUID(),
          "test",
        ],
      );
      r = ok(await report("rider"));
      assert.equal(r.riderActivity.collections, 1);
      assert.equal(
        ok(await report("other.rider")).riderActivity.collections,
        0,
      );
    },
  );
  await t.test(
    "pagination totals remain consistent and reporting changes no orders or events",
    async () => {
      for (let i = 0; i < 21; i++)
        await fixture(
          "submitted",
          "pickup",
          "2026-12-15",
          "09:00",
          1000,
          1,
          false,
          "2 kg",
        );
      const before = JSON.stringify(
          (await db.query("SELECT * FROM orders ORDER BY id")).rows,
        ),
        events = (await db.query("SELECT count(*) FROM order_events")).rows[0]
          .count;
      const first = ok(await report("branch.admin")),
        second = ok(await report("branch.admin", "&page=2"));
      assert.equal(first.total, 26);
      assert.equal(first.rows.length, 20);
      assert.equal(second.rows.length, 6);
      assert.equal(first.totals.orders, second.totals.orders);
      assert(
        !second.rows.some((r: any) =>
          first.rows.some((s: any) => s.id === r.id),
        ),
      );
      ok(await dues("owner"));
      assert.equal(
        JSON.stringify(
          (await db.query("SELECT * FROM orders ORDER BY id")).rows,
        ),
        before,
      );
      assert.equal(
        (await db.query("SELECT count(*) FROM order_events")).rows[0].count,
        events,
      );
    },
  );
  await t.test(
    "submitted design uploads close atomically at Production acceptance",
    async () => {
      const png = (
          await sharp({
            create: {
              width: 40,
              height: 30,
              channels: 3,
              background: "#235b45",
            },
          })
            .png()
            .toBuffer()
        ).toString("base64"),
        current = ok(await people.owner.send("/orders/" + submitted.id)),
        input = {
          requestId: randomUUID(),
          expectedVersion: current.version,
          mime: "image/png",
          data: png,
        };
      const updated = ok(
        await people["branch.admin"].send(
          `/orders/${submitted.id}/assets`,
          "POST",
          input,
        ),
      );
      assert.equal(updated.status, "submitted");
      assert.equal(updated.assets.length, 1);
      assert.equal(
        ok(
          await people["branch.admin"].send(
            `/orders/${submitted.id}/assets`,
            "POST",
            input,
          ),
        ).assets.length,
        1,
      );
      ok(
        await people["foreign.admin"].send(
          `/orders/${submitted.id}/assets`,
          "POST",
          { ...input, requestId: randomUUID() },
        ),
        404,
      );
      const accepted = ok(
        await people.maker.send(
          `/orders/${submitted.id}/production/accept`,
          "POST",
          { requestId: randomUUID(), expectedVersion: updated.version },
        ),
      );
      ok(
        await people.owner.send(`/orders/${submitted.id}/assets`, "POST", {
          ...input,
          requestId: randomUUID(),
          expectedVersion: accepted.version,
        }),
        409,
      );
    },
  );
  await t.test(
    "card and prepaid reports need references and never create physical cash",
    async () => {
      await db.query(
        "UPDATE order_dispatch_assignments SET custody_by=rider_id,custody_at=now(),received_from='Packing' WHERE id=$1",
        [assignment],
      );
      await db.query("UPDATE orders SET status='picked_up' WHERE id=$1", [
        riderOrder.id,
      ]);
      for (const method of ["card", "prepaid"]) {
        const current = ok(
            await people.rider.send("/deliveries/" + riderOrder.id),
          ),
          input = {
            requestId: randomUUID(),
            expectedVersion: current.version,
            assignmentId: assignment,
            method,
            amountPaise: 100,
            confirmed: true,
            reference: "",
          };
        ok(
          await people.rider.send(
            `/deliveries/${riderOrder.id}/collections`,
            "POST",
            input,
          ),
          422,
        );
        const recorded = ok(
          await people.rider.send(
            `/deliveries/${riderOrder.id}/collections`,
            "POST",
            { ...input, reference: "BUSINESS-" + method },
          ),
          201,
        );
        ok(
          await people.rider.send(
            `/collections/${recorded.id}/handovers`,
            "POST",
            {
              requestId: randomUUID(),
              amountPaise: 100,
              expectedAvailablePaise: 100,
              confirmed: true,
            },
          ),
          409,
        );
      }
      const l = ok(await people.rider.send("/collections"));
      assert.equal(l.totals.cashOutstanding, 1000);
      assert(l.collections.some((c: any) => c.method === "card"));
      assert(l.collections.some((c: any) => c.method === "prepaid"));
    },
  );
});
