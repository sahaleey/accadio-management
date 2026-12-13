import { mkdtemp, access } from "node:fs/promises";
import { pruneUnusedProofs } from "../src/proofs.js";
import { resolve } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { database, migrate } from "@accadio/database";
import { createApp } from "../src/app.js";
import { provision } from "../src/service.js";
import { passwordHash } from "../src/security.js";
import { emptyBooking, newCakeLine, type Role } from "@accadio/contracts";
import sharp from "sharp";

test("private handover photos and immutable linkage", async (t) => {
  const db = await database();
  await migrate(db);
  const origin = "http://localhost:3000",
    assetsRoot = await mkdtemp(resolve(".local/proofs-api-")),
    app = await createApp(db, {
      origin,
      assetsRoot,
      codeSecret: "ab".repeat(32),
    });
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
  const image = await sharp({
      create: { width: 120, height: 90, channels: 3, background: "#235b45" },
    })
      .png()
      .withMetadata()
      .toBuffer(),
    data = image.toString("base64");
  async function order(type = "pickup", other = false) {
    const unit = other ? foreign : own;
    const o = ok(
      await people.owner.send("/orders", "POST", {
        requestId: randomUUID(),
        draft: {
          ...emptyBooking(),
          type,
          brandId: unit.brand_id,
          bookingBranchId: unit.branch_id,
          fulfilmentBranchId: unit.factory_id,
          customerName: "Proof " + randomUUID(),
          recipientPhone: "9876543210",
          deliveryAddress: "Private delivery address",
          dueDate: "2026-12-30",
          dueTime: "12:00",
          lines: [
            {
              ...newCakeLine(),
              flavour: "Vanilla",
              quantity: 1,
              unitPricePaise: 10000,
              weightLabel: "1 kg",
            },
          ],
        },
      }),
      201,
    );
    await db.query(
      "UPDATE orders SET status='verified',submitted_by=$2,submitted_at=now(),accepted_by=$3,accepted_at=now() WHERE id=$1",
      [o.id, ids.owner, ids.maker],
    );
    await db.query(
      "INSERT INTO order_production_lines(line_id,order_id,state,assignee_id,assigned_by,assigned_at,batch,ingredients,maker_id,released_at,released_revision,specification_checked,inscription_checked,finish_checked) VALUES($1,$2,'released',$3,$4,now(),'BATCH','INGREDIENTS',$3,now(),1,true,true,true)",
      [o.lines[0].id, o.id, ids.maker, ids.owner],
    );
    const check = randomUUID();
    await db.query(
      "INSERT INTO order_packing_checks(id,order_id,revision,checked_by,specification_checked,inscription_checked,packaging_checked,batches_checked,verified_by,verified_at) VALUES($1,$2,1,$3,true,true,true,true,$4,now())",
      [check, o.id, ids.packer, ids.verifier],
    );
    return { ...o, check };
  }
  const counter = await order();
  const payload = (o: any) => ({
    requestId: randomUUID(),
    expectedVersion: o.version,
    mime: "image/png",
    data,
  });
  const upload = (who: string, o: any, p = payload(o), rider = false) =>
    people[who].send(
      `/${rider ? "deliveries" : "orders"}/${o.id}/proofs`,
      "POST",
      p,
    );
  let photo: any;
  await t.test(
    "image decoding, scope checks and repeat-safe staging without changing order or money",
    async () => {
      ok(
        await client().send(
          `/orders/${counter.id}/proofs`,
          "POST",
          payload(counter),
        ),
        401,
      );
      ok(await upload("maker", counter), 403);
      ok(await upload("foreign.admin", counter), 404);
      ok(await upload("rider", counter), 403);
      ok(
        await upload("owner", counter, {
          ...payload(counter),
          data: Buffer.from("<svg/>").toString("base64"),
        }),
        415,
      );
      ok(
        await upload("owner", counter, {
          ...payload(counter),
          mime: "image/jpeg",
        }),
        415,
      );
      const request = payload(counter);
      photo = ok(await upload("packer", counter, request));
      assert.equal(ok(await upload("packer", counter, request)).id, photo.id);
      ok(
        await upload("packer", counter, {
          ...request,
          data: Buffer.from("different").toString("base64"),
        }),
        415,
      );
      assert.equal(
        (await db.query("SELECT count(*) FROM handover_proofs")).rows[0].count,
        1,
      );
      assert.equal(photo.linkedAt, null);
      const current = ok(await people.owner.send("/orders/" + counter.id));
      assert.equal(current.version, counter.version);
      assert.equal(current.status, "verified");
      assert.equal(current.money.verified, 0);
      assert.equal(current.proofs.length, 0);
      const bytes = await people.packer.send(photo.url.replace("/api/v1", ""));
      ok(
        await people["foreign.admin"].send(photo.url.replace("/api/v1", "")),
        404,
      );
      ok(await people.maker.send(photo.url.replace("/api/v1", "")), 403);
      assert.equal(bytes.statusCode, 200);
      assert.match(bytes.headers["cache-control"], /no-store/);
      const meta = await sharp(bytes.rawPayload).metadata();
      assert.equal(meta.format, "webp");
      assert.equal(meta.exif, undefined);
      assert.equal(meta.icc, undefined);
    },
  );
  const handover = (o: any, proofId?: string) => ({
    requestId: randomUUID(),
    expectedVersion: o.version,
    receiverName: "Actual receiver",
    receiverCapacity: "customer",
    itemsChecked: true,
    packagingChecked: true,
    receiverConfirmed: true,
    ...(proofId ? { proofId } : {}),
  });
  await t.test(
    "only the uploader can atomically link fresh proof; counter handover replays do not duplicate it",
    async () => {
      const input = handover(counter, photo.id);
      ok(
        await people.owner.send(
          `/orders/${counter.id}/handover`,
          "POST",
          input,
        ),
        409,
      );
      const result = ok(
        await people.packer.send(
          `/orders/${counter.id}/handover`,
          "POST",
          input,
        ),
      );
      assert.equal(result.status, "delivered");
      assert.equal(result.proofs[0].id, photo.id);
      assert(result.proofs[0].linkedAt);
      assert.equal(result.money.verified, 0);
      assert.equal(
        ok(
          await people.packer.send(
            `/orders/${counter.id}/handover`,
            "POST",
            input,
          ),
        ).proofs.length,
        1,
      );
      ok(await upload("packer", { ...counter, version: result.version }), 409);
      assert.equal(
        ok(await people.maker.send("/orders/" + counter.id)).proofs.length,
        0,
      );
      assert.equal(
        (await people["branch.admin"].send(photo.url.replace("/api/v1", "")))
          .statusCode,
        200,
      );
      const other = await order();
      ok(
        await people.packer.send(
          `/orders/${other.id}/handover`,
          "POST",
          handover(other, photo.id),
        ),
        409,
      );
      assert.equal(
        ok(
          await people.packer.send(
            `/orders/${other.id}/handover`,
            "POST",
            handover(other),
          ),
        ).status,
        "delivered",
      );
    },
  );
  await t.test(
    "expired, stale-revision and wrong-state uploads cannot become handover records",
    async () => {
      const o = await order(),
        p = ok(await upload("packer", o));
      await db.query(
        "UPDATE handover_proofs SET created_at=now()-interval '2 days' WHERE id=$1",
        [p.id],
      );
      ok(
        await people.packer.send(
          `/orders/${o.id}/handover`,
          "POST",
          handover(o, p.id),
        ),
        409,
      );
      assert.equal(
        (
          await db.query("SELECT linked_at FROM handover_proofs WHERE id=$1", [
            p.id,
          ])
        ).rows[0].linked_at,
        null,
      );
      const fresh = ok(await upload("packer", o));
      await db.query("UPDATE orders SET revision=2 WHERE id=$1", [o.id]);
      ok(
        await people.packer.send(
          `/orders/${o.id}/handover`,
          "POST",
          handover(o, fresh.id),
        ),
        409,
      );
      await db.query("UPDATE orders SET status='preparing' WHERE id=$1", [
        o.id,
      ]);
      ok(await upload("packer", o), 409);
    },
  );
  await t.test(
    "Rider photos stay bound to own current assignment and never bypass recipient code or GPS",
    async () => {
      const o = await order("delivery"),
        assignmentId = randomUUID();
      await db.query(
        "INSERT INTO order_dispatch_assignments(id,order_id,rider_id,assigned_by,revision,packing_check_id,vehicle,collectible_paise,recipient_checked,transport_checked,custody_by,custody_at,received_from,trip_started_at,arrived_at) VALUES($1,$2,$3,$4,1,$5,'TEST',0,true,true,$3,now(),'Packing',now(),now())",
        [assignmentId, o.id, ids.rider, ids.packer, o.check],
      );
      await db.query("UPDATE orders SET status='arrived' WHERE id=$1", [o.id]);
      ok(await upload("other.rider", o, payload(o), true), 404);
      ok(await upload("owner", o), 409);
      const p = ok(await upload("rider", o, payload(o), true));
      const input = {
        requestId: randomUUID(),
        assignmentId,
        expectedVersion: o.version,
        action: "deliver",
        receiverName: "Recipient",
        confirmed: true,
        proofId: p.id,
      };
      ok(
        await people.rider.send(`/deliveries/${o.id}/progress`, "POST", input),
        409,
      );
      ok(
        await people.rider.send("/rider/shift/start", "POST", {
          latitude: 10,
          longitude: 76,
          accuracy: 10,
          observedAt: new Date().toISOString(),
        }),
      );
      ok(
        await people.rider.send(`/deliveries/${o.id}/progress`, "POST", input),
        422,
      );
      assert.equal(
        (
          await db.query("SELECT linked_at FROM handover_proofs WHERE id=$1", [
            p.id,
          ])
        ).rows[0].linked_at,
        null,
      );
      ok(await people.rider.send(`/deliveries/${o.id}/code`, "POST"));
      const code = (
        await db.query("SELECT body FROM local_sms_inbox LIMIT 1")
      ).rows[0].body.match(/\b(\d{6})\b/)[1];
      const delivered = ok(
        await people.rider.send(`/deliveries/${o.id}/progress`, "POST", {
          ...input,
          recipientCode: code,
        }),
      );
      assert.equal(delivered.status, "delivered");
      assert.equal(delivered.proofs[0].id, p.id);
      assert(delivered.proofs[0].linkedAt);
      assert.equal(
        (await people["other.rider"].send(p.url.replace("/api/v1", "")))
          .statusCode,
        404,
      );
      assert.equal(
        (await people.rider.send(p.url.replace("/api/v1", ""))).statusCode,
        200,
      );
      await db.query("UPDATE users SET status='suspended' WHERE id=$1", [
        ids.rider,
      ]);
      ok(await people.rider.send(p.url.replace("/api/v1", "")), 401);
    },
  );
  await t.test(
    "abandoned uploads expire without removing confirmed evidence",
    async () => {
      const row = (
        await db.query(
          "SELECT * FROM handover_proofs WHERE linked_at IS NULL LIMIT 1",
        )
      ).rows[0];
      await db.query(
        "UPDATE handover_proofs SET created_at=now()-interval '2 days' WHERE id=$1 OR linked_at IS NOT NULL",
        [row.id],
      );
      assert((await pruneUnusedProofs(db, assetsRoot)) > 0);
      assert.equal(
        (await db.query("SELECT id FROM handover_proofs WHERE id=$1", [row.id]))
          .rows.length,
        0,
      );
      await assert.rejects(access(resolve(assetsRoot, row.storage_key)));
      assert(
        (
          await db.query(
            "SELECT id FROM handover_proofs WHERE linked_at IS NOT NULL",
          )
        ).rows.length >= 2,
      );
      const confirmed = (
        await db.query("SELECT storage_key FROM handover_proofs WHERE id=$1", [
          photo.id,
        ])
      ).rows[0];
      await access(resolve(assetsRoot, confirmed.storage_key));
    },
  );
});
