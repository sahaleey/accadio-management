import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Connection, Database } from "@accadio/database";
import type {
  StaffSession,
  RiderCollection,
  CollectionLedger,
} from "@accadio/contracts";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { insist, audit, AppError } from "./service.js";
import { digest } from "./security.js";
import { registerCashHandovers, pendingHandovers } from "./cash-handovers.js";

type Auth = (
  req: FastifyRequest,
  conn?: Connection,
) => Promise<StaffSession & { recent: boolean }>;
const amount = z.number().int().min(1).max(600010000000);
const scopeSql = `EXISTS(SELECT 1 FROM effective_user_scopes s JOIN brands b ON b.id=s.brand_id JOIN branches br ON br.id=s.branch_id JOIN brand_branches bb ON bb.brand_id=s.brand_id AND bb.branch_id=s.branch_id WHERE s.user_id=$1 AND s.brand_id=o.brand_id AND s.branch_id=o.booking_branch_id AND b.active AND br.active AND bb.active) AND EXISTS(SELECT 1 FROM effective_user_scopes s JOIN branches br ON br.id=s.branch_id JOIN brand_branches bb ON bb.brand_id=s.brand_id AND bb.branch_id=s.branch_id WHERE s.user_id=$1 AND s.brand_id=o.brand_id AND s.branch_id=o.fulfilment_branch_id AND br.active AND bb.active)`;
const manager = (u: StaffSession) =>
  ["owner", "admin"].includes(u.role) &&
  u.permissions.includes("payments.verify");
const rider = (u: StaffSession) =>
  u.role === "rider" &&
  u.permissions.includes("delivery.own") &&
  u.permissions.includes("payments.report");
