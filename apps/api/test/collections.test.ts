import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { database, migrate } from "@accadio/database";
import { createApp } from "../src/app.js";
import { provision } from "../src/service.js";
import { passwordHash } from "../src/security.js";
import { emptyBooking, newCakeLine, type Role } from "@accadio/contracts";

test("rider collections, independent payment review and branch cash settlement", async (t) => {
  const db = await database();
  await migrate(db);
  const origin = "http://localhost:3000",
    app = await createApp(db, { origin });
  t.after(async () => {
    await app.close();
    await db.close();
  });
  const context = (
    await db.query("SELECT brand_id,branch_id FROM business_context")
  ).rows[0];
  const branch = context.branch_id,
    brands = [context.brand_id];
  const password = "Cash settlement isolated tests 2026!",
    hash = await passwordHash(password),
    ids: Record<string, string> = {};
  for (const [name, role, units] of [
    ["owner", "owner", []],
    ["admin", "admin", [brands[0]]],
    ["outside", "production", [brands[0]]],
    ["packing", "packing", [brands[0]]],
    ["rider", "rider", brands],
    ["other.rider", "rider", brands],
  ] as [string, Role, string[]][]) {
    const result = await db.transaction((tx) =>
      provision(
        tx,
        {
          username: name,
          displayName: name,
          role,
          scopes: units.map((brandId) => ({ brandId, branchId: branch })),
        },
        null,
      ),
    );
    ids[name] = result.id;
    await db.query("UPDATE users SET status='active' WHERE id=$1", [result.id]);
    await db.query("UPDATE credentials SET password_hash=$1 WHERE user_id=$2", [
      hash,
      result.id,
    ]);
  }
  function client() {
    const cookies: Record<string, string> = {};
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
            cookie: Object.entries(cookies)
              .map(([k, v]) => k + "=" + v)
              .join(";"),
            ...(method === "GET"
              ? {}
              : { origin, "x-csrf-token": cookies.accadio_csrf }),
          },
          payload: method === "GET" ? undefined : payload || {},
        });
        for (const c of r.cookies) cookies[c.name] = c.value;
        return r;
      },
    };
  }
  const people = Object.fromEntries(
    Object.keys(ids).map((name) => [name, client()]),
  );
  const ok = (r: any, status = 200) => {
    assert.equal(r.statusCode, status, r.body);
    return r.json();
  };
  for (const [name, c] of Object.entries(people))
    ok(
      await c.send("/auth/sign-in", "POST", {
        username: name,
        password,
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
      }),
    );
  async function fixture(brand = brands[0], custody = true) {
    const o = ok(
      await people.owner.send("/orders", "POST", {
        requestId: randomUUID(),
        draft: {
          ...emptyBooking(),
          brandId: brand,
          bookingBranchId: branch,
          fulfilmentBranchId: branch,
          customerName: "Private collection customer",
          recipientPhone: "9876543210",
          deliveryAddress: "Private customer address",
          lines: [
            {
              ...newCakeLine(),
              flavour: "Cake",
              weightLabel: "1 kg",
              unitPricePaise: 100000,
            },
          ],
        },
      }),
      201,
    );
    // Seed valid post-dispatch state; the full UI test separately exercises physical workflows.
    await db.query(
      "UPDATE orders SET status=$2,due_at=now(),submitted_by=$3,submitted_at=now(),accepted_by=$3,accepted_at=now() WHERE id=$1",
      [o.id, custody ? "picked_up" : "assigned", ids.owner],
    );
    const check = randomUUID(),
      assignment = randomUUID();
    await db.query(
      "INSERT INTO order_packing_checks(id,order_id,revision,checked_by,specification_checked,inscription_checked,packaging_checked,batches_checked,verified_by,verified_at) VALUES($1,$2,1,$3,true,true,true,true,$4,now())",
      [check, o.id, ids.packing, ids.owner],
    );
    await db.query(
      "INSERT INTO order_dispatch_assignments(id,order_id,rider_id,assigned_by,revision,packing_check_id,vehicle,collectible_paise,recipient_checked,transport_checked,custody_by,custody_at,received_from) VALUES($1,$2,$3,$4,1,$5,'Test vehicle',100000,true,true,$6,CASE WHEN $6::uuid IS NULL THEN NULL ELSE now() END,CASE WHEN $6::uuid IS NULL THEN NULL ELSE 'Packer' END)",
      [
        assignment,
        o.id,
        ids.rider,
        ids.owner,
        check,
        custody ? ids.rider : null,
      ],
    );
    return { id: o.id, version: o.version, assignment };
  }
  const payload = (o: any, more = {}) => ({
    requestId: randomUUID(),
    assignmentId: o.assignment,
    expectedVersion: o.version,
    method: "cash",
    amountPaise: 60000,
    confirmed: true,
    ...more,
  });
  const collect = (o: any, input: any) =>
    people.rider.send(`/deliveries/${o.id}/collections`, "POST", input);
  const settle = (
    id: string,
    amountPaise: number,
    outstanding: number,
    more = {},
  ) =>
    people.admin.send(`/collections/${id}/settlements`, "POST", {
      requestId: randomUUID(),
      amountPaise,
      expectedOutstandingPaise: outstanding,
      confirmed: true,
      ...more,
    });
  let main: any, collection: any;
  await t.test(
    "actual rider identity, custody and scope are required; delivery never creates payment",
    async () => {
      main = await fixture();
      const input = payload(main);
      for (const name of ["admin", "owner", "packing"])
        ok(
          await people[name].send(
            `/deliveries/${main.id}/collections`,
            "POST",
            input,
          ),
          403,
        );
      ok(
        await people["other.rider"].send(
          `/deliveries/${main.id}/collections`,
          "POST",
          input,
        ),
        404,
      );
      const waiting = await fixture(brands[0], false);
      ok(await collect(waiting, payload(waiting)), 409);
      assert.equal(
        (await db.query("SELECT count(*) FROM rider_collections")).rows[0]
          .count,
        0,
      );
      const responses = await Promise.all([
        collect(main, input),
        collect(main, input),
      ]);
      collection = ok(responses[0], 201);
      assert.equal(ok(responses[1], 201).id, collection.id);
      ok(await collect(main, { ...input, amountPaise: 50000 }), 409);
      assert.equal(
        (await db.query("SELECT count(*) FROM rider_collections")).rows[0]
          .count,
        1,
      );
      assert.equal(
        (await db.query("SELECT status FROM orders WHERE id=$1", [main.id]))
          .rows[0].status,
        "picked_up",
      );
      const order = ok(await people.owner.send("/orders/" + main.id));
      assert.equal(order.money.pending, 60000);
      assert.equal(order.money.verified, 0);
      assert.equal(order.money.due, 100000);
      const detail = ok(await people.rider.send("/deliveries/" + main.id));
      assert.equal(detail.availableToCollectPaise, 40000);
      assert.equal(detail.currentDuePaise, 100000);
      ok(
        await collect(
          main,
          payload(main, {
            expectedVersion: detail.version,
            amountPaise: 50000,
          }),
        ),
        409,
      );
    },
  );
  await t.test(
    "ledger isolates individual riders and management roles; totals and balances reflect reported liability",
    async () => {
      const branchLedger = ok(await people.admin.send("/collections"));
      assert.equal(branchLedger.total, 1);
      assert.equal(branchLedger.totals.cashOutstanding, 60000);
      assert.equal(branchLedger.balances[0].cashOutstanding, 60000);
      assert.equal(ok(await people.owner.send("/collections")).total, 1);
      ok(await people.outside.send("/collections"), 403);
      assert.equal(
        ok(await people["other.rider"].send("/collections")).total,
        0,
      );
      assert.equal(
        ok(await people.admin.send("/collections?brandId=" + randomUUID()))
          .total,
        0,
      );
      const riderLedger = ok(await people.rider.send("/collections"));
      assert.equal(riderLedger.total, 1);
      assert(!JSON.stringify(riderLedger).includes("Private customer address"));
      ok(await people.packing.send("/collections"), 403);
      ok(
        await people.outside.send(
          `/collections/${collection.id}/settlements`,
          "POST",
          {
            requestId: randomUUID(),
            amountPaise: 60000,
            expectedOutstandingPaise: 60000,
            confirmed: true,
          },
        ),
        403,
      );
      ok(
        await people.rider.send(
          `/collections/${collection.id}/settlements`,
          "POST",
          {
            requestId: randomUUID(),
            amountPaise: 60000,
            expectedOutstandingPaise: 60000,
            confirmed: true,
          },
        ),
        403,
      );
    },
  );
  await t.test(
    "partial physical cash receipt needs an explanation and leaves a recoverable shortage",
    async () => {
      ok(await settle(collection.id, 40000, 60000), 422);
      ok(await settle(collection.id, 70000, 60000), 409);
      const input = {
        requestId: randomUUID(),
        amountPaise: 40000,
        expectedOutstandingPaise: 60000,
        confirmed: true,
        notes: "Rider handed over ₹400; ₹200 remains outstanding.",
      };
      const results = await Promise.all([
        people.admin.send(
          `/collections/${collection.id}/settlements`,
          "POST",
          input,
        ),
        people.admin.send(
          `/collections/${collection.id}/settlements`,
          "POST",
          input,
        ),
      ]);
      assert.equal(ok(results[0], 201).id, ok(results[1], 201).id);
      ok(
        await people.admin.send(
          `/collections/${collection.id}/settlements`,
          "POST",
          { ...input, amountPaise: 30000 },
        ),
        409,
      );
      const l = ok(await people.admin.send("/collections"));
      assert.equal(l.totals.cashReceived, 40000);
      assert.equal(l.totals.cashOutstanding, 20000);
      assert.equal(l.collections[0].paymentStatus, "pending");
      assert.equal(l.collections[0].settlements.length, 1);
      ok(await settle(collection.id, 20000, 60000), 409);
    },
  );
  await t.test(
    "payment rejection and delivery failure do not erase the cash debt",
    async () => {
      let o = ok(await people.owner.send("/orders/" + main.id));
      o = ok(
        await people.owner.send(
          `/orders/${main.id}/receipts/${collection.receiptId}/review`,
          "POST",
          {
            requestId: randomUUID(),
            expectedVersion: o.version,
            decision: "rejected",
            reason:
              "Collection report disputed; cash still needs branch handover.",
          },
        ),
      );
      await db.query("UPDATE orders SET status='failed' WHERE id=$1", [
        main.id,
      ]);
      const l = ok(await people.admin.send("/collections"));
      assert.equal(l.totals.cashOutstanding, 20000);
      assert.equal(l.collections[0].paymentStatus, "rejected");
      ok(
        await collect(main, payload(main, { expectedVersion: o.version })),
        409,
      );
      // Concurrent receivers cannot both settle the same remainder.
      const results = await Promise.all([
        settle(collection.id, 20000, 20000),
        people.owner.send(`/collections/${collection.id}/settlements`, "POST", {
          requestId: randomUUID(),
          amountPaise: 20000,
          expectedOutstandingPaise: 20000,
          confirmed: true,
        }),
      ]);
      assert.equal(results.filter((r) => r.statusCode === 201).length, 1);
      assert.equal(results.filter((r) => r.statusCode === 409).length, 1);
      assert.equal(
        ok(await people.admin.send("/collections")).totals.cashOutstanding,
        0,
      );
      assert.equal(
        (
          await db.query("SELECT status FROM order_receipts WHERE id=$1", [
            collection.receiptId,
          ])
        ).rows[0].status,
        "rejected",
      );
    },
  );
  await t.test(
    "digital references remain pending until independent verification and cannot be cash-settled",
    async () => {
      const o = await fixture();
      ok(await collect(o, payload(o, { method: "upi" })), 422);
      const c = ok(
        await collect(
          o,
          payload(o, {
            method: "upi",
            reference: "BUSINESS-REF-001",
            amountPaise: 25000,
          }),
        ),
        201,
      );
      ok(await settle(c.id, 25000, 25000), 409);
      const other = await fixture();
      ok(
        await collect(
          other,
          payload(other, {
            method: "bank",
            reference: "BANK-REF-001",
            amountPaise: 10000,
          }),
        ),
        201,
      );
      const duplicate = await fixture();
      ok(
        await collect(
          duplicate,
          payload(duplicate, { method: "upi", reference: "business-ref-001" }),
        ),
        409,
      );
      const l = ok(await people.admin.send("/collections?status=digital"));
      assert.equal(l.total, 2);
      assert.equal(l.totals.digitalPending, 35000);
      let order = ok(await people.owner.send("/orders/" + o.id));
      order = ok(
        await people.owner.send(
          `/orders/${o.id}/receipts/${c.receiptId}/review`,
          "POST",
          {
            requestId: randomUUID(),
            expectedVersion: order.version,
            decision: "verified",
          },
        ),
      );
      assert.equal(order.money.verified, 25000);
      assert.equal(order.status, "picked_up");
      assert.equal(
        ok(await people.admin.send("/collections")).totals.digitalPending,
        10000,
      );
    },
  );
  await t.test(
    "competing collection reports cannot overcollect; stale sessions and revoked access cannot write",
    async () => {
      const o = await fixture();
      const responses = await Promise.all([
        collect(o, payload(o)),
        collect(o, payload(o)),
      ]);
      assert.equal(responses.filter((r) => r.statusCode === 201).length, 1);
      assert.equal(responses.filter((r) => r.statusCode === 409).length, 1);
      const newCollection = ok(
        responses.find((r) => r.statusCode === 201),
        201,
      );
      await db.query(
        "UPDATE sessions SET reauthenticated_at=now()-interval '10 minutes' WHERE user_id=$1",
        [ids.admin],
      );
      ok(await settle(newCollection.id, 60000, 60000), 403);
      ok(await people.admin.send("/auth/reauthenticate", "POST", { password }));
      ok(await settle(newCollection.id, 60000, 60000), 201);
      // A rider who later becomes an Admin must never confirm their own historical cash.
      await db.query("UPDATE users SET role_id='owner' WHERE id=$1", [
        ids.rider,
      ]);
      ok(
        await people.rider.send(
          `/collections/${collection.id}/settlements`,
          "POST",
          {
            requestId: randomUUID(),
            amountPaise: 1,
            expectedOutstandingPaise: 1,
            confirmed: true,
          },
        ),
        403,
      );
      await db.query(
        "UPDATE users SET role_id='rider',status='suspended' WHERE id=$1",
        [ids.rider],
      );
      ok(await collect(o, payload(o)), 401);
      const audits = (
        await db.query(
          "SELECT * FROM audit_events WHERE event_type='rider.cash_received'",
        )
      ).rows;
      assert(audits.length >= 3);
    },
  );
});
