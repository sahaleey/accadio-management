"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import {
  BarChart3,
  Wallet,
  Search,
  RefreshCw,
  ArrowUpRight,
} from "lucide-react";
import {
  formatMoney,
  orderTypes,
  orderStatuses,
  type StaffSession,
  type OperationsReport,
  type ReceivablesReport,
} from "@accadio/contracts";
import { api } from "../lib/api";
import { Notice } from "./ui";
export function ReportsScreen({
  user,
  receivables = false,
}: {
  user: StaffSession;
  receivables?: boolean;
}) {
  const empty = {
    q: "",
    brandId: "",
    type: "",
    status: "",
    weight: "",
    dueBy: "",
    from: "",
    until: "",
  };
  const [filters, setFilters] = useState(empty),
    [applied, setApplied] = useState(empty),
    [page, setPage] = useState(1),
    [version, setVersion] = useState(0),
    [data, setData] = useState<OperationsReport | ReceivablesReport | null>(
      null,
    ),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true);
  const scopeKey = user.scopes
    .map((s) => s.brandId + ":" + s.branchId)
    .sort()
    .join("|");
  useEffect(() => {
    let live = true;
    setLoading(true);
    setData(null);
    setError("");
    api<OperationsReport | ReceivablesReport>(
      "/" +
        (receivables ? "receivables" : "reports") +
        "?" +
        new URLSearchParams({ ...applied, page: String(page) }),
    )
      .then((r) => {
        if (live) {
          setData(r);
          if (!receivables && "from" in r && !applied.from && !applied.until)
            setFilters((f) => ({
              ...f,
              from: f.from || r.from,
              until: f.until || r.until,
            }));
        }
      })
      .catch((e) => {
        if (live) setError(e.message);
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [applied, page, version, user.id, user.role, scopeKey, receivables]);
  const ops = data && !receivables ? (data as OperationsReport) : null,
    dues = data && receivables ? (data as ReceivablesReport) : null;
  const metrics: [string, number | undefined, boolean?][] = receivables
    ? [
        ["Orders with a balance", dues?.totals.orders],
        ["Customer balance due", dues?.totals.duePaise, true],
        ["Verified receipts", dues?.totals.verifiedPaise, true],
        ["Payments awaiting verification", dues?.totals.pendingPaise, true],
      ]
    : [
        ["Matching orders", ops?.totals.orders],
        ["Fulfilled orders", ops?.totals.fulfilled],
        ["Completed orders", ops?.totals.completed],
        ["Cake units", ops?.totals.cakeUnits],
        ["Released cake lines", ops?.totals.releasedLines],
      ];
  if (ops?.finance)
    metrics.push(
      ["Booked order value", ops.finance.orderValuePaise, true],
      ["Fulfilled order value", ops.finance.fulfilledValuePaise, true],
      ["Verified receipts", ops.finance.verifiedPaise, true],
      ["Payments awaiting verification", ops.finance.pendingPaise, true],
    );
  if (ops?.riderActivity)
    metrics.push(
      ["My collection reports", ops.riderActivity.collections],
      ["My received cash handovers", ops.riderActivity.receivedHandovers],
      ["My pending handovers", ops.riderActivity.pendingHandovers],
    );
  const stamp = (s: string) =>
    new Intl.DateTimeFormat("en-IN", {
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZone: "Asia/Kolkata",
    }).format(new Date(s)) + " IST";
  return (
    <div className="reports-workspace">
      <header className="reports-hero">
        <div>
          <span className="eyebrow">
            {receivables ? "CUSTOMER BALANCES" : "A CLEAR VIEW OF THE WORK"}
          </span>
          <h1>
            {receivables
              ? "Every balance, in view."
              : "The details behind the day."}
          </h1>
          <p>
            {receivables
              ? "Delivered and completed orders with a balance still due. Includes orders with no rider collection."
              : "Choose scheduled dates, follow your branch and review the work your account can access."}
          </p>
        </div>
        {receivables ? <Wallet size={38} /> : <BarChart3 size={38} />}
      </header>
      <section className="booking-section">
        <form
          className="reports-filters"
          onSubmit={(e) => {
            e.preventDefault();
            setPage(1);
            setApplied({ ...filters });
          }}
        >
          <label className="field">
            <span>Search {receivables ? "customer or order" : "orders"}</span>
            <input
              aria-label="Search report records"
              value={filters.q}
              maxLength={120}
              onChange={(e) => setFilters({ ...filters, q: e.target.value })}
              placeholder={
                receivables
                  ? "Order, customer, phone or flavour"
                  : "Order number or flavour"
              }
            />
          </label>
          <label className="field">
            <span>Receiving branch</span>
            <select
              aria-label="Report receiving branch"
              value={filters.brandId}
              onChange={(e) =>
                setFilters({ ...filters, brandId: e.target.value })
              }
            >
              <option value="">All my branches</option>
              {user.scopes
                .filter((s) => s.kind === "branch")
                .map((s) => (
                  <option value={s.brandId} key={s.brandId}>
                    {s.brand}
                  </option>
                ))}
            </select>
          </label>
          <label className="field">
            <span>Order type</span>
            <select
              aria-label="Report order type"
              value={filters.type}
              onChange={(e) => setFilters({ ...filters, type: e.target.value })}
            >
              <option value="">All types</option>
              {Object.entries(orderTypes).map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {!receivables && (
            <>
              <label className="field">
                <span>Status</span>
                <select
                  aria-label="Report status"
                  value={filters.status}
                  onChange={(e) =>
                    setFilters({ ...filters, status: e.target.value })
                  }
                >
                  <option value="">All statuses</option>
                  {Object.entries(orderStatuses)
                    .filter(
                      ([k]) => user.role !== "production" || k !== "draft",
                    )
                    .map(([v, label]) => (
                      <option key={v} value={v}>
                        {label}
                      </option>
                    ))}
                </select>
              </label>
              <label className="field">
                <span>Cake weight (exact label)</span>
                <input
                  aria-label="Report cake weight"
                  maxLength={35}
                  value={filters.weight}
                  onChange={(e) =>
                    setFilters({ ...filters, weight: e.target.value })
                  }
                  placeholder="e.g. 1 kg"
                />
              </label>
              <label className="field">
                <span>Due by time (IST)</span>
                <input
                  aria-label="Report due by time"
                  type="time"
                  value={filters.dueBy}
                  onChange={(e) =>
                    setFilters({ ...filters, dueBy: e.target.value })
                  }
                />
              </label>
            </>
          )}
          {(["from", "until"] as const).map((k) => (
            <label className="field" key={k}>
              <span>
                {k === "from" ? "Scheduled from" : "Scheduled through"}
              </span>
              <input
                aria-label={
                  k === "from"
                    ? "Report scheduled from"
                    : "Report scheduled through"
                }
                type="date"
                value={filters[k]}
                onChange={(e) =>
                  setFilters({ ...filters, [k]: e.target.value })
                }
              />
            </label>
          ))}
          <div className="reports-filter-actions">
            <button className="button primary" type="submit">
              <Search size={16} />
              Apply report filters
            </button>
            <button
              className="button secondary"
              type="button"
              onClick={() => setVersion((v) => v + 1)}
              disabled={loading}
            >
              <RefreshCw size={16} />
              Refresh report
            </button>
            <button
              className="text-button"
              type="button"
              onClick={() => {
                setFilters(empty);
                setApplied(empty);
                setPage(1);
              }}
            >
              Reset filters
            </button>
          </div>
        </form>
        <p className="subtle">
          {receivables
            ? "All dates are included unless a scheduled date range is selected. Pending payments do not reduce the customer balance."
            : "Dates filter the scheduled handover date, inclusive in IST. Counts and receipt totals cover all matching orders, across all pages. Receipt totals reflect the current payment position of those orders, regardless of payment date."}
        </p>
        {user.role === "rider" && (
          <Link className="back-link" href="/rider/collections">
            View my collection amounts and cash ledger{" "}
            <ArrowUpRight size={15} />
          </Link>
        )}
      </section>
      <Notice message={error} />
      <div className="report-metrics">
        {metrics.map(([label, value, money]) => (
          <article key={label}>
            <small>{label}</small>
            <strong>
              {loading || value === undefined
                ? "—"
                : money
                  ? formatMoney(value)
                  : value.toLocaleString("en-IN")}
            </strong>
          </article>
        ))}
      </div>
      <section className="booking-section report-records">
        <header>
          <div>
            <h2>{receivables ? "Unpaid customer orders" : "Report records"}</h2>
            <p className="subtle">
              {data ? `${data.total} matching records` : "Your scoped records"}
              {ops && ` · ${ops.from} to ${ops.until}`}
            </p>
          </div>
        </header>
        {loading ? (
          <p role="status">Loading your report…</p>
        ) : data && !data.rows.length ? (
          <p>No records match these filters.</p>
        ) : (
          data && (
            <div className="report-record-list">
              {data.rows.map((r) => (
                <article key={r.id} className="report-record">
                  <div>
                    <span className="eyebrow">
                      {r.branch} ·{" "}
                      {orderTypes[r.type as keyof typeof orderTypes] || r.type}
                    </span>
                    <h3>
                      <Link
                        href={
                          user.role === "rider"
                            ? `/rider/deliveries/${r.id}`
                            : `/${user.role}/orders/${r.id}`
                        }
                      >
                        {r.number}
                        <ArrowUpRight size={15} />
                      </Link>
                    </h3>
                    {r.customerName && <p>{r.customerName}</p>}
                    {r.customerPhone && (
                      <a href={"tel:" + r.customerPhone}>{r.customerPhone}</a>
                    )}
                    <p className="subtle">
                      {r.dueAt ? stamp(r.dueAt) : "Not scheduled"}
                    </p>
                  </div>
                  <div className="report-record-values">
                    <span>
                      {orderStatuses[r.status as keyof typeof orderStatuses] ||
                        r.status}
                    </span>
                    <span>
                      {r.cakeUnits} cake units · {r.releasedLines} released
                      lines
                    </span>
                    {r.totalPaise !== undefined && (
                      <strong>
                        {receivables ? "Balance due: " : "Order value: "}
                        {formatMoney(
                          receivables ? (r.duePaise ?? null) : r.totalPaise,
                        )}
                      </strong>
                    )}
                    {receivables && (
                      <small>
                        Verified {formatMoney(r.verifiedPaise!)} · Pending{" "}
                        {formatMoney(r.pendingPaise!)}
                      </small>
                    )}
                  </div>
                </article>
              ))}
            </div>
          )
        )}
        <div className="reports-pagination">
          <button
            className="button secondary"
            disabled={loading || page === 1}
            onClick={() => setPage((p) => p - 1)}
          >
            Previous report page
          </button>
          <span>
            Page {page} · {data?.total ?? 0} records
          </span>
          <button
            className="button secondary"
            disabled={loading || !data || page * 20 >= data.total}
            onClick={() => setPage((p) => p + 1)}
          >
            Next report page
          </button>
        </div>
        {data && (
          <p className="subtle">
            Updated {stamp(data.generatedAt)}. Opening a report does not change
            any order, payment or cash handover.
          </p>
        )}
      </section>
    </div>
  );
}
