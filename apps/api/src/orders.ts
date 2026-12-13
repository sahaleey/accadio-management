import { registerDocuments } from "./documents.js";
import { registerAlerts } from "./alerts.js";
import { registerReports } from "./reports.js";
import { registerProofs, proofsFor } from "./proofs.js";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Database, Connection } from "@accadio/database";
import { randomUUID } from "node:crypto";
import { assetStore, type AssetStore } from "./asset-store.js";

import sharp from "sharp";
import { z } from "zod";
import {
  bookingTotal,
  submissionErrors,
  validDate,
  validPhone,
  type BookingDraft,
  type StaffSession,
  type OrderDetail,
  type CakeLine,
} from "@accadio/contracts";
import { AppError, insist, scopesFor, rateLimit } from "./service.js";
import { digest } from "./security.js";
import { registerProduction, productionDetail } from "./production.js";
import { packingDetail } from "./packing.js";
import { dispatchDetail } from "./dispatch.js";
import { fulfilmentDetail } from "./fulfilment.js";

const text = (max: number) => z.string().max(max).default("");
const phone = text(40)
  .refine(
    validPhone,
    "Enter 7–15 digits, with an optional + and standard phone separators.",
  )
  .transform((value) => value.replace(/[ ()-]/g, ""));
const line = z
  .object({
    id: z.uuid(),
    flavour: text(80).transform((v) => v.trim()),
    weightLabel: text(35).transform((v) => v.trim()),
    quantity: z.number().int().min(1).max(500).nullable().default(null),
    unitPricePaise: z
      .number()
      .int()
      .min(0)
      .max(100000000)
      .nullable()
      .default(null),
    shape: text(80),
    designNotes: text(300),
    inscription: text(250),
    accessories: text(180),
    packaging: text(180),
  })
  .strict();
export const bookingSchema = z
  .object({
    type: z.enum(["delivery", "pickup", "branch"]),
    brandId: z.uuid(),
    bookingBranchId: z.uuid(),
    fulfilmentBranchId: z.uuid(),
    customerName: text(120).transform((v) => v.trim()),
    customerPhone: phone,
    recipientName: text(120).transform((v) => v.trim()),
    recipientPhone: phone,
    deliveryAddress: text(350),
    landmark: text(250),
    productionNotes: text(350),
    deliveryNotes: text(350),
    internalNotes: text(350),
    dueDate: text(10).refine((v) => !v || validDate(v), "Choose a valid date."),
    dueTime: text(5).refine(
      (v) => !v || /^([01]\d|2[0-3]):[0-5]\d$/.test(v),
      "Choose a valid time.",
    ),
    designOrder: z.boolean().default(false),
    bulkOrder: z.boolean().default(false),
    deliveryChargePaise: z.number().int().min(0).max(10000000).default(0),
    discountPaise: z.number().int().min(0).max(50000000).default(0),
    lines: z.array(line).max(12).default([]),
  })
  .strict()
  .refine(
    (value) =>
      new Set(value.lines.map((item) => item.id)).size === value.lines.length,
    "Each cake line needs its own ID.",
  );
const receiptSchema = z
  .object({
    method: z.enum(["cash", "upi", "bank", "card", "prepaid"]),
    amountPaise: z.number().int().min(1).max(600010000000),
    reference: text(120),
  })
  .strict();
const commandFields = {
  requestId: z.uuid(),
  expectedVersion: z.number().int().min(1),
};
const override = z.string().trim().max(220).default("");
const iso = (value: any) => (value ? new Date(value).toISOString() : null);
const base = `SELECT o.*,to_char(o.due_date,'YYYY-MM-DD') AS due_date,b.name AS brand,bb.name AS booking_branch,fb.name AS fulfilment_branch FROM orders o JOIN brands b ON b.id=o.brand_id JOIN branches bb ON bb.id=o.booking_branch_id JOIN branches fb ON fb.id=o.fulfilment_branch_id`;
const scopeSql = (position: number) =>
  `EXISTS (SELECT 1 FROM effective_user_scopes s JOIN brand_branches x ON x.brand_id=s.brand_id AND x.branch_id=s.branch_id JOIN brands b ON b.id=x.brand_id JOIN branches r ON r.id=x.branch_id WHERE s.user_id=$${position} AND s.brand_id=o.brand_id AND s.branch_id=o.booking_branch_id AND x.active AND b.active AND r.active) AND EXISTS (SELECT 1 FROM effective_user_scopes s JOIN brand_branches x ON x.brand_id=s.brand_id AND x.branch_id=s.branch_id JOIN branches r ON r.id=x.branch_id WHERE s.user_id=$${position} AND s.brand_id=o.brand_id AND s.branch_id=o.fulfilment_branch_id AND x.active AND r.active)`;
const canWrite = (user: StaffSession) =>
  ["owner", "admin", "packing"].includes(user.role) &&
  user.permissions.includes("orders.manage");
