import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Database, Connection } from "@accadio/database";
import type {
  StaffSession,
  OrderDetail,
  ProductionLine,
} from "@accadio/contracts";
import { z } from "zod";
import { insist } from "./service.js";
import { digest } from "./security.js";
import { registerPacking } from "./packing.js";
import { registerDispatch } from "./dispatch.js";
import { registerFulfilment } from "./fulfilment.js";
import { randomUUID } from "node:crypto";

type Row = Record<string, any>;
export type OrderCommand = (
  req: FastifyRequest,
  name: string,
  input: { requestId: string; expectedVersion: number },
  allowed: (u: StaffSession) => boolean,
  fn: (tx: Connection, u: StaffSession, row: Row) => Promise<void>,
) => Promise<OrderDetail>;
export type OrderHelpers = {
  codeSecret?: string;
  find: (
    db: Connection,
    user: StaffSession,
    id: string,
    lock?: boolean,
  ) => Promise<Row>;
  detail: (
    db: Connection,
    user: StaffSession,
    id: string,
  ) => Promise<OrderDetail>;
  event: (
    db: Connection,
    id: string,
    user: StaffSession,
    action: string,
    note: string,
    metadata?: Record<string, unknown>,
  ) => Promise<void>;
  canonical: (value: any) => string;
  scopeSql: (position: number) => string;
};
const iso = (v: any) => (v ? new Date(v).toISOString() : null);
export async function productionDetail(
  db: Connection,
  row: Row,
): Promise<OrderDetail["production"]> {
  const accepted = row.accepted_by
    ? (
        await db.query("SELECT display_name FROM users WHERE id=$1", [
          row.accepted_by,
        ])
      ).rows[0]
    : null;
  const lines: ProductionLine[] = (
    await db.query(
      `SELECT p.*,a.display_name AS assignee,r.display_name AS recorder,m.display_name AS maker FROM order_production_lines p LEFT JOIN users a ON a.id=p.assignee_id LEFT JOIN users r ON r.id=p.recorded_by LEFT JOIN users m ON m.id=p.maker_id JOIN order_lines l ON l.id=p.line_id WHERE p.order_id=$1 ORDER BY l.position`,
      [row.id],
    )
  ).rows.map((p) => ({
    lineId: p.line_id,
    state: p.state,
    assigneeId: p.assignee_id,
    assigneeName: p.assignee,
    assignedBy: p.assigned_by,
    assignedAt: iso(p.assigned_at),
    batch: p.batch,
    ingredients: p.ingredients,
    recordedBy: p.recorded_by,
    recordedName: p.recorder,
    recordedAt: iso(p.recorded_at),
    makerId: p.maker_id,
    makerName: p.maker,
    releasedAt: iso(p.released_at),
    releasedRevision: p.released_revision,
  }));
  return {
    pendingAckRevision: row.pending_ack_revision || null,
    amendments: (
      await db.query(
        `SELECT a.*,u.display_name AS changer,v.display_name AS acknowledger FROM order_amendments a JOIN users u ON u.id=a.changed_by LEFT JOIN users v ON v.id=a.acknowledged_by WHERE a.order_id=$1 ORDER BY a.revision DESC`,
        [row.id],
      )
    ).rows.map((a) => ({
      id: a.id,
      lineId: a.line_id,
      revision: a.revision,
      oldInscription: a.old_inscription,
      newInscription: a.new_inscription,
      reason: a.reason,
      changedBy: a.changer,
      changedAt: iso(a.changed_at)!,
      acknowledgedBy: a.acknowledger,
      acknowledgedAt: iso(a.acknowledged_at),
    })),
    acceptedBy: row.accepted_by || null,
    acceptedName: accepted?.display_name || null,
    acceptedAt: iso(row.accepted_at),
    lines,
  };
}

