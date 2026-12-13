"use client";
import { useRef, useState } from "react";
import {
  Truck,
  MapPin,
  PackageCheck,
  Check,
  ArrowUpRight,
  Sparkles,
} from "lucide-react";
import { api } from "../lib/api";
import {
  type RiderDelivery,
  type DispatchAssignment,
  type OrderStatus,
} from "@accadio/contracts";
import { Modal, Notice } from "./ui";
import { HandoverPhotoPicker } from "./handover-photos";
import type { HandoverProof } from "@accadio/contracts";
const stages = ["assigned", "picked_up", "out", "arrived", "delivered"];
const labels = ["Assigned", "In custody", "On the way", "Arrived", "Delivered"];
export function JourneyTimeline({
  status,
  assignment,
}: {
  status: OrderStatus;
  assignment: DispatchAssignment;
}) {
  const exceptional = ["failed", "return_pending", "returned"].includes(status);
  const index = stages.indexOf(
      ["failed", "return_pending", "returned"].includes(status)
        ? assignment.failureFromStatus || "assigned"
        : status === "completed"
          ? "delivered"
          : status,
    ),
    times = [
      assignment.assignedAt,
      assignment.custodyAt,
      assignment.tripStartedAt,
      assignment.arrivedAt,
      assignment.deliveredAt,
    ];
  return (
    <ol
      className="journey-track"
      aria-label={
        exceptional ? "Delivery progress before exception" : "Delivery progress"
      }
    >
      {labels.map((label, i) => (
        <li
          key={label}
          className={
            i < index || (exceptional && i === index)
              ? "done"
              : i === index
                ? "current"
                : ""
          }
          aria-current={i === index && !exceptional ? "step" : undefined}
        >
          <span className="journey-dot">
            {i < index ? <Check size={13} /> : i + 1}
          </span>
          <div>
            <strong>{label}</strong>
            {times[i] && (
              <small>
                {new Intl.DateTimeFormat("en-IN", {
                  hour: "numeric",
                  minute: "2-digit",
                  timeZone: "Asia/Kolkata",
                }).format(new Date(times[i]!))}{" "}
                IST
              </small>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}
export function DeliveryJourney({
  job,
  onUpdated,
}: {
  job: RiderDelivery;
  onUpdated: (d: RiderDelivery) => void;
}) {
  const [modal, setModal] = useState(false),
    [photo, setPhoto] = useState<HandoverProof | null>(null),
    [uploading, setUploading] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const retry = useRef<{ hash: string; id: string } | null>(null);
  const action =
    job.status === "picked_up"
      ? "start"
      : job.status === "out"
        ? "arrive"
        : "deliver";
  const title = ["failed", "return_pending", "returned"].includes(job.status)
    ? "A clear next step."
    : ["delivered", "completed"].includes(job.status)
      ? "A thoughtful delivery."
      : job.status === "arrived"
        ? "The final handover."
        : job.status === "out"
          ? "Every mile, with care."
          : job.status === "picked_up"
            ? "Ready for the road."
            : "Your next delivery.";
  const button = {
    start: "Start delivery trip",
    arrive: "Confirm arrival",
    deliver: "Confirm recipient handover",
  }[action];
  async function requestCode() {
    try {
      const d = await api<{ message: string }>(
        `/deliveries/${job.id}/code`,
        "POST",
      );
      setError(d.message);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function send(f: FormData) {
    if (busy || uploading) return;
    setBusy(true);
    setError("");
    const data = {
        assignmentId: job.assignment.id,
        expectedVersion: job.version,
        action,
        confirmed: f.get("confirmed") === "on",
        receiverName: f.get("receiverName") || "",
        ...(action === "deliver"
          ? {
              recipientCode: f.get("recipientCode"),
              ...(photo ? { proofId: photo.id } : {}),
            }
          : {}),
      },
      hash = JSON.stringify(data);
    const requestId =
      retry.current?.hash === hash ? retry.current.id : crypto.randomUUID();
    retry.current = { hash, id: requestId };
    try {
      onUpdated(
        await api<RiderDelivery>(`/deliveries/${job.id}/progress`, "POST", {
          ...data,
          requestId,
        }),
      );
      setModal(false);
      setPhoto(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      className={
        "journey-shell " +
        (["delivered", "completed"].includes(job.status)
          ? "journey-complete"
          : "")
      }
    >
      <div className="journey-hero">
        <span className="journey-glow" aria-hidden="true" />
        <div className="journey-topline">
          <span className="eyebrow">ACCADIO · THE LAST MILE</span>
          <span className="journey-emblem">
            {["delivered", "completed"].includes(job.status) ? (
              <PackageCheck />
            ) : job.status === "arrived" ? (
              <MapPin />
            ) : (
              <Truck />
            )}
          </span>
        </div>
        <h2>{title}</h2>
        <p>
          {["delivered", "completed"].includes(job.status)
            ? `Handed to ${job.assignment.receiverName}. Thank you for bringing it safely.`
            : job.status === "assigned"
              ? "First receive the cakes, then begin your delivery."
              : `For ${job.recipientName}. One careful step at a time.`}
        </p>
        <div className="journey-route" aria-hidden="true">
          <span />
          <i />
          <MapPin size={19} />
        </div>
        {["delivered", "completed"].includes(job.status) && (
          <div className="delivery-celebration" role="status">
            <Sparkles size={18} /> Recipient handover recorded
          </div>
        )}
      </div>
      <JourneyTimeline status={job.status} assignment={job.assignment} />
      {["picked_up", "out", "arrived"].includes(job.status) && (
        <div className="journey-next">
          <div>
            <span className="eyebrow">YOUR NEXT STEP</span>
            <p>
              {action === "start"
                ? "Secure the cakes and check your transport before leaving."
                : action === "arrive"
                  ? "Stop safely at the recipient’s address before confirming."
                  : "Hand over the cakes and record the actual receiver."}
            </p>
          </div>
          <button
            className="button primary"
            disabled={busy}
            onClick={() => {
              setError("");
              setModal(true);
            }}
          >
            {button}
            <ArrowUpRight size={18} />
          </button>
        </div>
      )}
      {modal && (
        <Modal
          title={button}
          onClose={() => {
            if (!busy && !uploading) setModal(false);
          }}
        >
          <Notice message={error} />
          <p>
            {job.number} · {job.recipientName}
          </p>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              void send(new FormData(e.currentTarget));
            }}
          >
            {action === "deliver" && (
              <label className="field">
                <span>Person who received the cakes</span>
                <input
                  name="receiverName"
                  required
                  maxLength={120}
                  autoComplete="off"
                />
              </label>
            )}
            {action === "deliver" && (
              <>
                <button
                  type="button"
                  className="button secondary"
                  disabled={busy}
                  onClick={() => {
                    void requestCode();
                  }}
                >
                  Send recipient handover code
                </button>
                <label className="field">
                  <span>Recipient SMS code</span>
                  <input
                    name="recipientCode"
                    required
                    pattern="[0-9]{6}"
                    maxLength={6}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                  />
                </label>
              </>
            )}
            <fieldset className="production-checks">
              <legend>Rider confirmation</legend>
              <label>
                <input type="checkbox" name="confirmed" required />
                {action === "start"
                  ? "The cakes are secure and I am starting this delivery."
                  : action === "arrive"
                    ? "I have stopped safely at the delivery address."
                    : "I physically handed the cakes to the named receiver."}
              </label>
            </fieldset>
            <p className="subtle">
              {action === "deliver"
                ? "This records rider-attested delivery, separately from payment."
                : "Use this control only while safely stopped."}
            </p>
            {action === "deliver" && (
              <HandoverPhotoPicker
                endpoint={`/deliveries/${job.id}/proofs`}
                version={job.version}
                value={photo}
                onChange={setPhoto}
                onUploading={setUploading}
              />
            )}
            <button className="button primary" disabled={busy || uploading}>
              {busy ? "Saving…" : button}
            </button>
          </form>
        </Modal>
      )}
    </section>
  );
}
