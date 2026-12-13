"use client";
import { useEffect, useRef, useState } from "react";
import { Truck, RefreshCw } from "lucide-react";
import {
  formatMoney,
  type OrderDetail,
  type StaffSession,
} from "@accadio/contracts";
import { ExceptionEvidence } from "./delivery-exceptions";
import { JourneyTimeline } from "./delivery-journey";
import { api } from "../lib/api";
import { Modal, Notice } from "./ui";
const time = (v: string | null) =>
  v
    ? new Intl.DateTimeFormat("en-IN", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "Asia/Kolkata",
      }).format(new Date(v)) + " IST"
    : "";
export function DispatchPanel({
  order,
  user,
  onUpdated,
}: {
  order: OrderDetail;
  user: StaffSession;
  onUpdated: (o: OrderDetail) => void;
}) {
  const current = order.dispatch.find((d) => !d.endedAt),
    manage = user.permissions.includes("delivery.manage");
  const [form, setForm] = useState<"assign" | "withdraw" | null>(null),
    [riders, setRiders] = useState<{ id: string; displayName: string }[]>([]),
    [loading, setLoading] = useState(false),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const retry = useRef<{ hash: string; id: string } | null>(null);
  useEffect(() => {
    if (!form || form !== "assign") return;
    let live = true;
    setLoading(true);
    api<{ riders: typeof riders }>(`/orders/${order.id}/dispatch/riders`)
      .then((d) => {
        if (live) setRiders(d.riders);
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
  }, [form, order.id]);
  async function send(data: Record<string, unknown>) {
    if (!form || busy) return;
    setBusy(true);
    setError("");
    const payload = { ...data, expectedVersion: order.version },
      hash = JSON.stringify({ form, payload });
    const requestId =
      retry.current?.hash === hash ? retry.current.id : crypto.randomUUID();
    retry.current = { hash, id: requestId };
    try {
      onUpdated(
        await api<OrderDetail>(`/orders/${order.id}/dispatch/${form}`, "POST", {
          ...payload,
          requestId,
        }),
      );
      setForm(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function reload() {
    if (form && !confirm("Discard this form and reload the latest assignment?"))
      return;
    setBusy(true);
    setError("");
    try {
      onUpdated(await api<OrderDetail>(`/orders/${order.id}`));
      setForm(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function open(kind: "assign" | "withdraw") {
    setError("");
    setForm(kind);
  }
  return (
    <section className="booking-section production-panel packing-panel">
      <header>
        <span className="section-symbol">
          <Truck size={21} />
        </span>
        <div>
          <h2>Dispatch & rider handover</h2>
          <p>
            Assignment reserves the job. The rider confirms physical receipt.
          </p>
        </div>
        <button
          className="icon-button"
          aria-label="Refresh dispatch record"
          disabled={busy}
          onClick={() => {
            void reload();
          }}
        >
          <RefreshCw size={17} />
        </button>
      </header>
      {!form && <Notice message={error} />}
      {current && (
        <>
          <JourneyTimeline status={order.status} assignment={current} />
          {current.deliveredAt && (
            <p className="production-ready">
              Delivered to {current.receiverName} � {time(current.deliveredAt)}.
              Payment remains separate.
            </p>
          )}
        </>
      )}
      {order.type !== "delivery" ? (
        <p className="subtle">
          This is a counter pickup order. Use the Handover & completion
          workbench to record physical receipt. Rider assignment applies to
          deliveries.
        </p>
      ) : current ? (
        <>
          <div className="read-facts">
            <div>
              <small>Assigned rider</small>
              <strong>{current.riderName}</strong>
            </div>
            <div>
              <small>Vehicle / transport identification</small>
              <strong>{current.vehicle}</strong>
            </div>
            <div>
              <small>Assigned by</small>
              <strong>{current.assignerName}</strong>
              <small>{time(current.assignedAt)}</small>
            </div>
            <div>
              <small>Physical custody</small>
              <strong>
                {current.custodyAt
                  ? "Accepted by " + current.riderName
                  : "Awaiting rider confirmation"}
              </strong>
              <small>{time(current.custodyAt)}</small>
              {current.receivedFrom && (
                <small>
                  Handover employee reported by rider: {current.receivedFrom}
                </small>
              )}
            </div>
          </div>
          <div className="balance-strip">
            <div>
              <small>Amount due at assignment</small>
              <strong>{formatMoney(current.collectiblePaise)}</strong>
            </div>
            <div>
              <small>Current customer due</small>
              <strong>{formatMoney(order.money?.due)}</strong>
            </div>
          </div>
          {!current.custodyAt && (
            <p className="subtle">
              The assigned rider must sign in to My deliveries and accept only
              after receiving the actual cakes and boxes.
            </p>
          )}
        </>
      ) : (
        <p className="subtle">
          {order.status === "verified"
            ? "Packing is independently verified. Choose an eligible rider and confirm transport readiness."
            : "Waiting for independent Packing verification before assignment."}
        </p>
      )}
      {manage &&
        order.type === "delivery" &&
        (["verified", "assigned"].includes(order.status) ||
          (order.status === "failed" && !current?.custodyAt)) && (
          <div className="production-line-actions">
            <button
              className="button primary"
              disabled={busy}
              onClick={() => open("assign")}
            >
              <Truck size={17} />
              {current ? "Reassign rider" : "Assign rider"}
            </button>
            {current && (
              <button
                className="button secondary"
                disabled={busy}
                onClick={() => open("withdraw")}
              >
                Withdraw assignment
              </button>
            )}
          </div>
        )}
      {order.dispatch.length > 0 && (
        <details className="packing-history">
          <summary>Assignment history ({order.dispatch.length})</summary>
          {order.dispatch.map((d) => (
            <div className="read-note" key={d.id}>
              <ExceptionEvidence assignment={d} />
              <strong>
                {d.riderName} ·{" "}
                {d.endedAt
                  ? "Withdrawn / reassigned"
                  : d.custodyAt
                    ? "Custody accepted"
                    : "Awaiting custody"}
              </strong>
              <p>
                {d.vehicle} · Assigned by {d.assignerName} ·{" "}
                {time(d.assignedAt)}
              </p>
              {d.endReason && (
                <p>
                  {d.endReason} · {time(d.endedAt)}
                </p>
              )}
              {d.custodyAt && (
                <p>
                  Received by {d.riderName} · {time(d.custodyAt)}
                </p>
              )}
            </div>
          ))}
        </details>
      )}
      {form && (
        <Modal
          title={
            form === "withdraw"
              ? "Withdraw before handover"
              : current
                ? "Reassign this delivery"
                : "Assign a rider"
          }
          onClose={() => {
            if (!busy && confirm("Close and discard this dispatch form?"))
              setForm(null);
          }}
        >
          <Notice message={error} />
          {error.includes("Reload") && (
            <button
              className="button secondary"
              disabled={busy}
              onClick={() => {
                void reload();
              }}
            >
              Reload latest record
            </button>
          )}
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              void send(
                form === "withdraw"
                  ? { reason: f.get("reason") }
                  : {
                      riderId: f.get("riderId"),
                      vehicle: f.get("vehicle"),
                      reason: f.get("reason") || "",
                      recipientChecked: f.get("recipientChecked") === "on",
                      transportChecked: f.get("transportChecked") === "on",
                    },
              );
            }}
          >
            {form === "assign" ? (
              <>
                {loading ? (
                  <p role="status">Loading eligible riders…</p>
                ) : riders.filter((r) => r.id !== current?.riderId).length ? (
                  <label className="field">
                    <span>Rider</span>
                    <select
                      name="riderId"
                      aria-label="Rider"
                      required
                      defaultValue=""
                    >
                      <option value="" disabled>
                        Choose an eligible rider
                      </option>
                      {riders
                        .filter((r) => r.id !== current?.riderId)
                        .map((r) => (
                          <option value={r.id} key={r.id}>
                            {r.displayName}
                          </option>
                        ))}
                    </select>
                  </label>
                ) : (
                  <p>
                    No other active Rider is available. Admin can configure Team
                    & access.
                  </p>
                )}
                <label className="field">
                  <span>Vehicle / transport identification</span>
                  <input
                    name="vehicle"
                    required
                    maxLength={100}
                    defaultValue={current?.vehicle || ""}
                  />
                </label>
                <fieldset className="production-checks">
                  <legend>Dispatch readiness</legend>
                  <label>
                    <input type="checkbox" name="recipientChecked" required />
                    Recipient, contact, address and delivery instructions are
                    confirmed.
                  </label>
                  <label>
                    <input type="checkbox" name="transportChecked" required />
                    Vehicle and cake boxes are suitable, secure and ready for
                    handover.
                  </label>
                </fieldset>
                <p className="subtle">
                  Current customer due: {formatMoney(order.money?.due)}.
                  Assignment records this as a historical snapshot; no
                  collection is recorded.
                </p>
              </>
            ) : (
              <p>
                This removes the job from the rider’s list and returns it to
                Packing verified. Use a Packing hold if correction is needed.
              </p>
            )}
            {(current || form === "withdraw") && (
              <label className="field">
                <span>
                  {form === "withdraw"
                    ? "Reason for withdrawal"
                    : "Reason for reassignment"}
                </span>
                <textarea name="reason" required maxLength={250} rows={3} />
              </label>
            )}
            <button
              className="button primary"
              disabled={
                busy ||
                (form === "assign" &&
                  (loading || !riders.some((r) => r.id !== current?.riderId)))
              }
            >
              {busy
                ? "Saving…"
                : form === "withdraw"
                  ? "Confirm withdrawal"
                  : "Confirm rider assignment"}
            </button>
          </form>
        </Modal>
      )}
    </section>
  );
}
