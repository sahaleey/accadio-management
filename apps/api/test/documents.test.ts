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
  safeDestination,
  type Role,
} from "@accadio/contracts";
import sharp from "sharp";
import { createRequire } from "node:module";
const jsQR: typeof import("jsqr").default = createRequire(import.meta.url)(
  "jsqr",
);

test("numbered documents, privacy, revision gates and authenticated handover QR", async (t) => {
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
  const draft = {
    ...emptyBooking(),
    brandId: own.brand_id,
    bookingBranchId: own.branch_id,
    fulfilmentBranchId: own.factory_id,
    customerName: "Customer <img src=x onerror=alert(1)>",
    customerPhone: "9876543210",
    recipientName: "Receiver Test",
    recipientPhone: "9876543210",
    deliveryAddress: "Customer destination",
    deliveryNotes: "Ring once",
    internalNotes: "PRIVATE-FINANCE-SECRET",
    deliveryChargePaise: 2500,
    discountPaise: 1000,
    dueDate: "2026-12-30",
    dueTime: "14:30",
    lines: [
      {
        ...newCakeLine(),
        quantity: 2,
        flavour: "Vanilla",
        weightLabel: "1 kg",
        unitPricePaise: 45025,
        inscription: "ജന്മദിനാശംസകൾ <script>bad()</script>",
        designNotes: "INTERNAL-DESIGN-MARKER",
        packaging: "Cake box",
      },
    ],
  };
  let order = ok(
      await people.owner.send("/orders", "POST", {
        requestId: randomUUID(),
        draft,
      }),
      201,
    ),
    invoice: any,
    packing: any,
    checkId: string;
  const docs = (who: string, kind = "invoice") =>
    people[who].send(`/orders/${order.id}/documents/${kind}`);
  await t.test(
    "no document before verification, no anonymous access or forbidden staff leakage",
    async () => {
      ok(await client().send(`/orders/${order.id}/documents/invoice`), 401);
      ok(await docs("owner"), 409);
      for (const who of ["maker", "rider"]) {
        ok(await docs(who), 403);
        ok(await docs(who, "packing"), 403);
      }
      ok(await docs("foreign.admin"), 404);
      ok(await people.owner.send(`/orders/${order.id}/documents/invalid`), 422);
    },
  );
  async function readyCheck(revision: number) {
    await db.query(
      "UPDATE orders SET status='ready',due_at=now(),submitted_by=$2,submitted_at=now(),accepted_by=$2,accepted_at=now(),packing_hold_reason=NULL,packing_held_by=NULL,packing_held_at=NULL WHERE id=$1",
      [order.id, ids.owner],
    );
    await db.query(
      "INSERT INTO order_production_lines(line_id,order_id,state,assignee_id,assigned_by,assigned_at,batch,ingredients,maker_id,released_at,released_revision,specification_checked,inscription_checked,finish_checked) VALUES($1,$2,'released',$3,$4,now(),'BATCH-INTERNAL-007','INGREDIENT-LOT-SECRET',$3,now(),$5,true,true,true) ON CONFLICT(line_id) DO UPDATE SET state='released',maker_id=$3,released_at=now(),released_revision=$5,specification_checked=true,inscription_checked=true,finish_checked=true",
      [order.lines[0].id, order.id, ids.maker, ids.owner, revision],
    );
    checkId = randomUUID();
    await db.query(
      "INSERT INTO order_packing_checks(id,order_id,revision,checked_by,specification_checked,inscription_checked,packaging_checked,batches_checked) VALUES($1,$2,$3,$4,true,true,true,true)",
      [checkId, order.id, revision, ids.packer],
    );
  }
  const verify = async () => {
    const row = (
      await db.query("SELECT version FROM orders WHERE id=$1", [order.id])
    ).rows[0];
    return people.verifier.send(`/orders/${order.id}/packing/verify`, "POST", {
      requestId: randomUUID(),
      expectedVersion: row.version,
      checkId,
      specificationChecked: true,
      inscriptionChecked: true,
      packagingChecked: true,
      batchesChecked: true,
    });
  };
  await t.test(
    "independent verification atomically issues a stable pair; repeated reads are read-only",
    async () => {
      await readyCheck(1);
      order = ok(await verify());
      invoice = ok(await docs("owner"));
      packing = ok(await docs("packer", "packing"));
      assert.match(invoice.number, /^INV-\d{4}-\d{6,}$/);
      assert.match(packing.number, /^PK-\d{4}-\d{6,}$/);
      assert.notEqual(invoice.number, packing.number);
      assert.equal(invoice.money.subtotalPaise, 90050);
      assert.equal(invoice.money.totalPaise, 91550);
      assert.equal(invoice.money.duePaise, 91550);
      assert.equal(invoice.lines[0].amountPaise, 90050);
      const text = JSON.stringify(invoice);
      for (const marker of [
        "BATCH-INTERNAL",
        "INGREDIENT-LOT",
        "PRIVATE-FINANCE",
        "INTERNAL-DESIGN",
        "handoverUrl",
        "qrSvgDataUrl",
        "inscription",
      ])
        assert(!text.includes(marker));
      assert.equal(packing.lines[0].batch, "BATCH-INTERNAL-007");
      assert.equal(packing.lines[0].inscription, draft.lines[0].inscription);
      for (const marker of [
        "unitPrice",
        "amountPaise",
        "totalPaise",
        "PRIVATE-FINANCE",
        "INGREDIENT-LOT",
      ])
        assert(!JSON.stringify(packing).includes(marker));
      assert.equal(ok(await docs("branch.admin")).number, invoice.number);
      assert.equal(
        ok(await docs("factory.admin", "packing")).number,
        packing.number,
      );
      const before = (await db.query("SELECT count(*) FROM order_events"))
        .rows[0].count;
      for (let i = 0; i < 3; i++)
        assert.equal(ok(await docs("owner")).number, invoice.number);
      assert.equal(
        (await db.query("SELECT count(*) FROM order_documents")).rows[0].count,
        1,
      );
      assert.equal(
        (await db.query("SELECT count(*) FROM order_events")).rows[0].count,
        before,
      );
    },
  );
  await t.test(
    "packing QR decodes to an origin-controlled link without credentials",
    async () => {
      const svg = Buffer.from(packing.qrSvgDataUrl.split(",")[1], "base64");
      const { data, info } = await sharp(svg)
        .resize(700, 700)
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      const decoded = jsQR(
        new Uint8ClampedArray(data),
        info.width,
        info.height,
      );
      assert(decoded);
      assert.equal(decoded.data, origin + "/handover/" + order.id);
      assert.equal(new URL(decoded.data).search, "");
      assert.equal(packing.handoverUrl, decoded.data);
      assert(!JSON.stringify(invoice).includes("/handover/"));
    },
  );
  await t.test(
    "QR entry authorizes each role, does not change custody, and survives sign-in safely",
    async () => {
      const endpoint = `/orders/${order.id}/handover-link`;
      ok(await client().send(endpoint), 401);
      ok(await people["foreign.admin"].send(endpoint), 404);
      assert.equal(
        ok(await people["branch.admin"].send(endpoint)).path,
        "/admin/orders/" + order.id,
      );
      assert.equal(
        ok(await people.maker.send(endpoint)).path,
        "/production/orders/" + order.id,
      );
      ok(await people.rider.send(endpoint), 404);
      const assignment = randomUUID();
      await db.query(
        "INSERT INTO order_dispatch_assignments(id,order_id,rider_id,assigned_by,revision,packing_check_id,vehicle,collectible_paise,recipient_checked,transport_checked) VALUES($1,$2,$3,$4,1,$5,'Test van',91550,true,true)",
        [assignment, order.id, ids.rider, ids.owner, checkId],
      );
      await db.query("UPDATE orders SET status='assigned' WHERE id=$1", [
        order.id,
      ]);
      assert.equal(
        ok(await people.rider.send(endpoint)).path,
        "/rider/deliveries/" + order.id,
      );
      ok(await people["other.rider"].send(endpoint), 404);
      assert.equal(
        (
          await db.query(
            "SELECT custody_at FROM order_dispatch_assignments WHERE id=$1",
            [assignment],
          )
        ).rows[0].custody_at,
        null,
      );
      assert.equal(
        safeDestination("/handover/" + order.id, { role: "rider", scopes: [] }),
        "/handover/" + order.id,
      );
      assert.equal(
        safeDestination("//evil.invalid", { role: "rider", scopes: [] }),
        "/access-pending",
      );
      await db.query(
        "UPDATE order_dispatch_assignments SET ended_by=$2,ended_at=now(),end_reason='Withdrawn' WHERE id=$1",
        [assignment, ids.owner],
      );
      ok(await people.rider.send(endpoint), 404);
      await db.query("UPDATE orders SET status='verified' WHERE id=$1", [
        order.id,
      ]);
    },
  );
  await t.test(
    "payment summaries refresh without changing document numbers or marking delivery paid",
    async () => {
      const receipt = randomUUID();
      await db.query(
        "INSERT INTO order_receipts(id,order_id,method,amount_paise,reference,reported_by) VALUES($1,$2,'cash',25000,'test',$3)",
        [receipt, order.id, ids.packer],
      );
      let d = ok(await docs("owner"));
      assert.equal(d.number, invoice.number);
      assert.equal(d.money.pendingPaise, 25000);
      assert.equal(d.money.duePaise, 91550);
      await db.query(
        "UPDATE order_receipts SET status='verified',reviewed_by=$2,reviewed_at=now() WHERE id=$1",
        [receipt, ids.owner],
      );
      d = ok(await docs("owner"));
      assert.equal(d.money.verifiedPaise, 25000);
      assert.equal(d.money.duePaise, 66550);
      assert.equal(
        (await db.query("SELECT status FROM orders WHERE id=$1", [order.id]))
          .rows[0].status,
        "verified",
      );
    },
  );
  await t.test(
    "holds and stale revision releases block printing; re-verification keeps the pair stable",
    async () => {
      await db.query(
        "UPDATE order_packing_checks SET invalidated_by=$2,invalidated_at=now(),invalidation_reason='Rework' WHERE id=$1",
        [checkId, ids.owner],
      );
      await db.query(
        "UPDATE orders SET status='hold',packing_hold_reason='Rework',packing_held_by=$2,packing_held_at=now(),revision=revision+1 WHERE id=$1",
        [order.id, ids.owner],
      );
      ok(await docs("owner"), 409);
      ok(await docs("packer", "packing"), 409);
      await readyCheck(2);
      order = ok(await verify());
      const current = ok(await docs("owner"));
      assert.equal(current.revision, 2);
      assert.equal(current.number, invoice.number);
      assert.equal(ok(await docs("packer", "packing")).number, packing.number);
      await db.query(
        "UPDATE order_production_lines SET released_revision=1 WHERE order_id=$1",
        [order.id],
      );
      ok(await docs("owner"), 409);
      await db.query(
        "UPDATE order_production_lines SET released_revision=2 WHERE order_id=$1",
        [order.id],
      );
      await db.query("UPDATE users SET status='suspended' WHERE id=$1", [
        ids.packer,
      ]);
      ok(await docs("packer", "packing"), 401);
    },
  );
});
