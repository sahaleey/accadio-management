import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Connection, Database } from "@accadio/database";
import {
  validDate,
  orderStatuses,
  type StaffSession,
  type OperationsReport,
  type ReceivablesReport,
  type ReportRow,
} from "@accadio/contracts";
import type { OrderHelpers } from "./production.js";
import { z } from "zod";
import { insist } from "./service.js";
type Auth = (req: FastifyRequest, conn?: Connection) => Promise<StaffSession>;
const n = (v: unknown) => Number(v || 0),
  iso = (v: any) => (v ? new Date(v).toISOString() : null);
const date = z
  .string()
  .refine((v) => !v || validDate(v), "Choose a valid calendar date.")
  .default("");
const filters = z
  .object({
    page: z.coerce.number().int().min(1).max(100000).default(1),
    q: z.string().trim().max(120).default(""),
    brandId: z.union([z.uuid(), z.literal("")]).default(""),
    type: z.enum(["", "delivery", "pickup", "branch"]).default(""),
    status: z
      .string()
      .refine(
        (v) => v === "" || Object.hasOwn(orderStatuses, v),
        "Choose a valid status.",
      )
      .default(""),
    weight: z.string().trim().max(35).default(""),
    dueBy: z
      .string()
      .refine(
        (v) => !v || /^([01]\d|2[0-3]):[0-5]\d$/.test(v),
        "Choose a valid time.",
      )
      .default(""),
    from: date,
    until: date,
  })
  .strict();
