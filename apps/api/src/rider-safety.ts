import type { Database, Connection } from "@accadio/database";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { StaffSession } from "@accadio/contracts";
import { z } from "zod";
import { randomUUID, randomInt, randomBytes, createHmac } from "node:crypto";
import { insist, rateLimit } from "./service.js";
import { digest, equal } from "./security.js";
import type { SmsSender } from "./sms.js";
const otpPepper = randomBytes(32);
export const codeDigest = (
  id: string,
  code: string,
  key: string | Buffer = otpPepper,
) =>
  createHmac("sha256", key)
    .update(id + ":" + code)
    .digest("hex");
export const positionSchema = z
  .object({
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    accuracy: z.number().min(0).max(100000),
    heading: z.number().min(0).max(360).nullable().default(null),
    observedAt: z.iso.datetime(),
  })
  .strict()
  .refine(
    (p) => Math.abs(Date.now() - Date.parse(p.observedAt)) < 90000,
    "Get a fresh GPS position.",
  );
export function simulatedSms(db: Database) {
  return db.kind === "pglite" && process.env.NODE_ENV !== "production";
}
export async function requireFreshGps(tx: Connection, id: string) {
  const p = (
    await tx.query(
      `SELECT p.accuracy FROM rider_shifts s JOIN sessions se ON se.id=s.session_id JOIN LATERAL(SELECT * FROM rider_positions WHERE shift_id=s.id ORDER BY received_at DESC LIMIT 1)p ON true WHERE s.rider_id=$1 AND s.ended_at IS NULL AND se.revoked_at IS NULL AND se.expires_at>now() AND se.idle_expires_at>now() AND p.received_at>now()-interval '90 seconds' AND p.observed_at>now()-interval '90 seconds' AND p.accuracy<=200`,
      [id],
    )
  ).rows[0];
  insist(
    p,
    409,
    "GPS_REQUIRED",
    "Start your on-duty shift and obtain a fresh GPS fix (within 200 m) before continuing.",
  );
}
export async function consumeDeliveryCode(
  tx: Connection,
  orderId: string,
  assignmentId: string,
  revision: number,
  code: string,
  key?: string,
) {
  const row = (
    await tx.query(
      "SELECT * FROM delivery_codes WHERE order_id=$1 AND assignment_id=$2 AND revision=$3 AND consumed_at IS NULL AND invalidated_at IS NULL AND expires_at>now() AND attempts<5 FOR UPDATE",
      [orderId, assignmentId, revision],
    )
  ).rows[0];
  insist(
    row && equal(row.code_hash, codeDigest(row.id, code, key)),
    422,
    "CODE_REQUIRED",
    "A valid recipient handover code is required. Request a new code if it expired.",
  );
  await tx.query("UPDATE delivery_codes SET consumed_at=now() WHERE id=$1", [
    row.id,
  ]);
  await tx.query("DELETE FROM local_sms_inbox WHERE code_id=$1", [row.id]);
}
export async function registerRiderSafety(
  app: FastifyInstance,
  db: Database,
  auth: (
    r: FastifyRequest,
    c?: Connection,
  ) => Promise<StaffSession & { sessionId: string }>,
  options: {
    codeSecret?: string;
    smsSender?: SmsSender;
    backgroundCleanup?: boolean;
  } = {},
) {
  let cleanup: ReturnType<typeof setInterval> | undefined;
  let pruning: Promise<unknown> = Promise.resolve();
  app.addHook("onReady", async () => {
    if (options.backgroundCleanup === false) return;
    const prune = () => {
      pruning = pruning
        .then(() =>
          db.query(
            "DELETE FROM rider_positions WHERE received_at<now()-interval '7 days'",
          ),
        )
        .then(() =>
          db.query(
            "DELETE FROM local_sms_inbox WHERE code_id IN(SELECT id FROM delivery_codes WHERE expires_at<=now() OR invalidated_at IS NOT NULL OR consumed_at IS NOT NULL)",
          ),
        )
        .catch(() => {
          app.log.error("Rider data retention cleanup failed");
        });
    };
    prune();
    cleanup = setInterval(prune, 3600000);
    cleanup.unref();
  });
  app.addHook("preClose", async () => {
    if (cleanup) clearInterval(cleanup);
    await pruning;
  });
  const rider = (u: StaffSession) =>
    insist(
      u.role === "rider" &&
        u.permissions.includes("delivery.own") &&
        u.scopes.length > 0,
      403,
      "FORBIDDEN",
      "An authorized, scoped Rider account is required.",
    );
  app.get("/api/v1/rider/shift", async (req) => {
    const u = await auth(req);
    rider(u);
    const shift = (
      await db.query(
        "SELECT id,started_at FROM rider_shifts WHERE rider_id=$1 AND session_id=$2 AND ended_at IS NULL",
        [u.id, u.sessionId],
      )
    ).rows[0];
    return { shift: shift || null };
  });
  app.post("/api/v1/rider/shift/start", async (req) => {
    const u = await auth(req);
    rider(u);
    const p = positionSchema.parse(req.body);
    return db.transaction(async (tx) => {
      await tx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [u.id]);
      rider(await auth(req, tx));
      await tx.query(
        "UPDATE rider_shifts SET ended_at=now() WHERE rider_id=$1 AND ended_at IS NULL AND session_id<>$2",
        [u.id, u.sessionId],
      );
      let s = (
        await tx.query(
          "SELECT id FROM rider_shifts WHERE rider_id=$1 AND ended_at IS NULL",
          [u.id],
        )
      ).rows[0];
      if (!s) {
        s = { id: randomUUID() };
        await tx.query(
          "INSERT INTO rider_shifts(id,rider_id,session_id) VALUES($1,$2,$3)",
          [s.id, u.id, u.sessionId],
        );
      }
      await tx.query(
        "INSERT INTO rider_positions(id,shift_id,latitude,longitude,accuracy,heading,observed_at) VALUES($1,$2,$3,$4,$5,$6,$7)",
        [
          randomUUID(),
          s.id,
          p.latitude,
          p.longitude,
          p.accuracy,
          p.heading,
          p.observedAt,
        ],
      );
      return { shift: s };
    });
  });
  app.post("/api/v1/rider/shift/end", async (req) => {
    const u = await auth(req);
    rider(u);
    await db.query(
      "UPDATE rider_shifts SET ended_at=now() WHERE rider_id=$1 AND session_id=$2 AND ended_at IS NULL",
      [u.id, u.sessionId],
    );
    return { ok: true };
  });
  app.post("/api/v1/rider/position", async (req) => {
    const u = await auth(req);
    rider(u);
    await rateLimit(db, "gps", u.id, 100);
    const p = positionSchema.parse(req.body);
    await db.query(
      `INSERT INTO rider_positions(id,shift_id,latitude,longitude,accuracy,heading,observed_at) SELECT $1,id,$2,$3,$4,$5,$6 FROM rider_shifts WHERE rider_id=$7 AND session_id=$8 AND ended_at IS NULL`,
      [
        randomUUID(),
        p.latitude,
        p.longitude,
        p.accuracy,
        p.heading,
        p.observedAt,
        u.id,
        u.sessionId,
      ],
    );
    return { ok: true };
  });
  const visible = `EXISTS(SELECT 1 FROM users viewer WHERE viewer.id=$1 AND (viewer.role_id='owner' OR (viewer.role_id='admin' AND viewer.workplace_id=(SELECT workplace_id FROM users WHERE id=s.rider_id))))`;
  app.get("/api/v1/admin/fleet", async (req) => {
    const u = await auth(req);
    insist(
      ["owner", "admin"].includes(u.role) &&
        u.permissions.includes("fleet.manage"),
      403,
      "FORBIDDEN",
      "Admin fleet access required.",
    );
    const rows = (
      await db.query(
        `SELECT s.id,s.rider_id,u.display_name,p.latitude,p.longitude,p.accuracy,p.heading,p.observed_at,p.received_at FROM rider_shifts s JOIN users u ON u.id=s.rider_id JOIN sessions se ON se.id=s.session_id LEFT JOIN LATERAL(SELECT * FROM rider_positions WHERE shift_id=s.id ORDER BY received_at DESC LIMIT 1)p ON true WHERE s.ended_at IS NULL AND u.status='active' AND u.role_id='rider' AND se.revoked_at IS NULL AND se.expires_at>now() AND se.idle_expires_at>now() AND ${visible} ORDER BY u.display_name`,
        [u.id],
      )
    ).rows;
    for (const row of rows) {
      row.deliveries = (
        await db.query(
          `SELECT o.number,o.status,o.delivery_address FROM orders o JOIN order_dispatch_assignments d ON d.order_id=o.id AND d.ended_at IS NULL WHERE d.rider_id=$2 AND o.status IN ('assigned','picked_up','out','arrived','failed','return_pending') AND EXISTS(SELECT 1 FROM effective_user_scopes sc JOIN brand_branches bb ON bb.brand_id=sc.brand_id AND bb.branch_id=sc.branch_id JOIN brands b ON b.id=sc.brand_id JOIN branches br ON br.id=sc.branch_id WHERE sc.user_id=$1 AND sc.brand_id=o.brand_id AND sc.branch_id=o.booking_branch_id AND bb.active AND b.active AND br.active) AND EXISTS(SELECT 1 FROM effective_user_scopes sc JOIN brand_branches bb ON bb.brand_id=sc.brand_id AND bb.branch_id=sc.branch_id JOIN brands b ON b.id=sc.brand_id JOIN branches br ON br.id=sc.branch_id WHERE sc.user_id=$1 AND sc.brand_id=o.brand_id AND sc.branch_id=o.fulfilment_branch_id AND bb.active AND b.active AND br.active) ORDER BY o.due_at LIMIT 20`,
          [u.id, row.rider_id],
        )
      ).rows;
    }
    return {
      riders: rows,
      smsSimulation: simulatedSms(db),
      serverTime: new Date().toISOString(),
    };
  });
  app.get("/api/v1/admin/fleet/:id/trail", async (req) => {
    const u = await auth(req);
    insist(
      ["owner", "admin"].includes(u.role) &&
        u.permissions.includes("fleet.manage"),
      403,
      "FORBIDDEN",
      "Admin fleet access required.",
    );
    const id = z.uuid().parse((req.params as { id: string }).id);
    const s = (
      await db.query(
        `SELECT s.id FROM rider_shifts s WHERE s.id=$2 AND ${visible}`,
        [u.id, id],
      )
    ).rows[0];
    insist(s, 404, "NOT_FOUND", "Shift not found.");
    return {
      points: (
        await db.query(
          "SELECT latitude,longitude,accuracy,heading,observed_at,received_at FROM rider_positions WHERE shift_id=$1 ORDER BY received_at DESC LIMIT 500",
          [id],
        )
      ).rows.reverse(),
    };
  });
  app.get("/api/v1/admin/test-sms", async (req) => {
    const u = await auth(req);
    insist(
      simulatedSms(db) && ["owner", "admin"].includes(u.role),
      403,
      "FORBIDDEN",
      "Local simulated SMS inbox only.",
    );
    const rows = (
      await db.query(
        `SELECT c.id,c.order_id,c.phone,c.expires_at,i.body FROM delivery_codes c JOIN local_sms_inbox i ON i.code_id=c.id JOIN orders o ON o.id=c.order_id WHERE c.consumed_at IS NULL AND c.invalidated_at IS NULL AND c.expires_at>now() AND EXISTS(SELECT 1 FROM effective_user_scopes sc JOIN brand_branches bb ON bb.brand_id=sc.brand_id AND bb.branch_id=sc.branch_id JOIN brands b ON b.id=sc.brand_id JOIN branches br ON br.id=sc.branch_id WHERE sc.user_id=$1 AND sc.brand_id=o.brand_id AND sc.branch_id=o.booking_branch_id AND bb.active AND b.active AND br.active) AND EXISTS(SELECT 1 FROM effective_user_scopes sc JOIN brand_branches bb ON bb.brand_id=sc.brand_id AND bb.branch_id=sc.branch_id JOIN brands b ON b.id=sc.brand_id JOIN branches br ON br.id=sc.branch_id WHERE sc.user_id=$1 AND sc.brand_id=o.brand_id AND sc.branch_id=o.fulfilment_branch_id AND bb.active AND b.active AND br.active)`,
        [u.id],
      )
    ).rows;
    return { simulation: true, messages: rows };
  });
  app.post("/api/v1/deliveries/:id/code", async (req) => {
    const u = await auth(req);
    rider(u);
    insist(
      options.smsSender || simulatedSms(db),
      503,
      "SMS_NOT_CONFIGURED",
      "Live SMS is not configured. Delivery verification cannot proceed.",
    );
    const id = z.uuid().parse((req.params as { id: string }).id);
    await rateLimit(db, "handover-code", u.id + ":" + id, 5);
    return db.transaction(async (tx) => {
      const row = (
        await tx.query(
          `SELECT o.*,d.id AS assignment_id FROM orders o JOIN order_dispatch_assignments d ON d.order_id=o.id AND d.ended_at IS NULL WHERE o.id=$1 AND o.status='arrived' AND d.rider_id=$2 FOR UPDATE OF o`,
          [id, u.id],
        )
      ).rows[0];
      insist(
        row &&
          u.scopes.some(
            (s) =>
              s.brandId === row.brand_id &&
              s.branchId === row.booking_branch_id,
          ) &&
          u.scopes.some(
            (s) =>
              s.brandId === row.brand_id &&
              s.branchId === row.fulfilment_branch_id,
          ),
        404,
        "NOT_FOUND",
        "Delivery not found.",
      );
      await requireFreshGps(tx, u.id);
      const last = (
        await tx.query(
          "SELECT created_at FROM delivery_codes WHERE order_id=$1 ORDER BY created_at DESC LIMIT 1",
          [id],
        )
      ).rows[0];
      insist(
        !last || Date.now() - new Date(last.created_at).getTime() > 60000,
        429,
        "CODE_COOLDOWN",
        "Wait 60 seconds before resending.",
      );
      await tx.query(
        "UPDATE delivery_codes SET invalidated_at=now() WHERE order_id=$1 AND consumed_at IS NULL AND invalidated_at IS NULL",
        [id],
      );
      const code = String(randomInt(100000, 1000000)),
        codeId = randomUUID();
      await tx.query(
        "INSERT INTO delivery_codes(id,order_id,assignment_id,revision,phone,code_hash,expires_at) VALUES($1,$2,$3,$4,$5,$6,now()+interval '5 minutes')",
        [
          codeId,
          id,
          row.assignment_id,
          row.revision,
          row.recipient_phone,
          codeDigest(codeId, code, options.codeSecret),
        ],
      );
      if (options.smsSender) {
        try {
          await options.smsSender({
            to: row.recipient_phone,
            idempotencyKey: codeId,
            body:
              "Accadio handover code " +
              code +
              ". Share only after receiving your cakes. Expires in 5 minutes.",
          });
        } catch {
          insist(
            false,
            503,
            "SMS_SEND_FAILED",
            "The SMS could not be sent. Please retry shortly.",
          );
        }
      } else
        await tx.query(
          "INSERT INTO local_sms_inbox(code_id,body) VALUES($1,$2)",
          [
            codeId,
            "SIMULATED SMS: Accadio handover code " +
              code +
              ". Share only after receiving your cakes.",
          ],
        );
      return {
        simulation: !options.smsSender,
        message: options.smsSender
          ? "Handover code sent to the booked recipient number."
          : "Test SMS placed in the Admin local inbox. No real SMS was sent.",
        expiresInSeconds: 300,
      };
    });
  });
  // Persistent attempt accounting happens before delivery's transaction so a
  // rejected delivery cannot roll back the retry limit.
  app.addHook("preHandler", async (req) => {
    if (
      !req.url
        .split("?")[0]
        .match(/^\/api\/v1\/deliveries\/[0-9a-f-]+\/progress$/)
    )
      return;
    const body = req.body as any;
    if (body?.action !== "deliver") return;
    const u = await auth(req);
    rider(u);
    await rateLimit(db, "handover-verify", u.id, 20);
    const id = req.url.split("/")[4];
    const current = (
      await db.query(
        "SELECT id,code_hash FROM delivery_codes WHERE order_id=$1 AND consumed_at IS NULL AND invalidated_at IS NULL",
        [id],
      )
    ).rows[0];
    if (
      !current ||
      equal(
        current.code_hash,
        codeDigest(
          current.id,
          String(body.recipientCode || ""),
          options.codeSecret,
        ),
      )
    )
      return;
    await db.query(
      `UPDATE delivery_codes c SET attempts=LEAST(attempts+1,5) WHERE c.order_id=$1 AND c.consumed_at IS NULL AND c.invalidated_at IS NULL AND c.expires_at>now() AND EXISTS(SELECT 1 FROM order_dispatch_assignments d WHERE d.id=c.assignment_id AND d.rider_id=$2 AND d.ended_at IS NULL)`,
      [id, u.id],
    );
  });
}
