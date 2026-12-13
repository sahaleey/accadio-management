"use client";
import { useRef, useState } from "react";
import { ArrowUpRight, Clock3, CheckCheck } from "lucide-react";
import {
  formatMoney,
  rupeesToPaise,
  type RiderCollection,
  type CashHandoverProposal,
} from "@accadio/contracts";
import { api } from "../lib/api";
import { Modal, Notice, Submit } from "./ui";
export function CashHandoverPanel({
  collection: c,
  own,
  execute,
  onUpdated,
}: {
  collection: RiderCollection;
  own: boolean;
  execute: (task: () => Promise<void>) => Promise<void>;
  onUpdated: () => void;
}) {
  const [dialog, setDialog] = useState<{
      kind: "report" | "review" | "cancel";
      proposal?: CashHandoverProposal;
    } | null>(null),
    [decision, setDecision] = useState("confirm"),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const retry = useRef({ hash: "", id: "" });
  function open(
    kind: "report" | "review" | "cancel",
    proposal?: CashHandoverProposal,
  ) {
    setError("");
    setDecision("confirm");
    setDialog({ kind, proposal });
  }
  async function send(f: FormData) {
    if (!dialog || busy) return;
    setError("");
    setBusy(true);
    try {
      const action = dialog.kind === "cancel" ? "cancel" : decision;
      const payload =
        dialog.kind === "report"
          ? {
              amountPaise: rupeesToPaise(String(f.get("amount"))),
              expectedAvailablePaise: c.availableHandoverPaise,
              notes: String(f.get("notes") || ""),
              confirmed: f.get("confirmed") === "on",
            }
          : {
              expectedVersion: dialog.proposal!.version,
              action,
              notes: String(f.get("notes") || ""),
              ...(action === "confirm"
                ? {
                    amountPaise: rupeesToPaise(String(f.get("amount"))),
                    expectedOutstandingPaise: c.outstandingPaise,
                    confirmed: f.get("confirmed") === "on",
                  }
                : {}),
            };
      const url =
          `/collections/${c.id}/handovers` +
          (dialog.kind === "report" ? "" : `/${dialog.proposal!.id}/review`),
        hash = JSON.stringify({ url, payload });
      if (hash !== retry.current.hash)
        retry.current = { hash, id: crypto.randomUUID() };
      const input = { ...payload, requestId: retry.current.id };
      const task = async () => {
        await api(url, "POST", input);
        setDialog(null);
        onUpdated();
      };
      if (dialog.kind === "review") await execute(task);
      else await task();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const stamp = (v: string) =>
    new Intl.DateTimeFormat("en-IN", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "Asia/Kolkata",
    }).format(new Date(v)) + " IST";
  return (
    <div className="cash-handover-panel">
      <div className="cash-handover-position">
        <div>
          <small>Awaiting receipt confirmation</small>
          <strong>{formatMoney(c.pendingHandoverPaise)}</strong>
        </div>
        <div>
          <small>Available for another handover</small>
          <strong>{formatMoney(c.availableHandoverPaise)}</strong>
        </div>
      </div>
      {own && c.availableHandoverPaise > 0 && (
        <button className="button primary" onClick={() => open("report")}>
          <ArrowUpRight size={17} />
          Report cash handover
        </button>
      )}
      {!!c.handovers.length && (
        <div className="cash-handover-history">
          <h3>Reported cash handovers</h3>
          {c.handovers.map((p) => (
            <article key={p.id} className={"cash-handover-entry " + p.status}>
              <div className="cash-handover-heading">
                <strong>{formatMoney(p.amountPaise)}</strong>
                <span>
                  {p.status === "pending" ? (
                    <Clock3 size={14} />
                  ) : (
                    <CheckCheck size={14} />
                  )}{" "}
                  {p.status === "pending" ? "Awaiting receipt" : p.status}
                </span>
              </div>
              <p className="subtle">Reported {stamp(p.requestedAt)}</p>
              {p.notes && <p>{p.notes}</p>}
              {p.status === "confirmed" && (
                <p>
                  <strong>
                    {formatMoney(p.receivedPaise!)} physically received
                  </strong>
                  {p.receivedPaise !== p.amountPaise && (
                    <>
                      {" "}
                      · {formatMoney(p.amountPaise - p.receivedPaise!)} was not
                      received in this handover.
                    </>
                  )}
                </p>
              )}
              {p.reviewerName && (
                <p className="subtle">
                  {p.status === "cancelled" ? "Cancelled by" : "Reviewed by"}{" "}
                  {p.reviewerName} · {stamp(p.reviewedAt!)}
                </p>
              )}
              {p.reviewNotes && <p>{p.reviewNotes}</p>}
              {p.status === "pending" && (
                <button
                  className="button secondary"
                  onClick={() => open(own ? "cancel" : "review", p)}
                >
                  {own ? "Cancel handover" : "Review handover"}
                </button>
              )}
            </article>
          ))}
        </div>
      )}
      {dialog && (
        <Modal
          title={
            dialog.kind === "report"
              ? "Report cash handover"
              : dialog.kind === "cancel"
                ? "Cancel pending handover"
                : "Review reported handover"
          }
          onClose={() => {
            if (!busy) setDialog(null);
          }}
        >
          <p>
            {c.orderNumber} · {c.riderName}
          </p>
          <p className="subtle">
            {dialog.kind === "report"
              ? `Unreserved cash: ${formatMoney(c.availableHandoverPaise)}. Report only the cash you are handing over. This stays pending until an independent receiver counts it.`
              : dialog.kind === "cancel"
                ? "Cancellation releases this pending reservation. All unreceived cash remains owed."
                : `Reported ${formatMoney(dialog.proposal!.amountPaise)}. Count the cash actually received; only that amount reduces what the rider owes.`}
          </p>
          <Notice message={error} />
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              void send(new FormData(e.currentTarget));
            }}
          >
            {dialog.kind === "review" && (
              <label className="field">
                <span>Handover decision</span>
                <select
                  aria-label="Handover decision"
                  value={decision}
                  onChange={(e) => setDecision(e.target.value)}
                >
                  <option value="confirm">
                    Confirm cash physically received
                  </option>
                  <option value="reject">Reject — no cash received</option>
                </select>
              </label>
            )}
            {(dialog.kind === "report" ||
              (dialog.kind === "review" && decision === "confirm")) && (
              <label className="field">
                <span>
                  {dialog.kind === "report"
                    ? "Cash being handed over (₹)"
                    : "Cash physically received (₹)"}
                </span>
                <input
                  name="amount"
                  required
                  inputMode="decimal"
                  autoComplete="off"
                  defaultValue={(
                    (dialog.kind === "report"
                      ? c.availableHandoverPaise
                      : dialog.proposal!.amountPaise) / 100
                  ).toFixed(2)}
                />
              </label>
            )}
            <label className="field">
              <span>
                {dialog.kind === "report"
                  ? "Handover notes (optional)"
                  : "Reason / receipt notes"}
              </span>
              <textarea
                name="notes"
                maxLength={500}
                required={
                  dialog.kind === "cancel" ||
                  (dialog.kind === "review" && decision === "reject")
                }
                placeholder={
                  dialog.kind === "review"
                    ? "Required for rejection or a partial receipt. Explain any difference."
                    : ""
                }
              />
            </label>
            {dialog.kind !== "cancel" &&
              (dialog.kind === "report" || decision === "confirm") && (
                <label className="scope-option">
                  <input name="confirmed" type="checkbox" required />
                  <span>
                    {dialog.kind === "report"
                      ? "I am handing over this cash. I understand the receiver must confirm the actual amount."
                      : "I counted and physically received this cash. Customer payment verification remains separate."}
                  </span>
                </label>
              )}
            <Submit busy={busy}>
              {dialog.kind === "report"
                ? "Submit handover report"
                : dialog.kind === "cancel"
                  ? "Confirm cancellation"
                  : decision === "confirm"
                    ? "Confirm actual cash received"
                    : "Reject handover"}
            </Submit>
          </form>
        </Modal>
      )}
    </div>
  );
}
