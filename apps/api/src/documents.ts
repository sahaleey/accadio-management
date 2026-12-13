import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Database, Connection } from "@accadio/database";
import type {
  StaffSession,
  OrderDocument,
  CustomerInvoice,
  InternalPackingSlip,
} from "@accadio/contracts";
import type { OrderHelpers } from "./production.js";
import { z } from "zod";
import qrCode from "qrcode-generator";
import { insist } from "./service.js";
export async function issueDocuments(
  tx: Connection,
  orderId: string,
  revision: number,
) {
  await tx.query(
    "INSERT INTO order_documents(order_id,issued_revision) VALUES($1,$2) ON CONFLICT(order_id) DO NOTHING",
    [orderId, revision],
  );
}
export function handoverQr(origin: string, id: string) {
  const url = new URL("/handover/" + id, origin).href;
  const code = qrCode(0, "M");
  code.addData(url, "Byte");
  code.make();
  return {
    handoverUrl: url,
    qrSvgDataUrl:
      "data:image/svg+xml;base64," +
      Buffer.from(
        code.createSvgTag({ cellSize: 4, margin: 16, scalable: true }),
      ).toString("base64"),
  };
}
type Auth = (req: FastifyRequest, conn?: Connection) => Promise<StaffSession>;
export async function registerDocuments(
  app: FastifyInstance,
  db: Database,
  auth: Auth,
  h: OrderHelpers,
  origin: string,
) {
  app.get("/api/v1/orders/:id/documents/:kind", async (req) => {
    const { id, kind } = z
      .object({ id: z.uuid(), kind: z.enum(["invoice", "packing"]) })
      .strict()
      .parse(req.params);
    const initial = await auth(req);
    insist(
      ["owner", "admin", "packing"].includes(initial.role) &&
        initial.permissions.includes("orders.read"),
      403,
      "DOCUMENT_ACCESS",
      "Invoices and packing slips are restricted to authorized management and Packing staff.",
    );
    return db.transaction(async (tx) => {
      await tx.query("SELECT id FROM users WHERE id=$1 FOR SHARE", [
        initial.id,
      ]);
      const u = await auth(req, tx);
      insist(
        ["owner", "admin", "packing"].includes(u.role) &&
          u.permissions.includes("orders.read"),
        403,
        "DOCUMENT_ACCESS",
        "Your document access changed. Sign in again.",
      );
      const row = await h.find(tx, u, id, true);
      const check = (
        await tx.query(
          `SELECT c.*,p.display_name AS packer,v.display_name AS verifier FROM order_packing_checks c JOIN users p ON p.id=c.checked_by JOIN users v ON v.id=c.verified_by WHERE c.order_id=$1 AND c.revision=$2 AND c.verified_at IS NOT NULL AND c.invalidated_at IS NULL ORDER BY c.verified_at DESC LIMIT 1`,
          [id, row.revision],
        )
      ).rows[0];
      insist(
        check &&
          [
            "verified",
            "assigned",
            "picked_up",
            "out",
            "arrived",
            "delivered",
            "completed",
            "failed",
            "return_pending",
            "returned",
          ].includes(row.status),
        409,
        "DOCUMENTS_NOT_READY",
        "Documents require independent Packing verification of the current revision.",
      );
      const incomplete = (
        await tx.query(
          `SELECT count(*) AS count FROM order_lines l LEFT JOIN order_production_lines p ON p.line_id=l.id WHERE l.order_id=$1 AND (p.state IS DISTINCT FROM 'released' OR p.released_revision IS DISTINCT FROM $2)`,
          [id, row.revision],
        )
      ).rows[0];
      insist(
        Number(incomplete.count) === 0,
        409,
        "DOCUMENTS_NOT_READY",
        "Current maker releases are required before documents can be opened.",
      );
      const doc = (
        await tx.query("SELECT * FROM order_documents WHERE order_id=$1", [id])
      ).rows[0];
      insist(
        doc,
        409,
        "DOCUMENTS_NOT_ISSUED",
        "The document record is unavailable. Ask management to check the database migration.",
      );
      const order = await h.detail(tx, u, id);
      const common = {
        number: kind === "invoice" ? doc.invoice_number : doc.packing_number,
        orderId: id,
        orderNumber: row.number,
        revision: row.revision,
        issuedAt: new Date(doc.issued_at).toISOString(),
        generatedAt: new Date().toISOString(),
        verifiedAt: new Date(check.verified_at).toISOString(),
        branch: row.booking_branch,
        factory: row.fulfilment_branch,
        dueAt: new Date(row.due_at).toISOString(),
        orderType: row.type,
      };
      if (kind === "invoice") {
        const booking = order.booking!,
          money = order.money!;
        const result: CustomerInvoice = {
          ...common,
          kind,
          customerName: booking.customerName,
          customerPhone: booking.customerPhone,
          lines: booking.lines.map((l) => ({
            flavour: l.flavour,
            weight: l.weightLabel,
            quantity: l.quantity!,
            unitPricePaise: l.unitPricePaise!,
            amountPaise: l.quantity! * l.unitPricePaise!,
          })),
          money: {
            subtotalPaise: booking.lines.reduce(
              (s, l) => s + l.quantity! * l.unitPricePaise!,
              0,
            ),
            deliveryChargePaise: booking.deliveryChargePaise,
            discountPaise: booking.discountPaise,
            totalPaise: money.total!,
            verifiedPaise: money.verified,
            pendingPaise: money.pending,
            duePaise: money.due!,
          },
        };
        return result satisfies OrderDocument;
      }
      const creator = (
        await tx.query("SELECT display_name FROM users WHERE id=$1", [
          row.created_by,
        ])
      ).rows[0];
      const current = order.dispatch.find((d) => !d.endedAt);
      const result: InternalPackingSlip = {
        ...common,
        kind,
        recipientName: row.recipient_name || row.customer_name,
        recipientPhone: row.recipient_phone,
        address: row.delivery_address,
        landmark: row.landmark,
        deliveryInstructions: row.delivery_notes,
        bookedBy: creator.display_name,
        preparedBy: [
          ...new Set(
            order.production.lines
              .map((p) => p.makerName)
              .filter((n): n is string => !!n),
          ),
        ],
        packedBy: check.packer,
        verifiedBy: check.verifier,
        rider: current?.riderName || null,
        custodyAcceptedBy: current?.custodyAt ? current.riderName : null,
        custodyAt: current?.custodyAt || null,
        lines: order.lines.map((l) => {
          const p = order.production.lines.find((p) => p.lineId === l.id)!;
          return {
            flavour: l.flavour,
            weight: l.weightLabel,
            quantity: l.quantity!,
            shape: l.shape,
            design: l.designNotes,
            inscription: l.inscription,
            accessories: l.accessories,
            packaging: l.packaging,
            batch: p.batch,
            maker: p.makerName || "Recorded maker",
          };
        }),
        ...handoverQr(origin, id),
      };
      return result satisfies OrderDocument;
    });
  });
  app.get("/api/v1/orders/:id/handover-link", async (req) => {
    const id = z.uuid().parse((req.params as { id: string }).id);
    const initial = await auth(req);
    return db.transaction(async (tx) => {
      await tx.query("SELECT id FROM users WHERE id=$1 FOR SHARE", [
        initial.id,
      ]);
      const u = await auth(req, tx);
      if (u.role === "rider") {
        const found = (
          await tx.query(
            `SELECT o.id FROM orders o JOIN order_dispatch_assignments d ON d.order_id=o.id WHERE o.id=$1 AND d.rider_id=$2 AND d.ended_at IS NULL AND ${h.scopeSql(2)}`,
            [id, u.id],
          )
        ).rows[0];
        insist(
          found,
          404,
          "DELIVERY_NOT_FOUND",
          "This handover is not assigned to your rider account.",
        );
        return { path: "/rider/deliveries/" + id };
      }
      await h.find(tx, u, id, true);
      return { path: "/" + u.role + "/orders/" + id };
    });
  });
}
