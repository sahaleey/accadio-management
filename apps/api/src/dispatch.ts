import { collectionBalance } from "./collections.js";
import { proofsFor, linkProof } from "./proofs.js";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Connection, Database } from "@accadio/database";
import type {
  DispatchAssignment,
  RiderDelivery,
  StaffSession,
} from "@accadio/contracts";
import type { OrderCommand, OrderHelpers } from "./production.js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { insist } from "./service.js";
import { requireFreshGps, consumeDeliveryCode } from "./rider-safety.js";
import { digest } from "./security.js";
const iso = (v: any) => (v ? new Date(v).toISOString() : null);
export async function dispatchDetail(
  db: Connection,
  id: string,
): Promise<DispatchAssignment[]> {
  return (
    await db.query(
      `SELECT d.*,r.display_name AS rider,a.display_name AS assigner,inspector.display_name AS inspector FROM order_dispatch_assignments d JOIN users r ON r.id=d.rider_id JOIN users a ON a.id=d.assigned_by LEFT JOIN users inspector ON inspector.id=d.inspected_by WHERE d.order_id=$1 ORDER BY d.assigned_at DESC,d.id`,
      [id],
    )
  ).rows.map((d) => ({
    id: d.id,
    riderId: d.rider_id,
    riderName: d.rider,
    assignedBy: d.assigned_by,
    assignerName: d.assigner,
    assignedAt: iso(d.assigned_at)!,
    revision: d.revision,
    vehicle: d.vehicle,
    collectiblePaise: Number(d.collectible_paise),
    custodyBy: d.custody_by,
    custodyAt: iso(d.custody_at),
    endedAt: iso(d.ended_at),
    endReason: d.end_reason,
    receivedFrom: d.received_from,
    tripStartedAt: iso(d.trip_started_at),
    arrivedAt: iso(d.arrived_at),
    deliveredAt: iso(d.delivered_at),
    receiverName: d.receiver_name,
    failureAt: iso(d.failure_at),
    failureCategory: d.failure_category,
    failureReason: d.failure_reason,
    failureFromStatus: d.failure_from_status,
    returnRequestedAt: iso(d.return_requested_at),
    returnReason: d.return_reason,
    inspectedBy: d.inspected_by,
    inspectorName: d.inspector,
    inspectedAt: iso(d.inspected_at),
    returnCondition: d.return_condition,
    inspectionNotes: d.inspection_notes,
  }));
}
async function due(db: Connection, id: string) {
  const row = (
    await db.query(
      `SELECT (SELECT sum(quantity::bigint*unit_price_paise) FROM order_lines WHERE order_id=o.id)+o.delivery_charge_paise-o.discount_paise-COALESCE((SELECT sum(amount_paise) FROM order_receipts WHERE order_id=o.id AND status='verified'),0) AS due FROM orders o WHERE o.id=$1`,
      [id],
    )
  ).rows[0];
  return Number(row.due);
}
export async function registerDispatch(
  app: FastifyInstance,
  db: Database,
  authenticate: (
    req: FastifyRequest,
    conn?: Connection,
  ) => Promise<StaffSession>,
  h: OrderHelpers,
  command: OrderCommand,
) {
  const manage = (u: StaffSession) =>
    ["owner", "admin", "packing"].includes(u.role) &&
    u.permissions.includes("delivery.manage");
  const rider = (u: StaffSession) =>
    u.role === "rider" && u.permissions.includes("delivery.own");
  const idOf = (req: FastifyRequest) =>
    z.uuid().parse((req.params as { id: string }).id);
  const fields = {
    requestId: z.uuid(),
    expectedVersion: z.number().int().min(1),
  };
  async function currentPacking(tx: Connection, row: Record<string, any>) {
    const check = (
      await tx.query(
        `SELECT c.id FROM order_packing_checks c WHERE c.order_id=$1 AND c.revision=$2 AND c.verified_at IS NOT NULL AND c.invalidated_at IS NULL AND (SELECT count(*) FROM order_lines WHERE order_id=$1)>0 AND NOT EXISTS(SELECT 1 FROM order_lines l LEFT JOIN order_production_lines p ON p.line_id=l.id WHERE l.order_id=$1 AND (p.line_id IS NULL OR p.state<>'released' OR p.released_revision IS DISTINCT FROM $2))`,
        [row.id, row.revision],
      )
    ).rows[0];
    insist(
      check,
      409,
      "PACKING_REQUIRED",
      "Current independent Packing verification and all maker releases are required.",
    );
    return check;
  }
  app.get("/api/v1/orders/:id/dispatch/riders", async (req) => {
    const u = await authenticate(req);
    insist(
      manage(u),
      403,
      "FORBIDDEN",
      "Dispatch management access is required.",
    );
    const row = await h.find(db, u, idOf(req));
    const result = await db.query(
      `SELECT u.id,u.display_name AS "displayName" FROM users u CROSS JOIN orders o WHERE o.id=$1 AND u.status='active' AND u.role_id='rider' AND ${h.scopeSql(2).replaceAll("$2", "u.id")} ORDER BY u.display_name,u.id`,
      [row.id],
    );
    return { riders: result.rows };
  });
  app.post("/api/v1/orders/:id/dispatch/assign", async (req) => {
    const input = z
      .object({
        ...fields,
        riderId: z.uuid(),
        vehicle: z.string().trim().min(1).max(100),
        recipientChecked: z.literal(true),
        transportChecked: z.literal(true),
        reason: z.string().trim().max(250).default(""),
      })
      .strict()
      .parse(req.body);
    return command(
      req,
      "dispatch_assigned",
      input,
      manage,
      async (tx, u, row) => {
        insist(
          row.type === "delivery" &&
            ["verified", "assigned", "failed"].includes(row.status),
          409,
          "DISPATCH_STATE",
          "Only a Packing-verified delivery can be assigned or reassigned before custody.",
        );
        const check = await currentPacking(tx, row);
        const previous = (
          await tx.query(
            "SELECT * FROM order_dispatch_assignments WHERE order_id=$1 AND ended_at IS NULL",
            [row.id],
          )
        ).rows[0];
        if (previous) {
          insist(
            !previous.custody_at,
            409,
            "CUSTODY_LOCKED",
            "Custody has already been accepted.",
          );
          insist(
            previous.rider_id !== input.riderId,
            409,
            "SAME_RIDER",
            "Choose a different rider.",
          );
          insist(
            input.reason,
            422,
            "REASON_REQUIRED",
            "Explain the reassignment.",
          );
        }
        await tx.query("SELECT id FROM users WHERE id=$1 FOR SHARE", [
          input.riderId,
        ]);
        const selected = (
          await tx.query(
            `SELECT u.id,u.display_name FROM users u CROSS JOIN orders o WHERE u.id=$1 AND o.id=$2 AND u.role_id='rider' AND u.status='active' AND ${h.scopeSql(1)}`,
            [input.riderId, row.id],
          )
        ).rows[0];
        insist(
          selected,
          422,
          "RIDER_UNAVAILABLE",
          "Choose an active Rider assigned to this brand and both branches.",
        );
        if (previous)
          await tx.query(
            "UPDATE order_dispatch_assignments SET ended_by=$1,ended_at=now(),end_reason=$2 WHERE id=$3",
            [u.id, input.reason, previous.id],
          );
        const balance = await due(tx, row.id);
        await tx.query(
          "INSERT INTO order_dispatch_assignments(id,order_id,rider_id,assigned_by,revision,packing_check_id,vehicle,collectible_paise,recipient_checked,transport_checked) VALUES($1,$2,$3,$4,$5,$6,$7,$8,true,true)",
          [
            randomUUID(),
            row.id,
            selected.id,
            u.id,
            row.revision,
            check.id,
            input.vehicle,
            balance,
          ],
        );
        await tx.query("UPDATE orders SET status='assigned' WHERE id=$1", [
          row.id,
        ]);
        await h.event(
          tx,
          row.id,
          u,
          "dispatch_assigned",
          `${previous ? "Reassigned" : "Assigned"} to ${selected.display_name}; physical custody is pending.${input.reason ? " " + input.reason : ""}`,
          {
            riderId: selected.id,
            vehicle: input.vehicle,
            collectiblePaise: balance,
            reason: input.reason,
          },
        );
      },
    );
  });
  app.post("/api/v1/orders/:id/dispatch/withdraw", async (req) => {
    const input = z
      .object({ ...fields, reason: z.string().trim().min(1).max(250) })
      .strict()
      .parse(req.body);
    return command(
      req,
      "dispatch_withdrawn",
      input,
      manage,
      async (tx, u, row) => {
        insist(
          ["assigned", "failed"].includes(row.status),
          409,
          "CUSTODY_LOCKED",
          "Only an assignment awaiting physical custody can be withdrawn.",
        );
        const result = await tx.query(
          "UPDATE order_dispatch_assignments SET ended_by=$1,ended_at=now(),end_reason=$2 WHERE order_id=$3 AND ended_at IS NULL AND custody_at IS NULL RETURNING id",
          [u.id, input.reason, row.id],
        );
        insist(
          result.rows.length,
          409,
          "CUSTODY_LOCKED",
          "This assignment can no longer be withdrawn.",
        );
        await tx.query("UPDATE orders SET status='verified' WHERE id=$1", [
          row.id,
        ]);
        await h.event(
          tx,
          row.id,
          u,
          "dispatch_withdrawn",
          "Assignment withdrawn before handover. " + input.reason,
          { reason: input.reason },
        );
      },
    );
  });
  function requireRider(u: StaffSession) {
    insist(
      rider(u),
      403,
      "FORBIDDEN",
      "An individual Rider account is required.",
    );
  }
  const base = `SELECT o.*,b.name AS brand,fb.name AS fulfilment_branch FROM orders o JOIN brands b ON b.id=o.brand_id JOIN branches fb ON fb.id=o.fulfilment_branch_id`;
  const own = `${h.scopeSql(1)} AND o.type='delivery' AND o.status IN ('assigned','picked_up','out','arrived','delivered','failed','return_pending','returned','completed') AND EXISTS(SELECT 1 FROM order_dispatch_assignments d WHERE d.order_id=o.id AND d.rider_id=$1 AND d.ended_at IS NULL)`;
  async function findOwn(
    tx: Connection,
    u: StaffSession,
    id: string,
    lock = false,
  ) {
    requireRider(u);
    const row = (
      await tx.query(
        base + ` WHERE o.id=$2 AND ${own}` + (lock ? " FOR UPDATE OF o" : ""),
        [u.id, id],
      )
    ).rows[0];
    insist(
      row,
      404,
      "DELIVERY_NOT_FOUND",
      "Delivery not found in your assignments.",
    );
    return row;
  }
  async function detail(
    tx: Connection,
    u: StaffSession,
    id: string,
  ): Promise<RiderDelivery> {
    const row = await findOwn(tx, u, id, true);
    const assignment = (await dispatchDetail(tx, id)).find(
      (d) => !d.endedAt && d.riderId === u.id,
    )!;
    const lines = (
      await tx.query(
        'SELECT id,flavour,weight_label AS "weightLabel",quantity,packaging FROM order_lines WHERE order_id=$1 ORDER BY position',
        [id],
      )
    ).rows;
    return {
      id,
      number: row.number,
      version: row.version,
      revision: row.revision,
      status: row.status,
      brand: row.brand,
      fulfilmentBranch: row.fulfilment_branch,
      dueAt: iso(row.due_at)!,
      recipientName: row.recipient_name || row.customer_name,
      recipientPhone: row.recipient_phone,
      deliveryAddress: row.delivery_address,
      landmark: row.landmark,
      deliveryNotes: row.delivery_notes,
      currentDuePaise: await due(tx, id),
      availableToCollectPaise: await collectionBalance(tx, id),
      proofs: await proofsFor(tx, id, assignment.id),
      assignment,
      lines: lines as RiderDelivery["lines"],
    };
  }
  app.get("/api/v1/deliveries", async (req) => {
    const u = await authenticate(req);
    requireRider(u);
    const q = z
      .object({
        page: z.coerce.number().int().min(1).max(10000).default(1),
        status: z
          .enum([
            "",
            "assigned",
            "picked_up",
            "out",
            "arrived",
            "delivered",
            "failed",
            "return_pending",
            "returned",
            "completed",
          ])
          .default(""),
      })
      .parse(req.query);
    const clause = own + ` AND ($2='' OR o.status=$2)`;
    const total = Number(
      (
        await db.query("SELECT count(*) FROM orders o WHERE " + clause, [
          u.id,
          q.status,
        ])
      ).rows[0].count,
    );
    const rows = (
      await db.query(
        base + ` WHERE ${clause} ORDER BY o.due_at,o.id LIMIT 20 OFFSET $3`,
        [u.id, q.status, (q.page - 1) * 20],
      )
    ).rows;
    return {
      deliveries: rows.map((o) => ({
        id: o.id,
        number: o.number,
        status: o.status,
        brand: o.brand,
        fulfilmentBranch: o.fulfilment_branch,
        dueAt: iso(o.due_at),
        recipientName: o.recipient_name || o.customer_name,
      })),
      total,
      page: q.page,
      pageSize: 20,
    };
  });
  app.get("/api/v1/deliveries/:id", async (req) => {
    const u = await authenticate(req);
    return db.transaction((tx) => detail(tx, u, idOf(req)));
  });
  app.post("/api/v1/deliveries/:id/custody", async (req) => {
    const input = z
      .object({
        ...fields,
        assignmentId: z.uuid(),
        receivedFrom: z.string().trim().min(1).max(120),
        cakesChecked: z.literal(true),
        transportChecked: z.literal(true),
        received: z.literal(true),
      })
      .strict()
      .parse(req.body);
    const initial = await authenticate(req);
    requireRider(initial);
    const id = idOf(req);
    return db.transaction(async (tx) => {
      await tx.query("SELECT id FROM users WHERE id=$1 FOR SHARE", [
        initial.id,
      ]);
      const u = await authenticate(req, tx);
      requireRider(u);
      const row = await findOwn(tx, u, id, true);
      const hash = digest(
        h.canonical({ name: "dispatch_custody", id, payload: input }),
      );
      const inserted = await tx.query(
        "INSERT INTO order_commands(actor_id,request_id,command,order_id,normalized_payload_hash) VALUES($1,$2,'dispatch_custody',$3,$4) ON CONFLICT(actor_id,request_id) DO NOTHING RETURNING request_id",
        [u.id, input.requestId, id, hash],
      );
      if (!inserted.rows.length) {
        const old = (
          await tx.query(
            "SELECT * FROM order_commands WHERE actor_id=$1 AND request_id=$2",
            [u.id, input.requestId],
          )
        ).rows[0];
        insist(
          old.command === "dispatch_custody" &&
            old.normalized_payload_hash === hash,
          409,
          "REQUEST_REUSED",
          "This request ID was used for different content.",
        );
        return detail(tx, u, id);
      }
      insist(
        row.version === input.expectedVersion,
        409,
        "VERSION_CONFLICT",
        "Someone updated this order. Reload and review the latest handover.",
      );
      insist(
        row.status === "assigned",
        409,
        "CUSTODY_LOCKED",
        "Physical custody has already been accepted.",
      );
      await requireFreshGps(tx, u.id);
      const check = await currentPacking(tx, row);
      const result = await tx.query(
        "UPDATE order_dispatch_assignments SET custody_by=$1,custody_at=now(),received_from=$2 WHERE id=$3 AND order_id=$4 AND rider_id=$1 AND ended_at IS NULL AND custody_at IS NULL AND revision=$5 AND packing_check_id=$6 RETURNING id",
        [
          u.id,
          input.receivedFrom,
          input.assignmentId,
          id,
          row.revision,
          check.id,
        ],
      );
      insist(
        result.rows.length,
        409,
        "ASSIGNMENT_CHANGED",
        "The assignment has changed. Reload before accepting custody.",
      );
      await tx.query(
        "UPDATE orders SET status='picked_up',version=version+1,updated_at=now(),updated_by=$1 WHERE id=$2",
        [u.id, id],
      );
      await h.event(
        tx,
        id,
        u,
        "dispatch_custody",
        "Assigned rider confirmed physical receipt of cakes and boxes.",
        { receivedFrom: input.receivedFrom, assignmentId: input.assignmentId },
      );
      await tx.query(
        "UPDATE order_commands SET resulting_version=(SELECT version FROM orders WHERE id=$1) WHERE actor_id=$2 AND request_id=$3",
        [id, u.id, input.requestId],
      );
      return detail(tx, u, id);
    });
  });
  app.post("/api/v1/deliveries/:id/progress", async (req) => {
    const input = z
      .object({
        ...fields,
        assignmentId: z.uuid(),
        action: z.enum(["start", "arrive", "deliver"]),
        proofId: z.uuid().optional(),
        confirmed: z.literal(true),
        receiverName: z.string().trim().max(120).default(""),
        recipientCode: z
          .string()
          .regex(/^\d{6}$/)
          .optional(),
      })
      .strict()
      .parse(req.body);
    const initial = await authenticate(req);
    requireRider(initial);
    const id = idOf(req);
    return db.transaction(async (tx) => {
      await tx.query("SELECT id FROM users WHERE id=$1 FOR SHARE", [
        initial.id,
      ]);
      const u = await authenticate(req, tx);
      requireRider(u);
      const row = await findOwn(tx, u, id, true);
      const name = "delivery_" + input.action,
        hash = digest(h.canonical({ name, id, payload: input }));
      const inserted = await tx.query(
        "INSERT INTO order_commands(actor_id,request_id,command,order_id,normalized_payload_hash) VALUES($1,$2,$3,$4,$5) ON CONFLICT(actor_id,request_id) DO NOTHING RETURNING request_id",
        [u.id, input.requestId, name, id, hash],
      );
      if (!inserted.rows.length) {
        const old = (
          await tx.query(
            "SELECT * FROM order_commands WHERE actor_id=$1 AND request_id=$2",
            [u.id, input.requestId],
          )
        ).rows[0];
        insist(
          old.command === name && old.normalized_payload_hash === hash,
          409,
          "REQUEST_REUSED",
          "This request ID was used for different content.",
        );
        return detail(tx, u, id);
      }
      insist(
        row.version === input.expectedVersion,
        409,
        "VERSION_CONFLICT",
        "Someone updated this delivery. Reload before continuing.",
      );
      const expected = {
        start: "picked_up",
        arrive: "out",
        deliver: "arrived",
      }[input.action];
      insist(
        row.status === expected,
        409,
        "DELIVERY_STATE",
        "Follow the delivery stages in order. Reload the current delivery.",
      );
      if (input.action === "deliver")
        insist(
          input.receiverName,
          422,
          "RECEIVER_REQUIRED",
          "Record the person who actually received the cakes.",
        );
      await requireFreshGps(tx, u.id);
      if (input.action === "deliver")
        await consumeDeliveryCode(
          tx,
          id,
          input.assignmentId,
          row.revision,
          input.recipientCode || "",
          h.codeSecret,
        );
      insist(
        input.action === "deliver" || !input.proofId,
        422,
        "PROOF_ACTION",
        "Attach handover photos only when confirming recipient handover.",
      );
      if (input.action === "deliver")
        await linkProof(tx, u, row, input.proofId, input.assignmentId);
      const column = {
        start: "trip_started_at",
        arrive: "arrived_at",
        deliver: "delivered_at",
      }[input.action];
      const result = await tx.query(
        `UPDATE order_dispatch_assignments SET ${column}=now()${input.action === "deliver" ? ",receiver_name=$4" : ""} WHERE id=$1 AND order_id=$2 AND rider_id=$3 AND ended_at IS NULL AND custody_at IS NOT NULL RETURNING id`,
        [
          input.assignmentId,
          id,
          u.id,
          ...(input.action === "deliver" ? [input.receiverName] : []),
        ],
      );
      insist(
        result.rows.length,
        409,
        "ASSIGNMENT_CHANGED",
        "Assignment changed. Reload this delivery.",
      );
      const status = { start: "out", arrive: "arrived", deliver: "delivered" }[
        input.action
      ];
      await tx.query(
        "UPDATE orders SET status=$1,version=version+1,updated_at=now(),updated_by=$2 WHERE id=$3",
        [status, u.id, id],
      );
      await h.event(
        tx,
        id,
        u,
        name,
        {
          start: "Rider started the delivery trip.",
          arrive: "Rider confirmed arrival at the delivery address.",
          deliver: "Rider confirmed handover to the named recipient.",
        }[input.action],
        {
          assignmentId: input.assignmentId,
          ...(input.action === "deliver"
            ? {
                receiverName: input.receiverName,
                ...(input.proofId ? { proofId: input.proofId } : {}),
              }
            : {}),
        },
      );
      await tx.query(
        "UPDATE order_commands SET resulting_version=(SELECT version FROM orders WHERE id=$1) WHERE actor_id=$2 AND request_id=$3",
        [id, u.id, input.requestId],
      );
      return detail(tx, u, id);
    });
  });
  app.post("/api/v1/deliveries/:id/exception", async (req) => {
    const input = z
      .object({
        ...fields,
        assignmentId: z.uuid(),
        action: z.enum(["fail", "request_return"]),
        category: z
          .enum([
            "customer_unavailable",
            "address_issue",
            "transport_issue",
            "damaged_goods",
            "location_issue",
            "other",
          ])
          .optional(),
        reason: z.string().trim().min(1).max(500),
      })
      .strict()
      .parse(req.body);
    const initial = await authenticate(req);
    requireRider(initial);
    const id = idOf(req);
    return db.transaction(async (tx) => {
      await tx.query("SELECT id FROM users WHERE id=$1 FOR SHARE", [
        initial.id,
      ]);
      const u = await authenticate(req, tx);
      requireRider(u);
      const row = await findOwn(tx, u, id, true);
      const name = "delivery_" + input.action,
        hash = digest(h.canonical({ name, id, payload: input }));
      const inserted = await tx.query(
        "INSERT INTO order_commands(actor_id,request_id,command,order_id,normalized_payload_hash) VALUES($1,$2,$3,$4,$5) ON CONFLICT(actor_id,request_id) DO NOTHING RETURNING request_id",
        [u.id, input.requestId, name, id, hash],
      );
      if (!inserted.rows.length) {
        const old = (
          await tx.query(
            "SELECT * FROM order_commands WHERE actor_id=$1 AND request_id=$2",
            [u.id, input.requestId],
          )
        ).rows[0];
        insist(
          old.command === name && old.normalized_payload_hash === hash,
          409,
          "REQUEST_REUSED",
          "This request ID was used for different content.",
        );
        return detail(tx, u, id);
      }
      insist(
        row.version === input.expectedVersion,
        409,
        "VERSION_CONFLICT",
        "Someone updated this delivery. Reload before continuing.",
      );
      const assignment = (
        await tx.query(
          "SELECT * FROM order_dispatch_assignments WHERE id=$1 AND order_id=$2 AND rider_id=$3 AND ended_at IS NULL",
          [input.assignmentId, id, u.id],
        )
      ).rows[0];
      insist(
        assignment,
        409,
        "ASSIGNMENT_CHANGED",
        "Reload the current assignment.",
      );
      if (input.action === "fail") {
        insist(
          ["assigned", "picked_up", "out", "arrived"].includes(row.status),
          409,
          "EXCEPTION_STATE",
          "Only an active, undelivered assignment can be reported failed.",
        );
        insist(
          input.category,
          422,
          "CATEGORY_REQUIRED",
          "Choose the failure category.",
        );
        await tx.query(
          "UPDATE order_dispatch_assignments SET failure_by=$1,failure_at=now(),failure_category=$2,failure_reason=$3,failure_from_status=$4 WHERE id=$5",
          [u.id, input.category, input.reason, row.status, assignment.id],
        );
      } else {
        insist(
          row.status === "failed" && assignment.custody_at,
          409,
          "EXCEPTION_STATE",
          "A failed delivery with rider custody is required before requesting a return.",
        );
        await tx.query(
          "UPDATE order_dispatch_assignments SET return_requested_at=now(),return_reason=$1 WHERE id=$2",
          [input.reason, assignment.id],
        );
      }
      await tx.query(
        "UPDATE delivery_codes SET invalidated_at=now() WHERE order_id=$1 AND consumed_at IS NULL AND invalidated_at IS NULL",
        [id],
      );
      await tx.query(
        "DELETE FROM local_sms_inbox WHERE code_id IN(SELECT id FROM delivery_codes WHERE order_id=$1 AND invalidated_at IS NOT NULL)",
        [id],
      );
      await tx.query(
        "UPDATE orders SET status=$1,version=version+1,updated_at=now(),updated_by=$2 WHERE id=$3",
        [input.action === "fail" ? "failed" : "return_pending", u.id, id],
      );
      await h.event(
        tx,
        id,
        u,
        name,
        (input.action === "fail"
          ? "Delivery failed: "
          : "Return requested; rider retains custody until inspection: ") +
          input.reason,
        { assignmentId: assignment.id, category: input.category || null },
      );
      await tx.query(
        "UPDATE order_commands SET resulting_version=(SELECT version FROM orders WHERE id=$1) WHERE actor_id=$2 AND request_id=$3",
        [id, u.id, input.requestId],
      );
      return detail(tx, u, id);
    });
  });
  app.post("/api/v1/orders/:id/dispatch/inspect-return", async (req) => {
    const input = z
      .object({
        ...fields,
        assignmentId: z.uuid(),
        condition: z.enum(["intact", "damaged", "partial", "none"]),
        notes: z.string().trim().min(1).max(500),
        inspected: z.literal(true),
      })
      .strict()
      .parse(req.body);
    return command(
      req,
      "delivery_return_inspected",
      input,
      manage,
      async (tx, u, row) => {
        insist(
          row.status === "return_pending",
          409,
          "EXCEPTION_STATE",
          "The rider must request return inspection first.",
        );
        const changed = await tx.query(
          "UPDATE order_dispatch_assignments SET inspected_by=$1,inspected_at=now(),return_condition=$2,inspection_notes=$3 WHERE id=$4 AND order_id=$5 AND ended_at IS NULL AND custody_at IS NOT NULL AND return_requested_at IS NOT NULL AND inspected_at IS NULL AND rider_id<>$1 RETURNING id",
          [u.id, input.condition, input.notes, input.assignmentId, row.id],
        );
        insist(
          changed.rows.length,
          409,
          "ASSIGNMENT_CHANGED",
          "Return inspection is no longer available. Reload this order.",
        );
        await tx.query("UPDATE orders SET status='returned' WHERE id=$1", [
          row.id,
        ]);
        await h.event(
          tx,
          row.id,
          u,
          "delivery_return_inspected",
          "Packing received the return inspection: " +
            input.condition +
            ". " +
            input.notes,
          { assignmentId: input.assignmentId, condition: input.condition },
        );
      },
    );
  });
}