export async function registerProduction(
  app: FastifyInstance,
  db: Database,
  authenticate: (
    req: FastifyRequest,
    conn?: Connection,
  ) => Promise<StaffSession>,
  h: OrderHelpers,
) {
  const management = (u: StaffSession) =>
    ["owner", "admin", "production"].includes(u.role) &&
    (u.role === "owner" || !!u.factoryAccess) &&
    u.permissions.includes("production.manage");
  const recording = (u: StaffSession) =>
    u.role === "production" && u.permissions.includes("production.record");
  const required = (max: number) => z.string().trim().min(1).max(max);
  const fields = {
    requestId: z.uuid(),
    expectedVersion: z.number().int().min(1),
  };
  const notes = {
    batch: z.string().trim().max(90),
    ingredients: z.string().trim().max(500),
  };
  const idOf = (req: FastifyRequest) =>
    z.uuid().parse((req.params as { id: string }).id);

  async function command(
    req: FastifyRequest,
    name: string,
    input: { requestId: string; expectedVersion: number },
    allowed: (u: StaffSession) => boolean,
    fn: (tx: Connection, u: StaffSession, row: Row) => Promise<void>,
  ) {
    const id = idOf(req),
      initial = await authenticate(req);
    insist(
      allowed(initial),
      403,
      "FORBIDDEN",
      "Your account cannot perform this workflow action.",
    );
    return db.transaction(async (tx) => {
      await tx.query("SELECT id FROM users WHERE id=$1 FOR SHARE", [
        initial.id,
      ]);
      const user = await authenticate(req, tx);
      insist(
        allowed(user),
        403,
        "FORBIDDEN",
        "Your workflow access has changed. Reload the workspace.",
      );
      const row = await h.find(tx, user, id, true);
      const hash = digest(h.canonical({ name, id, payload: input }));
      const inserted = await tx.query(
        "INSERT INTO order_commands(actor_id,request_id,command,order_id,normalized_payload_hash) VALUES($1,$2,$3,$4,$5) ON CONFLICT(actor_id,request_id) DO NOTHING RETURNING request_id",
        [user.id, input.requestId, name, id, hash],
      );
      if (!inserted.rows.length) {
        const previous = (
          await tx.query(
            "SELECT * FROM order_commands WHERE actor_id=$1 AND request_id=$2",
            [user.id, input.requestId],
          )
        ).rows[0];
        insist(
          previous.command === name &&
            previous.normalized_payload_hash === hash,
          409,
          "REQUEST_REUSED",
          "This request ID was used for different content. Start a new action.",
        );
        return h.detail(tx, user, id);
      }
      insist(
        row.version === input.expectedVersion,
        409,
        "VERSION_CONFLICT",
        "Someone updated this order. Reload and review their changes before continuing.",
      );
      await tx.query(
        "UPDATE orders SET version=version+1,updated_at=now(),updated_by=$1 WHERE id=$2",
        [user.id, id],
      );
      await fn(tx, user, row);
      await tx.query(
        "UPDATE order_commands SET resulting_version=(SELECT version FROM orders WHERE id=$1) WHERE actor_id=$2 AND request_id=$3",
        [id, user.id, input.requestId],
      );
      return h.detail(tx, user, id);
    });
  }
  const preparing = (row: Row) => {
    insist(
      !row.pending_ack_revision,
      409,
      "REVISION_ACK_REQUIRED",
      "Production must acknowledge the current inscription revision before assigning or recording further work.",
    );
    insist(
      row.status === "preparing",
      409,
      "PRODUCTION_STATE",
      "This order must be in preparation for this action.",
    );
  };
  async function line(tx: Connection, row: Row, lineId: string) {
    const p = (
      await tx.query(
        "SELECT p.*,l.position FROM order_production_lines p JOIN order_lines l ON l.id=p.line_id WHERE p.order_id=$1 AND p.line_id=$2",
        [row.id, lineId],
      )
    ).rows[0];
    insist(p, 404, "LINE_NOT_FOUND", "Cake line not found on this order.");
    return p;
  }
  function assigned(u: StaffSession, p: Row) {
    insist(
      p.assignee_id === u.id,
      403,
      "ACTUAL_MAKER_REQUIRED",
      "Only the assigned Production employee can record this work. Reassign the line before a different maker takes over.",
    );
    insist(
      p.state !== "released",
      409,
      "LINE_RELEASED",
      "This line has already been released. Reopen it with a reason before recording more work.",
    );
  }
  app.get("/api/v1/orders/:id/production/makers", async (req) => {
    const u = await authenticate(req);
    insist(
      management(u),
      403,
      "FORBIDDEN",
      "Production management access is required.",
    );
    const row = await h.find(db, u, idOf(req));
    // The scope expression uses the same active brand/branch checks as order reads.
    const eligible = h.scopeSql(2).replaceAll("$2", "u.id");
    const result = await db.query(
      `SELECT u.id,u.display_name AS "displayName" FROM users u CROSS JOIN orders o WHERE o.id=$1 AND u.status='active' AND u.role_id='production' AND ${eligible} ORDER BY u.display_name,u.id`,
      [row.id],
    );
    return { makers: result.rows };
  });
  app.post("/api/v1/orders/:id/production/accept", async (req) => {
    const input = z.object(fields).strict().parse(req.body);
    return command(
      req,
      "production_accepted",
      input,
      management,
      async (tx, u, row) => {
        insist(
          row.status === "submitted",
          409,
          "PRODUCTION_STATE",
          "Only a submitted order can be accepted.",
        );
        await tx.query(
          "UPDATE orders SET status='preparing',accepted_by=$1,accepted_at=now() WHERE id=$2",
          [u.id, row.id],
        );
        await tx.query(
          "INSERT INTO order_production_lines(line_id,order_id) SELECT id,order_id FROM order_lines WHERE order_id=$1",
          [row.id],
        );
        await h.event(
          tx,
          row.id,
          u,
          "production_accepted",
          "Production accepted the submitted specifications.",
        );
      },
    );
  });
  app.post("/api/v1/orders/:id/production/assign", async (req) => {
    const input = z
      .object({
        ...fields,
        lineId: z.uuid(),
        makerId: z.uuid(),
        reason: z.string().trim().max(220).default(""),
      })
      .strict()
      .parse(req.body);
    return command(
      req,
      "production_assigned",
      input,
      management,
      async (tx, u, row) => {
        preparing(row);
        const p = await line(tx, row, input.lineId);
        insist(
          p.state !== "released",
          409,
          "LINE_RELEASED",
          "Reopen a released line before changing its maker.",
        );
        insist(
          p.assignee_id !== input.makerId,
          409,
          "SAME_MAKER",
          "Choose a different maker.",
        );
        if (p.assignee_id)
          insist(
            input.reason,
            422,
            "REASON_REQUIRED",
            "Explain why this cake line is being reassigned.",
          );
        await tx.query("SELECT id FROM users WHERE id=$1 FOR SHARE", [
          input.makerId,
        ]);
        const maker = (
          await tx.query(
            `SELECT u.id,u.display_name FROM users u CROSS JOIN orders o WHERE u.id=$1 AND o.id=$2 AND u.status='active' AND u.role_id='production' AND ${h.scopeSql(1)}`,
            [input.makerId, row.id],
          )
        ).rows[0];
        insist(
          maker,
          422,
          "MAKER_UNAVAILABLE",
          "Choose an active Production employee assigned to this brand and both branches.",
        );
        await tx.query(
          "UPDATE order_production_lines SET state='assigned',assignee_id=$1,assigned_by=$2,assigned_at=now(),batch='',ingredients='',recorded_by=NULL,recorded_at=NULL WHERE line_id=$3",
          [maker.id, u.id, p.line_id],
        );
        await h.event(
          tx,
          row.id,
          u,
          "production_assigned",
          `Line ${p.position + 1} ${p.assignee_id ? "reassigned" : "assigned"} to ${maker.display_name}.${input.reason ? " " + input.reason : ""}`,
          {
            lineId: p.line_id,
            previous: p,
            makerId: maker.id,
            reason: input.reason,
          },
        );
      },
    );
  });
  app.post("/api/v1/orders/:id/production/progress", async (req) => {
    const input = z
      .object({ ...fields, lineId: z.uuid(), ...notes })
      .strict()
      .parse(req.body);
    return command(
      req,
      "production_progress",
      input,
      recording,
      async (tx, u, row) => {
        preparing(row);
        const p = await line(tx, row, input.lineId);
        assigned(u, p);
        await tx.query(
          "UPDATE order_production_lines SET state='in_progress',batch=$1,ingredients=$2,recorded_by=$3,recorded_at=now() WHERE line_id=$4",
          [input.batch, input.ingredients, u.id, p.line_id],
        );
        await h.event(
          tx,
          row.id,
          u,
          "production_progress",
          `Preparation notes saved for line ${p.position + 1}.`,
          {
            lineId: p.line_id,
            batch: input.batch,
            ingredients: input.ingredients,
          },
        );
      },
    );
  });
  app.post("/api/v1/orders/:id/production/release", async (req) => {
    const input = z
      .object({
        ...fields,
        lineId: z.uuid(),
        batch: required(90),
        ingredients: required(500),
        specificationChecked: z.literal(true),
        inscriptionChecked: z.literal(true),
        finishChecked: z.literal(true),
      })
      .strict()
      .parse(req.body);
    return command(
      req,
      "production_released",
      input,
      recording,
      async (tx, u, row) => {
        preparing(row);
        const p = await line(tx, row, input.lineId);
        assigned(u, p);
        await tx.query(
          "UPDATE order_production_lines SET state='released',batch=$1,ingredients=$2,recorded_by=$3,recorded_at=now(),maker_id=$3,released_at=now(),released_revision=$4,specification_checked=true,inscription_checked=true,finish_checked=true WHERE line_id=$5",
          [input.batch, input.ingredients, u.id, row.revision, p.line_id],
        );
        const remaining = Number(
          (
            await tx.query(
              "SELECT count(*) FROM order_production_lines WHERE order_id=$1 AND state<>'released'",
              [row.id],
            )
          ).rows[0].count,
        );
        if (!remaining)
          await tx.query("UPDATE orders SET status='ready' WHERE id=$1", [
            row.id,
          ]);
        await h.event(
          tx,
          row.id,
          u,
          "production_released",
          `Line ${p.position + 1} checked and released from batch ${input.batch}.${!remaining ? " All lines ready for Packing." : ""}`,
          {
            lineId: p.line_id,
            batch: input.batch,
            ingredients: input.ingredients,
            revision: row.revision,
            specificationChecked: true,
            inscriptionChecked: true,
            finishChecked: true,
          },
        );
      },
    );
  });
  app.post("/api/v1/orders/:id/production/reopen", async (req) => {
    const input = z
      .object({ ...fields, lineId: z.uuid(), reason: required(220) })
      .strict()
      .parse(req.body);
    return command(
      req,
      "production_reopened",
      input,
      management,
      async (tx, u, row) => {
        insist(
          ["preparing", "ready", "hold"].includes(row.status),
          409,
          "PRODUCTION_STATE",
          "Only Production work before Packing can be reopened.",
        );
        const p = await line(tx, row, input.lineId);
        insist(
          p.state === "released",
          409,
          "LINE_NOT_RELEASED",
          "Only a released line can be reopened.",
        );
        await tx.query(
          "UPDATE order_production_lines SET state='in_progress',maker_id=NULL,released_at=NULL,released_revision=NULL,specification_checked=false,inscription_checked=false,finish_checked=false WHERE line_id=$1",
          [p.line_id],
        );
        await tx.query(
          "UPDATE order_packing_checks SET invalidated_by=$1,invalidated_at=now(),invalidation_reason=$2 WHERE order_id=$3 AND invalidated_at IS NULL",
          [u.id, input.reason, row.id],
        );
        await tx.query(
          "UPDATE orders SET status='preparing',packing_hold_reason=NULL,packing_held_by=NULL,packing_held_at=NULL WHERE id=$1",
          [row.id],
        );
        await h.event(
          tx,
          row.id,
          u,
          "production_reopened",
          `Line ${p.position + 1} reopened for correction. ${input.reason}`,
          { lineId: p.line_id, reason: input.reason, previous: p },
        );
      },
    );
  });
  app.post("/api/v1/orders/:id/production/amend-inscription", async (req) => {
    const input = z
      .object({
        ...fields,
        lineId: z.uuid(),
        inscription: z.string().max(250),
        reason: required(220),
      })
      .strict()
      .parse(req.body);
    return command(
      req,
      "production_inscription_amended",
      input,
      (u) =>
        ["owner", "admin", "packing"].includes(u.role) &&
        u.permissions.includes("orders.manage"),
      async (tx, u, row) => {
        insist(
          ["submitted", "preparing", "ready", "verified", "hold"].includes(
            row.status,
          ),
          409,
          "AMENDMENT_STATE",
          "Inscriptions can only be amended before dispatch. Withdraw an uncollected assignment before changing the cake.",
        );
        insist(
          !(
            await tx.query(
              "SELECT id FROM order_dispatch_assignments WHERE order_id=$1 AND (ended_at IS NULL OR custody_at IS NOT NULL) LIMIT 1",
              [row.id],
            )
          ).rows.length,
          409,
          "AMENDMENT_CUSTODY",
          "This order has an active assignment or custody history and cannot be amended.",
        );
        const spec = (
          await tx.query(
            "SELECT * FROM order_lines WHERE order_id=$1 AND id=$2",
            [row.id, input.lineId],
          )
        ).rows[0];
        insist(
          spec,
          404,
          "LINE_NOT_FOUND",
          "Cake line not found on this order.",
        );
        insist(
          spec.inscription !== input.inscription,
          422,
          "UNCHANGED_INSCRIPTION",
          "Enter a different inscription, or cancel this amendment.",
        );
        const previous = (
          await tx.query(
            "SELECT * FROM order_production_lines WHERE line_id=$1",
            [input.lineId],
          )
        ).rows[0];
        const revision = row.revision + 1;
        await tx.query(
          "UPDATE order_lines SET inscription=$1,updated_at=now() WHERE id=$2",
          [input.inscription, input.lineId],
        );
        await tx.query(
          "UPDATE orders SET revision=$1,pending_ack_revision=$1,status=CASE WHEN accepted_by IS NULL THEN 'submitted' ELSE 'preparing' END,packing_hold_reason=NULL,packing_held_by=NULL,packing_held_at=NULL WHERE id=$2",
          [revision, row.id],
        );
        await tx.query(
          "UPDATE order_production_lines SET state=CASE WHEN assignee_id IS NULL THEN 'unassigned' ELSE 'in_progress' END,maker_id=NULL,released_at=NULL,released_revision=NULL,specification_checked=false,inscription_checked=false,finish_checked=false WHERE line_id=$1",
          [input.lineId],
        );
        await tx.query(
          "UPDATE order_production_lines SET released_revision=$1 WHERE order_id=$2 AND line_id<>$3 AND state='released' AND released_revision=$4",
          [revision, row.id, input.lineId, row.revision],
        );
        await tx.query(
          "UPDATE order_packing_checks SET invalidated_by=$1,invalidated_at=now(),invalidation_reason=$2 WHERE order_id=$3 AND invalidated_at IS NULL",
          [u.id, "Inscription amendment: " + input.reason, row.id],
        );
        await tx.query(
          "INSERT INTO order_amendments(id,order_id,line_id,revision,old_inscription,new_inscription,reason,changed_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
          [
            randomUUID(),
            row.id,
            input.lineId,
            revision,
            spec.inscription,
            input.inscription,
            input.reason,
            u.id,
          ],
        );
        const updated = await h.detail(tx, u, row.id);
        await tx.query(
          "INSERT INTO order_revisions(id,order_id,revision,snapshot,created_by,reason) VALUES($1,$2,$3,$4,$5,$6)",
          [
            randomUUID(),
            row.id,
            revision,
            JSON.stringify({
              booking: updated.booking,
              assets: updated.assets,
            }),
            u.id,
            input.reason,
          ],
        );
        await h.event(
          tx,
          row.id,
          u,
          "production_inscription_amended",
          `Line ${spec.position + 1} inscription amended; Production must acknowledge revision ${revision}. ${input.reason}`,
          {
            lineId: input.lineId,
            oldInscription: spec.inscription,
            newInscription: input.inscription,
            previous,
            reason: input.reason,
            retainedUnchangedReleases: true,
          },
        );
      },
    );
  });
  app.post("/api/v1/orders/:id/production/ack-revision", async (req) => {
    const input = z
      .object({ ...fields, reviewed: z.literal(true) })
      .strict()
      .parse(req.body);
    return command(
      req,
      "production_revision_acknowledged",
      input,
      (u) =>
        u.role === "production" &&
        !!u.factoryAccess &&
        u.permissions.includes("production.manage"),
      async (tx, u, row) => {
        insist(
          row.pending_ack_revision === row.revision,
          409,
          "NO_PENDING_REVISION",
          "There is no current inscription revision awaiting acknowledgement.",
        );
        insist(
          ["submitted", "preparing"].includes(row.status),
          409,
          "PRODUCTION_STATE",
          "Review revisions before Production release.",
        );
        await tx.query(
          "UPDATE order_amendments SET acknowledged_by=$1,acknowledged_at=now() WHERE order_id=$2 AND acknowledged_at IS NULL AND revision<=$3",
          [u.id, row.id, row.revision],
        );
        await tx.query(
          "UPDATE orders SET pending_ack_revision=NULL WHERE id=$1",
          [row.id],
        );
        await h.event(
          tx,
          row.id,
          u,
          "production_revision_acknowledged",
          `Production reviewed and acknowledged inscription revision ${row.revision}.`,
        );
      },
    );
  });
  await registerPacking(app, db, h, command);
  await registerDispatch(app, db, authenticate, h, command);
  await registerFulfilment(app, db, h, command);
}
