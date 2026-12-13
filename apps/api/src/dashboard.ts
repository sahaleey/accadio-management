import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Database, Connection } from "@accadio/database";
import type {
  DashboardData,
  DashboardMetric,
  StaffSession,
} from "@accadio/contracts";
import { z } from "zod";
import { orderStatuses } from "@accadio/contracts";
import { insist } from "./service.js";

type Auth = (req: FastifyRequest, conn?: Connection) => Promise<StaffSession>;
const scope = `EXISTS(SELECT 1 FROM effective_user_scopes s JOIN brands b ON b.id=s.brand_id JOIN branches br ON br.id=s.branch_id JOIN brand_branches bb ON bb.brand_id=s.brand_id AND bb.branch_id=s.branch_id WHERE s.user_id=$1 AND s.brand_id=o.brand_id AND s.branch_id=o.booking_branch_id AND b.active AND br.active AND bb.active) AND EXISTS(SELECT 1 FROM effective_user_scopes s JOIN branches br ON br.id=s.branch_id JOIN brand_branches bb ON bb.brand_id=s.brand_id AND bb.branch_id=s.branch_id WHERE s.user_id=$1 AND s.brand_id=o.brand_id AND s.branch_id=o.fulfilment_branch_id AND br.active AND bb.active)`;
const visible = `WITH visible AS (SELECT o.* FROM orders o WHERE ${scope}
 AND ($2<>'production' OR o.status<>'draft')
 AND ($2<>'rider' OR EXISTS(SELECT 1 FROM order_dispatch_assignments a WHERE a.order_id=o.id AND a.rider_id=$1 AND a.ended_at IS NULL)))`;
const fulfilled = `${visible}, fulfilled AS (
 SELECT o.*,COALESCE(a.delivered_at,h.occurred_at) AS sold_at,
 COALESCE(l.amount,0)+o.delivery_charge_paise-o.discount_paise AS total_paise,COALESCE(l.units,0) AS units
 FROM visible o
 LEFT JOIN order_dispatch_assignments a ON a.order_id=o.id AND a.ended_at IS NULL
 LEFT JOIN order_handovers h ON h.order_id=o.id AND h.revision=o.revision
 LEFT JOIN LATERAL(SELECT sum(quantity::bigint*unit_price_paise) AS amount,sum(quantity) AS units FROM order_lines WHERE order_id=o.id) l ON true
 WHERE o.status IN ('delivered','completed') AND COALESCE(a.delivered_at,h.occurred_at)>=$3::timestamptz AND COALESCE(a.delivered_at,h.occurred_at)<$4::timestamptz)`;
const n = (value: unknown) => Number(value || 0);
const iso = (value: unknown) =>
  value ? new Date(value as string).toISOString() : null;

