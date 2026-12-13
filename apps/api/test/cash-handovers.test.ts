import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { database, migrate } from "@accadio/database";
import { createApp } from "../src/app.js";
import { provision } from "../src/service.js";
import { passwordHash } from "../src/security.js";
import { emptyBooking, newCakeLine, type Role } from "@accadio/contracts";

test("pending Rider cash handovers and independent receipt confirmation", async (t) => {
  const db = await database();
  await migrate(db);
  const origin = "http://localhost:3000",
    app = await createApp(db, { origin });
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
  async function fixture(other = false, method = "cash") {
    const unit = other ? foreign : own;
    const o = ok(
      await people.owner.send("/orders", "POST", {
        requestId: randomUUID(),
        draft: {
          ...emptyBooking(),
          type: "delivery",
          brandId: unit.brand_id,
          bookingBranchId: unit.branch_id,
          fulfilmentBranchId: unit.factory_id,
          customerName: "Handover " + randomUUID(),
          recipientPhone: "9876543210",
          deliveryAddress: "Private address",
          lines: [
            {
              ...newCakeLine(),
              flavour: "Vanilla",
              quantity: 1,
              unitPricePaise: 100000,
              weightLabel: "1 kg",
            },
          ],
        },
      }),
      201,
    );
    await db.query(
      "UPDATE orders SET status='picked_up',due_at=now(),submitted_by=$2,submitted_at=now(),accepted_by=$3,accepted_at=now() WHERE id=$1",
      [o.id, ids.owner, ids.maker],
    );
    const check = randomUUID(),
      assignment = randomUUID(),
      receipt = randomUUID(),
      collection = randomUUID();
    await db.query(
      "INSERT INTO order_packing_checks(id,order_id,revision,checked_by,specification_checked,inscription_checked,packaging_checked,batches_checked,verified_by,verified_at) VALUES($1,$2,1,$3,true,true,true,true,$4,now())",
      [check, o.id, ids.packer, ids.verifier],
    );
    await db.query(
      "INSERT INTO order_dispatch_assignments(id,order_id,rider_id,assigned_by,revision,packing_check_id,vehicle,collectible_paise,recipient_checked,transport_checked,custody_by,custody_at,received_from) VALUES($1,$2,$3,$4,1,$5,'Test',100000,true,true,$3,now(),'Packing')",
      [assignment, o.id, ids.rider, ids.owner, check],
    );
    await db.query(
      "INSERT INTO order_receipts(id,order_id,method,amount_paise,reference,reported_by) VALUES($1,$2,$3,100000,$4,$5)",
      [receipt, o.id, method, randomUUID(), ids.rider],
    );
    await db.query(
      "INSERT INTO rider_collections(id,order_id,assignment_id,rider_id,receipt_id,request_id,payload_hash) VALUES($1,$2,$3,$4,$5,$6,$7)",
      [
        collection,
        o.id,
        assignment,
        ids.rider,
        receipt,
        randomUUID(),
        "fixture",
      ],
    );
    return { id: o.id, collection, receipt };
  }
  const ledger = (name: string) => people[name].send("/collections");
  const report = (o: any, amount = 60000, available = 100000, extra = {}) => ({
    requestId: randomUUID(),
    amountPaise: amount,
    expectedAvailablePaise: available,
    confirmed: true,
    notes: "Cash offered at receiving branch",
    ...extra,
  });
  const propose = (who: string, o: any, input = report(o)) =>
    people[who].send(`/collections/${o.collection}/handovers`, "POST", input);
  const review = (who: string, o: any, p: string, input: any) =>
    people[who].send(
      `/collections/${o.collection}/handovers/${p}/review`,
      "POST",
      input,
    );
  const confirm = (received = 40000, outstanding = 100000, extra = {}) => ({
    requestId: randomUUID(),
    expectedVersion: 1,
    action: "confirm",
    amountPaise: received,
    expectedOutstandingPaise: outstanding,
    confirmed: true,
    notes: "Counted partial cash; remaining cash not received",
    ...extra,
  });
  const settle = (
    who: string,
    o: any,
    amount = 100000,
    outstanding = 100000,
    extra = {},
  ) =>
    people[who].send(`/collections/${o.collection}/settlements`, "POST", {
      requestId: randomUUID(),
      amountPaise: amount,
      expectedOutstandingPaise: outstanding,
      confirmed: true,
      notes: "Actual cash received",
      ...extra,
    });
  let main: any, pending: string;
  await t.test(
    "pending reports reserve availability without changing cash received, payment verification or fulfilment",
    async () => {
      main = await fixture();
      const input = report(main);
      pending = ok(await propose("rider", main, input), 201).id;
      assert.equal(ok(await propose("rider", main, input), 201).id, pending);
      ok(await propose("rider", main, { ...input, amountPaise: 50000 }), 409);
      const l = ok(await ledger("branch.admin")),
        c = l.collections.find((c: any) => c.id === main.collection);
      assert.equal(l.totals.cashPendingHandover, 60000);
      assert.equal(l.totals.cashReceived, 0);
      assert.equal(l.totals.cashOutstanding, 100000);
      assert.equal(c.availableHandoverPaise, 40000);
      assert.equal(c.handovers.length, 1);
      assert.equal(c.handovers[0].status, "pending");
      const o = ok(await people.owner.send("/orders/" + main.id));
      assert.equal(o.money.verified, 0);
      assert.equal(o.money.pending, 100000);
      assert.equal(o.status, "picked_up");
      ok(await settle("branch.admin", main), 409);
      ok(await propose("rider", main, report(main, 50000, 40000)), 409);
      ok(await propose("rider", main, report(main, 20000, 100000)), 409);
    },
  );
  await t.test(
    "own-Rider and receiving-branch boundaries protect reports, reviews, totals and pending filters",
    async () => {
      for (const who of ["owner", "packer", "maker", "branch.admin"])
        ok(await propose(who, main), 403);
      ok(await propose("other.rider", main), 404);
      assert.equal(
        ok(await ledger("other.rider")).totals.cashPendingHandover,
        0,
      );
      assert.equal(
        ok(await ledger("foreign.admin")).totals.cashPendingHandover,
        0,
      );
      ok(await review("foreign.admin", main, pending, confirm()), 404);
      ok(await review("rider", main, pending, confirm()), 403);
      ok(await review("packer", main, pending, confirm()), 403);
      assert.equal(
        ok(await people["branch.admin"].send("/collections?status=handover"))
          .collections.length,
        1,
      );
      assert.equal(
        ok(await people["foreign.admin"].send("/collections?status=handover"))
          .collections.length,
        0,
      );
    },
  );
  await t.test(
    "partial independent confirmation creates one actual settlement and leaves all unreceived cash owed",
    async () => {
      const input = confirm();
      ok(
        await review(
          "branch.admin",
          main,
          pending,
          confirm(40000, 100000, { notes: "" }),
        ),
        422,
      );
      ok(await review("branch.admin", main, pending, confirm(70000)), 409);
      const results = await Promise.all([
        review("branch.admin", main, pending, input),
        review("branch.admin", main, pending, input),
      ]);
      for (const r of results) ok(r);
      ok(
        await review("branch.admin", main, pending, {
          ...input,
          amountPaise: 30000,
        }),
        409,
      );
      const l = ok(await ledger("owner")),
        c = l.collections.find((c: any) => c.id === main.collection);
      assert.equal(c.settledPaise, 40000);
      assert.equal(c.outstandingPaise, 60000);
      assert.equal(c.pendingHandoverPaise, 0);
      assert.equal(c.availableHandoverPaise, 60000);
      assert.equal(c.handovers[0].receivedPaise, 40000);
      assert.equal(c.handovers[0].reviewerName, "branch.admin");
      assert.equal(c.settlements.length, 1);
      assert.equal(
        (
          await db.query("SELECT status FROM order_receipts WHERE id=$1", [
            main.receipt,
          ])
        ).rows[0].status,
        "pending",
      );
      assert.equal(
        (
          await db.query(
            "SELECT count(*) FROM rider_cash_settlements WHERE collection_id=$1",
            [main.collection],
          )
        ).rows[0].count,
        1,
      );
    },
  );
  await t.test(
    "rejection and rider cancellation release reservations without erasing physical liability",
    async () => {
      const first = ok(
        await propose("rider", main, report(main, 20000, 60000)),
        201,
      ).id;
      const reject = {
        requestId: randomUUID(),
        expectedVersion: 1,
        action: "reject",
        notes: "No cash received at this desk",
      };
      ok(await review("owner", main, first, reject));
      ok(await review("owner", main, first, reject));
      const second = ok(
        await propose("rider", main, report(main, 20000, 60000)),
        201,
      ).id;
      const cancel = {
        requestId: randomUUID(),
        expectedVersion: 1,
        action: "cancel",
        notes: "Wrong reported amount; will report a corrected handover",
      };
      ok(await review("other.rider", main, second, cancel), 404);
      ok(await review("rider", main, second, cancel));
      ok(await review("rider", main, second, cancel));
      const c = ok(await ledger("rider")).collections.find(
        (c: any) => c.id === main.collection,
      );
      assert.equal(c.pendingHandoverPaise, 0);
      assert.equal(c.outstandingPaise, 60000);
      assert.equal(c.settledPaise, 40000);
      assert(c.handovers.some((h: any) => h.status === "cancelled"));
      assert(c.handovers.some((h: any) => h.status === "rejected"));
      await db.query(
        "UPDATE order_receipts SET status='rejected',reviewed_by=$2,reviewed_at=now(),rejection_reason='Receipt unverified' WHERE id=$1",
        [main.receipt, ids.owner],
      );
      assert.equal(
        ok(await ledger("rider")).collections.find(
          (c: any) => c.id === main.collection,
        ).outstandingPaise,
        60000,
      );
      assert(
        ok(await propose("rider", main, report(main, 10000, 60000)), 201).id,
      );
    },
  );
  await t.test(
    "simultaneous reports, competing receivers and direct receipts cannot consume reserved cash twice",
    async () => {
      const o = await fixture(),
        a = report(o, 80000),
        b = report(o, 80000);
      const reports = await Promise.all([
        propose("rider", o, a),
        propose("rider", o, b),
      ]);
      assert.deepEqual(reports.map((r) => r.statusCode).sort(), [201, 409]);
      const id = reports.find((r) => r.statusCode === 201)!.json().id;
      ok(await settle("owner", o, 20000), 201);
      ok(await review("owner", o, id, confirm(80000, 100000)), 409);
      const results = await Promise.all([
        review("owner", o, id, confirm(80000, 80000, { notes: "" })),
        review("branch.admin", o, id, confirm(80000, 80000, { notes: "" })),
      ]);
      assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 409]);
      const row = ok(await ledger("owner")).collections.find(
        (c: any) => c.id === o.collection,
      );
      assert.equal(row.settledPaise, 100000);
      assert.equal(row.outstandingPaise, 0);
      assert.equal(row.pendingHandoverPaise, 0);
    },
  );
  await t.test(
    "digital reports are not cash, fresh authentication is required, and shared request IDs cannot cross decisions",
    async () => {
      const digital = await fixture(false, "upi");
      ok(await propose("rider", digital), 409);
      const o = await fixture(),
        p = ok(await propose("rider", o), 201).id;
      const input = confirm(60000, 100000, { notes: "" });
      ok(await review("owner", o, p, input));
      const next = ok(
        await propose("rider", o, report(o, 40000, 40000)),
        201,
      ).id;
      ok(
        await review("owner", o, next, {
          ...input,
          amountPaise: 40000,
          expectedOutstandingPaise: 40000,
        }),
        409,
      );
      await db.query(
        "UPDATE sessions SET reauthenticated_at=now()-interval '1 hour' WHERE user_id=$1",
        [ids["branch.admin"]],
      );
      ok(
        await review(
          "branch.admin",
          o,
          next,
          confirm(40000, 40000, { notes: "" }),
        ),
        403,
      );
      await db.query("UPDATE users SET role_id='admin' WHERE id=$1", [
        ids.rider,
      ]);
      const self = await review(
        "rider",
        o,
        next,
        confirm(40000, 40000, { notes: "" }),
      );
      ok(self, 403);
      assert.equal(self.json().code, "INDEPENDENT_RECEIVER_REQUIRED");
      await db.query("UPDATE users SET role_id='rider' WHERE id=$1", [
        ids.rider,
      ]);
    },
  );
});