function requireRead(user: StaffSession) {
  insist(
    user.permissions.includes("orders.read") && user.role !== "rider",
    403,
    "FORBIDDEN",
    "Your role cannot access order booking.",
  );
}
function requireScope(user: StaffSession, draft: BookingDraft) {
  insist(
    user.scopes.some(
      (s) =>
        s.brandId === draft.brandId &&
        s.branchId === draft.fulfilmentBranchId &&
        s.kind === "factory",
    ),
    403,
    "FACTORY_REQUIRED",
    "All cake orders must be produced at ACCADIO Factory.",
  );
  if (user.role !== "owner" && !user.factoryAccess)
    insist(
      draft.bookingBranchId === user.workplaceId,
      403,
      "OUTSIDE_BRANCH",
      "Book orders only for your receiving branch.",
    );
  for (const branchId of [draft.bookingBranchId, draft.fulfilmentBranchId])
    insist(
      user.scopes.some(
        (s) => s.brandId === draft.brandId && s.branchId === branchId,
      ),
      403,
      "OUTSIDE_SCOPE",
      "Choose your receiving branch and the ACCADIO factory.",
    );
}
async function find(
  db: Connection,
  user: StaffSession,
  id: string,
  lock = false,
) {
  requireRead(user);
  const row = (
    await db.query(
      base +
        ` WHERE o.id=$1 AND ${scopeSql(2)} AND ($3<>'production' OR o.status<>'draft')` +
        (lock ? " FOR UPDATE OF o" : ""),
      [id, user.id, user.role],
    )
  ).rows[0];
  insist(row, 404, "ORDER_NOT_FOUND", "Order not found in your workspace.");
  return row;
}
async function booking(
  db: Connection,
  row: Record<string, any>,
): Promise<BookingDraft> {
  const lines = (
    await db.query(
      "SELECT * FROM order_lines WHERE order_id=$1 ORDER BY position",
      [row.id],
    )
  ).rows.map((l) => ({
    id: l.id,
    flavour: l.flavour,
    weightLabel: l.weight_label,
    quantity: l.quantity,
    unitPricePaise:
      l.unit_price_paise == null ? null : Number(l.unit_price_paise),
    shape: l.shape,
    designNotes: l.design_notes,
    inscription: l.inscription,
    accessories: l.accessories,
    packaging: l.packaging,
  }));
  return {
    type: row.type,
    brandId: row.brand_id,
    bookingBranchId: row.booking_branch_id,
    fulfilmentBranchId: row.fulfilment_branch_id,
    customerName: row.customer_name,
    customerPhone: row.customer_phone,
    recipientName: row.recipient_name,
    recipientPhone: row.recipient_phone,
    deliveryAddress: row.delivery_address,
    landmark: row.landmark,
    productionNotes: row.production_notes,
    deliveryNotes: row.delivery_notes,
    internalNotes: row.internal_notes,
    dueDate: row.due_date || "",
    dueTime: row.due_time || "",
    designOrder: row.design_order,
    bulkOrder: row.bulk_order,
    deliveryChargePaise: Number(row.delivery_charge_paise),
    discountPaise: Number(row.discount_paise),
    lines,
  };
}
async function money(db: Connection, id: string, draft: BookingDraft) {
  const result = (
    await db.query(
      `SELECT COALESCE(sum(amount_paise) FILTER(WHERE status='verified'),0) AS verified,COALESCE(sum(amount_paise) FILTER(WHERE status='pending'),0) AS pending FROM order_receipts WHERE order_id=$1`,
      [id],
    )
  ).rows[0];
  const total = bookingTotal(draft),
    verified = Number(result.verified),
    pending = Number(result.pending);
  return {
    total,
    verified,
    pending,
    due: total === null ? null : total - verified,
  };
}
async function detail(
  db: Connection,
  user: StaffSession,
  id: string,
): Promise<OrderDetail> {
  const row = await find(db, user, id),
    draft = await booking(db, row);
  const events = (
    await db.query(
      `SELECT e.*,u.display_name AS actor FROM order_events e JOIN users u ON u.id=e.actor_id WHERE e.order_id=$1 AND ($2<>'production' OR e.action='submitted' OR e.action LIKE 'production_%') ORDER BY e.occurred_at DESC,e.id`,
      [id, user.role],
    )
  ).rows.map((e) => ({
    id: e.id,
    action: e.action,
    actorName: e.actor,
    note: e.note,
    at: iso(e.occurred_at)!,
    version: e.resulting_version,
    ...((e.action === "production_progress" ||
      e.action === "production_released" ||
      e.action === "production_reopened" ||
      e.action === "production_assigned") &&
    e.metadata &&
    (e.metadata.batch ||
      e.metadata.previous?.batch ||
      e.metadata.ingredients ||
      e.metadata.previous?.ingredients)
      ? {
          productionRecord: {
            batch: String(e.metadata.batch ?? e.metadata.previous?.batch ?? ""),
            ingredients: String(
              e.metadata.ingredients ?? e.metadata.previous?.ingredients ?? "",
            ),
          },
        }
      : {}),
  }));
  const assets = (
    await db.query(
      "SELECT id,line_id,created_at,byte_size FROM order_assets WHERE order_id=$1 AND deleted_at IS NULL ORDER BY created_at,id",
      [id],
    )
  ).rows.map((a) => ({
    id: a.id,
    lineId: a.line_id,
    url: `/api/v1/orders/${id}/assets/${a.id}`,
    createdAt: iso(a.created_at)!,
    byteSize: a.byte_size,
  }));
  const common: OrderDetail = {
    proofs: user.role === "production" ? [] : await proofsFor(db, id),
    id,
    number: row.number,
    type: row.type,
    status: row.status,
    version: row.version,
    revision: row.revision,
    brand: row.brand,
    bookingBranch: row.booking_branch,
    fulfilmentBranch: row.fulfilment_branch,
    dueAt: iso(row.due_at),
    createdAt: iso(row.created_at)!,
    updatedAt: iso(row.updated_at)!,
    submittedAt: iso(row.submitted_at),
    production: await productionDetail(db, row),
    packing: await packingDetail(db, row),
    fulfilment: await fulfilmentDetail(db, row, user.role === "production"),
    dispatch:
      user.role === "production" ? [] : await dispatchDetail(db, row.id),
    designOrder: row.design_order,
    bulkOrder: row.bulk_order,
    productionNotes: row.production_notes,
    lines: draft.lines.map(({ unitPricePaise, ...rest }) => rest),
    events,
    assets,
  };
  if (user.role === "production") return common;
  const receipts = (
    await db.query(
      `SELECT r.*,p.display_name AS reporter,v.display_name AS reviewer FROM order_receipts r JOIN users p ON p.id=r.reported_by LEFT JOIN users v ON v.id=r.reviewed_by WHERE order_id=$1 ORDER BY reported_at,id`,
      [id],
    )
  ).rows.map((r) => ({
    id: r.id,
    method: r.method,
    amountPaise: Number(r.amount_paise),
    reference: r.reference,
    status: r.status,
    reportedBy: r.reported_by,
    reporterName: r.reporter,
    reportedAt: iso(r.reported_at)!,
    reviewedBy: r.reviewed_by,
    reviewerName: r.reviewer,
    rejectionReason: r.rejection_reason,
  }));
  return {
    ...common,
    booking: draft,
    money: await money(db, id, draft),
    receipts,
  };
}
async function event(
  db: Connection,
  id: string,
  user: StaffSession,
  action: string,
  note: string,
  metadata: Record<string, unknown> = {},
) {
  await db.query(
    `INSERT INTO order_events(id,order_id,actor_id,action,revision,resulting_version,note,metadata) SELECT $1,id,$2,$3,revision,version,$4,$5 FROM orders WHERE id=$6`,
    [randomUUID(), user.id, action, note, JSON.stringify(metadata), id],
  );
}
function canonical(value: any): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object")
    return (
      "{" +
      Object.keys(value)
        .sort()
        .map((key) => JSON.stringify(key) + ":" + canonical(value[key]))
        .join(",") +
      "}"
    );
  return JSON.stringify(value);
}
async function duplicates(
  db: Connection,
  user: StaffSession,
  draft: BookingDraft,
  exclude?: string,
) {
  if (!draft.customerName || !draft.dueDate) return [];
  return (
    await db.query(
      base +
        ` WHERE ${scopeSql(1)} AND o.brand_id=$2 AND o.booking_branch_id=$3 AND o.due_date=$4::date AND (lower(trim(o.customer_name))=lower(trim($5)) OR ($6<>'' AND o.customer_phone=$6)) AND ($7::uuid IS NULL OR o.id<>$7) ORDER BY o.created_at DESC LIMIT 10`,
      [
        user.id,
        draft.brandId,
        draft.bookingBranchId,
        draft.dueDate,
        draft.customerName,
        draft.customerPhone,
        exclude || null,
      ],
    )
  ).rows.map((o) => ({
    id: o.id,
    number: o.number,
    type: o.type,
    status: o.status,
    dueAt: iso(o.due_at),
  }));
}
async function checkDuplicates(
  db: Connection,
  user: StaffSession,
  draft: BookingDraft,
  reason: string,
  id?: string,
) {
  const matches = await duplicates(db, user, draft, id);
  if (matches.length && !reason)
    throw new AppError(
      409,
      "DUPLICATE_REVIEW",
      "Review the possible duplicate orders before saving a separate booking.",
      { duplicates: matches },
    );
}
async function writeBooking(
  db: Connection,
  id: string,
  draft: BookingDraft,
  user: StaffSession,
) {
  requireScope(user, draft);
  const total = bookingTotal(draft);
  insist(
    total === null || total >= 0,
    422,
    "INVALID_TOTAL",
    "The discount exceeds the order value.",
  );
  const balance = await money(db, id, draft);
  insist(
    balance.pending + balance.verified === 0 ||
      (total !== null && total >= balance.pending + balance.verified),
    409,
    "RECEIPTS_EXCEED_TOTAL",
    "This change would reduce the total below reported or verified receipts. Review pending receipts first.",
  );
  const columns: Record<string, any> = {
    type: draft.type,
    brand_id: draft.brandId,
    booking_branch_id: draft.bookingBranchId,
    fulfilment_branch_id: draft.fulfilmentBranchId,
    customer_name: draft.customerName,
    customer_phone: draft.customerPhone,
    recipient_name: draft.recipientName,
    recipient_phone: draft.recipientPhone,
    delivery_address: draft.deliveryAddress,
    landmark: draft.landmark,
    production_notes: draft.productionNotes,
    delivery_notes: draft.deliveryNotes,
    internal_notes: draft.internalNotes,
    due_date: draft.dueDate || null,
    due_time: draft.dueTime || null,
    due_at:
      draft.dueDate && draft.dueTime
        ? draft.dueDate + "T" + draft.dueTime + ":00+05:30"
        : null,
    design_order: draft.designOrder,
    bulk_order: draft.bulkOrder,
    delivery_charge_paise: draft.deliveryChargePaise,
    discount_paise: draft.discountPaise,
    updated_by: user.id,
  };
  await db.query(
    `UPDATE orders SET ${Object.keys(columns)
      .map((key, i) => `${key}=$${i + 1}`)
      .join(
        ",",
      )},updated_at=now() WHERE id=$${Object.keys(columns).length + 1}`,
    [...Object.values(columns), id],
  );
  const ids = draft.lines.map((l) => l.id);
  await db.query(
    "DELETE FROM order_lines WHERE order_id=$1 AND NOT(id=ANY($2::uuid[]))",
    [id, ids],
  );
  for (const [position, l] of draft.lines.entries()) {
    const values = [
      l.id,
      id,
      position,
      l.flavour,
      l.weightLabel,
      l.quantity,
      l.unitPricePaise,
      l.shape,
      l.designNotes,
      l.inscription,
      l.accessories,
      l.packaging,
    ];
    const result = await db.query(
      `INSERT INTO order_lines(id,order_id,position,flavour,weight_label,quantity,unit_price_paise,shape,design_notes,inscription,accessories,packaging) VALUES(${values.map((_, i) => "$" + (i + 1)).join(",")}) ON CONFLICT(id) DO UPDATE SET position=excluded.position,flavour=excluded.flavour,weight_label=excluded.weight_label,quantity=excluded.quantity,unit_price_paise=excluded.unit_price_paise,shape=excluded.shape,design_notes=excluded.design_notes,inscription=excluded.inscription,accessories=excluded.accessories,packaging=excluded.packaging,updated_at=now() WHERE order_lines.order_id=excluded.order_id RETURNING id`,
      values,
    );
    insist(
      result.rows.length,
      409,
      "LINE_CONFLICT",
      "A cake line ID belongs to a different order. Reload before continuing.",
    );
  }
}
async function reportReceipt(
  db: Connection,
  id: string,
  user: StaffSession,
  input: z.infer<typeof receiptSchema>,
) {
  const row = await find(db, user, id);
  const current = await money(db, id, await booking(db, row));
  insist(
    current.total !== null,
    422,
    "UNPRICED_ORDER",
    "Price every cake line before reporting an advance.",
  );
  insist(
    input.amountPaise <= current.total - current.verified - current.pending,
    409,
    "EXCESS_RECEIPT",
    "The receipt exceeds the unreported order balance.",
  );
  insist(
    input.method === "cash" || input.reference.trim(),
    422,
    "REFERENCE_REQUIRED",
    "Enter the non-cash payment reference.",
  );
  await db.query(
    "INSERT INTO order_receipts(id,order_id,method,amount_paise,reference,reported_by) VALUES($1,$2,$3,$4,$5,$6)",
    [
      randomUUID(),
      id,
      input.method,
      input.amountPaise,
      input.reference.trim().toUpperCase() || randomUUID(),
      user.id,
    ],
  );
  await event(
    db,
    id,
    user,
    "receipt_reported",
    "Advance reported; independent verification is pending.",
  );
}

