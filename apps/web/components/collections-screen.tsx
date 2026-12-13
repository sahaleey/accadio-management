"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Banknote, CheckCheck, RefreshCw, Wallet } from "lucide-react";
import {
  formatMoney,
  rupeesToPaise,
  type RiderDelivery,
  type CollectionLedger,
  type RiderCollection,
  type StaffSession,
} from "@accadio/contracts";
import { api } from "../lib/api";
import { Modal, Notice, Submit } from "./ui";
import { CashHandoverPanel } from "./cash-handover-panel";
const when = (s: string) =>
  new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Kolkata",
  }).format(new Date(s)) + " IST";
function useRequest() {
  const ref = useRef<{ hash: string; id: string } | null>(null);
  return (payload: unknown) => {
    const hash = JSON.stringify(payload);
    if (ref.current?.hash !== hash)
      ref.current = { hash, id: crypto.randomUUID() };
    return ref.current.id;
  };
}
export function RiderCollectionForm({
  job,
  onRecorded,
}: {
  job: RiderDelivery;
  onRecorded: () => void;
}) {
  const [open, setOpen] = useState(false),
    [method, setMethod] = useState("cash"),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const request = useRequest();
  const eligible =
    !!job.assignment.custodyAt &&
    ["picked_up", "out", "arrived", "delivered", "completed"].includes(
      job.status,
    );
  return (
    <section className="booking-section">
      <span className="eyebrow">CUSTOMER COLLECTION</span>
      <h2>Payment, recorded with care.</h2>
      <div className="balance-strip">
        <div>
          <small>Available to collect</small>
          <strong>{formatMoney(job.availableToCollectPaise)}</strong>
        </div>
        <div>
          <small>Payment verification</small>
          <strong>Independent review</strong>
        </div>
      </div>
      <p className="subtle">
        Available to collect excludes both verified and pending reports.
        Recording a payment does not confirm delivery. Card and prepaid entries
        record an existing business payment reference for independent review.
      </p>
      <div className="production-line-actions">
        <button
          className="button primary"
          disabled={!eligible || job.availableToCollectPaise <= 0}
          onClick={() => {
            setError("");
            setOpen(true);
          }}
        >
          <Banknote size={18} /> Record customer collection
        </button>
        <Link href="/rider/collections" className="button secondary">
          My collections & cash
        </Link>
      </div>
      {!eligible && (
        <p className="subtle">
          Collections open after physical custody. Failed and returned
          deliveries cannot receive new collection reports.
        </p>
      )}
      {open && (
        <Modal
          title="Record customer collection"
          onClose={() => {
            if (!busy) setOpen(false);
          }}
        >
          <p className="subtle">
            {job.number} · Available {formatMoney(job.availableToCollectPaise)}.
            This is a report of money actually collected, pending independent
            verification.
          </p>
          <Notice message={error} />
          <form
            className="stack"
            onSubmit={async (e) => {
              e.preventDefault();
              if (busy) return;
              const data = new FormData(e.currentTarget);
              setBusy(true);
              setError("");
              try {
                const payload = {
                  assignmentId: job.assignment.id,
                  expectedVersion: job.version,
                  method,
                  amountPaise: rupeesToPaise(String(data.get("amount"))),
                  reference: String(data.get("reference") || ""),
                  confirmed: data.get("confirmed") === "on",
                };
                await api(`/deliveries/${job.id}/collections`, "POST", {
                  ...payload,
                  requestId: request(payload),
                });
                setOpen(false);
                onRecorded();
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            <label className="field">
              <span>Amount collected (₹)</span>
              <input
                name="amount"
                inputMode="decimal"
                required
                autoComplete="off"
                placeholder="0.00"
              />
            </label>
            <label className="field">
              <span>Payment method</span>
              <select
                aria-label="Payment method"
                value={method}
                onChange={(e) => setMethod(e.target.value)}
              >
                <option value="cash">Cash</option>
                <option value="upi">Business UPI</option>
                <option value="bank">Business bank transfer</option>
                <option value="card">Card payment reference</option>
                <option value="prepaid">Prepaid payment reference</option>
              </select>
            </label>
            {method !== "cash" && (
              <label className="field">
                <span>Transaction reference</span>
                <input
                  name="reference"
                  required
                  maxLength={120}
                  autoComplete="off"
                />
              </label>
            )}
            <label className="scope-option">
              <input name="confirmed" type="checkbox" required />
              <span>
                I actually received this cash or checked the customer’s business
                payment reference. Management must independently verify this
                report.
              </span>
            </label>
            <Submit busy={busy}>Save collection report</Submit>
          </form>
        </Modal>
      )}
    </section>
  );
}
export function CollectionsScreen({
  user,
  execute,
}: {
  user: StaffSession;
  execute: (task: () => Promise<void>) => Promise<void>;
}) {
  const [data, setData] = useState<CollectionLedger | null>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [page, setPage] = useState(1),
    [status, setStatus] = useState(""),
    [brand, setBrand] = useState(""),
    [riderId, setRiderId] = useState(""),
    [version, setVersion] = useState(0),
    [selected, setSelected] = useState<RiderCollection | null>(null),
    [busy, setBusy] = useState(false);
  const request = useRequest(),
    own = user.role === "rider";
  useEffect(() => {
    let live = true;
    setData(null);
    setLoading(true);
    setError("");
    const q = new URLSearchParams({
      page: String(page),
      status,
      ...(brand ? { brandId: brand } : {}),
      ...(riderId ? { riderId } : {}),
    });
    api<CollectionLedger>("/collections?" + q)
      .then((r) => {
        if (live) setData(r);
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
  }, [
    page,
    status,
    brand,
    riderId,
    version,
    user.id,
    user.role,
    user.scopes
      .map((s) => s.brandId + ":" + s.branchId)
      .sort()
      .join("|"),
  ]);
  const refresh = () => setVersion((v) => v + 1);
  return (
    <>
      <div className="section-heading">
        <div>
          <span className="eyebrow">COLLECTIONS & CASH CONTROL</span>
          <h1>
            {own
              ? "Every collection, accounted for."
              : "Cash in motion. Clearly accounted."}
          </h1>
          <p>
            {own
              ? "Review your payment reports and cash still due to ACCADIO."
              : "Receive rider cash, retain a clear handover history and follow every outstanding balance."}
          </p>
        </div>
        <button className="button secondary" onClick={refresh}>
          <RefreshCw size={17} /> Refresh
        </button>
      </div>
      <Notice message={error} />
      <div className="collection-totals" aria-label="Collection totals">
        {[
          ["Cash reported", data?.totals.cashReported],
          ["Cash received", data?.totals.cashReceived],
          ["Cash still with riders", data?.totals.cashOutstanding],
          ["Handover awaiting receipt", data?.totals.cashPendingHandover],
          ["Digital pending verification", data?.totals.digitalPending],
        ].map(([label, value]) => (
          <div className="booking-section" key={String(label)}>
            <small>{label}</small>
            <strong>{loading ? "—" : formatMoney(value as number)}</strong>
          </div>
        ))}
      </div>
      <section className="booking-section">
        <div className="collection-filters">
          <label className="field">
            <span>Show collections</span>
            <select
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                setPage(1);
              }}
            >
              <option value="">All reports</option>
              <option value="outstanding">Cash outstanding</option>
              <option value="settled">Cash fully handed over</option>
              <option value="digital">Digital payments</option>
              <option value="handover">Handover awaiting receipt</option>
            </select>
          </label>
          {!own && (
            <label className="field">
              <span>Receiving branch</span>
              <select
                value={brand}
                onChange={(e) => {
                  setBrand(e.target.value);
                  setPage(1);
                }}
              >
                <option value="">All my branches</option>
                {user.scopes
                  .filter((s) => s.kind === "branch")
                  .map((s) => (
                    <option key={s.brandId} value={s.brandId}>
                      {s.brand}
                    </option>
                  ))}
              </select>
            </label>
          )}
          {riderId && (
            <button
              className="button secondary"
              onClick={() => {
                setRiderId("");
                setPage(1);
              }}
            >
              Clear rider filter
            </button>
          )}
        </div>
        <p className="subtle">
          Cash handover and customer payment verification are separate. Rejected
          payment reports do not erase reported cash liability. Partial
          handovers leave the remainder outstanding.
        </p>
        {!!data?.balances.length && (
          <div className="collection-balances">
            <h3>
              <Wallet size={18} /> Outstanding by rider
            </h3>
            {data.balances.map((b) => (
              <button
                className="collection-balance"
                key={b.riderId + b.brandId}
                onClick={() => {
                  setRiderId(b.riderId);
                  setBrand(b.brandId);
                  setStatus("outstanding");
                  setPage(1);
                }}
              >
                <span>
                  <strong>{b.riderName}</strong>
                  <small>{b.brand}</small>
                </span>
                <strong>{formatMoney(b.cashOutstanding)}</strong>
              </button>
            ))}
          </div>
        )}
      </section>
      {loading ? (
        <p role="status">Loading collections…</p>
      ) : !data?.collections.length ? (
        <section className="booking-section">
          <h2>No collection reports here yet.</h2>
          <p className="subtle">
            {own
              ? "Open an eligible delivery to record a customer payment. Your cash handovers will appear here."
              : "Rider reports appear here after a customer collection. Adjust filters to review earlier records."}
          </p>
        </section>
      ) : (
        data.collections.map((c) => (
          <article className="booking-section collection-card" key={c.id}>
            <div className="collection-card-heading">
              <div>
                <span className="eyebrow">
                  {c.method === "cash"
                    ? "CASH COLLECTION"
                    : "BUSINESS " + c.method.toUpperCase()}
                </span>
                <h2>
                  {own ? (
                    c.orderNumber
                  ) : (
                    <Link href={`/${user.role}/orders/${c.orderId}`}>
                      {c.orderNumber}
                    </Link>
                  )}
                </h2>
                <p>
                  {c.riderName} · {c.brand}
                </p>
              </div>
              <strong className="collection-amount">
                {formatMoney(c.amountPaise)}
              </strong>
            </div>
            <p className="subtle">
              Reported {when(c.collectedAt)} · Customer payment:{" "}
              <strong>{c.paymentStatus}</strong>
              {c.method !== "cash" && <> · Ref {c.reference}</>}
            </p>
            {c.rejectionReason && (
              <p className="read-note">
                Verification issue: {c.rejectionReason}
              </p>
            )}
            {c.method === "cash" && (
              <>
                <div className="balance-strip">
                  <div>
                    <small>Cash received</small>
                    <strong>{formatMoney(c.settledPaise)}</strong>
                  </div>
                  <div>
                    <small>Rider still owes</small>
                    <strong>{formatMoney(c.outstandingPaise)}</strong>
                  </div>
                </div>
                <CashHandoverPanel
                  collection={c}
                  own={own}
                  execute={execute}
                  onUpdated={refresh}
                />
                {!own && c.availableHandoverPaise > 0 && (
                  <button
                    className="button primary"
                    onClick={() => {
                      setError("");
                      setSelected(c);
                    }}
                  >
                    <CheckCheck size={18} /> Receive cash
                  </button>
                )}
                {c.outstandingPaise === 0 && (
                  <p className="subtle">
                    Cash fully handed over. Customer payment verification
                    remains separate.
                  </p>
                )}
              </>
            )}
            {!!c.settlements.length && (
              <details>
                <summary>
                  Cash handover history ({c.settlements.length})
                </summary>
                {c.settlements.map((s) => (
                  <div className="read-cake" key={s.id}>
                    <strong>
                      {formatMoney(s.amountPaise)} received by {s.receiverName}
                    </strong>
                    <p>{when(s.receivedAt)}</p>
                    {s.notes && <p>{s.notes}</p>}
                  </div>
                ))}
              </details>
            )}
          </article>
        ))
      )}
      <div className="production-line-actions">
        <button
          className="button secondary"
          disabled={loading || page === 1}
          onClick={() => setPage((p) => p - 1)}
        >
          Previous
        </button>
        <span>
          Page {page} · {data?.total || 0} reports
        </span>
        <button
          className="button secondary"
          disabled={loading || page * 20 >= (data?.total || 0)}
          onClick={() => setPage((p) => p + 1)}
        >
          Next
        </button>
      </div>
      {selected && (
        <Modal
          title="Receive rider cash"
          onClose={() => {
            if (!busy) setSelected(null);
          }}
        >
          <p>
            {selected.riderName} · {selected.orderNumber}
          </p>
          <p className="subtle">
            Outstanding {formatMoney(selected.outstandingPaise)}. Count the cash
            physically received. {formatMoney(selected.pendingHandoverPaise)} is
            reserved by pending handovers; review those separately. Any
            remainder stays due from the rider.
          </p>
          <Notice message={error} />
          <form
            className="stack"
            onSubmit={async (e) => {
              e.preventDefault();
              if (busy) return;
              const f = new FormData(e.currentTarget);
              let payload;
              try {
                payload = {
                  amountPaise: rupeesToPaise(String(f.get("amount"))),
                  expectedOutstandingPaise: selected.outstandingPaise,
                  notes: String(f.get("notes") || ""),
                  confirmed: f.get("confirmed") === "on",
                };
              } catch (e) {
                setError((e as Error).message);
                return;
              }
              const target = selected.id;
              const input = {
                ...payload,
                requestId: request({ target, ...payload }),
              };
              setBusy(true);
              try {
                await execute(async () => {
                  await api(
                    `/collections/${target}/settlements`,
                    "POST",
                    input,
                  );
                  setSelected(null);
                  refresh();
                });
              } finally {
                setBusy(false);
              }
            }}
          >
            <label className="field">
              <span>Cash physically received (₹)</span>
              <input
                name="amount"
                inputMode="decimal"
                required
                autoComplete="off"
                defaultValue={(selected.availableHandoverPaise / 100).toFixed(
                  2,
                )}
              />
            </label>
            <label className="field">
              <span>Handover notes / shortage explanation</span>
              <textarea
                name="notes"
                maxLength={500}
                placeholder="Required for a partial handover. Explain the difference."
              />
            </label>
            <label className="scope-option">
              <input name="confirmed" type="checkbox" required />
              <span>
                I counted and physically received this cash. This records the
                cash handover and does not independently verify the customer
                payment.
              </span>
            </label>
            <Submit busy={busy}>Confirm cash received</Submit>
          </form>
        </Modal>
      )}
    </>
  );
}
