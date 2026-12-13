import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { resolve, dirname, basename } from "node:path";
import { database, migrate } from "@accadio/database";
import {
  emptyBooking,
  newCakeLine,
  type BookingDraft,
} from "@accadio/contracts";
import { createApp } from "../src/app.js";
import { provision } from "../src/service.js";
import { passwordHash } from "../src/security.js";

test("booking, independent advances, private designs and Production handoff", async (t) => {
  const db = await database();
  await migrate(db);
  await migrate(db);
  const scratch = resolve(".local");
  await mkdir(scratch, { recursive: true });
  const assets = await mkdtemp(resolve(scratch, "order-assets-test-"));
  const app = await createApp(db, {
    origin: "http://localhost:3000",
    assetsRoot: assets,
  });
  t.after(async () => {
    await app.close();
    await db.close();
    assert.equal(dirname(assets), scratch);
    assert(basename(assets).startsWith("order-assets-test-"));
    await rm(assets, { recursive: true, force: true });
  });
  const context = (
    await db.query("SELECT brand_id,branch_id FROM business_context")
  ).rows[0];
  const brand = context.brand_id,
    branch = context.branch_id,
    outside = randomUUID();
  const password = "An isolated booking test passphrase!";
  const hash = await passwordHash(password);
  const ids: Record<string, string> = {};
  for (const [name, role] of [
    ["admin", "admin"],
    ["packing", "packing"],
    ["reviewer", "packing"],
    ["production", "production"],
    ["maker2", "production"],
    ["outsider", "production"],
    ["rider", "rider"],
    ["rider2", "rider"],
  ] as const) {
    const user = await db.transaction((tx) =>
      provision(
        tx,
        {
          username: name,
          displayName: name,
          role,
          scopes: [
            {
              brandId: brand,
              branchId: branch,
            },
          ],
        },
        null,
      ),
    );
    ids[name] = user.id;
    await db.query(`UPDATE users SET status='active' WHERE id=$1`, [user.id]);
    await db.query("UPDATE credentials SET password_hash=$1 WHERE user_id=$2", [
      hash,
      user.id,
    ]);
  }
  function client() {
    const cookies: Record<string, string> = {};
    return {
      async send(path: string, method = "GET", body?: unknown): Promise<any> {
        if (method !== "GET") await this.send("/auth/csrf");
        const result = await app.inject({
          url: "/api/v1" + path,
          method: method as any,
          headers: {
            cookie: Object.entries(cookies)
              .map(([k, v]) => k + "=" + v)
              .join(";"),
            ...(method === "GET"
              ? {}
              : {
                  origin: "http://localhost:3000",
                  "content-type": "application/json",
                  "x-csrf-token": cookies.accadio_csrf,
                }),
          },
          payload: method === "GET" ? undefined : body || {},
        });
        for (const c of result.cookies) cookies[c.name] = c.value;
        return result;
      },
    };
  }
  const people = Object.fromEntries(
    Object.keys(ids).map((name) => [name, client()]),
  );
  const ok = (res: any, status = 200) => {
    assert.equal(res.statusCode, status, res.body);
    return res.body ? res.json() : undefined;
  };
  for (const [name, c] of Object.entries(people))
    ok(
      await c.send("/auth/sign-in", "POST", {
        username: name,
        password,
        ...(["rider", "rider2"].includes(name)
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
  await db.query("UPDATE users SET status='suspended' WHERE id=$1", [
    ids.outsider,
  ]);
  const draft = (name = "Booking customer"): BookingDraft => ({
    ...emptyBooking(),
    brandId: brand,
    bookingBranchId: branch,
    fulfilmentBranchId: branch,
    customerName: name,
    customerPhone: "9876543210",
    recipientName: "Private recipient",
    recipientPhone: "9876543210",
    deliveryAddress: "Private delivery address",
    deliveryNotes: "Private delivery directions",
    internalNotes: "Private finance instruction",
    dueDate: "2026-12-20",
    dueTime: "14:30",
    lines: [
      {
        ...newCakeLine(),
        flavour: "Chocolate",
        weightLabel: "1 kg",
        unitPricePaise: 60025,
        inscription: "ജന്മദിനാശംസകൾ",
      },
      {
        ...newCakeLine(),
        flavour: "Vanilla",
        weightLabel: "500 g",
        unitPricePaise: 40000,
        quantity: 2,
      },
    ],
  });
  const create = (d: BookingDraft, more = {}) =>
    people.packing.send("/orders", "POST", {
      requestId: randomUUID(),
      draft: d,
      ...more,
    });
  const submit = (order: any, more = {}) =>
    people.packing.send("/orders/" + order.id + "/submit", "POST", {
      requestId: randomUUID(),
      expectedVersion: order.version,
      ...more,
    });

  await t.test(
    "Rider GPS login gate, explicit duty shifts and scoped Admin location access",
    async () => {
      const noGps = client();
      ok(
        await noGps.send("/auth/sign-in", "POST", {
          username: "rider",
          password,
        }),
        403,
      );
      ok(await noGps.send("/auth/session"), 401);
      ok(await people.packing.send("/admin/fleet"), 403);
      ok(await people.rider.send("/admin/test-sms"), 403);
      ok(
        await people.rider.send("/rider/shift/start", "POST", {
          latitude: 100,
          longitude: 76,
          accuracy: 10,
          observedAt: new Date().toISOString(),
        }),
        422,
      );
      const fix = {
        latitude: 10,
        longitude: 76,
        accuracy: 10,
        heading: 90,
        observedAt: new Date().toISOString(),
      };
      const shift = ok(
        await people.rider.send("/rider/shift/start", "POST", fix),
      ).shift;
      assert(
        ok(await people.admin.send("/admin/fleet")).riders.some(
          (r: any) => r.id === shift.id,
        ),
      );
      ok(await people.packing.send(`/admin/fleet/${shift.id}/trail`), 403);
      assert.equal(
        ok(await people.admin.send(`/admin/fleet/${shift.id}/trail`)).points
          .length,
        1,
      );
      await db.query("DELETE FROM user_scopes WHERE user_id=$1", [ids.admin]);
      assert.equal(
        ok(await people.admin.send("/admin/fleet")).riders.length,
        1,
      );
      ok(await people.admin.send(`/admin/fleet/${shift.id}/trail`));
      await db.query(
        "UPDATE users SET status='active' WHERE id=$1 AND $2::uuid IS NOT NULL AND $3::uuid IS NOT NULL",
        [ids.admin, brand, branch],
      );
      ok(await people.rider.send("/rider/shift/end", "POST"));
      const count = Number(
        (
          await db.query(
            "SELECT count(*) FROM rider_positions WHERE shift_id=$1",
            [shift.id],
          )
        ).rows[0].count,
      );
      ok(await people.rider.send("/rider/position", "POST", fix));
      assert.equal(
        Number(
          (
            await db.query(
              "SELECT count(*) FROM rider_positions WHERE shift_id=$1",
              [shift.id],
            )
          ).rows[0].count,
        ),
        count,
      );
      assert.equal(
        ok(await people.admin.send("/admin/fleet")).riders.length,
        0,
      );
    },
  );
  let order: any;
  await t.test(
    "twelve fully specified Unicode lines fit the booking request limit",
    async () => {
      const many = {
        ...draft("Unicode booking"),
        customerPhone: "9876543001",
        lines: Array.from({ length: 12 }, () => ({
          ...newCakeLine(),
          flavour: "ക".repeat(80),
          weightLabel: "ക".repeat(35),
          shape: "ക".repeat(80),
          designNotes: "ക".repeat(300),
          inscription: "ക".repeat(250),
          accessories: "ക".repeat(180),
          packaging: "ക".repeat(180),
          unitPricePaise: 100,
        })),
      };
      assert(Buffer.byteLength(JSON.stringify(many)) > 32768);
      const saved = ok(await create(many), 201);
      assert.equal(saved.lines.length, 12);
      assert.equal(
        saved.booking.lines[11].inscription,
        many.lines[11].inscription,
      );
      assert.equal(saved.money.total, 1200);
    },
  );
  await t.test(
    "incremental migrations, incomplete drafts and retry-safe creation",
    async () => {
      assert.equal(
        (
          await db.query(
            "SELECT version FROM schema_migrations ORDER BY version",
          )
        ).rows.length,
        18,
      );
      const data = {
        requestId: randomUUID(),
        draft: {
          ...emptyBooking(),
          brandId: brand,
          bookingBranchId: branch,
          fulfilmentBranchId: branch,
        },
      };
      const responses = await Promise.all([
        people.packing.send("/orders", "POST", data),
        people.packing.send("/orders", "POST", data),
      ]);
      const first = ok(responses[0], 201),
        second = ok(responses[1], 201);
      assert.equal(first.id, second.id);
      assert.equal(first.money.total, null);
      assert.match(first.number, /^AC-\d{4}-\d+$/);
      ok(
        await people.packing.send("/orders", "POST", {
          ...data,
          draft: { ...data.draft, customerName: "Changed payload" },
        }),
        409,
      );
      assert.equal(
        (
          await db.query(`SELECT id FROM order_events WHERE order_id=$1`, [
            first.id,
          ])
        ).rows.length,
        1,
      );
      const invalid = await submit(first);
      ok(invalid, 422);
      assert(invalid.json().fieldErrors.recipientPhone);
    },
  );
  await t.test(
    "both scopes, valid phones/dates and guarded draft access",
    async () => {
      ok(await create({ ...draft(), bookingBranchId: outside }), 403);
      ok(await create({ ...draft(), fulfilmentBranchId: outside }), 403);
      ok(await create({ ...draft(), recipientPhone: "not a phone" }), 422);
      ok(await create({ ...draft(), dueDate: "2026-02-30" }), 422);
      order = ok(await create({ ...draft(), recipientPhone: "" }), 201);
      ok(await people.production.send("/orders/" + order.id), 404);
      ok(await people.rider.send("/orders/" + order.id), 403);
      const invalid = await submit(order);
      ok(invalid, 422);
      assert(invalid.json().fieldErrors.recipientPhone);
    },
  );
  await t.test(
    "stable line IDs, ordering, stale edits and atomic updates",
    async () => {
      const corrected = {
        ...order.booking,
        recipientPhone: "+91 (98765) 43210",
        lines: [...order.booking.lines].reverse(),
      };
      const payload = {
        requestId: randomUUID(),
        expectedVersion: order.version,
        draft: corrected,
      };
      const race = await Promise.all([
        people.packing.send("/orders/" + order.id + "/draft", "PUT", payload),
        people.admin.send("/orders/" + order.id + "/draft", "PUT", {
          ...payload,
          requestId: randomUUID(),
        }),
      ]);
      assert.equal(race.filter((r) => r.statusCode === 200).length, 1);
      assert.equal(race.filter((r) => r.statusCode === 409).length, 1);
      order = ok(race.find((r) => r.statusCode === 200));
      assert.equal(order.booking.recipientPhone, "+919876543210");
      assert.equal(order.booking.lines[0].id, corrected.lines[0].id);
      assert.equal(order.money.total, 140025);
      const bad = await people.packing.send(
        "/orders/" + order.id + "/draft",
        "PUT",
        {
          requestId: randomUUID(),
          expectedVersion: order.version,
          draft: { ...order.booking, discountPaise: 200000 },
        },
      );
      ok(bad, 422);
      assert.equal(
        ok(await people.packing.send("/orders/" + order.id)).version,
        order.version,
      );
    },
  );
  await t.test(
    "advances reserve balance, require a second reviewer and support rejection",
    async () => {
      order = ok(
        await people.packing.send("/orders/" + order.id + "/receipts", "POST", {
          requestId: randomUUID(),
          expectedVersion: order.version,
          receipt: {
            method: "upi",
            amountPaise: 40025,
            reference: "TEST-UPI-001",
          },
        }),
      );
      assert.equal(order.money.verified, 0);
      assert.equal(order.money.pending, 40025);
      assert.equal(order.money.due, 140025);
      const receipt = order.receipts[0];
      const review = {
        requestId: randomUUID(),
        expectedVersion: order.version,
        decision: "verified",
      };
      ok(
        await people.packing.send(
          "/orders/" + order.id + "/receipts/" + receipt.id + "/review",
          "POST",
          review,
        ),
        403,
      );
      order = ok(
        await people.reviewer.send(
          "/orders/" + order.id + "/receipts/" + receipt.id + "/review",
          "POST",
          review,
        ),
      );
      assert.equal(order.money.due, 100000);
      ok(
        await people.packing.send("/orders/" + order.id + "/draft", "PUT", {
          requestId: randomUUID(),
          expectedVersion: order.version,
          draft: { ...order.booking, discountPaise: 110000 },
        }),
        409,
      );
      const payload = {
        requestId: randomUUID(),
        expectedVersion: order.version,
        receipt: { method: "cash", amountPaise: 100000, reference: "" },
      };
      order = ok(
        await people.packing.send(
          "/orders/" + order.id + "/receipts",
          "POST",
          payload,
        ),
      );
      const again = ok(
        await people.packing.send(
          "/orders/" + order.id + "/receipts",
          "POST",
          payload,
        ),
      );
      assert.equal(again.receipts.length, 2);
      const cash = order.receipts.find((r: any) => r.method === "cash");
      ok(
        await people.reviewer.send(
          "/orders/" + order.id + "/receipts/" + cash.id + "/review",
          "POST",
          {
            requestId: randomUUID(),
            expectedVersion: order.version,
            decision: "rejected",
            reason: "",
          },
        ),
        422,
      );
      order = ok(
        await people.reviewer.send(
          "/orders/" + order.id + "/receipts/" + cash.id + "/review",
          "POST",
          {
            requestId: randomUUID(),
            expectedVersion: order.version,
            decision: "rejected",
            reason: "Reported against the wrong receipt.",
          },
        ),
      );
      assert.equal(order.money.pending, 0);
    },
  );
  await t.test(
    "private image decoding, scoped retrieval and retry-safe attachments",
    async () => {
      const data = (
        await sharp({
          create: { width: 2, height: 2, channels: 3, background: "#235b45" },
        })
          .png()
          .toBuffer()
      ).toString("base64");
      const payload = {
        requestId: randomUUID(),
        expectedVersion: order.version,
        mime: "image/png",
        data,
      };
      order = ok(
        await people.packing.send(
          "/orders/" + order.id + "/assets",
          "POST",
          payload,
        ),
      );
      order = ok(
        await people.packing.send(
          "/orders/" + order.id + "/assets",
          "POST",
          payload,
        ),
      );
      assert.equal(order.assets.length, 1);
      const url = order.assets[0].url.replace("/api/v1", "");
      assert.equal((await people.packing.send(url)).statusCode, 200);
      assert.equal((await people.production.send(url)).statusCode, 404);
      assert.equal((await client().send(url)).statusCode, 401);
      ok(
        await people.packing.send("/orders/" + order.id + "/assets", "POST", {
          ...payload,
          requestId: randomUUID(),
          expectedVersion: order.version,
          data: Buffer.from("not an image").toString("base64"),
        }),
        415,
      );
    },
  );
  await t.test(
    "submission snapshot, immutable specifications and finance-free Production DTOs",
    async () => {
      let payload = {
        requestId: randomUUID(),
        expectedVersion: order.version,
      };
      const contender = { ...payload, requestId: randomUUID() };
      const results = await Promise.all(
        [payload, contender].map((data) =>
          people.packing.send("/orders/" + order.id + "/submit", "POST", data),
        ),
      );
      assert.equal(results.filter((r) => r.statusCode === 200).length, 1);
      assert.equal(results.filter((r) => r.statusCode === 409).length, 1);
      if (results[1].statusCode === 200) payload = contender;
      order = ok(results.find((r) => r.statusCode === 200));
      assert.equal(order.status, "submitted");
      assert.equal(order.money.due, 100000);
      assert.equal(
        ok(
          await people.packing.send(
            "/orders/" + order.id + "/submit",
            "POST",
            payload,
          ),
        ).version,
        order.version,
      );
      ok(
        await people.packing.send("/orders/" + order.id + "/draft", "PUT", {
          requestId: randomUUID(),
          expectedVersion: order.version,
          draft: order.booking,
        }),
        409,
      );
      const production = ok(
        await people.production.send("/orders/" + order.id),
      );
      for (const key of [
        "booking",
        "money",
        "receipts",
        "customerName",
        "unitPricePaise",
        "deliveryNotes",
        "internalNotes",
        "recipientPhone",
      ])
        assert(
          !JSON.stringify(production).includes('"' + key + '"'),
          key + " must be omitted",
        );
      assert.equal(production.lines[1].inscription, "ജന്മദിനാശംസകൾ");
      const asset = production.assets[0].url.replace("/api/v1", "");
      assert.equal((await people.production.send(asset)).statusCode, 200);
      const snapshot = (
        await db.query(
          "SELECT snapshot FROM order_revisions WHERE order_id=$1",
          [order.id],
        )
      ).rows[0].snapshot;
      assert.equal(snapshot.booking.lines[0].id, order.booking.lines[0].id);
      ok(
        await people.production.send(
          "/orders/" + order.id + "/receipts",
          "POST",
          {
            requestId: randomUUID(),
            expectedVersion: order.version,
            receipt: { method: "cash", amountPaise: 1, reference: "" },
          },
        ),
        403,
      );
    },
  );
  const productionAction = (
    who: string,
    action: string,
    data = {},
    expectedVersion = order.version,
    requestId = randomUUID(),
  ) =>
    people[who].send(`/orders/${order.id}/production/${action}`, "POST", {
      requestId,
      expectedVersion,
      ...data,
    });
  await t.test(
    "Production acceptance enforces roles, scopes, retries and competing versions",
    async () => {
      for (const who of ["packing", "rider"])
        ok(await productionAction(who, "accept"), 403);
      ok(await productionAction("outsider", "accept"), 401);
      const requestId = randomUUID(),
        version = order.version;
      const results = await Promise.all([
        productionAction("admin", "accept", {}, version, requestId),
        productionAction("production", "accept", {}, version),
      ]);
      assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 409]);
      order = ok(await people.admin.send(`/orders/${order.id}`));
      assert.equal(order.status, "preparing");
      assert.equal(order.production.lines.length, 2);
      assert.equal(order.production.lines[0].state, "unassigned");
      const winner = results[0].statusCode === 200 ? "admin" : "production";
      if (winner === "admin")
        assert.equal(
          ok(await productionAction("admin", "accept", {}, version, requestId))
            .version,
          order.version,
        );
      ok(await productionAction("admin", "accept"), 409);
      assert.equal(
        Number(
          (
            await db.query(
              "SELECT count(*) FROM order_events WHERE order_id=$1 AND action='production_accepted'",
              [order.id],
            )
          ).rows[0].count,
        ),
        1,
      );
      assert.equal(
        ok(
          await people.production.send(
            `/orders?status=preparing&q=${order.number}`,
          ),
        ).total,
        1,
      );
      assert.equal(
        (
          await people.production.send(
            `/orders/${order.id}/assets/${order.assets[0].id}`,
          )
        ).statusCode,
        200,
      );
    },
  );
  await t.test(
    "Eligible assignments exclude wrong roles/scopes and require auditable reassignment",
    async () => {
      const options = ok(
        await people.admin.send(`/orders/${order.id}/production/makers`),
      );
      assert.deepEqual(
        options.makers.map((m: any) => m.id).sort(),
        [ids.production, ids.maker2].sort(),
      );
      for (const m of options.makers)
        assert.deepEqual(Object.keys(m).sort(), ["displayName", "id"]);
      ok(
        await people.packing.send(`/orders/${order.id}/production/makers`),
        403,
      );
      const lineId = order.lines[0].id;
      for (const makerId of [ids.admin, ids.packing, ids.outsider])
        ok(await productionAction("admin", "assign", { lineId, makerId }), 422);
      ok(
        await productionAction("admin", "assign", {
          lineId: randomUUID(),
          makerId: ids.production,
        }),
        404,
      );
      const requestId = randomUUID(),
        version = order.version;
      order = ok(
        await productionAction(
          "admin",
          "assign",
          { lineId, makerId: ids.production },
          version,
          requestId,
        ),
      );
      assert.equal(
        ok(
          await productionAction(
            "admin",
            "assign",
            { lineId, makerId: ids.production },
            version,
            requestId,
          ),
        ).version,
        order.version,
      );
      ok(
        await productionAction(
          "admin",
          "assign",
          { lineId, makerId: ids.maker2 },
          version,
          requestId,
        ),
        409,
      );
      ok(
        await productionAction("production", "assign", {
          lineId,
          makerId: ids.maker2,
        }),
        422,
      );
      assert.equal(
        ok(await people.production.send(`/orders?myWork=1&q=${order.number}`))
          .total,
        1,
      );
      assert.equal(
        ok(await people.maker2.send(`/orders?myWork=1&q=${order.number}`))
          .total,
        0,
      );
    },
  );
  await t.test(
    "Only the assigned actual maker saves progress and confirms all quality checks",
    async () => {
      const lineId = order.lines[0].id;
      const data = {
        lineId,
        batch: "BATCH-2026-001",
        ingredients: "Cream lot C102; flour F86; chocolate CH92",
      };
      for (const who of ["admin", "packing", "rider", "maker2"])
        ok(await productionAction(who, "progress", data), 403);
      const requestId = randomUUID(),
        version = order.version;
      const saved = ok(
        await productionAction(
          "production",
          "progress",
          data,
          version,
          requestId,
        ),
      );
      assert.equal(saved.production.lines[0].state, "in_progress");
      assert.equal(saved.production.lines[0].recordedBy, ids.production);
      assert.equal(
        saved.events.find((e: any) => e.action === "production_progress")
          .productionRecord.ingredients,
        data.ingredients,
      );
      assert.equal(saved.booking, undefined);
      order = ok(await people.admin.send(`/orders/${order.id}`));
      assert.equal(
        ok(
          await productionAction(
            "production",
            "progress",
            data,
            version,
            requestId,
          ),
        ).version,
        order.version,
      );
      const release = {
        ...data,
        specificationChecked: true,
        inscriptionChecked: true,
        finishChecked: true,
      };
      for (const flag of [
        "specificationChecked",
        "inscriptionChecked",
        "finishChecked",
      ])
        ok(
          await productionAction("production", "release", {
            ...release,
            [flag]: false,
          }),
          422,
        );
      ok(
        await productionAction("production", "release", {
          ...release,
          batch: " ",
        }),
        422,
      );
      ok(
        await productionAction("production", "release", {
          ...release,
          ingredients: " ",
        }),
        422,
      );
      ok(
        await productionAction(
          "production",
          "progress",
          data,
          order.version - 1,
        ),
        409,
      );
      order = ok(
        await productionAction("admin", "assign", {
          lineId,
          makerId: ids.maker2,
          reason: "Second maker takes over the afternoon shift.",
        }),
      );
      assert.equal(order.production.lines[0].batch, "");
      assert.equal(order.production.lines[0].recordedBy, null);
      ok(await productionAction("production", "release", release), 403);
      const response = ok(await productionAction("maker2", "release", release));
      assert.equal(response.status, "preparing");
      assert.equal(response.production.lines[0].makerId, ids.maker2);
      assert.equal(
        response.production.lines[0].releasedRevision,
        order.revision,
      );
      order = ok(await people.admin.send(`/orders/${order.id}`));
      ok(
        await productionAction("admin", "assign", {
          lineId,
          makerId: ids.production,
          reason: "Late change",
        }),
        409,
      );
      ok(await productionAction("maker2", "progress", data), 409);
      assert(
        order.events.some((e: any) =>
          e.note.includes("Second maker takes over"),
        ),
      );
    },
  );
  await t.test(
    "All-line release is atomic, retry-safe and exposes no financial or contact data",
    async () => {
      const lineId = order.lines[1].id;
      order = ok(
        await productionAction("production", "assign", {
          lineId,
          makerId: ids.production,
        }),
      );
      const version = order.version,
        requestId = randomUUID();
      const release = {
        lineId,
        batch: "BATCH-2026-002",
        ingredients: "Flour F86; vanilla V71",
        specificationChecked: true,
        inscriptionChecked: true,
        finishChecked: true,
      };
      const responses = await Promise.all([
        productionAction("production", "release", release, version, requestId),
        productionAction("production", "release", release, version),
      ]);
      assert.deepEqual(responses.map((r) => r.statusCode).sort(), [200, 409]);
      const successful = ok(responses.find((r) => r.statusCode === 200));
      assert.equal(successful.status, "ready");
      assert(
        successful.production.lines.every((l: any) => l.state === "released"),
      );
      if (responses[0].statusCode === 200)
        assert.equal(
          ok(
            await productionAction(
              "production",
              "release",
              release,
              version,
              requestId,
            ),
          ).version,
          successful.version,
        );
      order = ok(await people.admin.send(`/orders/${order.id}`));
      assert.equal(
        ok(await people.production.send(`/orders?myWork=1&q=${order.number}`))
          .total,
        0,
      );
      const ready = ok(
        await people.production.send(`/orders?status=ready&q=${order.number}`),
      );
      assert.equal(ready.total, 1);
      assert.equal(ready.orders[0].releasedCount, 2);
      const privateResponse = ok(
        await people.production.send(`/orders/${order.id}`),
      );
      for (const value of [
        '"booking"',
        '"money"',
        '"receipts"',
        '"unitPricePaise"',
        "Private recipient",
        "Private finance instruction",
        "9876543210",
      ])
        assert(!JSON.stringify(privateResponse).includes(value), value);
      assert(
        privateResponse.events.some(
          (e: any) => e.action === "production_released",
        ),
      );
      assert(
        !privateResponse.events.some(
          (e: any) => e.action === "receipt_reported",
        ),
      );
      assert.equal(
        ok(await people.packing.send(`/orders/${order.id}`)).production.lines
          .length,
        2,
      );
      assert.equal(
        Number(
          (
            await db.query(
              "SELECT count(*) FROM order_revisions WHERE order_id=$1",
              [order.id],
            )
          ).rows[0].count,
        ),
        1,
      );
    },
  );
  await t.test(
    "Reopening invalidates readiness and preserves release history",
    async () => {
      const lineId = order.lines[0].id;
      ok(
        await productionAction("packing", "reopen", {
          lineId,
          reason: "Correction",
        }),
        403,
      );
      ok(
        await productionAction("admin", "reopen", { lineId, reason: " " }),
        422,
      );
      order = ok(
        await productionAction("admin", "reopen", {
          lineId,
          reason: "Finish needs correction before Packing.",
        }),
      );
      assert.equal(order.status, "preparing");
      assert.equal(order.production.lines[0].makerId, null);
      assert.equal(order.production.lines[0].releasedAt, null);
      assert.equal(order.production.lines[1].state, "released");
      assert.equal(
        order.events.find((e: any) => e.action === "production_reopened")
          .productionRecord.batch,
        "BATCH-2026-001",
      );
      assert(order.events.some((e: any) => e.action === "production_released"));
      assert(
        order.events.some((e: any) =>
          e.note.includes("Finish needs correction"),
        ),
      );
      ok(
        await productionAction("production", "reopen", {
          lineId,
          reason: "Duplicate correction",
        }),
        409,
      );
      order = ok(await people.admin.send(`/orders/${order.id}`));
      const release = {
        lineId,
        batch: "BATCH-CORRECTED",
        ingredients: "Corrected finish; cream lot C103",
        specificationChecked: true,
        inscriptionChecked: true,
        finishChecked: true,
      };
      ok(await productionAction("maker2", "release", release));
      order = ok(await people.admin.send(`/orders/${order.id}`));
      assert.equal(order.status, "ready");
    },
  );
  const packingFlags = {
    specificationChecked: true,
    inscriptionChecked: true,
    packagingChecked: true,
    batchesChecked: true,
  };
  const packingAction = (
    who: string,
    action: string,
    data: Record<string, unknown> = {},
    version = order.version,
    requestId = randomUUID(),
  ) =>
    people[who].send(`/orders/${order.id}/packing/${action}`, "POST", {
      requestId,
      expectedVersion: version,
      ...data,
    });
  await t.test(
    "Packing checks enforce scopes, physical confirmations, current releases and retries",
    async () => {
      for (const who of ["production", "rider"])
        ok(await packingAction(who, "check", packingFlags), 403);
      await db.query("UPDATE users SET status='suspended' WHERE id=$1", [
        ids.reviewer,
      ]);
      ok(await packingAction("reviewer", "check", packingFlags), 401);
      await db.query(
        "UPDATE users SET status='active' WHERE id=$1 AND $2::uuid IS NOT NULL AND $3::uuid IS NOT NULL",
        [ids.reviewer, brand, branch],
      );
      for (const flag of Object.keys(packingFlags))
        ok(
          await packingAction("packing", "check", {
            ...packingFlags,
            [flag]: false,
          }),
          422,
        );
      await db.query(
        "UPDATE order_production_lines SET released_revision=released_revision+1 WHERE line_id=$1",
        [order.lines[0].id],
      );
      ok(await packingAction("packing", "check", packingFlags), 409);
      await db.query(
        "UPDATE order_production_lines SET released_revision=$1 WHERE line_id=$2",
        [order.revision, order.lines[0].id],
      );
      const version = order.version,
        requestId = randomUUID();
      const results = await Promise.all([
        packingAction("packing", "check", packingFlags, version, requestId),
        packingAction("reviewer", "check", packingFlags, version),
      ]);
      assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 409]);
      order = ok(results.find((r) => r.statusCode === 200));
      if (results[0].statusCode === 200)
        assert.equal(
          ok(
            await packingAction(
              "packing",
              "check",
              packingFlags,
              version,
              requestId,
            ),
          ).version,
          order.version,
        );
      assert.equal(order.status, "ready");
      assert.equal(order.packing.checks.length, 1);
      ok(await packingAction("admin", "check", packingFlags), 409);
    },
  );
  await t.test(
    "Independent verification forbids self-approval and serializes competing verifiers",
    async () => {
      const check = order.packing.checks[0],
        who = check.checkedBy === ids.packing ? "packing" : "reviewer",
        other = who === "packing" ? "reviewer" : "packing";
      ok(
        await packingAction(who, "verify", {
          ...packingFlags,
          checkId: check.id,
        }),
        403,
      );
      ok(
        await packingAction("admin", "verify", {
          ...packingFlags,
          checkId: randomUUID(),
        }),
        409,
      );
      const results = await Promise.all([
        packingAction(other, "verify", { ...packingFlags, checkId: check.id }),
        packingAction("admin", "verify", {
          ...packingFlags,
          checkId: check.id,
        }),
      ]);
      assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 409]);
      order = ok(results.find((r) => r.statusCode === 200));
      assert.equal(order.status, "verified");
      assert.notEqual(
        order.packing.checks[0].checkedBy,
        order.packing.checks[0].verifiedBy,
      );
      assert(
        order.money.due > 0,
        "Unpaid work remains eligible for verification",
      );
      ok(
        await productionAction("production", "reopen", {
          lineId: order.lines[0].id,
          reason: "Cannot bypass verification",
        }),
        409,
      );
      assert.equal(
        ok(
          await people.packing.send(
            `/orders?status=verified&q=${order.number}`,
          ),
        ).total,
        1,
      );
    },
  );
  await t.test(
    "Hold invalidates verification, keeps history and requires fresh production and Packing checks",
    async () => {
      ok(
        await packingAction("production", "hold", { reason: "Not authorized" }),
        403,
      );
      ok(await packingAction("admin", "hold", { reason: " " }), 422);
      const checkId = order.packing.checks[0].id;
      order = ok(
        await packingAction("packing", "hold", {
          reason: "Inscription finish needs correction.",
        }),
      );
      assert.equal(order.status, "hold");
      assert(order.packing.checks[0].invalidatedAt);
      assert.equal(order.packing.hold.heldBy, ids.packing);
      ok(
        await packingAction("reviewer", "verify", { ...packingFlags, checkId }),
        409,
      );
      const p = ok(await people.production.send(`/orders/${order.id}`));
      assert.equal(
        p.packing.hold.reason,
        "Inscription finish needs correction.",
      );
      assert.equal(p.money, undefined);
      order = ok(
        await productionAction("production", "reopen", {
          lineId: order.lines[0].id,
          reason: "Correct the finish.",
        }),
      );
      assert.equal(order.packing.hold, null);
      assert.equal(order.status, "preparing");
      ok(await packingAction("packing", "check", packingFlags), 409);
      ok(
        await productionAction("maker2", "release", {
          lineId: order.lines[0].id,
          batch: "CORRECTED-AGAIN",
          ingredients: "Cream C105",
          specificationChecked: true,
          inscriptionChecked: true,
          finishChecked: true,
        }),
      );
      order = ok(await people.admin.send(`/orders/${order.id}`));
      ok(
        await packingAction("reviewer", "verify", { ...packingFlags, checkId }),
        409,
      );
      order = ok(await packingAction("admin", "check", packingFlags));
      ok(
        await packingAction("admin", "verify", {
          ...packingFlags,
          checkId: order.packing.checks.find((c: any) => !c.invalidatedAt).id,
        }),
        403,
      );
      order = ok(
        await packingAction("reviewer", "verify", {
          ...packingFlags,
          checkId: order.packing.checks.find((c: any) => !c.invalidatedAt).id,
        }),
      );
      assert.equal(order.status, "verified");
      assert.equal(order.packing.checks.length, 2);
      order = ok(
        await packingAction("admin", "hold", {
          reason: "Recheck before dispatch.",
        }),
      );
      order = ok(
        await productionAction("admin", "reopen", {
          lineId: order.lines[0].id,
          reason: "Recheck requested.",
        }),
      );
      ok(
        await productionAction("maker2", "release", {
          lineId: order.lines[0].id,
          batch: "FINAL-CHECK",
          ingredients: "Cream C105",
          specificationChecked: true,
          inscriptionChecked: true,
          finishChecked: true,
        }),
      );
      order = ok(await people.admin.send(`/orders/${order.id}`));
    },
  );
  await t.test(
    "Production reopening invalidates pending Packing checks without erasing history",
    async () => {
      order = ok(await packingAction("packing", "check", packingFlags));
      const check = order.packing.checks.find((c: any) => !c.invalidatedAt);
      order = ok(
        await productionAction("admin", "reopen", {
          lineId: order.lines[0].id,
          reason: "Last visual correction.",
        }),
      );
      assert(
        order.packing.checks.find((c: any) => c.id === check.id).invalidatedAt,
      );
      ok(
        await productionAction("maker2", "release", {
          lineId: order.lines[0].id,
          batch: "LAST-VISUAL",
          ingredients: "Cream C105",
          specificationChecked: true,
          inscriptionChecked: true,
          finishChecked: true,
        }),
      );
      order = ok(await people.admin.send(`/orders/${order.id}`));
      assert.equal(order.status, "ready");
      ok(
        await packingAction("reviewer", "verify", {
          ...packingFlags,
          checkId: check.id,
        }),
        409,
      );
    },
  );
  await t.test(
    "Dispatch ownership, reassignment, withdrawals, private rider DTO and actual custody",
    async () => {
      const original = order;
      order = ok(
        await create({
          ...draft("Dispatch test"),
          customerPhone: "9876543088",
        }),
        201,
      );
      const dispatch = (
        who: string,
        action: string,
        data: Record<string, unknown>,
        version = order.version,
        requestId = randomUUID(),
      ) =>
        people[who].send(`/orders/${order.id}/dispatch/${action}`, "POST", {
          requestId,
          expectedVersion: version,
          ...data,
        });
      const assign = {
        riderId: ids.rider,
        vehicle: "QA vehicle",
        recipientChecked: true,
        transportChecked: true,
      };
      ok(await dispatch("admin", "assign", assign), 409);
      order = ok(await submit(order));
      ok(await productionAction("admin", "accept"));
      order = ok(await people.admin.send(`/orders/${order.id}`));
      for (const l of order.lines) {
        order = ok(
          await productionAction("admin", "assign", {
            lineId: l.id,
            makerId: ids.production,
          }),
        );
        ok(
          await productionAction("production", "release", {
            lineId: l.id,
            batch: "DISPATCH-B",
            ingredients: "Flour F1",
            specificationChecked: true,
            inscriptionChecked: true,
            finishChecked: true,
          }),
        );
        order = ok(await people.admin.send(`/orders/${order.id}`));
      }
      order = ok(await packingAction("packing", "check", packingFlags));
      order = ok(
        await packingAction("reviewer", "verify", {
          ...packingFlags,
          checkId: order.packing.checks.find((c: any) => !c.invalidatedAt).id,
        }),
      );
      ok(await dispatch("production", "assign", assign), 403);
      ok(await dispatch("rider", "assign", assign), 403);
      ok(
        await dispatch("admin", "assign", {
          ...assign,
          riderId: ids.production,
        }),
        422,
      );
      ok(
        await dispatch("admin", "assign", {
          ...assign,
          recipientChecked: false,
        }),
        422,
      );
      await db.query("UPDATE users SET status='suspended' WHERE id=$1", [
        ids.rider,
      ]);
      ok(await dispatch("admin", "assign", assign), 422);
      await db.query("UPDATE users SET status='active' WHERE id=$1", [
        ids.rider,
      ]);
      const version = order.version,
        requestId = randomUUID();
      order = ok(
        await dispatch("packing", "assign", assign, version, requestId),
      );
      assert.equal(
        ok(await dispatch("packing", "assign", assign, version, requestId))
          .version,
        order.version,
      );
      assert.equal(order.status, "assigned");
      const dueAtAssignment = order.money.due;
      ok(await people.rider2.send(`/deliveries/${order.id}`), 404);
      let job = ok(await people.rider.send(`/deliveries/${order.id}`));
      assert.equal(job.currentDuePaise, dueAtAssignment);
      for (const key of [
        "unitPricePaise",
        "receipts",
        "internalNotes",
        "productionNotes",
        "assets",
        "customerPhone",
      ])
        assert(!JSON.stringify(job).includes('"' + key + '"'));
      assert.equal(ok(await people.rider.send("/deliveries")).total, 1);
      ok(await people.rider.send(`/orders/${order.id}`), 403);
      ok(
        await dispatch("admin", "assign", { ...assign, riderId: ids.rider2 }),
        422,
      );
      order = ok(
        await dispatch("admin", "assign", {
          ...assign,
          riderId: ids.rider2,
          reason: "Shift change",
        }),
      );
      ok(await people.rider.send(`/deliveries/${order.id}`), 404);
      order = ok(
        await dispatch("packing", "withdraw", {
          reason: "Recheck before handover",
        }),
      );
      assert.equal(order.status, "verified");
      ok(await people.rider2.send(`/deliveries/${order.id}`), 404);
      order = ok(await dispatch("admin", "assign", assign));
      job = ok(await people.rider.send(`/deliveries/${order.id}`));
      const receipt = ok(
        await people.packing.send(`/orders/${order.id}/receipts`, "POST", {
          requestId: randomUUID(),
          expectedVersion: order.version,
          receipt: {
            method: "cash",
            amountPaise: 100,
            reference: "DISPATCH-ADV",
          },
        }),
      );
      order = ok(
        await people.reviewer.send(
          `/orders/${order.id}/receipts/${receipt.receipts.at(-1).id}/review`,
          "POST",
          {
            requestId: randomUUID(),
            expectedVersion: receipt.version,
            decision: "verified",
          },
        ),
      );
      job = ok(await people.rider.send(`/deliveries/${order.id}`));
      assert.equal(job.assignment.collectiblePaise, dueAtAssignment);
      assert.equal(job.currentDuePaise, dueAtAssignment - 100);
      ok(
        await people.rider.send("/rider/shift/start", "POST", {
          latitude: 10,
          longitude: 76,
          accuracy: 10,
          observedAt: new Date().toISOString(),
        }),
      );
      const custody = {
        requestId: randomUUID(),
        expectedVersion: job.version,
        assignmentId: job.assignment.id,
        receivedFrom: "Test packer",
        cakesChecked: true,
        transportChecked: true,
        received: true,
      };
      ok(
        await people.admin.send(
          `/deliveries/${order.id}/custody`,
          "POST",
          custody,
        ),
        403,
      );
      ok(
        await people.rider2.send(
          `/deliveries/${order.id}/custody`,
          "POST",
          custody,
        ),
        404,
      );
      ok(
        await people.rider.send(`/deliveries/${order.id}/custody`, "POST", {
          ...custody,
          received: false,
        }),
        422,
      );
      const responses = await Promise.all([
        people.rider.send(`/deliveries/${order.id}/custody`, "POST", custody),
        people.rider.send(`/deliveries/${order.id}/custody`, "POST", {
          ...custody,
          requestId: randomUUID(),
        }),
      ]);
      assert.deepEqual(responses.map((r) => r.statusCode).sort(), [200, 409]);
      assert.equal(
        ok(responses.find((r) => r.statusCode === 200)).status,
        "picked_up",
      );
      if (responses[0].statusCode === 200)
        assert.equal(
          ok(
            await people.rider.send(
              `/deliveries/${order.id}/custody`,
              "POST",
              custody,
            ),
          ).status,
          "picked_up",
        );
      order = ok(await people.admin.send(`/orders/${order.id}`));
      assert.equal(
        order.dispatch.find((d: any) => !d.endedAt).custodyBy,
        ids.rider,
      );
      ok(await dispatch("admin", "withdraw", { reason: "Too late" }), 409);
      ok(
        await dispatch("admin", "assign", {
          ...assign,
          riderId: ids.rider2,
          reason: "Too late",
        }),
        409,
      );
      ok(await packingAction("admin", "hold", { reason: "Too late" }), 409);
      ok(
        await people.rider.send("/rider/shift/start", "POST", {
          latitude: 10,
          longitude: 76,
          accuracy: 10,
          observedAt: new Date().toISOString(),
        }),
      );
      let delivery = ok(await people.rider.send(`/deliveries/${order.id}`));
      const progress = (
        who: string,
        action: string,
        more: Record<string, unknown> = {},
        version = delivery.version,
        requestId = randomUUID(),
      ) =>
        people[who].send(`/deliveries/${order.id}/progress`, "POST", {
          requestId,
          expectedVersion: version,
          assignmentId: delivery.assignment.id,
          action,
          confirmed: true,
          ...more,
        });
      ok(await progress("admin", "start"), 403);
      ok(await progress("rider2", "start"), 404);
      ok(await progress("rider", "deliver", { receiverName: "Receiver" }), 409);
      ok(await progress("rider", "start", { confirmed: false }), 422);
      const tripVersion = delivery.version,
        tripRequest = randomUUID();
      delivery = ok(
        await progress("rider", "start", {}, tripVersion, tripRequest),
      );
      assert.equal(delivery.status, "out");
      assert.equal(
        ok(await progress("rider", "start", {}, tripVersion, tripRequest))
          .version,
        delivery.version,
      );
      ok(await progress("rider", "arrive", {}, tripVersion), 409);
      delivery = ok(await progress("rider", "arrive"));
      assert.equal(delivery.status, "arrived");
      ok(await progress("rider", "deliver", { receiverName: " " }), 422);
      ok(await people.rider.send(`/deliveries/${order.id}/code`, "POST"));
      const inbox = ok(await people.admin.send("/admin/test-sms"));
      let code = inbox.messages
        .find((m: any) => m.order_id === order.id)
        .body.match(/code (\d{6})/)[1];
      ok(await people.rider.send("/admin/test-sms"), 403);
      const wrongCode = code === "111111" ? "222222" : "111111";
      for (let attempt = 0; attempt < 5; attempt++)
        ok(
          await progress("rider", "deliver", {
            receiverName: "Receiver",
            recipientCode: wrongCode,
          }),
          422,
        );
      ok(
        await progress("rider", "deliver", {
          receiverName: "Receiver",
          recipientCode: code,
        }),
        422,
      );
      assert.equal(
        (
          await db.query(
            "SELECT attempts FROM delivery_codes WHERE order_id=$1 AND invalidated_at IS NULL",
            [order.id],
          )
        ).rows[0].attempts,
        5,
      );
      await db.query(
        "UPDATE delivery_codes SET created_at=now()-interval '61 seconds' WHERE order_id=$1",
        [order.id],
      );
      ok(await people.rider.send(`/deliveries/${order.id}/code`, "POST"));
      code = ok(await people.admin.send("/admin/test-sms"))
        .messages.find((m: any) => m.order_id === order.id)
        .body.match(/code (\d{6})/)[1];
      const finalVersion = delivery.version,
        finalRequest = randomUUID();
      const completed = await Promise.all([
        progress(
          "rider",
          "deliver",
          { receiverName: "Actual Receiver", recipientCode: code },
          finalVersion,
          finalRequest,
        ),
        progress(
          "rider",
          "deliver",
          { receiverName: "Other Receiver", recipientCode: code },
          finalVersion,
        ),
      ]);
      assert.deepEqual(completed.map((r) => r.statusCode).sort(), [200, 409]);
      delivery = ok(completed.find((r) => r.statusCode === 200));
      assert.equal(delivery.status, "delivered");
      assert(delivery.assignment.tripStartedAt);
      assert(delivery.assignment.arrivedAt);
      assert(delivery.assignment.deliveredAt);
      assert.equal(delivery.currentDuePaise, dueAtAssignment - 100);
      if (completed[0].statusCode === 200)
        assert.equal(
          ok(
            await progress(
              "rider",
              "deliver",
              { receiverName: "Actual Receiver", recipientCode: code },
              finalVersion,
              finalRequest,
            ),
          ).version,
          delivery.version,
        );
      assert.equal(
        ok(await people.rider.send("/deliveries?status=delivered")).total,
        1,
      );

      order = ok(await people.admin.send(`/orders/${order.id}`));
      const completion = {
        requestId: randomUUID(),
        expectedVersion: order.version,
        confirmed: true,
      };
      ok(
        await people.rider.send(
          `/orders/${order.id}/complete`,
          "POST",
          completion,
        ),
        403,
      );
      ok(
        await people.production.send(
          `/orders/${order.id}/complete`,
          "POST",
          completion,
        ),
        403,
      );
      const balanceBeforeComplete = order.money.due;
      order = ok(
        await people.admin.send(
          `/orders/${order.id}/complete`,
          "POST",
          completion,
        ),
      );
      assert.equal(order.status, "completed");
      assert.equal(order.money.due, balanceBeforeComplete);
      assert.equal(
        ok(
          await people.admin.send(
            `/orders/${order.id}/complete`,
            "POST",
            completion,
          ),
        ).version,
        order.version,
      );
      assert.equal(
        ok(await people.rider.send(`/deliveries/${order.id}`)).status,
        "completed",
      );
      assert.equal(
        ok(await people.rider.send("/deliveries?status=completed")).total,
        1,
      );
      order = original;
    },
  );

  await t.test(
    "Failure before pickup, custody-safe returns, independent inspection and preserved money",
    async () => {
      const original = order;
      order = ok(
        await create({
          ...draft("Exception workflow"),
          customerPhone: "9876543091",
        }),
        201,
      );
      order = ok(await submit(order));
      ok(await productionAction("admin", "accept"));
      order = ok(await people.admin.send(`/orders/${order.id}`));
      for (const line of order.lines) {
        order = ok(
          await productionAction("admin", "assign", {
            lineId: line.id,
            makerId: ids.production,
          }),
        );
        ok(
          await productionAction("production", "release", {
            lineId: line.id,
            batch: "EXCEPTION-BATCH",
            ingredients: "Flour F2",
            specificationChecked: true,
            inscriptionChecked: true,
            finishChecked: true,
          }),
        );
        order = ok(await people.admin.send(`/orders/${order.id}`));
      }
      order = ok(await packingAction("packing", "check", packingFlags));
      order = ok(
        await packingAction("reviewer", "verify", {
          ...packingFlags,
          checkId: order.packing.checks.find((c: any) => !c.invalidatedAt).id,
        }),
      );
      const dispatch = (action: string, data: Record<string, unknown>) =>
        people.admin.send(`/orders/${order.id}/dispatch/${action}`, "POST", {
          requestId: randomUUID(),
          expectedVersion: order.version,
          ...data,
        });
      const assignment = {
        riderId: ids.rider,
        vehicle: "Return test vehicle",
        recipientChecked: true,
        transportChecked: true,
      };
      order = ok(await dispatch("assign", assignment));
      let job = ok(await people.rider.send(`/deliveries/${order.id}`));
      const exception = (
        who: string,
        action: string,
        extra: Record<string, unknown> = {},
        version = job.version,
        requestId = randomUUID(),
      ) =>
        people[who].send(`/deliveries/${order.id}/exception`, "POST", {
          requestId,
          expectedVersion: version,
          assignmentId: job.assignment.id,
          action,
          reason: "Customer unavailable after contact attempts.",
          category: "customer_unavailable",
          ...extra,
        });
      ok(await exception("admin", "fail"), 403);
      ok(await exception("rider2", "fail"), 404);
      ok(await exception("rider", "fail", { reason: " " }), 422);
      const failureVersion = job.version,
        failureId = randomUUID();
      job = ok(await exception("rider", "fail", {}, failureVersion, failureId));
      assert.equal(job.status, "failed");
      assert.equal(
        ok(await exception("rider", "fail", {}, failureVersion, failureId))
          .version,
        job.version,
      );
      ok(await exception("rider", "request_return"), 409);
      order = ok(await people.admin.send(`/orders/${order.id}`));
      order = ok(
        await dispatch("assign", {
          ...assignment,
          riderId: ids.rider2,
          reason: "Alternate rider before custody",
        }),
      );
      ok(await people.rider.send(`/deliveries/${order.id}`), 404);
      order = ok(
        await dispatch("withdraw", {
          reason: "Bring back to original rider before pickup",
        }),
      );
      order = ok(await dispatch("assign", assignment));
      job = ok(await people.rider.send(`/deliveries/${order.id}`));
      ok(
        await people.rider.send("/rider/shift/start", "POST", {
          latitude: 10,
          longitude: 76,
          accuracy: 10,
          observedAt: new Date().toISOString(),
        }),
      );
      job = ok(
        await people.rider.send(`/deliveries/${order.id}/custody`, "POST", {
          requestId: randomUUID(),
          expectedVersion: job.version,
          assignmentId: job.assignment.id,
          receivedFrom: "Packing colleague",
          cakesChecked: true,
          transportChecked: true,
          received: true,
        }),
      );
      for (const action of ["start", "arrive"])
        job = ok(
          await people.rider.send(`/deliveries/${order.id}/progress`, "POST", {
            requestId: randomUUID(),
            expectedVersion: job.version,
            assignmentId: job.assignment.id,
            action,
            confirmed: true,
          }),
        );
      ok(await people.rider.send(`/deliveries/${order.id}/code`, "POST"));
      ok(await people.rider.send("/rider/shift/end", "POST"));
      job = ok(
        await exception("rider", "fail", {
          category: "location_issue",
          reason: "Cannot reach recipient; GPS signal lost.",
        }),
      );
      assert.equal(job.status, "failed");
      assert(job.assignment.custodyAt);
      assert.equal(
        Number(
          (
            await db.query(
              "SELECT count(*) FROM delivery_codes WHERE order_id=$1 AND invalidated_at IS NULL AND consumed_at IS NULL",
              [order.id],
            )
          ).rows[0].count,
        ),
        0,
      );
      order = ok(await people.admin.send(`/orders/${order.id}`));
      const balance = order.money.due;
      ok(
        await dispatch("assign", {
          ...assignment,
          riderId: ids.rider2,
          reason: "Cannot transfer existing custody",
        }),
        409,
      );
      ok(
        await dispatch("withdraw", {
          reason: "Cannot withdraw existing custody",
        }),
        409,
      );
      job = ok(
        await exception("rider", "request_return", {
          reason: "Returning cake boxes for inspection.",
        }),
      );
      assert.equal(job.status, "return_pending");
      const inspect = {
        requestId: randomUUID(),
        expectedVersion: job.version,
        assignmentId: job.assignment.id,
        condition: "partial",
        notes: "One box returned intact; the second box is missing.",
        inspected: true,
      };
      ok(
        await people.rider.send(
          `/orders/${order.id}/dispatch/inspect-return`,
          "POST",
          inspect,
        ),
        403,
      );
      ok(
        await people.packing.send(
          `/orders/${order.id}/dispatch/inspect-return`,
          "POST",
          { ...inspect, inspected: false },
        ),
        422,
      );
      const inspections = await Promise.all([
        people.packing.send(
          `/orders/${order.id}/dispatch/inspect-return`,
          "POST",
          inspect,
        ),
        people.admin.send(
          `/orders/${order.id}/dispatch/inspect-return`,
          "POST",
          { ...inspect, requestId: randomUUID() },
        ),
      ]);
      assert.deepEqual(inspections.map((r) => r.statusCode).sort(), [200, 409]);
      order = ok(inspections.find((r) => r.statusCode === 200));
      assert.equal(order.status, "returned");
      assert.equal(order.money.due, balance);
      assert.equal(
        order.dispatch.find((d: any) => !d.endedAt).returnCondition,
        "partial",
      );
      job = ok(await people.rider.send(`/deliveries/${order.id}`));
      assert.equal(job.status, "returned");
      assert.equal(job.assignment.inspectionNotes, inspect.notes);
      ok(await exception("rider", "fail"), 409);
      ok(await dispatch("assign", assignment), 409);
      if (inspections[0].statusCode === 200)
        assert.equal(
          ok(
            await people.packing.send(
              `/orders/${order.id}/dispatch/inspect-return`,
              "POST",
              inspect,
            ),
          ).version,
          order.version,
        );
      assert.equal(
        ok(await people.rider.send("/deliveries?status=returned")).total,
        1,
      );
      order = original;
    },
  );

  await t.test(
    "Counter pickup, immutable evidence and unpaid fulfilment completion",
    async () => {
      const original = order;
      for (const type of ["pickup"] as const) {
        order = ok(
          await create({
            ...draft("Handover " + type),
            type,
            customerPhone: type === "pickup" ? "9876543061" : "9876543062",
          }),
          201,
        );
        const handover = (
          who: string,
          data: Record<string, unknown>,
          version = order.version,
          requestId = randomUUID(),
        ) =>
          people[who].send(`/orders/${order.id}/handover`, "POST", {
            requestId,
            expectedVersion: version,
            ...data,
          });
        const proof = {
          receiverName: "Named " + type + " receiver",
          receiverCapacity: "authorized_person",
          notes: "Full order handed over.",
          itemsChecked: true,
          packagingChecked: true,
          receiverConfirmed: true,
        };
        ok(await handover("admin", proof), 409);
        order = ok(await submit(order));
        ok(await productionAction("admin", "accept"));
        order = ok(await people.admin.send(`/orders/${order.id}`));
        for (const l of order.lines) {
          order = ok(
            await productionAction("admin", "assign", {
              lineId: l.id,
              makerId: ids.production,
            }),
          );
          ok(
            await productionAction("production", "release", {
              lineId: l.id,
              batch: "HANDOVER-" + type,
              ingredients: "Test flour F4",
              specificationChecked: true,
              inscriptionChecked: true,
              finishChecked: true,
            }),
          );
          order = ok(await people.admin.send(`/orders/${order.id}`));
        }
        ok(await handover("packing", proof), 409);
        order = ok(await packingAction("packing", "check", packingFlags));
        order = ok(
          await packingAction("reviewer", "verify", {
            ...packingFlags,
            checkId: order.packing.checks.find((c: any) => !c.invalidatedAt).id,
          }),
        );
        ok(await handover("rider", proof), 403);
        ok(await handover("production", proof), 403);
        for (const flag of [
          "itemsChecked",
          "packagingChecked",
          "receiverConfirmed",
        ])
          ok(await handover("packing", { ...proof, [flag]: false }), 422);
        ok(await handover("packing", { ...proof, receiverName: " " }), 422);
        ok(
          await handover("packing", {
            ...proof,
            receiverCapacity: "branch_staff",
          }),
          422,
        );
        await db.query("UPDATE users SET status='suspended' WHERE id=$1", [
          ids.packing,
        ]);
        ok(await handover("packing", proof), 401);
        await db.query(
          "UPDATE users SET status='active' WHERE id=$1 AND $2::uuid IS NOT NULL AND $3::uuid IS NOT NULL",
          [ids.packing, brand, branch],
        );
        await db.query("UPDATE orders SET status='delivered' WHERE id=$1", [
          order.id,
        ]);
        ok(
          await people.admin.send(`/orders/${order.id}/complete`, "POST", {
            requestId: randomUUID(),
            expectedVersion: order.version,
            confirmed: true,
          }),
          409,
        );
        await db.query("UPDATE orders SET status='verified' WHERE id=$1", [
          order.id,
        ]);
        const version = order.version,
          requestId = randomUUID(),
          otherId = randomUUID();
        const results = await Promise.all([
          handover("packing", proof, version, requestId),
          handover("admin", proof, version, otherId),
        ]);
        assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 409]);
        order = ok(results.find((r) => r.statusCode === 200));
        assert.equal(order.status, "delivered");
        assert.equal(
          order.fulfilment.handover.receiverName,
          proof.receiverName,
        );
        assert.equal(order.fulfilment.handover.revision, order.revision);
        const winner = results[0].statusCode === 200 ? "packing" : "admin",
          winId = results[0].statusCode === 200 ? requestId : otherId;
        assert.equal(
          ok(await handover(winner, proof, version, winId)).version,
          order.version,
        );
        ok(
          await handover(
            winner,
            { ...proof, notes: "Different payload" },
            version,
            winId,
          ),
          409,
        );
        const balance = order.money.due;
        assert(balance > 0);
        const complete = {
          requestId: randomUUID(),
          expectedVersion: order.version,
          confirmed: true,
        };
        const finished = await Promise.all([
          people.packing.send(`/orders/${order.id}/complete`, "POST", complete),
          people.admin.send(`/orders/${order.id}/complete`, "POST", {
            ...complete,
            requestId: randomUUID(),
          }),
        ]);
        assert.deepEqual(finished.map((r) => r.statusCode).sort(), [200, 409]);
        order = ok(finished.find((r) => r.statusCode === 200));
        assert.equal(order.status, "completed");
        assert(order.fulfilment.completedAt);
        assert.equal(order.money.due, balance);
        assert.equal(order.receipts.length, 0);
        ok(await handover("packing", proof), 409);
        const production = ok(
          await people.production.send(`/orders/${order.id}`),
        );
        assert.equal(production.fulfilment.handover, null);
        assert(!JSON.stringify(production).includes(proof.receiverName));
        assert.equal(
          ok(
            await people.admin.send(
              `/orders?status=completed&q=${order.number}`,
            ),
          ).total,
          1,
        );
      }
      order = original;
    },
  );
  await t.test(
    "Suspended and revoked makers cannot receive or release work",
    async () => {
      const lineId = order.lines[1].id;
      order = ok(
        await productionAction("admin", "reopen", {
          lineId,
          reason: "Check access revocation.",
        }),
      );
      await db.query("UPDATE users SET status='suspended' WHERE id=$1", [
        ids.maker2,
      ]);
      ok(
        await productionAction("admin", "assign", {
          lineId,
          makerId: ids.maker2,
          reason: "Unavailable maker",
        }),
        422,
      );
      order = ok(
        await productionAction("admin", "reopen", {
          lineId: order.lines[0].id,
          reason: "Review second maker eligibility.",
        }),
      );
      await db.query("UPDATE users SET status='suspended' WHERE id=$1", [
        ids.production,
      ]);
      ok(
        await productionAction("production", "progress", {
          lineId,
          batch: "B",
          ingredients: "F",
        }),
        401,
      );
      ok(
        await productionAction("admin", "assign", {
          lineId: order.lines[0].id,
          makerId: ids.production,
          reason: "Revoked maker",
        }),
        422,
      );
      await db.query(
        "UPDATE users SET status='active' WHERE id=$1 AND $2::uuid IS NOT NULL AND $3::uuid IS NOT NULL",
        [ids.production, brand, branch],
      );
      await db.query("UPDATE users SET status='active' WHERE id=$1", [
        ids.maker2,
      ]);
    },
  );
  await t.test(
    "duplicate review, authorized pagination and pickup submission",
    async () => {
      const duplicate = await create(draft());
      ok(duplicate, 409);
      assert(duplicate.json().duplicates.length);
      const other = ok(
        await create(draft(), {
          duplicateReason: "Separate cake order for another celebration.",
        }),
        201,
      );
      assert.notEqual(other.number, order.number);
      const pickup = ok(
        await create({
          ...draft("Pickup customer"),
          customerPhone: "9876543999",
          type: "pickup",
          recipientPhone: "",
          deliveryAddress: "",
        }),
        201,
      );
      assert.equal(ok(await submit(pickup)).status, "submitted");
      const result = ok(
        await people.production.send("/orders?q=Private%20recipient"),
      );
      assert.equal(result.total, 0);
      for (let i = 0; i < 260; i++)
        await db.query(
          `INSERT INTO orders(id,number,order_sequence,brand_id,booking_branch_id,fulfilment_branch_id,type,created_by,updated_by) VALUES($1,$2,$3,$4,$5,$5,'pickup',$6,$6)`,
          [
            randomUUID(),
            "PAGINATION-" + i,
            10000 + i,
            brand,
            branch,
            ids.admin,
          ],
        );
      const page1 = ok(await people.admin.send("/orders")),
        page2 = ok(await people.admin.send("/orders?page=2"));
      assert.equal(page1.orders.length, 20);
      assert(page2.orders.length > 0);
      assert(page1.total > 20);
      assert(
        !page1.orders.some((a: any) =>
          page2.orders.some((b: any) => a.id === b.id),
        ),
      );
      await db.query("UPDATE users SET status='suspended' WHERE id=$1", [
        ids.packing,
      ]);
      ok(await people.packing.send("/orders/" + order.id), 401);
      ok(await people.packing.send("/orders"), 401);
    },
  );
});



