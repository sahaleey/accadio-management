"use client";
import { useRef, useState } from "react";
import {
  PackageCheck,
  CheckCircle2,
  RefreshCw,
  ArrowUpRight,
} from "lucide-react";
import { formatMoney, type OrderDetail } from "@accadio/contracts";
import { api } from "../lib/api";
import { Modal, Notice } from "./ui";
import { HandoverPhotoPicker } from "./handover-photos";
import type { HandoverProof } from "@accadio/contracts";
const at = (v: string | null) =>
  v
    ? new Intl.DateTimeFormat("en-IN", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "Asia/Kolkata",
      }).format(new Date(v)) + " IST"
    : "";
export function FulfilmentPanel({
  order,
  onUpdated,
}: {
  order: OrderDetail;
  onUpdated: (o: OrderDetail) => void;
}) {
  const [form, setForm] = useState<"handover" | "complete" | null>(null),
    [photo, setPhoto] = useState<HandoverProof | null>(null),
    [uploading, setUploading] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const retry = useRef<{ hash: string; id: string } | null>(null);
  const f = order.fulfilment;
  async function send(values: FormData) {
    if (!form || busy || uploading) return;
    setBusy(true);
    setError("");
    const data = {
        expectedVersion: order.version,
        ...(form === "complete"
          ? { confirmed: values.get("confirmed") === "on" }
          : {
              receiverName: values.get("receiverName"),
              receiverCapacity: values.get("receiverCapacity"),
              notes: values.get("notes") || "",
              itemsChecked: values.get("itemsChecked") === "on",
              packagingChecked: values.get("packagingChecked") === "on",
              receiverConfirmed: values.get("receiverConfirmed") === "on",
              ...(photo ? { proofId: photo.id } : {}),
            }),
      },
      hash = JSON.stringify({ form, data }),
      requestId =
        retry.current?.hash === hash ? retry.current.id : crypto.randomUUID();
    retry.current = { hash, id: requestId };
    try {
      onUpdated(
        await api<OrderDetail>(`/orders/${order.id}/${form}`, "POST", {
          ...data,
          requestId,
        }),
      );
      setForm(null);
      setPhoto(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function reload() {
    if (form && !confirm("Discard this form and load the latest saved order?"))
      return;
    setBusy(true);
    try {
      onUpdated(await api<OrderDetail>(`/orders/${order.id}`));
      setForm(null);
      setError("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function open(kind: "handover" | "complete") {
    setError("");
    setForm(kind);
  }
  return (
    <section className="booking-section packing-panel fulfilment-panel">
      <header>
        <span className="section-symbol">
          <PackageCheck size={22} />
        </span>
        <div>
          <h2>Handover & completion</h2>
          <p>
            Close the physical fulfilment loop. Payments remain a separate
            record.
          </p>
        </div>
        <button
          className="icon-button"
          aria-label="Refresh fulfilment record"
          disabled={busy}
          onClick={() => {
            void reload();
          }}
        >
          <RefreshCw size={17} />
        </button>
      </header>
      {!form && <Notice message={error} />}
      {f.completedAt ? (
        <div className="fulfilment-complete">
          <CheckCircle2 size={32} />
          <div>
            <span className="eyebrow">FULFILMENT CLOSED</span>
            <h3>Every detail, handed over.</h3>
            <p>
              Completed by {f.completedName} · {at(f.completedAt)}
            </p>
            <p>
              Customer balance: <strong>{formatMoney(order.money?.due)}</strong>
              . Completion does not mark this balance paid.
            </p>
          </div>
        </div>
      ) : (
        <>
          {order.status === "verified" && order.type !== "delivery" ? (
            <div className="journey-next">
              <div>
                <span className="eyebrow">READY FOR PHYSICAL HANDOVER</span>
                <p>
                  {order.type === "branch"
                    ? `Receiving branch: ${order.bookingBranch}. Record the receiving employee receiving the full order.`
                    : "Confirm who is collecting the complete order at the counter."}
                </p>
              </div>
              <button
                className="button primary"
                disabled={busy}
                onClick={() => open("handover")}
              >
                {order.type === "branch"
                  ? "Record branch handover"
                  : "Record counter pickup"}
                <ArrowUpRight size={17} />
              </button>
            </div>
          ) : order.status === "delivered" ? (
            <div className="journey-next">
              <div>
                <span className="eyebrow">PHYSICAL HANDOVER RECORDED</span>
                <p>
                  Review the handover evidence and complete fulfilment. Any
                  remaining customer balance stays due.
                </p>
              </div>
              <button
                className="button primary"
                disabled={busy}
                onClick={() => open("complete")}
              >
                <CheckCircle2 size={17} />
                Complete fulfilment
              </button>
            </div>
          ) : (
            <p className="subtle">
              {["failed", "return_pending", "returned"].includes(order.status)
                ? "This exception cannot be completed as successful fulfilment. Follow the return/exception workflow."
                : order.type === "delivery"
                  ? "The assigned Rider must finish recipient handover before staff completes fulfilment."
                  : "Independent Packing verification is required before counter pickup."}
            </p>
          )}
        </>
      )}
      {f.handover && (
        <div className="read-note">
          <strong>
            {f.handover.type === "branch"
              ? "Branch handover"
              : "Counter pickup"}{" "}
            · staff confirmation
          </strong>
          <p>
            Received by {f.handover.receiverName} ·{" "}
            {f.handover.receiverCapacity.replaceAll("_", " ")}
          </p>
          <p>
            Recorded by {f.handover.recorderName} · {at(f.handover.at)} ·
            revision {f.handover.revision}
          </p>
          {f.handover.notes && <p>{f.handover.notes}</p>}
        </div>
      )}
      {form && (
        <Modal
          title={
            form === "complete"
              ? "Complete physical fulfilment"
              : order.type === "branch"
                ? "Record branch handover"
                : "Record counter pickup"
          }
          onClose={() => {
            if (!busy && !uploading && confirm("Discard this fulfilment form?"))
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
          <p className="subtle">
            {order.number} · revision {order.revision}
          </p>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              void send(new FormData(e.currentTarget));
            }}
          >
            {form === "handover" ? (
              <>
                <p>
                  {order.type === "branch"
                    ? `Handover to ${order.bookingBranch}.`
                    : "Handover to the customer or their authorized collector."}{" "}
                  This records staff-confirmed receipt, not an SMS/OTP or
                  signature verification.
                </p>
                <label className="field">
                  <span>Receiver name</span>
                  <input
                    name="receiverName"
                    required
                    maxLength={120}
                    autoComplete="off"
                  />
                </label>
                <label className="field">
                  <span>Receiver capacity</span>
                  <select
                    name="receiverCapacity"
                    aria-label="Receiver capacity"
                    required
                    defaultValue={order.type === "branch" ? "branch_staff" : ""}
                  >
                    {order.type === "branch" ? (
                      <option value="branch_staff">Receiving employee</option>
                    ) : (
                      <>
                        <option value="" disabled>
                          Choose who is collecting
                        </option>
                        <option value="customer">Customer</option>
                        <option value="authorized_person">
                          Authorized collector
                        </option>
                      </>
                    )}
                  </select>
                </label>
                <label className="field">
                  <span>Handover notes (optional)</span>
                  <textarea name="notes" maxLength={500} rows={3} />
                </label>
                <fieldset className="production-checks">
                  <legend>Physical handover checks</legend>
                  <label>
                    <input name="itemsChecked" type="checkbox" required />
                    Every cake line and the full quantity match this verified
                    revision.
                  </label>
                  <label>
                    <input name="packagingChecked" type="checkbox" required />
                    Packaging and accessories are correct and secure.
                  </label>
                  <label>
                    <input name="receiverConfirmed" type="checkbox" required />I
                    confirmed the receiver’s authority and physically handed
                    over the goods.
                  </label>
                </fieldset>
              </>
            ) : (
              <>
                <p>
                  The physical order has been handed over. Completion closes
                  fulfilment, not the customer’s payment balance.
                </p>
                <div className="summary-total">
                  <span>Customer balance remains</span>
                  <strong>{formatMoney(order.money?.due)}</strong>
                </div>
                <fieldset className="production-checks">
                  <legend>Staff confirmation</legend>
                  <label>
                    <input name="confirmed" type="checkbox" required />I
                    reviewed the recorded handover and confirm physical
                    fulfilment is complete.
                  </label>
                </fieldset>
              </>
            )}
            {form === "handover" && (
              <HandoverPhotoPicker
                endpoint={`/orders/${order.id}/proofs`}
                version={order.version}
                value={photo}
                onChange={setPhoto}
                onUploading={setUploading}
              />
            )}
            <button className="button primary" disabled={busy || uploading}>
              {busy
                ? "Saving…"
                : form === "complete"
                  ? "Confirm fulfilment completion"
                  : "Confirm physical handover"}
            </button>
          </form>
        </Modal>
      )}
    </section>
  );
}
