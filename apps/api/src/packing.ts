import { issueDocuments } from "./documents.js";
import type { FastifyInstance } from "fastify";
import type { Connection, Database } from "@accadio/database";
import type { OrderDetail, StaffSession } from "@accadio/contracts";
import type { OrderCommand, OrderHelpers } from "./production.js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { insist } from "./service.js";
const iso = (v: any) => (v ? new Date(v).toISOString() : null);
export async function packingDetail(
  db: Connection,
  row: Record<string, any>,
): Promise<OrderDetail["packing"]> {
  const checks = (
    await db.query(
      `SELECT c.*,u.display_name AS checker,v.display_name AS verifier FROM order_packing_checks c JOIN users u ON u.id=c.checked_by LEFT JOIN users v ON v.id=c.verified_by WHERE c.order_id=$1 ORDER BY c.checked_at DESC,c.id`,
      [row.id],
    )
  ).rows.map((c) => ({
    id: c.id,
    revision: c.revision,
    checkedBy: c.checked_by,
    checkerName: c.checker,
    checkedAt: iso(c.checked_at)!,
    verifiedBy: c.verified_by,
    verifierName: c.verifier,
    verifiedAt: iso(c.verified_at),
    invalidatedAt: iso(c.invalidated_at),
    invalidationReason: c.invalidation_reason,
  }));
  const holder = row.packing_held_by
    ? (
        await db.query("SELECT display_name FROM users WHERE id=$1", [
          row.packing_held_by,
        ])
      ).rows[0]
    : null;
  return {
    checks,
    hold:
      row.status === "hold"
        ? {
            reason: row.packing_hold_reason,
            heldBy: row.packing_held_by,
            heldName: holder?.display_name || "Staff member",
            at: iso(row.packing_held_at)!,
          }
        : null,
  };
}
export async function registerPacking(
  app: FastifyInstance,
  db: Database,
  h: OrderHelpers,
  command: OrderCommand,
) {
  const allowed = (u: StaffSession) =>
    ["owner", "admin", "packing"].includes(u.role) &&
    (u.role === "owner" || !!u.factoryAccess) &&
    u.permissions.includes("packing.manage");
  const fields = {
    requestId: z.uuid(),
    expectedVersion: z.number().int().min(1),
  };
  const confirmations = {
    specificationChecked: z.literal(true),
    inscriptionChecked: z.literal(true),
    packagingChecked: z.literal(true),
    batchesChecked: z.literal(true),
  };
  async function ready(tx: Connection, row: Record<string, any>) {
    insist(
      !row.pending_ack_revision,
      409,
      "REVISION_ACK_REQUIRED",
      "Production must acknowledge the current inscription revision before Packing.",
    );
    insist(
      row.status === "ready",
      409,
      "PACKING_STATE",
      "This order must be ready for Packing.",
    );
    const counts = (
      await tx.query(
        `SELECT (SELECT count(*) FROM order_lines WHERE order_id=$1) AS total,count(*) AS released FROM order_production_lines WHERE order_id=$1 AND state='released' AND released_revision=$2`,
        [row.id, row.revision],
      )
    ).rows[0];
    insist(
      Number(counts.total) > 0 &&
        Number(counts.total) === Number(counts.released),
      409,
      "PRODUCTION_INCOMPLETE",
      "Every cake line must be released against the current revision.",
    );
  }
  app.post("/api/v1/orders/:id/packing/check", async (req) => {
    const input = z
      .object({ ...fields, ...confirmations })
      .strict()
      .parse(req.body);
    return command(
      req,
      "packing_checked",
      input,
      allowed,
      async (tx, u, row) => {
        await ready(tx, row);
        insist(
          !(
            await tx.query(
              "SELECT id FROM order_packing_checks WHERE order_id=$1 AND invalidated_at IS NULL",
              [row.id],
            )
          ).rows.length,
          409,
          "ALREADY_CHECKED",
          "Packing checks are already recorded. Another employee must verify, or place the order on hold for correction.",
        );
        const checkId = randomUUID();
        await tx.query(
          "INSERT INTO order_packing_checks(id,order_id,revision,checked_by,specification_checked,inscription_checked,packaging_checked,batches_checked) VALUES($1,$2,$3,$4,true,true,true,true)",
          [checkId, row.id, row.revision, u.id],
        );
        await h.event(
          tx,
          row.id,
          u,
          "packing_checked",
          "Cake specifications, inscriptions, packaging and released batches checked.",
          { checkId, revision: row.revision },
        );
      },
    );
  });
  app.post("/api/v1/orders/:id/packing/verify", async (req) => {
    const input = z
      .object({ ...fields, ...confirmations, checkId: z.uuid() })
      .strict()
      .parse(req.body);
    return command(
      req,
      "packing_verified",
      input,
      allowed,
      async (tx, u, row) => {
        await ready(tx, row);
        const check = (
          await tx.query(
            "SELECT * FROM order_packing_checks WHERE id=$1 AND order_id=$2 AND invalidated_at IS NULL AND verified_at IS NULL AND revision=$3",
            [input.checkId, row.id, row.revision],
          )
        ).rows[0];
        insist(
          check,
          409,
          "CHECK_REQUIRED",
          "Current Packing checks are required before independent verification.",
        );
        insist(
          check.checked_by !== u.id,
          403,
          "INDEPENDENT_VERIFIER_REQUIRED",
          "A different Packing employee or Admin must verify these checks.",
        );
        await tx.query(
          "UPDATE order_packing_checks SET verified_by=$1,verified_at=now() WHERE id=$2",
          [u.id, check.id],
        );
        await tx.query("UPDATE orders SET status='verified' WHERE id=$1", [
          row.id,
        ]);
        await issueDocuments(tx, row.id, row.revision);
        await h.event(
          tx,
          row.id,
          u,
          "packing_verified",
          "Packing independently verified. Eligible for the dispatch stage.",
          { checkId: check.id, revision: row.revision },
        );
      },
    );
  });
  app.post("/api/v1/orders/:id/packing/hold", async (req) => {
    const input = z
      .object({ ...fields, reason: z.string().trim().min(1).max(250) })
      .strict()
      .parse(req.body);
    return command(req, "packing_held", input, allowed, async (tx, u, row) => {
      insist(
        ["ready", "verified"].includes(row.status),
        409,
        "PACKING_STATE",
        "Only ready or Packing-verified work can be put on hold before dispatch.",
      );
      await tx.query(
        "UPDATE order_packing_checks SET invalidated_by=$1,invalidated_at=now(),invalidation_reason=$2 WHERE order_id=$3 AND invalidated_at IS NULL",
        [u.id, input.reason, row.id],
      );
      await tx.query(
        "UPDATE orders SET status='hold',packing_hold_reason=$1,packing_held_by=$2,packing_held_at=now() WHERE id=$3",
        [input.reason, u.id, row.id],
      );
      await h.event(
        tx,
        row.id,
        u,
        "packing_held",
        "Packing hold: " + input.reason,
        { reason: input.reason },
      );
    });
  });
}
