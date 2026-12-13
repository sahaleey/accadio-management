"use client";
import { useRef, useState } from "react";
import { PackageCheck, ShieldCheck, Pause, RefreshCw } from "lucide-react";
import type { OrderDetail, StaffSession } from "@accadio/contracts";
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
export function PackingPanel({
  order,
  user,
  onUpdated,
}: {
  order: OrderDetail;
  user: StaffSession;
  onUpdated: (o: OrderDetail) => void;
}) {
  const [form, setForm] = useState<"check" | "verify" | "hold" | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const retry = useRef<{ hash: string; id: string } | null>(null);
  const current = order.packing.checks.find((c) => !c.invalidatedAt),
    manage =
      ["owner", "admin", "packing"].includes(user.role) &&
      (user.role === "owner" || !!user.factoryAccess) &&
      user.permissions.includes("packing.manage");
  const checks = {
    specificationChecked:
      "Cake flavours, weights, designs and full quantities match.",
    inscriptionChecked: "Every exact inscription has been checked.",
    packagingChecked: "Packaging and accessories are correct and secure.",
    batchesChecked: "All maker releases and batch records match this revision.",
  };
  async function act(data: Record<string, unknown>) {
    if (busy || !form) return;
    setBusy(true);
    setError("");
    const payload = { ...data, expectedVersion: order.version },
      hash = JSON.stringify({ form, payload });
    const requestId =
      retry.current?.hash === hash ? retry.current.id : crypto.randomUUID();
    retry.current = { hash, id: requestId };
    try {
      onUpdated(
        await api<OrderDetail>(`/orders/${order.id}/packing/${form}`, "POST", {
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
    if (form && !confirm("Discard this form and load the latest saved order?"))
      return;
    setBusy(true);
    try {
      onUpdated(await api<OrderDetail>(`/orders/${order.id}`));
      setForm(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function open(kind: "check" | "verify" | "hold") {
    setError("");
    setForm(kind);
  }
  return (
    <section className="booking-section production-panel packing-panel">
      <header>
        <span className="section-symbol">
          <PackageCheck size={21} />
        </span>
        <div>
          <h2>Packing & independent verification</h2>
          <p>
            Physical checks against revision {order.revision}. A second employee
            verifies.
          </p>
        </div>
        <button
          className="icon-button"
          disabled={busy}
          aria-label="Refresh Packing record"
          onClick={() => {
            void reload();
          }}
        >
          <RefreshCw size={17} />
        </button>
      </header>
      {!form && <Notice message={error} />}
      {order.packing.hold ? (
        <div className="notice" role="status">
          <strong>On hold: {order.packing.hold.reason}</strong>
          <p>
            {order.packing.hold.heldName} · {time(order.packing.hold.at)}
          </p>
          <p>
            Admin or Production must reopen a cake line for correction. Fresh
            maker release and Packing checks are required.
          </p>
        </div>
      ) : [
        "verified",
        "assigned",
        "picked_up",
        "out",
        "arrived",
        "delivered",
        "completed",
      ].includes(order.status) ? (
        <div className="production-ready">
          <ShieldCheck size={22} />
          <p>
            <strong>Packing independently verified.</strong>{" "}
            {order.status === "verified"
              ? order.type === "delivery"
                ? "Ready for rider assignment in Dispatch."
                : "Ready for counter pickup above."
              : "Verification evidence is retained for this dispatched or fulfilled order."}
          </p>
        </div>
      ) : ["failed", "return_pending", "returned"].includes(order.status) ? (
        <p>
          Resolve the delivery exception in the return workbench. Historical
          Packing checks remain below.
        </p>
      ) : order.status !== "ready" ? (
        <p className="subtle">
          Waiting for all cake lines to be released by Production.
        </p>
      ) : current ? (
        <div className="read-note">
          <strong>Checked by {current.checkerName}</strong>
          <p>
            {time(current.checkedAt)} · revision {current.revision}
          </p>
          <p>
            {current.checkedBy === user.id
              ? "Another Packing employee or Admin must independently verify your checks."
              : "Awaiting independent physical verification."}
          </p>
        </div>
      ) : (
        <p className="subtle">
          Production has released every cake line. Check the cakes,
          inscriptions, packaging and batch records before handover.
        </p>
      )}
      {current?.verifiedAt && (
        <p className="subtle">
          Checked by {current.checkerName} · Verified by {current.verifierName}{" "}
          · {time(current.verifiedAt)}
        </p>
      )}
      {manage && (
        <div className="production-line-actions">
          {order.status === "ready" && !current && (
            <button
              className="button primary"
              disabled={busy}
              onClick={() => open("check")}
            >
              <PackageCheck size={17} />
              Record Packing checks
            </button>
          )}
          {order.status === "ready" &&
            current &&
            current.checkedBy !== user.id && (
              <button
                className="button primary"
                disabled={busy}
                onClick={() => open("verify")}
              >
                <ShieldCheck size={17} />
                Independently verify Packing
              </button>
            )}
          {["ready", "verified"].includes(order.status) && (
            <button
              className="button secondary"
              disabled={busy}
              onClick={() => open("hold")}
            >
              <Pause size={17} />
              Place on hold
            </button>
          )}
        </div>
      )}
      {order.packing.checks.length > 0 && (
        <details className="packing-history">
          <summary>
            Packing check history ({order.packing.checks.length})
          </summary>
          {order.packing.checks.map((c) => (
            <div className="read-note" key={c.id}>
              <strong>
                Revision {c.revision} ·{" "}
                {c.invalidatedAt
                  ? "Invalidated"
                  : c.verifiedAt
                    ? "Verified"
                    : "Awaiting verification"}
              </strong>
              <p>
                Checked by {c.checkerName} · {time(c.checkedAt)}
              </p>
              {c.verifierName && (
                <p>
                  Verified by {c.verifierName} · {time(c.verifiedAt)}
                </p>
              )}
              {c.invalidatedAt && (
                <p>
                  Invalidated {time(c.invalidatedAt)} · {c.invalidationReason}
                </p>
              )}
            </div>
          ))}
        </details>
      )}
      {form && (
        <Modal
          title={
            form === "hold"
              ? "Place this order on hold"
              : form === "verify"
                ? "Independent Packing verification"
                : "Packing physical checks"
          }
          onClose={() => {
            if (
              !busy &&
              confirm("Close this form and discard unsaved entries?")
            )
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
              const f = new FormData(e.currentTarget);
              void act(
                form === "hold"
                  ? { reason: f.get("reason") }
                  : {
                    ...Object.fromEntries(
                      Object.keys(checks).map((k) => [k, f.get(k) === "on"]),
                    ),
                    ...(form === "verify" ? { checkId: current?.id } : {}),
                  },
              );
            }}
          >
            {form === "hold" ? (
              <>
                <p>
                  This invalidates current Packing checks and verification.
                  Dispatch stays blocked until correction and fresh checks are
                  complete.
                </p>
                <label className="field">
                  <span>Reason for Packing hold</span>
                  <textarea name="reason" required maxLength={250} rows={4} />
                </label>
              </>
            ) : (
              <>
                <p>
                  {form === "verify"
                    ? `Independently inspect the physical order checked by ${current?.checkerName}.`
                    : "Inspect the complete physical order before confirming."}
                </p>
                <fieldset className="production-checks">
                  <legend>
                    {form === "verify"
                      ? "Independent confirmations"
                      : "Packing confirmations"}
                  </legend>
                  {Object.entries(checks).map(([key, label]) => (
                    <label key={key}>
                      <input type="checkbox" name={key} required />
                      {label}
                    </label>
                  ))}
                </fieldset>
              </>
            )}
            <button className="button primary" disabled={busy}>
              {busy
                ? "Saving…"
                : form === "hold"
                  ? "Confirm hold"
                  : form === "verify"
                    ? "Confirm independent verification"
                    : "Confirm Packing checks"}
            </button>
          </form>
        </Modal>
      )}
    </section>
  );
}