export async function registerDashboard(
  app: FastifyInstance,
  db: Database,
  auth: Auth,
) {
  app.get("/api/v1/dashboard", async (req): Promise<DashboardData> => {
    const { range } = z
      .object({ range: z.enum(["today", "7d", "30d"]).default("today") })
      .strict()
      .parse(req.query);
    return db.transaction(async (tx) => {
      const u = await auth(req, tx);
      insist(
        u.permissions.includes("workspace.view") && u.scopes.length,
        403,
        "FORBIDDEN",
        "Your account does not have dashboard access.",
      );
      const management = ["owner", "admin"].includes(u.role);
      insist(
        !management || u.permissions.includes("payments.verify"),
        403,
        "FORBIDDEN",
        "Your management access changed.",
      );
      insist(
        u.permissions.includes(
          u.role === "rider" ? "delivery.own" : "orders.read",
        ),
        403,
        "FORBIDDEN",
        "Your order access changed.",
      );
      const today = (
        await tx.query(
          `SELECT to_char(now() AT TIME ZONE 'Asia/Kolkata','YYYY-MM-DD') AS today`,
        )
      ).rows[0].today as string;
      const day = (offset: number) =>
        new Date(Date.parse(today + "T00:00:00Z") + offset * 86400000)
          .toISOString()
          .slice(0, 10);
      const days = range === "today" ? 1 : range === "7d" ? 7 : 30;
      const from = day(1 - days),
        through = today;
      const values = [
        u.id,
        u.role,
        from + "T00:00:00+05:30",
        day(1) + "T00:00:00+05:30",
      ];
      const base = "/" + u.role;
      const ordersHref =
        u.role === "rider" ? "/rider/deliveries" : base + "/orders";
      const metrics: DashboardMetric[] = [];
      const add = (
        label: string,
        value: number,
        note: string,
        icon: DashboardMetric["icon"],
        href = ordersHref,
        money = false,
      ) =>
        metrics.push({
          label,
          value,
          note,
          icon,
          href,
          ...(money ? { money: true } : {}),
        });
      const statusRows = (
        await tx.query(
          `${visible} SELECT status,count(*) AS count FROM visible GROUP BY status`,
          values.slice(0, 2),
        )
      ).rows;
      const stages = Object.keys(orderStatuses);
      statusRows.sort(
        (a, b) => stages.indexOf(a.status) - stages.indexOf(b.status),
      );
      const counts = Object.fromEntries(
        statusRows.map((r) => [r.status, n(r.count)]),
      );
      const count = (...statuses: string[]) =>
        statuses.reduce((sum, s) => sum + (counts[s] || 0), 0);
      const summary = (
        await tx.query(
          `${visible} SELECT
        count(*) FILTER(WHERE due_at>=$3::timestamptz AND due_at<$4::timestamptz AND status<>'draft') AS due,
        count(*) FILTER(WHERE due_at<now() AND status NOT IN ('draft','delivered','completed','returned')) AS overdue,
        count(*) FILTER(WHERE completed_at>=$3::timestamptz AND completed_at<$4::timestamptz) AS completed
        FROM visible`,
          values,
        )
      ).rows[0];
      const result: DashboardData = {
        role: u.role,
        generatedAt: new Date().toISOString(),
        period: {
          range,
          from,
          through,
          label: range === "today" ? "Today" : `Last ${days} days`,
        },
        metrics,
        pipeline: statusRows
          .filter((r) => r.status !== "draft")
          .map((r) => ({ status: r.status, count: n(r.count) })),
        queue: [],
        attention: [],
      };
      const alert = (
        title: string,
        detail: string,
        value: number,
        href = ordersHref,
        severity: "warning" | "info" = "warning",
      ) => {
        if (value > 0)
          result.attention.push({
            title,
            detail,
            count: value,
            href,
            severity,
          });
      };
      alert(
        "Overdue work",
        "Past its scheduled handover time and still open.",
        n(summary.overdue),
      );
      alert(
        "Orders on hold",
        "Review the hold reason before continuing.",
        count("hold"),
      );
      alert(
        "Delivery exceptions",
        "Failed deliveries and returns awaiting inspection.",
        count("failed", "return_pending"),
      );

      if (management) {
        const sales = (
          await tx.query(
            `${fulfilled} SELECT COALESCE(sum(total_paise),0) AS amount,count(*) AS orders,COALESCE(sum(units),0) AS units,COALESCE(sum(discount_paise),0) AS discount,COALESCE(sum(delivery_charge_paise),0) AS delivery FROM fulfilled`,
            values,
          )
        ).rows[0];
        const receipts = (
          await tx.query(
            `${visible} SELECT COALESCE(sum(r.amount_paise) FILTER(WHERE r.status='verified' AND r.reviewed_at>=$3::timestamptz AND r.reviewed_at<$4::timestamptz),0) AS verified,COALESCE(sum(r.amount_paise) FILTER(WHERE r.status='pending'),0) AS pending,count(*) FILTER(WHERE r.status='pending') AS pending_count FROM order_receipts r JOIN visible o ON o.id=r.order_id`,
            values,
          )
        ).rows[0];
        const due = (
          await tx.query(
            `${visible} SELECT COALESCE(sum(GREATEST(0,COALESCE(l.amount,0)+o.delivery_charge_paise-o.discount_paise-COALESCE(r.paid,0))),0) AS due FROM visible o LEFT JOIN LATERAL(SELECT sum(quantity::bigint*unit_price_paise) AS amount FROM order_lines WHERE order_id=o.id) l ON true LEFT JOIN LATERAL(SELECT sum(amount_paise) AS paid FROM order_receipts WHERE order_id=o.id AND status='verified') r ON true WHERE o.status IN ('delivered','completed')`,
            values.slice(0, 2),
          )
        ).rows[0];
        const cash = await cashOutstanding(
          tx,
          visible,
          values.slice(0, 2),
          false,
        );
        add(
          "Fulfilled sales",
          n(sales.amount),
          "Delivered or collected in this period",
          "sales",
          ordersHref,
          true,
        );
        add(
          "Cakes sold",
          n(sales.units),
          `${n(sales.orders)} fulfilled orders in this period`,
          "cakes",
        );
        add(
          "Verified payments",
          n(receipts.verified),
          "Payments verified in this period",
          "payments",
          base + "/orders",
          true,
        );
        add(
          "Customer balances",
          n(due.due),
          "All delivered orders · verified payments only",
          "due",
          base + "/receivables",
          true,
        );
        add("Orders due", n(summary.due), "Scheduled in this period", "orders");
        add(
          "In preparation",
          count("preparing"),
          "Current kitchen workload",
          "clock",
        );
        add(
          "In delivery",
          count("assigned", "picked_up", "out", "arrived"),
          "Current rider assignments",
          "truck",
          base + "/fleet",
        );
        add(
          "Rider cash held",
          cash,
          "All reported cash less recorded handovers",
          "payments",
          base + "/collections",
          true,
        );
        result.sales = {
          trend: (
            await tx.query(
              `${fulfilled} SELECT to_char(sold_at AT TIME ZONE 'Asia/Kolkata','YYYY-MM-DD') AS date,sum(total_paise) AS amount,count(*) AS orders,sum(units) AS units FROM fulfilled GROUP BY 1 ORDER BY 1`,
              values,
            )
          ).rows.map((r) => ({
            date: r.date,
            amountPaise: n(r.amount),
            orders: n(r.orders),
            units: n(r.units),
          })),
          products: (
            await tx.query(
              `${fulfilled} SELECT l.flavour,sum(l.quantity) AS units,sum(l.quantity::bigint*l.unit_price_paise) AS amount FROM order_lines l JOIN fulfilled o ON o.id=l.order_id GROUP BY l.flavour ORDER BY units DESC,l.flavour LIMIT 5`,
              values,
            )
          ).rows.map((r) => ({
            flavour: r.flavour,
            units: n(r.units),
            amountPaise: n(r.amount),
          })),
          payments: (
            await tx.query(
              `${visible} SELECT r.method,sum(r.amount_paise) AS amount FROM order_receipts r JOIN visible o ON o.id=r.order_id WHERE r.status='verified' AND r.reviewed_at>=$3::timestamptz AND r.reviewed_at<$4::timestamptz GROUP BY r.method ORDER BY amount DESC`,
              values,
            )
          ).rows.map((r) => ({ method: r.method, amountPaise: n(r.amount) })),
          pendingPaise: n(receipts.pending),
          cashOutstandingPaise: cash,
          averagePaise: n(sales.orders)
            ? Math.round(n(sales.amount) / n(sales.orders))
            : 0,
          discountPaise: n(sales.discount),
          deliveryPaise: n(sales.delivery),
        };
        result.team = (
          await tx.query(
            `SELECT role_id,count(*) FILTER(WHERE status='active') AS active,count(*) FILTER(WHERE status='pending_setup') AS pending FROM users WHERE NOT retired_unit_account AND ($1='owner' OR (role_id NOT IN ('owner','admin') AND workplace_id=$2)) GROUP BY role_id ORDER BY role_id`,
            [u.role, u.workplaceId],
          )
        ).rows.map((r) => ({
          role: r.role_id,
          active: n(r.active),
          pending: n(r.pending),
        }));
        result.onDuty = n(
          (
            await tx.query(
              `SELECT count(*) FROM rider_shifts s JOIN sessions se ON se.id=s.session_id JOIN users u ON u.id=s.rider_id WHERE s.ended_at IS NULL AND se.revoked_at IS NULL AND se.expires_at>now() AND se.idle_expires_at>now() AND u.status='active' AND u.role_id='rider' AND EXISTS(SELECT 1 FROM users viewer WHERE viewer.id=$1 AND (viewer.role_id='owner' OR viewer.workplace_id=u.workplace_id))`,
              [u.id],
            )
          ).rows[0].count,
        );
        alert(
          "Payment reports to verify",
          "Reports awaiting an independent payment check.",
          n(receipts.pending_count),
          ordersHref,
          "info",
        );
        alert(
          "Ready for Packing",
          "Production has released these orders.",
          count("ready"),
          ordersHref,
          "info",
        );
      } else if (u.role === "production") {
        const work = (
          await tx.query(
            `${visible} SELECT count(*) FILTER(WHERE p.assignee_id=$1 AND p.state<>'released') AS mine,count(*) FILTER(WHERE p.state='unassigned' AND o.status='preparing') AS unassigned,count(*) FILTER(WHERE p.maker_id=$1 AND p.state='released' AND p.released_at>=$3::timestamptz AND p.released_at<$4::timestamptz) AS released FROM order_production_lines p JOIN visible o ON o.id=p.order_id`,
            values,
          )
        ).rows[0];
        add(
          "Awaiting acceptance",
          count("submitted"),
          "Current orders submitted to the kitchen",
          "orders",
        );
        add(
          "My open cake lines",
          n(work.mine),
          "Assigned to you and not yet released",
          "cakes",
        );
        add(
          "In preparation",
          count("preparing"),
          "Current team workload",
          "clock",
        );
        add(
          "My lines released",
          n(work.released),
          "Your quality releases in this period",
          "check",
        );
        add(
          "Unassigned lines",
          n(work.unassigned),
          "Accepted orders needing a maker",
          "cakes",
        );
        add("Orders due", n(summary.due), "Scheduled in this period", "orders");
        alert(
          "Cake lines need a maker",
          "Accepted work without an assigned maker.",
          n(work.unassigned),
          ordersHref,
          "info",
        );
      } else if (u.role === "packing") {
        const checks = (
          await tx.query(
            `${visible} SELECT count(*) AS count FROM order_packing_checks p JOIN visible o ON o.id=p.order_id WHERE p.invalidated_at IS NULL AND p.verified_at IS NULL AND p.checked_by<>$1 AND o.status='ready' AND p.revision=o.revision`,
            values.slice(0, 2),
          )
        ).rows[0];
        add("Orders due", n(summary.due), "Scheduled in this period", "orders");
        add(
          "Ready to check",
          count("ready"),
          "Production has released every line",
          "cakes",
        );
        add(
          "For my verification",
          n(checks.count),
          "Checked by another employee",
          "check",
        );
        add(
          "Ready for handover",
          count("verified"),
          "Packing verified · arrange pickup or dispatch",
          "truck",
        );
        add(
          "On hold",
          count("hold"),
          "Current orders needing follow-up",
          "clock",
        );
        add(
          "Completed orders",
          n(summary.completed),
          "Fulfilment completed in this period",
          "check",
        );
        alert(
          "Independent verification",
          "Another employee's Packing checks are ready for you.",
          n(checks.count),
          ordersHref,
          "info",
        );
      } else {
        const delivered = (
          await tx.query(
            `${visible} SELECT count(*) AS count FROM order_dispatch_assignments a JOIN visible o ON o.id=a.order_id WHERE a.rider_id=$1 AND a.ended_at IS NULL AND a.delivered_at>=$3::timestamptz AND a.delivered_at<$4::timestamptz AND o.status IN ('delivered','completed')`,
            values,
          )
        ).rows[0];
        add(
          "Awaiting pickup",
          count("assigned"),
          "Assigned to you · accept physical custody",
          "orders",
        );
        add(
          "On my route",
          count("picked_up", "out", "arrived"),
          "Your deliveries currently in progress",
          "truck",
        );
        add(
          "Delivered",
          n(delivered.count),
          "Your confirmed handovers in this period",
          "check",
        );
        add(
          "Cash to hand over",
          await cashOutstanding(tx, visible, [u.id, "admin"], true),
          "Your reported cash less recorded handovers",
          "payments",
          "/rider/collections",
          true,
        );
      }
      if (
        u.role === "owner" ||
        (u.factoryAccess && ["admin", "production"].includes(u.role))
      ) {
        const totals = (
          await tx.query(
            `SELECT (SELECT count(*) FROM inventory_items WHERE active) AS active,(SELECT count(*) FROM inventory_recipes WHERE active) AS recipes,(SELECT count(*) FROM inventory_items WHERE active AND stock<=minimum) AS low`,
          )
        ).rows[0];
        result.stock = {
          active: n(totals.active),
          recipes: n(totals.recipes),
          lowCount: n(totals.low),
          low: (
            await tx.query(
              `SELECT id,name,stock,minimum,unit FROM inventory_items WHERE active AND stock<=minimum ORDER BY stock,name LIMIT 5`,
            )
          ).rows.map((r) => ({
            id: r.id,
            name: r.name,
            stock: n(r.stock),
            minimum: n(r.minimum),
            unit: r.unit,
          })),
        };
        alert(
          "Stock needs attention",
          "Active items at or below their minimum stock.",
          n(totals.low),
          base + "/inventory",
        );
      }
      const queueFilter =
        u.role === "production"
          ? `o.status IN ('submitted','preparing','hold')`
          : u.role === "packing"
            ? `o.status IN ('ready','hold','verified','return_pending','returned','delivered')`
            : `o.status NOT IN ('draft','completed','delivered','returned')`;
      const queue = (
        await tx.query(
          `${visible} SELECT o.id,o.number,o.status,o.due_at,${u.role === "production" ? `COALESCE((SELECT string_agg(l.flavour,' · ' ORDER BY l.position) FROM order_lines l WHERE l.order_id=o.id),'Cake order')` : `COALESCE(NULLIF(o.recipient_name,''),NULLIF(o.customer_name,''),'Order details')`} AS description FROM visible o WHERE ${queueFilter} ORDER BY o.due_at ASC NULLS LAST,o.id LIMIT 8`,
          values.slice(0, 2),
        )
      ).rows;
      result.queue = queue.map((r) => ({
        id: r.id,
        number: r.number,
        status: r.status,
        dueAt: iso(r.due_at),
        description: r.description,
        href: ordersHref + "/" + r.id,
      }));
      return result;
    });
  });
}

async function cashOutstanding(
  tx: Connection,
  cte: string,
  values: string[],
  own: boolean,
) {
  // Rejected or pending cash reports still represent physical cash liability.
  return n(
    (
      await tx.query(
        `${cte} SELECT COALESCE(sum(r.amount_paise-COALESCE(s.settled,0)),0) AS held FROM rider_collections c JOIN visible o ON o.id=c.order_id JOIN order_receipts r ON r.id=c.receipt_id LEFT JOIN LATERAL(SELECT sum(amount_paise) AS settled FROM rider_cash_settlements WHERE collection_id=c.id) s ON true WHERE r.method='cash' ${own ? "AND c.rider_id=$1" : ""}`,
        values,
      )
    ).rows[0].held,
  );
}
