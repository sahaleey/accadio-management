"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowUpRight,
  ArrowRight,
  Banknote,
  CalendarDays,
  CakeSlice,
  CheckCheck,
  ChefHat,
  ClipboardList,
  Clock3,
  PackageCheck,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Truck,
  Wallet,
  AlertTriangle,
  Users,
} from "lucide-react";
import {
  formatMoney,
  orderStatuses,
  paymentMethods,
  roleLabels,
  type DashboardData,
  type DashboardRange,
  type StaffSession,
} from "@accadio/contracts";
import { api } from "../lib/api";
import { Notice } from "./ui";

const icons = {
  sales: Banknote,
  orders: ClipboardList,
  cakes: CakeSlice,
  payments: Wallet,
  due: Clock3,
  truck: Truck,
  check: CheckCheck,
  clock: ChefHat,
};
const titles = {
  owner: "Your business at a glance.",
  admin: "Your operations, together.",
  production: "Kitchen workbench.",
  packing: "The Packing desk.",
  rider: "My route today.",
};
const descriptions = {
  owner:
    "Sales, people, orders and collections. A clear view of your ACCADIO business.",
  admin: "Keep the team connected, the orders moving and the details in view.",
  production:
    "See what's next, follow your cake lines and keep every handover on track.",
  packing:
    "Prepared cakes, independent checks and the next handover. All in one place.",
  rider:
    "Your pickups, deliveries and cash handovers. One route, clearly laid out.",
};
const stamp = (value: string) =>
  new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "Asia/Kolkata",
  }).format(new Date(value));
const date = (value: string) =>
  new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    timeZone: "Asia/Kolkata",
  }).format(new Date(value + "T00:00:00+05:30"));

