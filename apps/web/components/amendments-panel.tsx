"use client";
import { useRef, useState } from "react";
import type { OrderDetail, StaffSession } from "@accadio/contracts";
import { FilePenLine, CheckCheck } from "lucide-react";
import { api } from "../lib/api";
import { Modal, Notice, Submit } from "./ui";
export function AmendmentsPanel({
  order,
  user,
  onUpdated,
}: {
  order: OrderDetail;
  user: StaffSession;
  onUpdated: (o: OrderDetail) => void;
}) {
  const [open, setOpen] = useState(false),
    [lineId, setLineId] = useState(order.lines[0]?.id || ""),
    [text, setText] = useState(order.lines[0]?.inscription || ""),
    [reason, setReason] = useState(""),
    [reviewed, setReviewed] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const retry = useRef({ hash: "", id: "" });
  const canAmend =
    ["owner", "admin", "packing"].includes(user.role) &&
    user.permissions.includes("orders.manage") &&
    ["submitted", "preparing", "ready", "verified", "hold"].includes(
      order.status,
    ) &&
    !order.dispatch.some((d) => !d.endedAt || d.custodyAt);
  const canAck =
    user.role === "production" &&
    user.factoryAccess &&
    user.permissions.includes("production.manage") &&
    !!order.production.pendingAckRevision;
  const history = order.production.amendments;
  if (!canAmend && !canAck && !history.length) return null;
  async function action(kind: string, payload: Record<string, unknown>) {
    setBusy(true);
    setError("");
    const data = { ...payload, expectedVersion: order.version },
      hash = JSON.stringify({ kind, data });
    if (hash !== retry.current.hash)
      retry.current = { hash, id: crypto.randomUUID() };
    try {
      const result = await api<OrderDetail>(
        `/orders/${order.id}/production/${kind}`,
        "POST",
        { ...data, requestId: retry.current.id },
      );
      setOpen(false);
      onUpdated(result);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="booking-section amendments-panel">
      <header>
        <FilePenLine size={22} />
        <div>
          <span className="eyebrow">EXACT WORDS. CLEAR RESPONSIBILITY.</span>
          <h2>Inscription revisions</h2>
          <p>
            Every change keeps its previous text and reason. Production reviews
            the revision before further preparation.
          </p>
        </div>
      </header>
      <Notice message={error} />
      {order.production.pendingAckRevision && (
        <div className="amendment-pending">
          <strong>
            Revision {order.production.pendingAckRevision} needs Production
            acknowledgement.
          </strong>
          <p>
            Preparation and Packing remain blocked until the current changes
            have been reviewed.
          </p>
          {canAck && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void action("ack-revision", { reviewed: true });
              }}
            >
              <label className="check-row">
                <input
                  type="checkbox"
                  required
                  checked={reviewed}
                  onChange={(e) => setReviewed(e.target.checked)}
                />
                I have reviewed all pending inscription changes and the current
                cake specifications.
              </label>
              <Submit busy={busy}>
                <CheckCheck size={16} />
                Acknowledge current revision
              </Submit>
            </form>
          )}
        </div>
      )}
      {canAmend && (
        <button className="button secondary" onClick={() => setOpen(true)}>
          Amend inscription
        </button>
      )}
      <div className="amendment-history">
        {history.map((a) => (
          <article key={a.id}>
            <span className="eyebrow">
              REVISION {a.revision} · {a.changedBy}
            </span>
            <dl>
              <div>
                <dt>Previous inscription</dt>
                <dd>{a.oldInscription || "No inscription"}</dd>
              </div>
              <div>
                <dt>Revised inscription</dt>
                <dd>{a.newInscription || "No inscription"}</dd>
              </div>
            </dl>
            <p>{a.reason}</p>
            <small>
              {a.acknowledgedBy
                ? "Reviewed by " + a.acknowledgedBy
                : "Awaiting Production review"}
            </small>
          </article>
        ))}
      </div>
      {open && (
        <Modal
          title="Amend the exact inscription"
          onClose={() => {
            if (!busy) setOpen(false);
          }}
        >
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              void action("amend-inscription", {
                lineId,
                inscription: text,
                reason,
              });
            }}
          >
            <p className="subtle">
              This creates a new revision, reopens the affected cake and
              invalidates Packing verification. Pricing, quantities and other
              specifications remain as booked.
            </p>
            <label className="field">
              <span>Cake line to amend</span>
              <select
                value={lineId}
                onChange={(e) => {
                  setLineId(e.target.value);
                  setText(
                    order.lines.find((l) => l.id === e.target.value)
                      ?.inscription || "",
                  );
                }}
              >
                {order.lines.map((l, i) => (
                  <option key={l.id} value={l.id}>
                    {i + 1}. {l.flavour} · {l.weightLabel}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Exact revised inscription</span>
              <textarea
                value={text}
                maxLength={250}
                rows={3}
                onChange={(e) => setText(e.target.value)}
              />
            </label>
            <label className="field">
              <span>Reason for inscription change</span>
              <textarea
                value={reason}
                maxLength={220}
                required
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
            <label className="check-row">
              <input type="checkbox" required />I have checked the exact text
              with the booking branch or customer.
            </label>
            <Notice message={error} />
            <Submit busy={busy}>Save inscription revision</Submit>
          </form>
        </Modal>
      )}
    </section>
  );
}