export async function registerOrders(
  app: FastifyInstance,
  db: Database,
  authenticate: (
    req: FastifyRequest,
    conn?: Connection,
  ) => Promise<StaffSession>,
  assetsRoot?: string | AssetStore,
  origin = "http://localhost:3000",
  codeSecret?: string,
  backgroundCleanup = true,
) {
  const idOf = (req: FastifyRequest) =>
    z.uuid().parse((req.params as { id: string }).id);
  async function command(
    req: FastifyRequest,
    name: string,
    input: { requestId: string; expectedVersion?: number },
    id: string | undefined,
    fn: (
      tx: Connection,
      user: StaffSession,
      id: string,
      row?: Record<string, any>,
    ) => Promise<void>,
    hashPayload: unknown = input,
  ) {
    const initial = await authenticate(req);
    insist(
      canWrite(initial),
      403,
      "FORBIDDEN",
      "Admin or Packing access is required.",
    );
    try {
      return await db.transaction(async (tx) => {
        await tx.query("SELECT id FROM users WHERE id=$1 FOR SHARE", [
          initial.id,
        ]);
        const user = await authenticate(req, tx);
        insist(
          canWrite(user),
          403,
          "FORBIDDEN",
          "Your account cannot change bookings.",
        );
        const row = id ? await find(tx, user, id, true) : undefined;
        const orderId = id || randomUUID();
        const fingerprint = digest(
          canonical({ name, id: id || null, payload: hashPayload }),
        );
        const inserted = await tx.query(
          "INSERT INTO order_commands(actor_id,request_id,command,order_id,normalized_payload_hash) VALUES($1,$2,$3,$4,$5) ON CONFLICT(actor_id,request_id) DO NOTHING RETURNING request_id",
          [user.id, input.requestId, name, orderId, fingerprint],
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
              previous.normalized_payload_hash === fingerprint,
            409,
            "REQUEST_REUSED",
            "This request ID was already used for different content. Start a new action.",
          );
          return detail(tx, user, previous.order_id);
        }
        if (row)
          insist(
            row.version === input.expectedVersion,
            409,
            "VERSION_CONFLICT",
            "Someone updated this order. Reload and review their changes before saving.",
          );
        await fn(tx, user, orderId, row);
        await tx.query(
          "UPDATE order_commands SET resulting_version=(SELECT version FROM orders WHERE id=$1) WHERE actor_id=$2 AND request_id=$3",
          [orderId, user.id, input.requestId],
        );
        return detail(tx, user, orderId);
      });
    } catch (error) {
      if ((error as { code?: string }).code === "23505")
        throw new AppError(
          409,
          "DUPLICATE_REFERENCE",
          "That payment reference or order identifier was already recorded. Review the existing record.",
        );
      throw error;
    }
  }
  app.get("/api/v1/orders/options", async (req) => {
    const user = await authenticate(req);
    requireRead(user);
    return {
      scopes: await scopesFor(db, user.id),
      canWrite: canWrite(user),
      assetsEnabled: !!assetsRoot,
    };
  });
  app.get("/api/v1/orders", async (req) => {
    const user = await authenticate(req);
    requireRead(user);
    const data = z
      .object({
        page: z.coerce.number().int().min(1).max(10000).default(1),
        q: z.string().max(120).default(""),
        status: z
          .enum([
            "",
            "draft",
            "submitted",
            "preparing",
            "ready",
            "hold",
            "verified",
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
        myWork: z.enum(["", "1"]).default(""),
        type: z.enum(["", "delivery", "pickup", "branch"]).default(""),
        weight: z.string().trim().max(35).default(""),
        dueBy: z
          .string()
          .refine((v) => !v || /^([01]\d|2[0-3]):[0-5]\d$/.test(v))
          .default(""),
        brandId: z.union([z.uuid(), z.literal("")]).default(""),
        bookingBranchId: z.union([z.uuid(), z.literal("")]).default(""),
        fulfilmentBranchId: z.union([z.uuid(), z.literal("")]).default(""),
        from: z
          .string()
          .refine((v) => !v || validDate(v))
          .default(""),
        until: z
          .string()
          .refine((v) => !v || validDate(v))
          .default(""),
      })
      .parse(req.query);
    const values: any[] = [user.id, user.role];
    insist(
      !data.from || !data.until || data.from <= data.until,
      422,
      "DATE_RANGE",
      "The start date must not be after the end date.",
    );
    const clauses = [scopeSql(1), `($2<>'production' OR o.status<>'draft')`];
    if (data.myWork)
      clauses.push(
        "EXISTS(SELECT 1 FROM order_production_lines p WHERE p.order_id=o.id AND p.assignee_id=$1 AND p.state<>'released')",
      );
    const add = (value: any, sql: (p: string) => string) => {
      values.push(value);
      clauses.push(sql("$" + values.length));
    };
    if (data.q)
      add(
        data.q,
        (p) =>
          `(position(lower(${p}) in lower(o.number))>0 OR EXISTS(SELECT 1 FROM order_lines l WHERE l.order_id=o.id AND position(lower(${p}) in lower(l.flavour))>0) OR ($2<>'production' AND position(lower(${p}) in lower(o.customer_name))>0))`,
      );
    for (const [key, column] of [
      ["status", "status"],
      ["brandId", "brand_id"],
      ["bookingBranchId", "booking_branch_id"],
      ["fulfilmentBranchId", "fulfilment_branch_id"],
    ] as const)
      if (data[key]) add(data[key], (p) => `o.${column}=${p}`);
    if (data.from)
      add(data.from + "T00:00:00+05:30", (p) => `o.due_at>=${p}::timestamptz`);
    if (data.type) add(data.type, (p) => `o.type=${p}`);
    if (data.weight)
      add(
        data.weight,
        (p) =>
          `EXISTS(SELECT 1 FROM order_lines l WHERE l.order_id=o.id AND lower(trim(l.weight_label))=lower(${p}))`,
      );
    if (data.dueBy)
      add(
        data.dueBy,
        (p) => `to_char(o.due_at AT TIME ZONE 'Asia/Kolkata','HH24:MI')<=${p}`,
      );
    if (data.until)
      add(
        data.until + "T00:00:00+05:30",
        (p) => `o.due_at<${p}::timestamptz+interval '1 day'`,
      );
    const where = " WHERE " + clauses.map((c) => "(" + c + ")").join(" AND ");
    const total = Number(
      (await db.query("SELECT count(*) FROM orders o" + where, values)).rows[0]
        .count,
    );
    values.push((data.page - 1) * 20);
    const rows = (
      await db.query(
        base +
          where +
          ` ORDER BY o.due_at ASC NULLS LAST,o.id LIMIT 20 OFFSET $${values.length}`,
        values,
      )
    ).rows;
    const orders = await Promise.all(
      rows.map(async (row) => {
        const draft = await booking(db, row);
        const common = {
          id: row.id,
          number: row.number,
          type: row.type,
          status: row.status,
          brand: row.brand,
          bookingBranch: row.booking_branch,
          fulfilmentBranch: row.fulfilment_branch,
          dueAt: iso(row.due_at),
          lineCount: draft.lines.length,
          releasedCount: Number(
            (
              await db.query(
                "SELECT count(*) FROM order_production_lines WHERE order_id=$1 AND state='released'",
                [row.id],
              )
            ).rows[0].count,
          ),
        };
        return user.role === "production"
          ? common
          : {
              ...common,
              customerName: row.customer_name,
              total: bookingTotal(draft),
            };
      }),
    );
    return { orders, total, page: data.page, pageSize: 20 };
  });
  app.post("/api/v1/orders/duplicate-check", async (req) => {
    const user = await authenticate(req);
    insist(canWrite(user), 403, "FORBIDDEN", "Booking access is required.");
    const input = z
      .object({ draft: bookingSchema, excludeId: z.uuid().optional() })
      .strict()
      .parse(req.body);
    requireScope(user, input.draft);
    return {
      duplicates: await duplicates(db, user, input.draft, input.excludeId),
    };
  });
  app.get("/api/v1/orders/:id", async (req) =>
    detail(db, await authenticate(req), idOf(req)),
  );
  app.post("/api/v1/orders", async (req, reply) => {
    const input = z
      .object({
        requestId: z.uuid(),
        draft: bookingSchema,
        duplicateReason: override,
        advance: receiptSchema.optional(),
      })
      .strict()
      .parse(req.body);
    const result = await command(
      req,
      "create",
      input,
      undefined,
      async (tx, user, id) => {
        requireScope(user, input.draft);
        await checkDuplicates(tx, user, input.draft, input.duplicateReason);
        const sequence = Number(
          (await tx.query(`SELECT nextval('order_reference_seq') AS value`))
            .rows[0].value,
        );
        const year = new Intl.DateTimeFormat("en", {
          timeZone: "Asia/Kolkata",
          year: "numeric",
        }).format(new Date());
        await tx.query(
          "INSERT INTO orders(id,number,order_sequence,brand_id,booking_branch_id,fulfilment_branch_id,type,created_by,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$8)",
          [
            id,
            `AC-${year}-${String(sequence).padStart(6, "0")}`,
            sequence,
            input.draft.brandId,
            input.draft.bookingBranchId,
            input.draft.fulfilmentBranchId,
            input.draft.type,
            user.id,
          ],
        );
        await writeBooking(tx, id, input.draft, user);
        await event(tx, id, user, "created", "Order draft booked.", {
          duplicateReason: input.duplicateReason,
        });
        if (input.advance) await reportReceipt(tx, id, user, input.advance);
      },
    );
    reply.code(201);
    return result;
  });
  app.put("/api/v1/orders/:id/draft", async (req) => {
    const input = z
      .object({
        ...commandFields,
        draft: bookingSchema,
        duplicateReason: override,
      })
      .strict()
      .parse(req.body);
    return command(req, "save", input, idOf(req), async (tx, user, id, row) => {
      insist(
        row?.status === "draft",
        409,
        "ORDER_SUBMITTED",
        "Submitted specifications are read-only.",
      );
      await checkDuplicates(tx, user, input.draft, input.duplicateReason, id);
      await writeBooking(tx, id, input.draft, user);
      await tx.query("UPDATE orders SET version=version+1 WHERE id=$1", [id]);
      await event(tx, id, user, "draft_saved", "Draft specifications saved.", {
        duplicateReason: input.duplicateReason,
      });
    });
  });
  app.post("/api/v1/orders/:id/submit", async (req) => {
    const input = z
      .object({ ...commandFields, duplicateReason: override })
      .strict()
      .parse(req.body);
    return command(
      req,
      "submit",
      input,
      idOf(req),
      async (tx, user, id, row) => {
        insist(
          row?.status === "draft",
          409,
          "ORDER_SUBMITTED",
          "This order has already been submitted.",
        );
        const draft = await booking(tx, row);
        const errors = submissionErrors(draft);
        if (Object.keys(errors).length)
          throw new AppError(
            422,
            "INCOMPLETE_ORDER",
            "Complete the required details before submitting.",
            { fieldErrors: errors },
          );
        draft.recipientName =
          draft.recipientName ||
          (draft.type === "branch" ? row.booking_branch : draft.customerName);
        await checkDuplicates(tx, user, draft, input.duplicateReason, id);
        await writeBooking(tx, id, draft, user);
        await tx.query(
          `UPDATE orders SET status='submitted',submitted_by=$1,submitted_at=now(),updated_at=now(),version=version+1 WHERE id=$2`,
          [user.id, id],
        );
        await tx.query(
          "INSERT INTO order_revisions(id,order_id,revision,snapshot,created_by,reason) VALUES($1,$2,1,$3,$4,$5)",
          [
            randomUUID(),
            id,
            JSON.stringify({
              booking: draft,
              assets: (await detail(tx, user, id)).assets,
            }),
            user.id,
            "Initial submission",
          ],
        );
        await event(
          tx,
          id,
          user,
          "submitted",
          "Revision 1 submitted to Production.",
        );
      },
    );
  });
  app.post("/api/v1/orders/:id/receipts", async (req) => {
    const input = z
      .object({ ...commandFields, receipt: receiptSchema })
      .strict()
      .parse(req.body);
    return command(req, "receipt", input, idOf(req), async (tx, user, id) => {
      await tx.query(
        "UPDATE orders SET version=version+1,updated_at=now(),updated_by=$1 WHERE id=$2",
        [user.id, id],
      );
      await reportReceipt(tx, id, user, input.receipt);
    });
  });
  app.post("/api/v1/orders/:id/receipts/:receiptId/review", async (req) => {
    const receiptId = z
      .uuid()
      .parse((req.params as { receiptId: string }).receiptId);
    const input = z
      .object({
        ...commandFields,
        decision: z.enum(["verified", "rejected"]),
        reason: override,
      })
      .strict()
      .parse(req.body);
    return command(
      req,
      "review",
      input,
      idOf(req),
      async (tx, user, id) => {
        insist(
          user.permissions.includes("payments.verify"),
          403,
          "FORBIDDEN",
          "Independent payment verification access is required.",
        );
        const row = (
          await tx.query(
            "SELECT * FROM order_receipts WHERE id=$1 AND order_id=$2 FOR UPDATE",
            [receiptId, id],
          )
        ).rows[0];
        insist(
          row && row.status === "pending",
          409,
          "RECEIPT_REVIEWED",
          "This receipt is no longer awaiting review.",
        );
        insist(
          row.reported_by !== user.id,
          403,
          "INDEPENDENT_REVIEW",
          "A different authorized employee must review this receipt.",
        );
        insist(
          input.decision !== "rejected" || input.reason,
          422,
          "REASON_REQUIRED",
          "Record why the receipt is rejected.",
        );
        await tx.query(
          "UPDATE order_receipts SET status=$1,reviewed_by=$2,reviewed_at=now(),rejection_reason=$3 WHERE id=$4",
          [
            input.decision,
            user.id,
            input.decision === "rejected" ? input.reason : null,
            receiptId,
          ],
        );
        await tx.query(
          "UPDATE orders SET version=version+1,updated_at=now(),updated_by=$1 WHERE id=$2",
          [user.id, id],
        );
        await event(
          tx,
          id,
          user,
          "receipt_" + input.decision,
          input.decision === "verified"
            ? "Receipt independently verified."
            : "Receipt rejected: " + input.reason,
        );
      },
      { ...input, receiptId },
    );
  });
  app.post("/api/v1/orders/:id/assets", { bodyLimit: 4400000 }, async (req) => {
    insist(
      assetsRoot,
      503,
      "STORAGE_UNAVAILABLE",
      "Private design storage is not configured.",
    );
    const initial = await authenticate(req);
    insist(
      canWrite(initial),
      403,
      "FORBIDDEN",
      "Packing or Admin access is required.",
    );
    await rateLimit(db, "design-upload", initial.id, 40);
    const input = z
      .object({
        ...commandFields,
        lineId: z.uuid().nullable().default(null),
        mime: z.enum(["image/png", "image/jpeg", "image/webp"]),
        data: z
          .string()
          .max(4194304)
          .regex(/^[A-Za-z0-9+/]*={0,2}$/),
      })
      .strict()
      .parse(req.body);
    const bytes = Buffer.from(input.data, "base64");
    const signature = bytes.subarray(0, 12);
    const detected = signature
      .subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      ? "image/png"
      : signature[0] === 255 && signature[1] === 216 && signature[2] === 255
        ? "image/jpeg"
        : signature.toString("ascii", 0, 4) === "RIFF" &&
            signature.toString("ascii", 8, 12) === "WEBP"
          ? "image/webp"
          : null;
    insist(
      detected === input.mime,
      415,
      "INVALID_IMAGE",
      "Choose a valid JPEG, PNG or WebP matching its declared format.",
    );
    insist(
      bytes.length > 0 && bytes.length <= 3145728,
      413,
      "IMAGE_SIZE",
      "Choose a JPEG, PNG or WebP up to 3 MB.",
    );
    let normalized: Buffer;
    try {
      const image = sharp(bytes, {
        limitInputPixels: 16000000,
        animated: false,
      });
      const metadata = await image.metadata();
      insist(
        "image/" + metadata.format === input.mime,
        415,
        "INVALID_IMAGE",
        "The image format does not match the uploaded file.",
      );
      normalized = await image
        .rotate()
        .resize({
          width: 2400,
          height: 2400,
          fit: "inside",
          withoutEnlargement: true,
        })
        .webp({ quality: 90 })
        .toBuffer();
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError(
        415,
        "INVALID_IMAGE",
        "The image could not be decoded. Choose a valid JPEG, PNG or WebP.",
      );
    }
    let written: string | undefined;
    try {
      return await command(
        req,
        "attach_design",
        input,
        idOf(req),
        async (tx, user, id, row) => {
          insist(
            row?.status === "draft" ||
              (row?.status === "submitted" && !row.accepted_by),
            409,
            "ORDER_SUBMITTED",
            "Attach design references before Production accepts the order.",
          );
          if (input.lineId)
            insist(
              (
                await tx.query(
                  "SELECT id FROM order_lines WHERE id=$1 AND order_id=$2",
                  [input.lineId, id],
                )
              ).rows.length,
              422,
              "INVALID_LINE",
              "Choose a line on this order.",
            );
          const assetId = randomUUID(),
            key = assetId + ".webp";
          await assetStore(assetsRoot)!.write(key, normalized);
          written = key;
          await tx.query(
            "INSERT INTO order_assets(id,order_id,line_id,storage_key,mime,byte_size,uploaded_by) VALUES($1,$2,$3,$4,$5,$6,$7)",
            [
              assetId,
              id,
              input.lineId,
              key,
              "image/webp",
              normalized.length,
              user.id,
            ],
          );
          await tx.query(
            "UPDATE orders SET version=version+1,updated_at=now(),updated_by=$1 WHERE id=$2",
            [user.id, id],
          );
          await event(
            tx,
            id,
            user,
            "design_attached",
            "Private design photo attached.",
          );
        },
        {
          requestId: input.requestId,
          expectedVersion: input.expectedVersion,
          lineId: input.lineId,
          mime: input.mime,
          contentHash: digest(input.data),
        },
      );
    } catch (error) {
      if (written)
        await assetStore(assetsRoot)!
          .remove(written)
          .catch(() => {});
      throw error;
    }
  });
  app.get("/api/v1/orders/:id/assets/:assetId", async (req, reply) => {
    const user = await authenticate(req);
    await find(db, user, idOf(req));
    insist(
      assetsRoot,
      503,
      "STORAGE_UNAVAILABLE",
      "Private image storage is not configured.",
    );
    const assetId = z.uuid().parse((req.params as { assetId: string }).assetId);
    const asset = (
      await db.query(
        "SELECT storage_key FROM order_assets WHERE id=$1 AND order_id=$2 AND deleted_at IS NULL",
        [assetId, idOf(req)],
      )
    ).rows[0];
    insist(
      asset && /^[a-f0-9-]+\.webp$/.test(asset.storage_key),
      404,
      "ASSET_NOT_FOUND",
      "Design photo not found.",
    );
    let bytes: Buffer;
    try {
      bytes = await assetStore(assetsRoot)!.read(asset.storage_key);
    } catch {
      throw new AppError(404, "ASSET_NOT_FOUND", "Design photo not found.");
    }
    return reply.type("image/webp").send(bytes);
  });
  app.post("/api/v1/orders/:id/assets/:assetId/remove", async (req) => {
    const assetId = z.uuid().parse((req.params as { assetId: string }).assetId);
    const input = z.object(commandFields).strict().parse(req.body);
    return command(
      req,
      "remove_design",
      input,
      idOf(req),
      async (tx, user, id, row) => {
        insist(
          row?.status === "draft",
          409,
          "ORDER_SUBMITTED",
          "Submitted design references are read-only.",
        );
        const changed = await tx.query(
          "UPDATE order_assets SET deleted_at=now() WHERE id=$1 AND order_id=$2 AND deleted_at IS NULL RETURNING id",
          [assetId, id],
        );
        insist(
          changed.rows.length,
          404,
          "ASSET_NOT_FOUND",
          "Design photo not found.",
        );
        await tx.query(
          "UPDATE orders SET version=version+1,updated_at=now(),updated_by=$1 WHERE id=$2",
          [user.id, id],
        );
        await event(
          tx,
          id,
          user,
          "design_removed",
          "Design photo removed from the draft.",
        );
      },
      { ...input, assetId },
    );
  });
  await registerAlerts(app, db, authenticate, {
    find,
    detail,
    event,
    canonical,
    scopeSql,
  });
  await registerProofs(
    app,
    db,
    authenticate,
    { find, detail, event, canonical, scopeSql },
    assetsRoot,
    backgroundCleanup,
  );
  await registerReports(app, db, authenticate, {
    find,
    detail,
    event,
    canonical,
    scopeSql,
  });
  await registerDocuments(
    app,
    db,
    authenticate,
    { find, detail, event, canonical, scopeSql },
    origin,
  );
  await registerProduction(app, db, authenticate, {
    codeSecret,
    find,
    detail,
    event,
    canonical,
    scopeSql,
  });
}
