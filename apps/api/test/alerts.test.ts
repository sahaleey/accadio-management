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
  type Role,
} from "@accadio/contracts";

test("scope-safe order alerts and audited inscription amendments", async (t) => {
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
  const today = (
    await db.query(
      "SELECT to_char(now() AT TIME ZONE 'Asia/Kolkata','YYYY-MM-DD') AS day",
    )
  ).rows[0].day;
  const day = (offset: number) =>
    new Date(Date.parse(today + "T00:00:00Z") + offset * 86400000)
      .toISOString()
      .slice(0, 10);
  async function seed(
    status = "ready",
    offset = 4,
    foreignBranch = false,
    design = false,
  ) {
    const unit = foreignBranch ? foreign : own;
    const o = ok(
      await people.owner.send("/orders", "POST", {
        requestId: randomUUID(),
        draft: {
          ...emptyBooking(),
          type: "delivery",
          brandId: unit.brand_id,
          bookingBranchId: unit.branch_id,
          fulfilmentBranchId: unit.factory_id,
          customerName: "PRIVATE CUSTOMER " + randomUUID(),
          recipientPhone: "9876543210",
          deliveryAddress: "PRIVATE ADDRESS",
          internalNotes: "PRIVATE FINANCE",
          dueDate: day(offset),
          dueTime: "12:00",
          designOrder: design,
          lines: [
            {
              ...newCakeLine(),
              flavour: "Vanilla",
              weightLabel: "1 kg",
              quantity: 1,
              unitPricePaise: 10000,
              inscription: "Old text",
            },
            {
              ...newCakeLine(),
              flavour: "Berry",
              weightLabel: "2 kg",
              quantity: 1,
              unitPricePaise: 20000,
              inscription: "Other cake",
            },
          ],
        },
      }),
      201,
    );
    await db.query(
      "UPDATE orders SET status=$1,submitted_by=$2,submitted_at=now(),accepted_by=CASE WHEN $1='submitted' THEN NULL ELSE $3::uuid END,accepted_at=CASE WHEN $1='submitted' THEN NULL ELSE now() END WHERE id=$4",
      [status, ids.owner, ids.maker, o.id],
    );
    return ok(await people.owner.send("/orders/" + o.id));
  }
  const inbox = (who: string, query = "") =>
    people[who].send("/alerts" + query);
  const a = await seed(),
    b = await seed("ready", 4, true),
    design = await seed("submitted", 2, false, true),
    near = await seed("submitted", 1, false, true),
    late = await seed("preparing", -1);
  await t.test(
    "role and branch boundaries with minimal per-order payloads and IST reminders",
    async () => {
      ok(await client().send("/alerts"), 401);
      const owner = ok(await inbox("owner")),
        branch = ok(await inbox("branch.admin")),
        factory = ok(await inbox("factory.admin")),
        production = ok(await inbox("maker"));
      assert.equal(
        owner.alerts.filter((r: any) => r.kind === "ready").length,
        2,
      );
      assert.equal(
        branch.alerts.filter((r: any) => r.kind === "ready").length,
        1,
      );
      assert.equal(
        factory.alerts.filter((r: any) => r.kind === "ready").length,
        2,
      );
      assert(!branch.alerts.some((r: any) => r.orderId === b.id));
      assert(
        production.alerts.every(
          (r: any) => r.kind !== "ready" && r.kind !== "cash",
        ),
      );
      assert(
        owner.alerts.some(
          (r: any) => r.kind === "design" && r.orderId === design.id,
        ),
      );
      assert(
        !owner.alerts.some(
          (r: any) => r.kind === "design" && r.orderId === near.id,
        ),
      );
      assert(
        owner.alerts.some(
          (r: any) => r.kind === "overdue" && r.orderId === late.id,
        ),
      );
      assert.equal(owner.today, today);
      for (const secret of [
        "PRIVATE CUSTOMER",
        "PRIVATE ADDRESS",
        "PRIVATE FINANCE",
        "amountPaise",
        "unitPrice",
      ])
        assert(!JSON.stringify(production).includes(secret));
      ok(await inbox("owner", "?page=0"), 422);
      ok(await inbox("owner", "?kind=unknown"), 422);
    },
  );
  let readyId = ok(await inbox("owner")).alerts.find(
    (r: any) => r.orderId === a.id && r.kind === "ready",
  ).id;
  await t.test(
    "polling is read-only and per-user concurrent acknowledgements are repeat-safe",
    async () => {
      const before = JSON.stringify(
          (await db.query("SELECT * FROM orders ORDER BY id")).rows,
        ),
        events = (await db.query("SELECT count(*) FROM order_events")).rows[0]
          .count;
      for (let i = 0; i < 3; i++) ok(await inbox("owner"));
      for (const result of await Promise.all([
        people.owner.send("/alerts/acknowledge", "POST", { alertId: readyId }),
        people.owner.send("/alerts/acknowledge", "POST", { alertId: readyId }),
      ]))
        ok(result);
      assert.equal(
        (await db.query("SELECT count(*) FROM order_alert_acknowledgements"))
          .rows[0].count,
        1,
      );
      assert(
        !ok(await inbox("owner")).alerts.some((r: any) => r.id === readyId),
      );
      assert(
        ok(await inbox("owner", "?view=all")).alerts.some(
          (r: any) => r.id === readyId && r.acknowledgedAt,
        ),
      );
      assert(
        ok(await inbox("branch.admin")).alerts.some(
          (r: any) => r.id === readyId,
        ),
      );
      ok(
        await people["foreign.admin"].send("/alerts/acknowledge", "POST", {
          alertId: readyId,
        }),
        404,
      );
      ok(
        await people.owner.send("/alerts/acknowledge", "POST", {
          alertId: "bad",
        }),
        422,
      );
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
    "resolved alerts disappear and a fresh release occurrence gets a new identity",
    async () => {
      await db.query("UPDATE orders SET status='verified' WHERE id=$1", [a.id]);
      assert(
        !ok(await inbox("owner", "?view=all")).alerts.some(
          (r: any) => r.id === readyId,
        ),
      );
      ok(
        await people.owner.send("/alerts/acknowledge", "POST", {
          alertId: readyId,
        }),
        404,
      );
      await db.query("UPDATE orders SET status='ready' WHERE id=$1", [a.id]);
      await db.query(
        "INSERT INTO order_events(id,order_id,actor_id,action,revision,resulting_version,note) VALUES($1,$2,$3,'production_released',1,1,'Reworked line released')",
        [randomUUID(), a.id, ids.maker],
      );
      const fresh = ok(await inbox("owner")).alerts.find(
        (r: any) => r.orderId === a.id && r.kind === "ready",
      );
      assert(fresh);
      assert.notEqual(fresh.id, readyId);
    },
  );
  async function assignment(o: any, delivered = false, riderId = ids.rider) {
    const check = randomUUID(),
      id = randomUUID();
    await db.query(
      "INSERT INTO order_packing_checks(id,order_id,revision,checked_by,specification_checked,inscription_checked,packaging_checked,batches_checked,verified_by,verified_at) VALUES($1,$2,1,$3,true,true,true,true,$4,now())",
      [check, o.id, ids.packer, ids.verifier],
    );
    await db.query(
      "INSERT INTO order_dispatch_assignments(id,order_id,rider_id,assigned_by,revision,packing_check_id,vehicle,collectible_paise,recipient_checked,transport_checked,custody_by,custody_at,received_from,trip_started_at,arrived_at,delivered_at,receiver_name) VALUES($1,$2,$3,$4,1,$5,'TEST',0,true,true,$6,$7,$8,$7,$7,$7,$9)",
      [
        id,
        o.id,
        riderId,
        ids.packer,
        check,
        delivered ? riderId : null,
        delivered ? day(-3) + "T12:00:00+05:30" : null,
        delivered ? "Packing" : null,
        delivered ? "Customer" : null,
      ],
    );
    return id;
  }
  await t.test(
    "failed delivery alerts are owned; overdue cash uses delivery age and actual unsettled cash",
    async () => {
      const failed = await seed("failed"),
        assigned = await assignment(failed);
      assert(assigned);
      const ownRider = ok(await inbox("rider"));
      assert(
        ownRider.alerts.some(
          (r: any) => r.orderId === failed.id && r.kind === "failed",
        ),
      );
      assert(
        !ok(await inbox("other.rider")).alerts.some(
          (r: any) => r.orderId === failed.id,
        ),
      );
      assert(
        !ok(await inbox("maker")).alerts.some((r: any) => r.kind === "failed"),
      );
      const delivered = await seed("delivered", -3),
        assignmentId = await assignment(delivered, true),
        receipt = randomUUID(),
        collection = randomUUID();
      await db.query(
        "INSERT INTO order_receipts(id,order_id,method,amount_paise,reference,reported_by) VALUES($1,$2,'cash',10000,'Cash report',$3)",
        [receipt, delivered.id, ids.rider],
      );
      await db.query(
        "INSERT INTO rider_collections(id,order_id,assignment_id,rider_id,receipt_id,request_id,payload_hash) VALUES($1,$2,$3,$4,$5,$6,$7)",
        [
          collection,
          delivered.id,
          assignmentId,
          ids.rider,
          receipt,
          randomUUID(),
          "test",
        ],
      );
      assert(
        ok(await inbox("branch.admin")).alerts.some(
          (r: any) => r.orderId === delivered.id && r.kind === "cash",
        ),
      );
      assert(
        !ok(await inbox("foreign.admin")).alerts.some(
          (r: any) => r.orderId === delivered.id,
        ),
      );
      assert(
        !ok(await inbox("packer")).alerts.some((r: any) => r.kind === "cash"),
      );
      await db.query(
        "INSERT INTO rider_cash_settlements(id,collection_id,received_by,amount_paise,request_id,payload_hash) VALUES($1,$2,$3,4000,$4,$5)",
        [randomUUID(), collection, ids.owner, randomUUID(), "partial"],
      );
      assert(
        ok(await inbox("owner")).alerts.some(
          (r: any) => r.orderId === delivered.id && r.kind === "cash",
        ),
      );
      await db.query(
        "INSERT INTO rider_cash_settlements(id,collection_id,received_by,amount_paise,request_id,payload_hash) VALUES($1,$2,$3,6000,$4,$5)",
        [randomUUID(), collection, ids.owner, randomUUID(), "rest"],
      );
      assert(
        !ok(await inbox("owner", "?view=all")).alerts.some(
          (r: any) => r.orderId === delivered.id && r.kind === "cash",
        ),
      );
    },
  );
  await t.test("pagination and filtered totals remain scoped", async () => {
    for (let i = 0; i < 22; i++) await seed("submitted", -1, true);
    const first = ok(await inbox("owner", "?kind=overdue")),
      second = ok(await inbox("owner", "?kind=overdue&page=2"));
    assert.equal(first.alerts.length, 20);
    assert.equal(first.total, 23);
    assert.equal(second.alerts.length, 3);
    assert(
      !second.alerts.some((r: any) =>
        first.alerts.some((a: any) => a.id === r.id),
      ),
    );
    assert.equal(ok(await inbox("branch.admin", "?kind=overdue")).total, 1);
  });
  let amended: any, originalNumbers: any;
  await t.test(
    "inscription changes preserve unchanged work, invalidate verification, retain history and stable document numbers",
    async () => {
      amended = await seed("verified");
      for (const l of amended.lines)
        await db.query(
          "INSERT INTO order_production_lines(line_id,order_id,state,assignee_id,assigned_by,assigned_at,batch,ingredients,maker_id,released_at,released_revision,specification_checked,inscription_checked,finish_checked) VALUES($1,$2,'released',$3,$4,now(),'BATCH','INGREDIENTS',$3,now(),1,true,true,true)",
          [l.id, amended.id, ids.maker, ids.owner],
        );
      await assignment(amended);
      await db.query(
        "UPDATE order_dispatch_assignments SET ended_at=now(),ended_by=$2,end_reason='Withdrawn' WHERE order_id=$1",
        [amended.id, ids.owner],
      );
      await db.query(
        "INSERT INTO order_documents(order_id,issued_revision) VALUES($1,1)",
        [amended.id],
      );
      originalNumbers = (
        await db.query("SELECT * FROM order_documents WHERE order_id=$1", [
          amended.id,
        ])
      ).rows[0];
      const payload = {
        requestId: randomUUID(),
        expectedVersion: amended.version,
        lineId: amended.lines[0].id,
        inscription: "ജന്മദിനാശംസകൾ <script>unsafe()</script>",
        reason: "Customer corrected exact spelling",
      };
      ok(
        await people["foreign.admin"].send(
          `/orders/${amended.id}/production/amend-inscription`,
          "POST",
          payload,
        ),
        404,
      );
      ok(
        await people.maker.send(
          `/orders/${amended.id}/production/amend-inscription`,
          "POST",
          payload,
        ),
        403,
      );
      amended = ok(
        await people["branch.admin"].send(
          `/orders/${amended.id}/production/amend-inscription`,
          "POST",
          payload,
        ),
      );
      assert.equal(amended.revision, 2);
      assert.equal(amended.status, "preparing");
      assert.equal(amended.production.pendingAckRevision, 2);
      assert.equal(amended.production.amendments[0].oldInscription, "Old text");
      assert.equal(
        amended.production.amendments[0].newInscription,
        payload.inscription,
      );
      assert.equal(amended.production.lines[0].state, "in_progress");
      assert.equal(amended.production.lines[1].releasedRevision, 2);
      assert(amended.packing.checks.every((c: any) => c.invalidatedAt));
      assert.equal(
        ok(
          await people["branch.admin"].send(
            `/orders/${amended.id}/production/amend-inscription`,
            "POST",
            payload,
          ),
        ).revision,
        2,
      );
      ok(
        await people["branch.admin"].send(
          `/orders/${amended.id}/production/amend-inscription`,
          "POST",
          { ...payload, reason: "Different replay" },
        ),
        409,
      );
      ok(
        await people.owner.send(`/orders/${amended.id}/documents/invoice`),
        409,
      );
      assert(
        ok(await inbox("maker")).alerts.some(
          (r: any) => r.orderId === amended.id && r.kind === "revision",
        ),
      );
      assert(
        !ok(await inbox("packer")).alerts.some(
          (r: any) => r.kind === "revision",
        ),
      );
      const release = {
        requestId: randomUUID(),
        expectedVersion: amended.version,
        lineId: amended.lines[0].id,
        batch: "BATCH-NEW",
        ingredients: "INGREDIENTS",
        specificationChecked: true,
        inscriptionChecked: true,
        finishChecked: true,
      };
      ok(
        await people.maker.send(
          `/orders/${amended.id}/production/release`,
          "POST",
          release,
        ),
        409,
      );
      const alert = ok(await inbox("maker")).alerts.find(
        (r: any) => r.orderId === amended.id && r.kind === "revision",
      );
      ok(
        await people.maker.send("/alerts/acknowledge", "POST", {
          alertId: alert.id,
        }),
      );
      assert.equal(
        (
          await db.query(
            "SELECT pending_ack_revision FROM orders WHERE id=$1",
            [amended.id],
          )
        ).rows[0].pending_ack_revision,
        2,
      );
      ok(
        await people.owner.send(
          `/orders/${amended.id}/production/ack-revision`,
          "POST",
          {
            requestId: randomUUID(),
            expectedVersion: amended.version,
            reviewed: true,
          },
        ),
        403,
      );
      amended = ok(
        await people.maker.send(
          `/orders/${amended.id}/production/ack-revision`,
          "POST",
          {
            requestId: randomUUID(),
            expectedVersion: amended.version,
            reviewed: true,
          },
        ),
      );
      assert.equal(amended.production.pendingAckRevision, null);
      assert.equal(amended.production.amendments[0].acknowledgedBy, "maker");
      assert(
        !ok(await inbox("maker", "?view=all")).alerts.some(
          (r: any) => r.orderId === amended.id && r.kind === "revision",
        ),
      );
      amended = ok(
        await people.maker.send(
          `/orders/${amended.id}/production/release`,
          "POST",
          {
            ...release,
            requestId: randomUUID(),
            expectedVersion: amended.version,
          },
        ),
      );
      assert.equal(amended.status, "ready");
      const flags = {
        specificationChecked: true,
        inscriptionChecked: true,
        packagingChecked: true,
        batchesChecked: true,
      };
      amended = ok(
        await people.packer.send(
          `/orders/${amended.id}/packing/check`,
          "POST",
          {
            requestId: randomUUID(),
            expectedVersion: amended.version,
            ...flags,
          },
        ),
      );
      amended = ok(
        await people.verifier.send(
          `/orders/${amended.id}/packing/verify`,
          "POST",
          {
            requestId: randomUUID(),
            expectedVersion: amended.version,
            checkId: amended.packing.checks.find((c: any) => !c.invalidatedAt)
              .id,
            ...flags,
          },
        ),
      );
      const invoice = ok(
        await people.owner.send(`/orders/${amended.id}/documents/invoice`),
      );
      assert.equal(invoice.number, originalNumbers.invoice_number);
      assert.equal(invoice.revision, 2);
      assert.equal(
        (
          await db.query(
            "SELECT count(*) FROM order_revisions WHERE order_id=$1",
            [amended.id],
          )
        ).rows[0].count,
        1,
      );
    },
  );
  await t.test(
    "competing amendments serialize; dispatch, stale writes and custody history cannot bypass the amendment gate",
    async () => {
      const version = amended.version,
        payload = {
          requestId: randomUUID(),
          expectedVersion: version,
          lineId: amended.lines[0].id,
          inscription: "Third text",
          reason: "Customer correction",
        };
      const responses = await Promise.all([
        people.owner.send(
          `/orders/${amended.id}/production/amend-inscription`,
          "POST",
          payload,
        ),
        people["branch.admin"].send(
          `/orders/${amended.id}/production/amend-inscription`,
          "POST",
          {
            ...payload,
            requestId: randomUUID(),
            inscription: "Competing correction",
          },
        ),
      ]);
      assert.deepEqual(responses.map((r) => r.statusCode).sort(), [200, 409]);
      assert.equal(
        (
          await db.query("SELECT revision FROM orders WHERE id=$1", [
            amended.id,
          ])
        ).rows[0].revision,
        3,
      );
      const blocked = await seed("assigned");
      await assignment(blocked);
      ok(
        await people.owner.send(
          `/orders/${blocked.id}/production/amend-inscription`,
          "POST",
          {
            ...payload,
            requestId: randomUUID(),
            expectedVersion: blocked.version,
            lineId: blocked.lines[0].id,
          },
        ),
        409,
      );
      const disabled = await seed("ready");
      await db.query("UPDATE users SET status='suspended' WHERE id=$1", [
        ids["foreign.admin"],
      ]);
      ok(await inbox("foreign.admin"), 401);
      assert(disabled.id);
    },
  );
});