const iso = (v: any) => new Date(v).toISOString();
export async function collectionBalance(db: Connection, id: string) {
  const r = (
    await db.query(
      `SELECT (SELECT sum(quantity::bigint*unit_price_paise) FROM order_lines WHERE order_id=o.id)+o.delivery_charge_paise-o.discount_paise-COALESCE((SELECT sum(amount_paise) FROM order_receipts WHERE order_id=o.id AND status IN ('pending','verified')),0) AS available FROM orders o WHERE o.id=$1`,
      [id],
    )
  ).rows[0];
  return Math.max(0, Number(r?.available || 0));
}
const ledgerBase = `FROM rider_collections c JOIN orders o ON o.id=c.order_id JOIN brands b ON b.id=o.brand_id JOIN branches br ON br.id=o.fulfilment_branch_id JOIN users r ON r.id=c.rider_id JOIN order_receipts p ON p.id=c.receipt_id LEFT JOIN LATERAL(SELECT COALESCE(sum(amount_paise),0) AS settled FROM rider_cash_settlements WHERE collection_id=c.id) cs ON true LEFT JOIN LATERAL(SELECT COALESCE(sum(amount_paise),0) AS pending FROM rider_cash_proposals WHERE collection_id=c.id AND status='pending') cp ON true`;
async function ledger(
  db: Connection,
  u: StaffSession,
  query: { page: number; status: string; riderId?: string; brandId?: string },
): Promise<CollectionLedger> {
  const boundary =
    u.role === "rider" ? `c.rider_id=$1 AND (${scopeSql})` : `(${scopeSql})`;
  const filter = `${boundary} AND ($2='' OR c.rider_id::text=$2) AND ($3='' OR o.brand_id::text=$3)`;
  const values = [u.id, query.riderId || "", query.brandId || ""];
  const totals = (
    await db.query(
      `SELECT COALESCE(sum(CASE WHEN p.method='cash' THEN p.amount_paise ELSE 0 END),0) AS cash,COALESCE(sum(CASE WHEN p.method='cash' THEN cs.settled ELSE 0 END),0) AS received,COALESCE(sum(CASE WHEN p.method<>'cash' AND p.status='pending' THEN p.amount_paise ELSE 0 END),0) AS digital ${ledgerBase} WHERE ${filter}`,
      values,
    )
  ).rows[0];
  const where = `${filter} AND ($4='' OR ($4='outstanding' AND p.method='cash' AND p.amount_paise>cs.settled) OR ($4='settled' AND p.method='cash' AND p.amount_paise=cs.settled) OR ($4='digital' AND p.method<>'cash') OR ($4='handover' AND cp.pending>0))`;
  const total = Number(
    (
      await db.query(`SELECT count(*) ${ledgerBase} WHERE ${where}`, [
        ...values,
        query.status,
      ])
    ).rows[0].count,
  );
  const rows = (
    await db.query(
      `SELECT c.*,o.number,b.name AS brand,br.name AS branch,r.display_name AS rider,p.method,p.amount_paise,p.reference,p.status,p.rejection_reason,cs.settled,cp.pending ${ledgerBase} WHERE ${where} ORDER BY c.created_at DESC,c.id DESC LIMIT 20 OFFSET $5`,
      [...values, query.status, (query.page - 1) * 20],
    )
  ).rows;
  const collections: RiderCollection[] = [];
  for (const row of rows) {
    const settlements = (
      await db.query(
        `SELECT s.*,u.display_name AS receiver FROM rider_cash_settlements s JOIN users u ON u.id=s.received_by WHERE s.collection_id=$1 ORDER BY s.received_at,s.id`,
        [row.id],
      )
    ).rows;
    collections.push({
      pendingHandoverPaise: Number(row.pending),
      availableHandoverPaise:
        row.method === "cash"
          ? Math.max(
              0,
              Number(row.amount_paise) -
                Number(row.settled) -
                Number(row.pending),
            )
          : 0,
      handovers: (
        await db.query(
          `SELECT p.*,u.display_name AS reviewer FROM rider_cash_proposals p LEFT JOIN users u ON u.id=p.reviewed_by WHERE p.collection_id=$1 ORDER BY p.requested_at DESC,p.id`,
          [row.id],
        )
      ).rows.map((p) => ({
        id: p.id,
        version: p.version,
        amountPaise: Number(p.amount_paise),
        notes: p.notes,
        status: p.status,
        requestedAt: iso(p.requested_at),
        reviewerName: p.reviewer || null,
        reviewedAt: p.reviewed_at ? iso(p.reviewed_at) : null,
        receivedPaise:
          p.received_paise === null ? null : Number(p.received_paise),
        reviewNotes: p.review_notes,
        settlementId: p.settlement_id,
      })),
      id: row.id,
      orderId: row.order_id,
      orderNumber: row.number,
      brand: row.brand,
      branch: row.branch,
      riderId: row.rider_id,
      riderName: row.rider,
      receiptId: row.receipt_id,
      method: row.method,
      amountPaise: Number(row.amount_paise),
      reference: row.reference,
      paymentStatus: row.status,
      rejectionReason: row.rejection_reason,
      collectedAt: iso(row.created_at),
      settledPaise: Number(row.settled),
      outstandingPaise:
        row.method === "cash"
          ? Number(row.amount_paise) - Number(row.settled)
          : 0,
      settlements: settlements.map((s) => ({
        id: s.id,
        amountPaise: Number(s.amount_paise),
        receiverName: s.receiver,
        receivedAt: iso(s.received_at),
        notes: s.notes,
      })),
    });
  }
  const balances = (
    await db.query(
      `SELECT c.rider_id,r.display_name,b.id AS brand_id,b.name AS brand,sum(p.amount_paise-cs.settled) AS outstanding ${ledgerBase} WHERE ${filter} AND p.method='cash' GROUP BY c.rider_id,r.display_name,b.id,b.name HAVING sum(p.amount_paise-cs.settled)>0 ORDER BY b.name,r.display_name`,
      values,
    )
  ).rows.map((r) => ({
    riderId: r.rider_id,
    riderName: r.display_name,
    brandId: r.brand_id,
    brand: r.brand,
    cashOutstanding: Number(r.outstanding),
  }));
  return {
    collections,
    balances,
    page: query.page,
    pageSize: 20,
    total,
    totals: {
      cashPendingHandover: Number(
        (
          await db.query(
            `SELECT COALESCE(sum(cp.pending),0) AS amount ${ledgerBase} WHERE ${filter}`,
            values,
          )
        ).rows[0].amount,
      ),
      cashReported: Number(totals.cash),
      cashReceived: Number(totals.received),
      cashOutstanding: Number(totals.cash) - Number(totals.received),
      digitalPending: Number(totals.digital),
    },
  };
}
export async function registerCollections(
  app: FastifyInstance,
  db: Database,
  auth: Auth,
) {
  app.get("/api/v1/collections", async (req) => {
    const u = await auth(req);
    insist(
      rider(u) || manager(u),
      403,
      "FORBIDDEN",
      "Collection access is restricted to riders and management.",
    );
    const query = z
      .object({
        page: z.coerce.number().int().min(1).max(10000).default(1),
        status: z
          .enum(["", "outstanding", "settled", "digital", "handover"])
          .default(""),
        riderId: z.uuid().optional(),
        brandId: z.uuid().optional(),
      })
      .parse(req.query);
    return db.transaction(async (tx) => {
      await tx.query("SELECT id FROM users WHERE id=$1 FOR SHARE", [u.id]);
      const current = await auth(req, tx);
      insist(
        rider(current) || manager(current),
        403,
        "FORBIDDEN",
        "Your collection access changed.",
      );
      return ledger(tx, current, query);
    });
  });
  app.post("/api/v1/deliveries/:id/collections", async (req, reply) => {
    const id = z.uuid().parse((req.params as { id: string }).id);
    const input = z
      .object({
        requestId: z.uuid(),
        assignmentId: z.uuid(),
        expectedVersion: z.number().int().min(1),
        amountPaise: amount,
        method: z.enum(["cash", "upi", "bank", "card", "prepaid"]),
        reference: z.string().trim().max(120).default(""),
        confirmed: z.literal(true),
      })
      .strict()
      .parse(req.body);
    const initial = await auth(req);
    insist(
      rider(initial),
      403,
      "FORBIDDEN",
      "Only the assigned rider can report a customer collection.",
    );
    try {
      const result = await db.transaction(async (tx) => {
        await tx.query("SELECT id FROM users WHERE id=$1 FOR SHARE", [
          initial.id,
        ]);
        const u = await auth(req, tx);
        insist(
          rider(u),
          403,
          "FORBIDDEN",
          "Your collection access changed. Sign in again.",
        );
        const row = (
          await tx.query(
            `SELECT o.* FROM orders o WHERE o.id=$2 AND ${scopeSql} FOR UPDATE OF o`,
            [u.id, id],
          )
        ).rows[0];
        insist(
          row,
          404,
          "DELIVERY_NOT_FOUND",
          "Delivery not found in your assignments.",
        );
        const hash = digest(JSON.stringify({ id, ...input }));
        const previous = (
          await tx.query(
            "SELECT * FROM rider_collections WHERE rider_id=$1 AND request_id=$2",
            [u.id, input.requestId],
          )
        ).rows[0];
        if (previous) {
          insist(
            previous.payload_hash === hash,
            409,
            "REQUEST_REUSED",
            "This request was used for different collection details.",
          );
          return { id: previous.id, receiptId: previous.receipt_id };
        }
        const assignment = (
          await tx.query(
            "SELECT * FROM order_dispatch_assignments WHERE id=$1 AND order_id=$2 AND rider_id=$3 AND ended_at IS NULL",
            [input.assignmentId, id, u.id],
          )
        ).rows[0];
        insist(
          assignment,
          404,
          "DELIVERY_NOT_FOUND",
          "Delivery not found in your assignments.",
        );
        insist(
          row.version === input.expectedVersion,
          409,
          "VERSION_CONFLICT",
          "This order changed. Reload before recording payment.",
        );
        insist(
          assignment.custody_at &&
            assignment.revision === row.revision &&
            ["picked_up", "out", "arrived", "delivered", "completed"].includes(
              row.status,
            ),
          409,
          "COLLECTION_STATE",
          "Accept physical custody first. Collections cannot be added to failed or returned deliveries.",
        );
        insist(
          input.amountPaise <= (await collectionBalance(tx, id)),
          409,
          "EXCESS_RECEIPT",
          "This amount exceeds the balance after verified and pending payment reports.",
        );
        insist(
          input.method === "cash" || input.reference,
          422,
          "REFERENCE_REQUIRED",
          "Enter the business payment or prepaid transaction reference.",
        );
        const receiptId = randomUUID(),
          collectionId = randomUUID();
        await tx.query(
          "INSERT INTO order_receipts(id,order_id,method,amount_paise,reference,reported_by) VALUES($1,$2,$3,$4,$5,$6)",
          [
            receiptId,
            id,
            input.method,
            input.amountPaise,
            input.method === "cash"
              ? randomUUID()
              : input.reference.toUpperCase(),
            u.id,
          ],
        );
        await tx.query(
          "INSERT INTO rider_collections(id,order_id,assignment_id,rider_id,receipt_id,request_id,payload_hash) VALUES($1,$2,$3,$4,$5,$6,$7)",
          [
            collectionId,
            id,
            assignment.id,
            u.id,
            receiptId,
            input.requestId,
            hash,
          ],
        );
        await tx.query(
          "UPDATE orders SET version=version+1,updated_at=now(),updated_by=$1 WHERE id=$2",
          [u.id, id],
        );
        await tx.query(
          "INSERT INTO order_events(id,order_id,actor_id,action,revision,resulting_version,note,metadata) VALUES($1,$2,$3,'rider_collection_reported',$4,$5,$6,$7)",
          [
            randomUUID(),
            id,
            u.id,
            row.revision,
            row.version + 1,
            "Rider reported customer payment; independent verification is pending.",
            JSON.stringify({
              collectionId,
              receiptId,
              method: input.method,
              amountPaise: input.amountPaise,
            }),
          ],
        );
        await audit(
          tx,
          u.id,
          u.id,
          "rider.collection_reported",
          {
            orderId: id,
            collectionId,
            receiptId,
            method: input.method,
            amountPaise: input.amountPaise,
          },
          req.id,
        );
        return { id: collectionId, receiptId };
      });
      reply.code(201);
      return result;
    } catch (e) {
      if ((e as { code?: string }).code === "23505")
        throw new AppError(
          409,
          "DUPLICATE_REFERENCE",
          "That transaction reference was already reported. Check the existing payment.",
        );
      throw e;
    }
  });
  app.post("/api/v1/collections/:id/settlements", async (req, reply) => {
    const id = z.uuid().parse((req.params as { id: string }).id);
    const input = z
      .object({
        requestId: z.uuid(),
        amountPaise: amount,
        expectedOutstandingPaise: amount,
        notes: z.string().trim().max(500).default(""),
        confirmed: z.literal(true),
      })
      .strict()
      .parse(req.body);
    const initial = await auth(req);
    insist(
      manager(initial),
      403,
      "FORBIDDEN",
      "Only Admin or Owner can receive rider cash.",
    );
    const result = await db.transaction(async (tx) => {
      await tx.query("SELECT id FROM users WHERE id=$1 FOR SHARE", [
        initial.id,
      ]);
      const u = await auth(req, tx);
      insist(manager(u), 403, "FORBIDDEN", "Your settlement access changed.");
      insist(
        u.recent,
        403,
        "REAUTH_REQUIRED",
        "Confirm your password before receiving rider cash.",
      );
      const row = (
        await tx.query(
          `SELECT o.id,c.id AS collection_id,c.rider_id,c.receipt_id FROM rider_collections c JOIN orders o ON o.id=c.order_id WHERE c.id=$2 AND ${scopeSql} FOR UPDATE OF o,c`,
          [u.id, id],
        )
      ).rows[0];
      insist(
        row,
        404,
        "COLLECTION_NOT_FOUND",
        "Collection not found in ACCADIO.",
      );
      insist(
        row.rider_id !== u.id,
        403,
        "INDEPENDENT_RECEIVER_REQUIRED",
        "Another Admin or Owner must receive your cash.",
      );
      const hash = digest(JSON.stringify({ id, ...input }));
      const old = (
        await tx.query(
          "SELECT id,payload_hash FROM rider_cash_settlements WHERE received_by=$1 AND request_id=$2",
          [u.id, input.requestId],
        )
      ).rows[0];
      if (old) {
        insist(
          old.payload_hash === hash,
          409,
          "REQUEST_REUSED",
          "This request was used for different cash handover details.",
        );
        return { id: old.id };
      }
      const receipt = (
        await tx.query("SELECT * FROM order_receipts WHERE id=$1", [
          row.receipt_id,
        ])
      ).rows[0];
      insist(
        receipt.method === "cash",
        409,
        "CASH_ONLY",
        "Digital payments do not create rider cash to hand over.",
      );
      const settled = Number(
        (
          await tx.query(
            "SELECT COALESCE(sum(amount_paise),0) AS amount FROM rider_cash_settlements WHERE collection_id=$1",
            [id],
          )
        ).rows[0].amount,
      );
      const outstanding = Number(receipt.amount_paise) - settled;
      insist(
        outstanding === input.expectedOutstandingPaise,
        409,
        "SETTLEMENT_CHANGED",
        "The outstanding cash changed. Refresh before receiving it.",
      );
      insist(
        input.amountPaise <= outstanding,
        409,
        "EXCESS_SETTLEMENT",
        "Receive only cash still held against this collection.",
      );
      insist(
        input.amountPaise <= outstanding - (await pendingHandovers(tx, id)),
        409,
        "CASH_RESERVED",
        "This cash is reserved by pending Rider handovers. Review those proposals, or receive only the unreserved balance.",
      );
      insist(
        input.amountPaise === outstanding || input.notes,
        422,
        "SHORTAGE_NOTE_REQUIRED",
        "Explain the difference when receiving only part of the cash. The remainder stays outstanding.",
      );
      const settlementId = randomUUID();
      const inserted = await tx.query(
        "INSERT INTO rider_cash_settlements(id,collection_id,received_by,amount_paise,notes,request_id,payload_hash) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(received_by,request_id) DO NOTHING RETURNING id",
        [
          settlementId,
          id,
          u.id,
          input.amountPaise,
          input.notes,
          input.requestId,
          hash,
        ],
      );
      insist(
        inserted.rows.length,
        409,
        "REQUEST_REUSED",
        "This request was already used for another cash handover.",
      );
      await audit(
        tx,
        u.id,
        row.rider_id,
        "rider.cash_received",
        {
          collectionId: id,
          orderId: row.id,
          amountPaise: input.amountPaise,
          remainingPaise: outstanding - input.amountPaise,
          notes: input.notes,
        },
        req.id,
      );
      return { id: settlementId };
    });
    reply.code(201);
    return result;
  });
  await registerCashHandovers(app, db, auth, scopeSql);
}
