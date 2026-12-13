import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Connection, Database } from "@accadio/database";
import type { StaffSession } from "@accadio/contracts";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { insist, audit } from "./service.js";
import { digest } from "./security.js";
type Auth = (
  req: FastifyRequest,
  conn?: Connection,
) => Promise<StaffSession & { recent: boolean }>;
const manager = (u: StaffSession) =>
  ["owner", "admin"].includes(u.role) &&
  u.permissions.includes("payments.verify");
const rider = (u: StaffSession) =>
  u.role === "rider" &&
  u.permissions.includes("delivery.own") &&
  u.permissions.includes("payments.report");
const amount = z.number().int().min(1).max(600010000000);
export async function pendingHandovers(
  db: Connection,
  collectionId: string,
  excludeId?: string,
) {
  return Number(
    (
      await db.query(
        "SELECT COALESCE(sum(amount_paise),0) AS amount FROM rider_cash_proposals WHERE collection_id=$1 AND status='pending' AND ($2='' OR id::text<>$2)",
        [collectionId, excludeId || ""],
      )
    ).rows[0].amount,
  );
}
export async function registerCashHandovers(
  app: FastifyInstance,
  db: Database,
  auth: Auth,
  scopeSql: string,
) {
  async function actor(
    req: FastifyRequest,
    tx: Connection,
    initial: StaffSession,
  ) {
    await tx.query("SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE", [
      initial.id,
    ]);
    return auth(req, tx);
  }
  async function collection(
    tx: Connection,
    u: StaffSession,
    id: string,
  ): Promise<Record<string, any> & { outstanding: number }> {
    const row = (
      await tx.query(
        `SELECT o.id AS order_id,c.id,c.rider_id,p.method,p.amount_paise FROM rider_collections c JOIN orders o ON o.id=c.order_id JOIN order_receipts p ON p.id=c.receipt_id WHERE c.id=$2 AND ${scopeSql} AND ($3<>'rider' OR c.rider_id=$1) FOR UPDATE OF o,c`,
        [u.id, id, u.role],
      )
    ).rows[0];
    insist(
      row,
      404,
      "COLLECTION_NOT_FOUND",
      "Collection not found in your workspace.",
    );
    insist(
      row.method === "cash",
      409,
      "CASH_ONLY",
      "Only reported physical cash can be handed over.",
    );
    const settled = Number(
      (
        await tx.query(
          "SELECT COALESCE(sum(amount_paise),0) AS amount FROM rider_cash_settlements WHERE collection_id=$1",
          [id],
        )
      ).rows[0].amount,
    );
    return { ...row, outstanding: Number(row.amount_paise) - settled };
  }
  app.post("/api/v1/collections/:id/handovers", async (req, reply) => {
    const id = z.uuid().parse((req.params as { id: string }).id),
      input = z
        .object({
          requestId: z.uuid(),
          amountPaise: amount,
          expectedAvailablePaise: amount,
          notes: z.string().trim().max(500).default(""),
          confirmed: z.literal(true),
        })
        .strict()
        .parse(req.body);
    const initial = await auth(req);
    insist(
      rider(initial),
      403,
      "FORBIDDEN",
      "Only the collecting Rider can report a pending cash handover.",
    );
    const result = await db.transaction(async (tx) => {
      const u = await actor(req, tx, initial);
      insist(rider(u), 403, "FORBIDDEN", "Your cash-reporting access changed.");
      const row = await collection(tx, u, id);
      const hash = digest(JSON.stringify({ id, ...input })),
        old = (
          await tx.query(
            "SELECT * FROM rider_cash_proposals WHERE rider_id=$1 AND request_id=$2",
            [u.id, input.requestId],
          )
        ).rows[0];
      if (old) {
        insist(
          old.payload_hash === hash,
          409,
          "REQUEST_REUSED",
          "This request was already used for different handover details.",
        );
        return { id: old.id };
      }
      const pending = await pendingHandovers(tx, id),
        available = row.outstanding - pending;
      insist(
        available === input.expectedAvailablePaise,
        409,
        "HANDOVER_CHANGED",
        "Cash available for a new handover changed. Refresh before reporting it.",
      );
      insist(
        input.amountPaise <= available,
        409,
        "EXCESS_HANDOVER",
        "This amount exceeds unreserved cash still owed on this collection.",
      );
      const proposalId = randomUUID();
      await tx.query(
        "INSERT INTO rider_cash_proposals(id,collection_id,rider_id,amount_paise,notes,request_id,payload_hash) VALUES($1,$2,$3,$4,$5,$6,$7)",
        [
          proposalId,
          id,
          u.id,
          input.amountPaise,
          input.notes,
          input.requestId,
          hash,
        ],
      );
      await audit(
        tx,
        u.id,
        u.id,
        "rider.cash_handover_reported",
        {
          proposalId,
          collectionId: id,
          orderId: row.order_id,
          amountPaise: input.amountPaise,
          notes: input.notes,
        },
        req.id,
      );
      return { id: proposalId };
    });
    reply.code(201);
    return result;
  });
  app.post(
    "/api/v1/collections/:id/handovers/:proposalId/review",
    async (req) => {
      const params = z
        .object({ id: z.uuid(), proposalId: z.uuid() })
        .strict()
        .parse(req.params);
      const input = z
        .object({
          requestId: z.uuid(),
          expectedVersion: z.number().int().min(1),
          action: z.enum(["confirm", "reject", "cancel"]),
          amountPaise: amount.optional(),
          expectedOutstandingPaise: z
            .number()
            .int()
            .min(0)
            .max(600010000000)
            .optional(),
          notes: z.string().trim().max(500).default(""),
          confirmed: z.boolean().default(false),
        })
        .strict()
        .parse(req.body);
      const initial = await auth(req);
      insist(
        input.action === "cancel" ? rider(initial) : manager(initial),
        403,
        "FORBIDDEN",
        "Only the reporting Rider can cancel; authorized management independently reviews handovers.",
      );
      return db.transaction(async (tx) => {
        const u = await actor(req, tx, initial);
        insist(
          input.action === "cancel" ? rider(u) : manager(u),
          403,
          "FORBIDDEN",
          "Your cash-handover access changed.",
        );
        if (input.action !== "cancel")
          insist(
            u.recent,
            403,
            "REAUTH_REQUIRED",
            "Confirm your password before reviewing rider cash.",
          );
        const row = await collection(tx, u, params.id),
          p = (
            await tx.query(
              "SELECT * FROM rider_cash_proposals WHERE id=$1 AND collection_id=$2 FOR UPDATE",
              [params.proposalId, params.id],
            )
          ).rows[0];
        insist(
          p,
          404,
          "HANDOVER_NOT_FOUND",
          "Cash handover not found in your workspace.",
        );
        insist(
          input.action === "cancel" ? p.rider_id === u.id : p.rider_id !== u.id,
          403,
          "INDEPENDENT_RECEIVER_REQUIRED",
          "Another authorized employee must review the collecting Rider’s handover.",
        );
        const hash = digest(JSON.stringify({ params, ...input })),
          old = (
            await tx.query(
              "SELECT * FROM rider_cash_proposal_commands WHERE actor_id=$1 AND request_id=$2",
              [u.id, input.requestId],
            )
          ).rows[0];
        if (old) {
          insist(
            old.proposal_id === p.id && old.payload_hash === hash,
            409,
            "REQUEST_REUSED",
            "This request was used for a different cash-handover decision.",
          );
          return { id: p.id };
        }
        insist(
          p.status === "pending" && p.version === input.expectedVersion,
          409,
          "HANDOVER_CHANGED",
          "This handover was already changed. Refresh before deciding.",
        );
        let settlementId: string | null = null,
          received: number | null = null;
        if (input.action === "confirm") {
          insist(
            input.confirmed &&
              input.amountPaise !== undefined &&
              input.expectedOutstandingPaise !== undefined,
            422,
            "CASH_CONFIRMATION_REQUIRED",
            "Count and confirm the cash physically received.",
          );
          insist(
            row.outstanding === input.expectedOutstandingPaise,
            409,
            "SETTLEMENT_CHANGED",
            "Outstanding cash changed. Refresh before confirming receipt.",
          );
          const otherPending = await pendingHandovers(tx, params.id, p.id);
          insist(
            input.amountPaise <= Number(p.amount_paise) &&
              input.amountPaise <= row.outstanding - otherPending,
            409,
            "EXCESS_SETTLEMENT",
            "Receive only the proposed cash available after other pending handovers.",
          );
          insist(
            input.amountPaise === Number(p.amount_paise) || input.notes,
            422,
            "SHORTAGE_NOTE_REQUIRED",
            "Explain the difference when receiving less than the proposed amount.",
          );
          settlementId = randomUUID();
          received = input.amountPaise;
          insist(
            !(
              await tx.query(
                "SELECT id FROM rider_cash_settlements WHERE received_by=$1 AND request_id=$2",
                [u.id, input.requestId],
              )
            ).rows.length,
            409,
            "REQUEST_REUSED",
            "This request was already used for another cash receipt.",
          );
          await tx.query(
            "INSERT INTO rider_cash_settlements(id,collection_id,received_by,amount_paise,notes,request_id,payload_hash) VALUES($1,$2,$3,$4,$5,$6,$7)",
            [
              settlementId,
              params.id,
              u.id,
              received,
              input.notes,
              input.requestId,
              hash,
            ],
          );
        } else
          insist(
            input.notes,
            422,
            "REASON_REQUIRED",
            "Explain why this handover is being rejected or cancelled.",
          );
        await tx.query(
          "INSERT INTO rider_cash_proposal_commands(actor_id,request_id,proposal_id,payload_hash) VALUES($1,$2,$3,$4)",
          [u.id, input.requestId, p.id, hash],
        );
        const status = {
          confirm: "confirmed",
          reject: "rejected",
          cancel: "cancelled",
        }[input.action];
        await tx.query(
          "UPDATE rider_cash_proposals SET status=$1,version=version+1,reviewed_by=$2,reviewed_at=now(),received_paise=$3,review_notes=$4,settlement_id=$5 WHERE id=$6",
          [status, u.id, received, input.notes, settlementId, p.id],
        );
        await audit(
          tx,
          u.id,
          row.rider_id,
          "rider.cash_handover_" + status,
          {
            proposalId: p.id,
            collectionId: params.id,
            orderId: row.order_id,
            proposedPaise: Number(p.amount_paise),
            receivedPaise: received,
            remainingPaise: row.outstanding - (received || 0),
            notes: input.notes,
          },
          req.id,
        );
        return { id: p.id };
      });
    },
  );
}