export async function registerReports(
  app: FastifyInstance,
  db: Database,
  auth: Auth,
  h: OrderHelpers,
) {
  for (const receivables of [false, true])
    app.get(
      "/api/v1/" + (receivables ? "receivables" : "reports"),
      async (req) => {
        const q = filters.parse(req.query),
          initial = await auth(req);
        insist(
          !q.from || !q.until || q.from <= q.until,
          422,
          "DATE_RANGE",
          "The start date must not be after the end date.",
        );
        return db.transaction(async (tx) => {
          await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
          await tx.query("SELECT id FROM users WHERE id=$1 FOR SHARE", [
            initial.id,
          ]);
          const u = await auth(req, tx),
            management =
              ["owner", "admin"].includes(u.role) &&
              u.permissions.includes("payments.verify");
          insist(
            u.permissions.includes("workspace.view") &&
              u.permissions.includes(
                u.role === "rider" ? "delivery.own" : "orders.read",
              ) &&
              (!receivables || management),
            403,
            "FORBIDDEN",
            "This report is not available to your account.",
          );
          const today = (
            await tx.query(
              "SELECT to_char(now() AT TIME ZONE 'Asia/Kolkata','YYYY-MM-DD') AS day",
            )
          ).rows[0].day as string;
          const from = q.from || (receivables ? "" : today.slice(0, 8) + "01"),
            until = q.until || (receivables ? "" : today);
          insist(
            !from || !until || from <= until,
            422,
            "DATE_RANGE",
            "The start date must not be after the end date.",
          );
          const values: any[] = [u.id, u.role],
            clauses = [
              h.scopeSql(1),
              "($2<>'production' OR o.status<>'draft')",
              "($2<>'rider' OR EXISTS(SELECT 1 FROM order_dispatch_assignments a WHERE a.order_id=o.id AND a.rider_id=$1 AND a.ended_at IS NULL))",
            ];
          const add = (v: any, sql: (p: string) => string) => {
            values.push(v);
            clauses.push(sql("$" + values.length));
          };
          if (from)
            add(from + "T00:00:00+05:30", (p) => `o.due_at>=${p}::timestamptz`);
          if (until)
            add(
              until + "T00:00:00+05:30",
              (p) => `o.due_at<${p}::timestamptz+interval '1 day'`,
            );
          if (q.brandId) add(q.brandId, (p) => `o.brand_id=${p}`);
          if (q.type) add(q.type, (p) => `o.type=${p}`);
          if (q.status) add(q.status, (p) => `o.status=${p}`);
          if (q.weight)
            add(
              q.weight,
              (p) =>
                `EXISTS(SELECT 1 FROM order_lines l WHERE l.order_id=o.id AND lower(trim(l.weight_label))=lower(${p}))`,
            );
          if (q.dueBy)
            add(
              q.dueBy,
              (p) =>
                `to_char(o.due_at AT TIME ZONE 'Asia/Kolkata','HH24:MI')<=${p}`,
            );
          if (q.q)
            add(
              q.q,
              (p) =>
                `(position(lower(${p}) in lower(o.number))>0 OR EXISTS(SELECT 1 FROM order_lines l WHERE l.order_id=o.id AND position(lower(${p}) in lower(l.flavour))>0) OR ($2 IN ('owner','admin') AND (position(lower(${p}) in lower(o.customer_name))>0 OR position(${p} in o.customer_phone)>0)))`,
            );
          const cte = `WITH selected AS(SELECT o.*,br.name AS branch,l.units,l.released,
     CASE WHEN l.priced=l.lines AND l.lines>0 THEN l.value+o.delivery_charge_paise-o.discount_paise ELSE NULL END AS total,
     p.verified,p.pending FROM orders o JOIN branches br ON br.id=o.booking_branch_id
     LEFT JOIN LATERAL(SELECT count(*) AS lines,count(*) FILTER(WHERE quantity IS NOT NULL AND unit_price_paise IS NOT NULL) AS priced,COALESCE(sum(quantity),0) AS units,COALESCE(sum(quantity::bigint*unit_price_paise),0) AS value,count(*) FILTER(WHERE pr.state='released' AND pr.released_revision=o.revision) AS released FROM order_lines ln LEFT JOIN order_production_lines pr ON pr.line_id=ln.id WHERE ln.order_id=o.id)l ON true
     LEFT JOIN LATERAL(SELECT COALESCE(sum(amount_paise) FILTER(WHERE status='verified'),0) AS verified,COALESCE(sum(amount_paise) FILTER(WHERE status='pending'),0) AS pending FROM order_receipts WHERE order_id=o.id)p ON true
     WHERE ${clauses.map((c) => "(" + c + ")").join(" AND ")}), matching AS(SELECT *,greatest(0,total-verified) AS due FROM selected ${receivables ? "WHERE status IN ('delivered','completed') AND total IS NOT NULL AND total>verified" : ""})`;
          const summary = (
            await tx.query(
              `${cte} SELECT count(*) AS orders,count(*) FILTER(WHERE status='completed') AS completed,count(*) FILTER(WHERE status IN ('delivered','completed')) AS fulfilled,COALESCE(sum(units),0) AS units,COALESCE(sum(released),0) AS released,COALESCE(sum(total) FILTER(WHERE status<>'draft'),0) AS value,COALESCE(sum(total) FILTER(WHERE status IN ('delivered','completed')),0) AS fulfilled_value,COALESCE(sum(verified),0) AS verified,COALESCE(sum(pending),0) AS pending,COALESCE(sum(due),0) AS due FROM matching`,
              values,
            )
          ).rows[0];
          const raw = (
            await tx.query(
              `${cte} SELECT * FROM matching ORDER BY ${receivables ? "due DESC," : ""}due_at NULLS LAST,id LIMIT 20 OFFSET $${values.length + 1}`,
              [...values, (q.page - 1) * 20],
            )
          ).rows;
          const rows: ReportRow[] = raw.map((r) => ({
            id: r.id,
            number: r.number,
            type: r.type,
            status: r.status,
            branch: r.branch,
            dueAt: iso(r.due_at),
            cakeUnits: n(r.units),
            releasedLines: n(r.released),
            ...(management
              ? {
                  customerName: r.customer_name,
                  ...(receivables ? { customerPhone: r.customer_phone } : {}),
                  totalPaise: r.total === null ? null : n(r.total),
                  verifiedPaise: n(r.verified),
                  pendingPaise: n(r.pending),
                  duePaise: r.total === null ? null : n(r.due),
                }
              : {}),
          }));
          const common = {
            rows,
            total: n(summary.orders),
            page: q.page,
            pageSize: 20,
            generatedAt: new Date().toISOString(),
          };
          if (receivables)
            return {
              ...common,
              totals: {
                orders: n(summary.orders),
                orderValuePaise: n(summary.value),
                verifiedPaise: n(summary.verified),
                pendingPaise: n(summary.pending),
                duePaise: n(summary.due),
              },
            } satisfies ReceivablesReport;
          const result: OperationsReport = {
            ...common,
            from,
            until,
            totals: {
              orders: n(summary.orders),
              completed: n(summary.completed),
              fulfilled: n(summary.fulfilled),
              cakeUnits: n(summary.units),
              releasedLines: n(summary.released),
            },
          };
          if (management)
            result.finance = {
              orderValuePaise: n(summary.value),
              fulfilledValuePaise: n(summary.fulfilled_value),
              verifiedPaise: n(summary.verified),
              pendingPaise: n(summary.pending),
            };
          if (u.role === "rider") {
            const activity = (
              await tx.query(
                `${cte} SELECT (SELECT count(*) FROM rider_collections c JOIN matching m ON m.id=c.order_id WHERE c.rider_id=$1) AS collections,(SELECT count(*) FROM rider_cash_settlements s JOIN rider_collections c ON c.id=s.collection_id JOIN matching m ON m.id=c.order_id WHERE c.rider_id=$1) AS received,(SELECT count(*) FROM rider_cash_proposals p JOIN rider_collections c ON c.id=p.collection_id JOIN matching m ON m.id=c.order_id WHERE c.rider_id=$1 AND p.status='pending') AS pending`,
                values,
              )
            ).rows[0];
            result.riderActivity = {
              collections: n(activity.collections),
              receivedHandovers: n(activity.received),
              pendingHandovers: n(activity.pending),
            };
          }
          return result;
        });
      },
    );
}