export function Dashboard({ user }: { user: StaffSession }) {
  const [range, setRange] = useState<DashboardRange>("today"),
    [data, setData] = useState<DashboardData | null>(null),
    [error, setError] = useState(""),
    [version, setVersion] = useState(0),
    [busy, setBusy] = useState(false);
  const base = "/" + user.role;
  const management = ["owner", "admin"].includes(user.role);
  const queueHref =
    user.role === "rider" ? "/rider/deliveries" : base + "/orders";
  useEffect(() => {
    let live = true;
    setData(null);
    setError("");
    setBusy(true);
    api<DashboardData>("/dashboard?range=" + range)
      .then((value) => {
        if (live) setData(value);
      })
      .catch((e) => {
        if (live) setError(e.message);
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [range, version]);
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") setVersion((v) => v + 1);
    };
    const timer = setInterval(refresh, 60000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  return (
    <div className="dashboard">
      <div className="dashboard-context">
        <span>
          <CalendarDays size={16} />
          {data
            ? `${date(data.period.from)}${data.period.from !== data.period.through ? " – " + date(data.period.through) : ""} · IST`
            : "ACCADIO overview · IST"}
        </span>
        <div className="dashboard-controls">
          <label>
            <span className="sr-only">Dashboard period</span>
            <select
              aria-label="Dashboard period"
              value={range}
              onChange={(e) => setRange(e.target.value as DashboardRange)}
            >
              <option value="today">Today</option>
              <option value="7d">Last 7 days</option>
              <option value="30d">Last 30 days</option>
            </select>
          </label>
          <button
            className="icon-button"
            aria-label="Refresh dashboard"
            disabled={busy}
            onClick={() => setVersion((v) => v + 1)}
          >
            <RefreshCw size={17} className={busy ? "spin" : ""} />
          </button>
        </div>
      </div>
      <section className="section-heading dashboard-hero">
        <div>
          <span className="eyebrow">
            <Sparkles size={14} /> {roleLabels[user.role].toUpperCase()}{" "}
            DASHBOARD
          </span>
          <h1>{titles[user.role]}</h1>
          <p>{descriptions[user.role]}</p>
          <span className="dashboard-greeting">
            Welcome back, {user.displayName.split(" ")[0]}.
          </span>
        </div>
        <Link className="button primary" href={queueHref}>
          {user.role === "rider" ? (
            <Truck size={17} />
          ) : user.role === "production" ? (
            <ChefHat size={17} />
          ) : (
            <ClipboardList size={17} />
          )}{" "}
          {user.role === "rider"
            ? "My deliveries"
            : user.role === "production"
              ? "Production queue"
              : "Open orders"}
          <ArrowUpRight size={16} />
        </Link>
      </section>
      <Notice message={error} />
      {error && (
        <button
          className="button secondary"
          onClick={() => setVersion((v) => v + 1)}
        >
          Try again
        </button>
      )}
      {busy && (
        <div className="dashboard-loading" role="status">
          <RefreshCw size={20} className="spin" /> Updating your overview…
        </div>
      )}
      {data && (
        <>
          <div className="dashboard-metrics">
            {data.metrics.map((metric, i) => {
              const Icon = icons[metric.icon];
              return (
                <Link
                  key={metric.label}
                  className={"dashboard-metric metric-tone-" + (i % 4)}
                  href={metric.href}
                >
                  <div className="dashboard-metric-top">
                    <span className="dashboard-metric-icon">
                      <Icon size={19} />
                    </span>
                    <ArrowUpRight size={16} />
                  </div>
                  <h2>{metric.label}</h2>
                  <strong>
                    {metric.money
                      ? formatMoney(metric.value)
                      : metric.value.toLocaleString("en-IN")}
                  </strong>
                  <p>{metric.note}</p>
                </Link>
              );
            })}
          </div>
          {data.sales && (
            <div className="dashboard-columns">
              <section className="dashboard-panel">
                <PanelTitle
                  icon={<Banknote size={19} />}
                  title="Sales overview"
                  note={`${data.period.label} · confirmed deliveries and counter pickups`}
                />
                <SalesChart data={data} />
                <div className="dashboard-sales-foot">
                  <div>
                    <small>Average order</small>
                    <strong>{formatMoney(data.sales.averagePaise)}</strong>
                  </div>
                  <div>
                    <small>Discounts included</small>
                    <strong>{formatMoney(data.sales.discountPaise)}</strong>
                  </div>
                  <div>
                    <small>Delivery charges included</small>
                    <strong>{formatMoney(data.sales.deliveryPaise)}</strong>
                  </div>
                </div>
                <p className="dashboard-caption">
                  Sales include delivery charges and discounts. Drafts,
                  unfulfilled bookings and returned orders are excluded. Payment
                  verification is tracked separately.
                </p>
              </section>
              <section className="dashboard-panel">
                <PanelTitle
                  icon={<CakeSlice size={19} />}
                  title="Most sold cakes"
                  note={`${data.period.label} · ranked by quantity`}
                />
                {data.sales.products.length ? (
                  <div className="dashboard-products">
                    {data.sales.products.map((p, i) => (
                      <div className="dashboard-product" key={p.flavour}>
                        <span className="dashboard-rank">0{i + 1}</span>
                        <div>
                          <strong>{p.flavour}</strong>
                          <div className="dashboard-product-track">
                            <span
                              style={{
                                width: `${(p.units / Math.max(1, ...data.sales!.products.map((p) => p.units))) * 100}%`,
                              }}
                            />
                          </div>
                          <small>
                            {p.units} cakes · {formatMoney(p.amountPaise)} item
                            value
                          </small>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <Empty text="Your best sellers will appear after the first confirmed handover." />
                )}
                <p className="dashboard-caption">
                  Item values are before order discounts and delivery charges.
                </p>
              </section>
            </div>
          )}
          <div className="dashboard-columns">
            <section className="dashboard-panel dashboard-queue">
              <PanelTitle
                icon={
                  user.role === "rider" ? (
                    <Truck size={19} />
                  ) : (
                    <ClipboardList size={19} />
                  )
                }
                title={
                  user.role === "production"
                    ? "Next in the kitchen"
                    : user.role === "packing"
                      ? "Packing & handover queue"
                      : user.role === "rider"
                        ? "My active deliveries"
                        : "Orders in focus"
                }
                note="Current work · earliest scheduled first"
                action={
                  <Link href={queueHref}>
                    View all <ArrowRight size={14} />
                  </Link>
                }
              />
              {data.queue.length ? (
                <div className="dashboard-order-list">
                  {data.queue.map((order) => (
                    <Link
                      className="dashboard-order"
                      key={order.id}
                      href={order.href}
                    >
                      <span className="dashboard-order-symbol">
                        {user.role === "rider" ? (
                          <Truck size={18} />
                        ) : (
                          <CakeSlice size={18} />
                        )}
                      </span>
                      <div>
                        <strong>{order.number}</strong>
                        <p>{order.description}</p>
                        <small>
                          {order.dueAt
                            ? stamp(order.dueAt) + " IST"
                            : "Not scheduled"}
                        </small>
                      </div>
                      <span
                        className={
                          "dashboard-order-status order-tone-" + order.status
                        }
                      >
                        {orderStatuses[order.status]}
                      </span>
                      <ArrowUpRight size={15} />
                    </Link>
                  ))}
                </div>
              ) : (
                <Empty text="No open work in this queue. New orders will appear here as they move through the workflow." />
              )}
            </section>
            <section className="dashboard-panel">
              <PanelTitle
                icon={<AlertTriangle size={19} />}
                title="Needs attention"
                note="Current follow-ups · across all dates"
              />
              {data.attention.length ? (
                <div className="dashboard-attention">
                  {data.attention.map((item) => (
                    <Link
                      key={item.title}
                      className={"dashboard-alert alert-" + item.severity}
                      href={item.href}
                    >
                      <span>{item.count}</span>
                      <div>
                        <strong>{item.title}</strong>
                        <p>{item.detail}</p>
                      </div>
                      <ArrowUpRight size={15} />
                    </Link>
                  ))}
                </div>
              ) : (
                <Empty
                  icon={<CheckCheck size={25} />}
                  text="All clear. There are no outstanding alerts for your workspace."
                />
              )}
            </section>
          </div>
          <section className="dashboard-panel dashboard-pipeline">
            <PanelTitle
              icon={<PackageCheck size={19} />}
              title={
                user.role === "rider"
                  ? "My delivery progress"
                  : "Order progress"
              }
              note="Current status of all accessible non-draft orders"
            />
            {data.pipeline.length ? (
              <div className="dashboard-stages">
                {data.pipeline.map((item) => (
                  <div key={item.status}>
                    <span
                      className={
                        "dashboard-stage-dot order-tone-" + item.status
                      }
                    />
                    <strong>{item.count.toLocaleString("en-IN")}</strong>
                    <span>{orderStatuses[item.status]}</span>
                  </div>
                ))}
              </div>
            ) : (
              <Empty text="There are no submitted orders yet." />
            )}
          </section>
          {(data.sales || data.stock) && (
            <div className="dashboard-columns">
              {data.sales && (
                <section className="dashboard-panel">
                  <PanelTitle
                    icon={<Wallet size={19} />}
                    title="Payments & collections"
                    note={`${data.period.label} · verified payments by method`}
                  />
                  {data.sales.payments.length ? (
                    <div className="dashboard-payment-methods">
                      {data.sales.payments.map((p) => (
                        <div key={p.method}>
                          <span>
                            {paymentMethods[
                              p.method as keyof typeof paymentMethods
                            ] || p.method}
                          </span>
                          <strong>{formatMoney(p.amountPaise)}</strong>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <Empty text="No payments have been verified in this period." />
                  )}
                  <div className="dashboard-payment-summary">
                    <div>
                      <span>Reports awaiting verification · all dates</span>
                      <strong>{formatMoney(data.sales.pendingPaise)}</strong>
                    </div>
                    <div>
                      <span>Rider cash to receive · all dates</span>
                      <strong>
                        {formatMoney(data.sales.cashOutstandingPaise)}
                      </strong>
                    </div>
                  </div>
                  <Link
                    className="dashboard-panel-link"
                    href={base + "/collections"}
                  >
                    Review rider collections <ArrowRight size={15} />
                  </Link>
                </section>
              )}
              {data.stock && (
                <section className="dashboard-panel">
                  <PanelTitle
                    icon={<ChefHat size={19} />}
                    title="Ingredients & stock"
                    note={`${data.stock.active} active items · ${data.stock.recipes} cake recipes`}
                    action={
                      <Link href={base + "/inventory"}>
                        Open stock <ArrowRight size={14} />
                      </Link>
                    }
                  />
                  {data.stock.low.length ? (
                    <>
                      <div className="dashboard-stock-list">
                        {data.stock.low.map((item) => (
                          <div key={item.id}>
                            <div>
                              <strong>{item.name}</strong>
                              <small>
                                Minimum {item.minimum.toLocaleString("en-IN")}{" "}
                                {item.unit}
                              </small>
                            </div>
                            <span>
                              {item.stock.toLocaleString("en-IN")} {item.unit}
                            </span>
                          </div>
                        ))}
                      </div>
                      <p className="dashboard-caption">
                        {data.stock.lowCount} items at or below minimum. Showing
                        up to five.
                      </p>
                    </>
                  ) : (
                    <Empty
                      icon={<CheckCheck size={25} />}
                      text={
                        data.stock.active
                          ? "Stock levels are above their configured minimums."
                          : "Add your ingredients and stock levels to see inventory health here."
                      }
                    />
                  )}
                </section>
              )}
            </div>
          )}
          {data.team && (
            <section className="dashboard-panel">
              <PanelTitle
                icon={<Users size={19} />}
                title="The people behind every order"
                note={
                  management && user.role === "admin"
                    ? "Operational employees · Owner manages management accounts"
                    : "Your ACCADIO team"
                }
                action={
                  <Link href={base + "/team"}>
                    Team & access <ArrowRight size={14} />
                  </Link>
                }
              />
              <div className="dashboard-team">
                {data.team.map((team) => (
                  <div key={team.role}>
                    <span className={"avatar avatar-" + team.role}>
                      {team.role === "rider" ? (
                        <Truck size={18} />
                      ) : team.role === "production" ? (
                        <ChefHat size={18} />
                      ) : team.role === "packing" ? (
                        <PackageCheck size={18} />
                      ) : (
                        <ShieldCheck size={18} />
                      )}
                    </span>
                    <div>
                      <strong>{roleLabels[team.role]}</strong>
                      <small>
                        {team.active} active
                        {team.pending
                          ? ` · ${team.pending} awaiting setup`
                          : ""}
                      </small>
                    </div>
                  </div>
                ))}
                <Link href={base + "/fleet"} className="dashboard-on-duty">
                  <span className="dashboard-live-dot" />
                  <div>
                    <strong>{data.onDuty || 0} riders on duty</strong>
                    <small>
                      Open live fleet <ArrowUpRight size={12} />
                    </small>
                  </div>
                </Link>
              </div>
            </section>
          )}
          <p className="dashboard-updated">
            Updated {stamp(data.generatedAt)} IST · Refreshes every minute while
            this page is visible.
          </p>
        </>
      )}
    </div>
  );
}

function PanelTitle({
  icon,
  title,
  note,
  action,
}: {
  icon: React.ReactNode;
  title: string;
  note: string;
  action?: React.ReactNode;
}) {
  return (
    <header className="dashboard-panel-heading">
      <span className="dashboard-panel-icon">{icon}</span>
      <div>
        <h2>{title}</h2>
        <p>{note}</p>
      </div>
      {action && <div className="dashboard-panel-action">{action}</div>}
    </header>
  );
}
function Empty({
  text,
  icon = <CakeSlice size={25} />,
}: {
  text: string;
  icon?: React.ReactNode;
}) {
  return (
    <div className="dashboard-empty">
      {icon}
      <p>{text}</p>
    </div>
  );
}

function SalesChart({ data }: { data: DashboardData }) {
  const rows = [];
  for (
    let time = Date.parse(data.period.from + "T00:00:00Z");
    time <= Date.parse(data.period.through + "T00:00:00Z");
    time += 86400000
  ) {
    const key = new Date(time).toISOString().slice(0, 10);
    rows.push(
      data.sales!.trend.find((r) => r.date === key) || {
        date: key,
        amountPaise: 0,
        orders: 0,
        units: 0,
      },
    );
  }
  const total = rows.reduce((sum, r) => sum + r.amountPaise, 0),
    max = Math.max(1, ...rows.map((r) => r.amountPaise));
  return (
    <div className="dashboard-chart">
      <div className="dashboard-chart-total">
        <strong>{formatMoney(total)}</strong>
        <span>
          {rows.reduce((sum, r) => sum + r.orders, 0)} fulfilled orders
        </span>
      </div>
      {total === 0 ? (
        <Empty text="No fulfilled sales in this period. Sales will appear when a delivery or counter pickup is confirmed." />
      ) : (
        <>
          <div
            className="dashboard-bars"
            role="img"
            aria-label={`Fulfilled sales by day. Total ${formatMoney(total)}. Expand daily figures for exact values.`}
          >
            {rows.map((row) => (
              <div key={row.date} className="dashboard-bar-column">
                <span
                  title={`${date(row.date)}: ${formatMoney(row.amountPaise)}`}
                  style={{
                    height: `${Math.max(row.amountPaise ? 3 : 0, (row.amountPaise / max) * 100)}%`,
                  }}
                />
              </div>
            ))}
          </div>
          <div className="dashboard-chart-axis">
            <span>{date(data.period.from)}</span>
            <span>
              {data.period.from !== data.period.through
                ? date(data.period.through)
                : "Today · IST"}
            </span>
          </div>
          <details className="dashboard-chart-data">
            <summary>View daily figures</summary>
            <div className="table-scroll">
              <table>
                <caption className="sr-only">Daily fulfilled sales</caption>
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Sales</th>
                    <th>Orders</th>
                    <th>Cakes</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.date}>
                      <td>{date(row.date)}</td>
                      <td>{formatMoney(row.amountPaise)}</td>
                      <td>{row.orders}</td>
                      <td>{row.units}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
    </div>
  );
}
