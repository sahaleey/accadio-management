import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Database, Connection } from "@accadio/database";
import type { StaffSession, AlertInbox, AlertKind } from "@accadio/contracts";
import type { OrderHelpers } from "./production.js";
import { z } from "zod";
import { insist } from "./service.js";

type Auth = (req: FastifyRequest, conn?: Connection) => Promise<StaffSession>;
const messages: Record<AlertKind, string> = {
  ready: "Ready for Packing",
  design: "Design or bulk order due in two days",
  revision: "Revised inscription requires Production acknowledgement",
  overdue: "Order is past its due time",
  failed: "Delivery needs follow-up",
  cash: "Rider cash handover is more than two days overdue",
};
export async function registerAlerts(
  app: FastifyInstance,
  db: Database,
  auth: Auth,
  h: OrderHelpers,
) {
  // Conditions are derived from authoritative workflow records. Acknowledgements
  // persist independently; polling never changes an order, receipt or assignment.
  const candidates = `WITH visible AS (
    SELECT o.*,b.name AS branch FROM orders o JOIN branches b ON b.id=o.booking_branch_id
    WHERE ${h.scopeSql(1)} AND ($2<>'production' OR o.status<>'draft')
    AND ($2<>'rider' OR EXISTS(SELECT 1 FROM order_dispatch_assignments d WHERE d.order_id=o.id AND d.rider_id=$1 AND d.ended_at IS NULL))
  ), raw AS (
    SELECT o.*,a.kind,a.source FROM visible o CROSS JOIN LATERAL(VALUES
      ('ready',o.status='ready' AND $2 IN ('owner','admin','packing'),COALESCE((SELECT e.id::text FROM order_events e WHERE e.order_id=o.id AND e.action='production_released' ORDER BY e.occurred_at DESC,e.id DESC LIMIT 1),'current')),
      ('design',$2<>'rider' AND o.status NOT IN ('draft','delivered','completed','returned') AND (o.design_order OR o.bulk_order) AND o.due_date=(now() AT TIME ZONE 'Asia/Kolkata')::date+2,'current'),
      ('revision',$2 IN ('owner','admin','production') AND o.pending_ack_revision=o.revision,'current'),
      ('overdue',$2<>'rider' AND o.status NOT IN ('draft','delivered','completed','returned') AND o.due_at<now(),'current'),
      ('failed',$2 IN ('owner','admin','packing','rider') AND o.status IN ('failed','return_pending'),COALESCE((SELECT d.id::text FROM order_dispatch_assignments d WHERE d.order_id=o.id ORDER BY d.assigned_at DESC,d.id DESC LIMIT 1),'current'))
    ) a(kind,applies,source) WHERE a.applies
    UNION ALL
    SELECT o.*,'cash',c.id::text FROM visible o JOIN rider_collections c ON c.order_id=o.id
    JOIN order_receipts p ON p.id=c.receipt_id JOIN order_dispatch_assignments d ON d.id=c.assignment_id
    WHERE $2 IN ('owner','admin') AND p.method='cash' AND d.delivered_at<now()-interval '2 days'
    AND p.amount_paise>COALESCE((SELECT sum(s.amount_paise) FROM rider_cash_settlements s WHERE s.collection_id=c.id),0)
  ), candidates AS (
    SELECT r.id::text||':'||r.kind||':'||r.revision::text||':'||r.source AS alert_id,r.id AS order_id,r.number,r.revision,r.kind,r.branch,r.due_at FROM raw r
  ), inbox AS (
    SELECT c.*,a.acknowledged_at FROM candidates c LEFT JOIN order_alert_acknowledgements a ON a.user_id=$1 AND a.alert_id=c.alert_id
  )`;
  async function actor(
    req: FastifyRequest,
    tx: Connection,
    initial: StaffSession,
  ) {
    await tx.query("SELECT id FROM users WHERE id=$1 FOR SHARE", [initial.id]);
    const u = await auth(req, tx);
    insist(
      u.permissions.includes("workspace.view") &&
        u.permissions.includes(
          u.role === "rider" ? "delivery.own" : "orders.read",
        ) &&
        u.scopes.length,
      403,
      "FORBIDDEN",
      "Your account does not have alerts access.",
    );
    return u;
  }
  app.get("/api/v1/alerts", async (req): Promise<AlertInbox> => {
    const q = z
      .object({
        page: z.coerce.number().int().min(1).max(100000).default(1),
        view: z.enum(["unread", "all"]).default("unread"),
        kind: z
          .enum([
            "ready",
            "design",
            "revision",
            "overdue",
            "failed",
            "cash",
            "",
          ])
          .default(""),
      })
      .strict()
      .parse(req.query);
    const initial = await auth(req);
    return db.transaction(async (tx) => {
      const u = await actor(req, tx, initial),
        values = [u.id, u.role];
      const summary = (
        await tx.query(
          `${candidates} SELECT count(*) FILTER(WHERE acknowledged_at IS NULL) AS unread,COALESCE((array_agg(alert_id ORDER BY due_at,alert_id) FILTER(WHERE kind='ready' AND acknowledged_at IS NULL))[1:1000],ARRAY[]::text[]) AS ready,to_char(now() AT TIME ZONE 'Asia/Kolkata','YYYY-MM-DD') AS today FROM inbox`,
          values,
        )
      ).rows[0];
      const filter =
        "($3='all' OR acknowledged_at IS NULL) AND ($4='' OR kind=$4)";
      const total = Number(
        (
          await tx.query(
            `${candidates} SELECT count(*) AS total FROM inbox WHERE ${filter}`,
            [...values, q.view, q.kind],
          )
        ).rows[0].total,
      );
      const rows = (
        await tx.query(
          `${candidates} SELECT * FROM inbox WHERE ${filter} ORDER BY CASE kind WHEN 'revision' THEN 0 WHEN 'failed' THEN 1 WHEN 'overdue' THEN 2 WHEN 'cash' THEN 3 WHEN 'ready' THEN 4 ELSE 5 END,due_at NULLS LAST,alert_id LIMIT 20 OFFSET $5`,
          [...values, q.view, q.kind, (q.page - 1) * 20],
        )
      ).rows;
      return {
        unread: Number(summary.unread),
        total,
        page: q.page,
        today: summary.today,
        generatedAt: new Date().toISOString(),
        readyUnreadIds: summary.ready,
        alerts: rows.map((r) => ({
          id: r.alert_id,
          orderId: r.order_id,
          number: r.number,
          revision: r.revision,
          kind: r.kind as AlertKind,
          message: messages[r.kind as AlertKind],
          branch: r.branch,
          dueAt: r.due_at ? new Date(r.due_at).toISOString() : null,
          href:
            u.role === "rider"
              ? "/rider/deliveries/" + r.order_id
              : "/" + u.role + "/orders/" + r.order_id,
          acknowledgedAt: r.acknowledged_at
            ? new Date(r.acknowledged_at).toISOString()
            : null,
        })),
      };
    });
  });
  app.post("/api/v1/alerts/acknowledge", async (req) => {
    const { alertId } = z
      .object({
        alertId: z
          .string()
          .min(1)
          .max(160)
          .regex(
            /^[0-9a-f-]{36}:(ready|design|revision|overdue|failed|cash):[1-9][0-9]*:(current|[0-9a-f-]{36})$/,
          ),
      })
      .strict()
      .parse(req.body);
    const initial = await auth(req);
    return db.transaction(async (tx) => {
      const u = await actor(req, tx, initial),
        id = alertId.slice(0, 36);
      // Serialize with workflow transitions before deriving current visibility.
      const visible = (
        await tx.query(
          `SELECT o.id FROM orders o WHERE o.id=$1 AND ${h.scopeSql(2)} FOR UPDATE OF o`,
          [id, u.id],
        )
      ).rows[0];
      insist(
        visible,
        404,
        "ALERT_NOT_FOUND",
        "This alert is no longer available in your workspace.",
      );
      const alert = (
        await tx.query(`${candidates} SELECT * FROM inbox WHERE alert_id=$3`, [
          u.id,
          u.role,
          alertId,
        ])
      ).rows[0];
      insist(
        alert,
        404,
        "ALERT_NOT_FOUND",
        "This alert has resolved or is no longer available in your workspace.",
      );
      await tx.query(
        "INSERT INTO order_alert_acknowledgements(user_id,alert_id,order_id) VALUES($1,$2,$3) ON CONFLICT(user_id,alert_id) DO NOTHING",
        [u.id, alertId, id],
      );
      return { ok: true };
    });
  });
}
