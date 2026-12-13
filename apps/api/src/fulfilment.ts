import type { FastifyInstance } from "fastify";
import type { Database, Connection } from "@accadio/database";
import type { OrderDetail, StaffSession } from "@accadio/contracts";
import type { OrderHelpers, OrderCommand } from "./production.js";
import { z } from "zod";
import { insist } from "./service.js";
import { linkProof } from "./proofs.js";
const iso = (v: any) => (v ? new Date(v).toISOString() : null);
export async function fulfilmentDetail(
  db: Connection,
  row: Record<string, any>,
  production = false,
): Promise<OrderDetail["fulfilment"]> {
  const completed = row.completed_by
    ? (
        await db.query("SELECT display_name FROM users WHERE id=$1", [
          row.completed_by,
        ])
      ).rows[0]
    : null;
  const h = production
    ? null
    : (
        await db.query(
          "SELECT h.*,u.display_name AS recorder FROM order_handovers h JOIN users u ON u.id=h.recorded_by WHERE h.order_id=$1",
          [row.id],
        )
      ).rows[0];
  return {
    completedBy: row.completed_by || null,
    completedName: completed?.display_name || null,
    completedAt: iso(row.completed_at),
    handover: h
      ? {
          revision: h.revision,
          type: h.type,
          receiverName: h.receiver_name,
          receiverCapacity: h.receiver_capacity,
          notes: h.notes,
          recordedBy: h.recorded_by,
          recorderName: h.recorder,
          at: iso(h.occurred_at)!,
        }
      : null,
  };
}
export async function registerFulfilment(
  app: FastifyInstance,
  db: Database,
  h: OrderHelpers,
  command: OrderCommand,
) {
  const allowed = (u: StaffSession) =>
    ["owner", "admin", "packing"].includes(u.role) &&
    u.permissions.includes("packing.manage");
  const fields = {
    requestId: z.uuid(),
    expectedVersion: z.number().int().min(1),
  };
  app.post("/api/v1/orders/:id/handover", async (req) => {
    const input = z
      .object({
        ...fields,
        receiverName: z.string().trim().min(1).max(120),
        proofId: z.uuid().optional(),
        receiverCapacity: z.enum([
          "customer",
          "authorized_person",
          "branch_staff",
        ]),
        notes: z.string().trim().max(500).default(""),
        itemsChecked: z.literal(true),
        packagingChecked: z.literal(true),
        receiverConfirmed: z.literal(true),
      })
      .strict()
      .parse(req.body);
    return command(
      req,
      "fulfilment_handover",
      input,
      allowed,
      async (tx, u, row) => {
        insist(
          ["pickup", "branch"].includes(row.type) && row.status === "verified",
          409,
          "HANDOVER_STATE",
          "Only a Packing-verified pickup or branch order can be handed over here. Delivery requires the assigned rider.",
        );
        insist(
          row.type === "branch"
            ? input.receiverCapacity === "branch_staff"
            : input.receiverCapacity !== "branch_staff",
          422,
          "RECEIVER_CAPACITY",
          "Choose the correct receiving person.",
        );
        const check = (
          await tx.query(
            `SELECT c.id FROM order_packing_checks c WHERE c.order_id=$1 AND c.revision=$2 AND c.invalidated_at IS NULL AND c.verified_at IS NOT NULL AND (SELECT count(*) FROM order_lines WHERE order_id=$1)>0 AND NOT EXISTS(SELECT 1 FROM order_lines l LEFT JOIN order_production_lines p ON p.line_id=l.id WHERE l.order_id=$1 AND (p.line_id IS NULL OR p.state<>'released' OR p.released_revision IS DISTINCT FROM $2))`,
            [row.id, row.revision],
          )
        ).rows[0];
        insist(
          check,
          409,
          "PACKING_REQUIRED",
          "Current independent Packing verification and every maker release are required.",
        );
        await linkProof(tx, u, row, input.proofId);
        await tx.query(
          "INSERT INTO order_handovers(order_id,revision,type,packing_check_id,receiver_name,receiver_capacity,notes,recorded_by,items_checked,packaging_checked,receiver_confirmed) VALUES($1,$2,$3,$4,$5,$6,$7,$8,true,true,true)",
          [
            row.id,
            row.revision,
            row.type,
            check.id,
            input.receiverName,
            input.receiverCapacity,
            input.notes,
            u.id,
          ],
        );
        await tx.query("UPDATE orders SET status='delivered' WHERE id=$1", [
          row.id,
        ]);
        await h.event(
          tx,
          row.id,
          u,
          "fulfilment_handover",
          (row.type === "branch" ? "Branch receiver" : "Counter recipient") +
            " handover recorded by staff.",
          {
            revision: row.revision,
            receiverName: input.receiverName,
            receiverCapacity: input.receiverCapacity,
            notes: input.notes,
            ...(input.proofId ? { proofId: input.proofId } : {}),
          },
        );
      },
    );
  });
  app.post("/api/v1/orders/:id/complete", async (req) => {
    const input = z
      .object({ ...fields, confirmed: z.literal(true) })
      .strict()
      .parse(req.body);
    return command(
      req,
      "fulfilment_completed",
      input,
      allowed,
      async (tx, u, row) => {
        insist(
          row.status === "delivered",
          409,
          "COMPLETION_STATE",
          "Only a delivered order with recorded physical handover can be completed.",
        );
        const evidence =
          row.type === "delivery"
            ? (
                await tx.query(
                  "SELECT id FROM order_dispatch_assignments WHERE order_id=$1 AND ended_at IS NULL AND delivered_at IS NOT NULL AND revision=$2",
                  [row.id, row.revision],
                )
              ).rows[0]
            : (
                await tx.query(
                  "SELECT order_id FROM order_handovers WHERE order_id=$1 AND revision=$2 AND type=$3",
                  [row.id, row.revision, row.type],
                )
              ).rows[0];
        insist(
          evidence,
          409,
          "HANDOVER_REQUIRED",
          "Physical handover evidence for this revision is required before completion.",
        );
        await tx.query(
          "UPDATE orders SET status='completed',completed_by=$1,completed_at=now() WHERE id=$2",
          [u.id, row.id],
        );
        await h.event(
          tx,
          row.id,
          u,
          "fulfilment_completed",
          "Fulfilment completed. Payments and customer balance remain separate.",
          { revision: row.revision },
        );
      },
    );
  });
}
