"use client";
import { useEffect, useRef, useState } from "react";
import {
  ChefHat,
  Check,
  RotateCcw,
  Save,
  UserRound,
  RefreshCw,
} from "lucide-react";
import type {
  OrderDetail,
  StaffSession,
  ProductionLine,
} from "@accadio/contracts";
import { IngredientUsagePanel } from "./inventory-screen";
import { api } from "../lib/api";
import { Modal, Notice } from "./ui";

const time = (value: string | null) =>
  value
    ? new Intl.DateTimeFormat("en-IN", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "Asia/Kolkata",
      }).format(new Date(value)) + " IST"
    : "";
const states = {
  unassigned: "Needs a maker",
  assigned: "Assigned",
  in_progress: "In progress",
  released: "Released",
};
export function ProductionPanel({
  order,
  user,
  onUpdated,
}: {
  order: OrderDetail;
  user: StaffSession;
  onUpdated: (o: OrderDetail) => void;
}) {
  const manage =
      user.permissions.includes("production.manage") &&
      (user.role === "owner" || !!user.factoryAccess) &&
      !order.production.pendingAckRevision,
    record =
      user.role === "production" &&
      user.permissions.includes("production.record") &&
      !order.production.pendingAckRevision;
  const [dialog, setDialog] = useState<{
    kind: "assign" | "prepare" | "reopen";
    line: ProductionLine;
  } | null>(null);
  const [makers, setMakers] = useState<{ id: string; displayName: string }[]>(
      [],
    ),
    [loading, setLoading] = useState(false),
    [makerError, setMakerError] = useState("");
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const retries = useRef(new Map<string, { hash: string; id: string }>());
  const p = order.production,
    released = p.lines.filter((l) => l.state === "released").length;
  useEffect(() => {
    if (!dialog) return;
    const unload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    const leave = (event: MouseEvent) => {
      const anchor = (event.target as Element)?.closest("a");
      if (
        anchor &&
        anchor.target !== "_blank" &&
        !confirm(
          "Leave this form? Unsaved Production changes will be discarded.",
        )
      ) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener("beforeunload", unload);
    document.addEventListener("click", leave, true);
    return () => {
      window.removeEventListener("beforeunload", unload);
      document.removeEventListener("click", leave, true);
    };
  }, [dialog]);
  useEffect(() => {
    if (!manage || order.status !== "preparing") return;
    let active = true;
    setLoading(true);
    api<{ makers: typeof makers }>(`/orders/${order.id}/production/makers`)
      .then((data) => {
        if (active) setMakers(data.makers);
      })
      .catch((e) => {
        if (active) setMakerError(e.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [order.id, order.version, manage]);
  async function action(kind: string, payload: Record<string, unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    const data = { ...payload, expectedVersion: order.version },
      hash = JSON.stringify(data),
      previous = retries.current.get(kind);
    const requestId =
      previous?.hash === hash ? previous.id : crypto.randomUUID();
    retries.current.set(kind, { hash, id: requestId });
    try {
      const next = await api<OrderDetail>(
        `/orders/${order.id}/production/${kind}`,
        "POST",
        { ...data, requestId },
      );
      setDialog(null);
      onUpdated(next);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function reload() {
    if (
      dialog &&
      !confirm(
        "Discard the open form and load the latest saved Production record?",
      )
    )
      return;
    setBusy(true);
    setError("");
    try {
      onUpdated(await api<OrderDetail>(`/orders/${order.id}`));
      setDialog(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function open(kind: "assign" | "prepare" | "reopen", line: ProductionLine) {
    setError("");
    setDialog({ kind, line });
  }
  function close() {
    if (!busy && confirm("Close this form? Unsaved changes will be discarded."))
      setDialog(null);
  }
  return (
    <section className="booking-section production-panel">
      <header>
        <span className="section-symbol">
          <ChefHat size={22} />
        </span>
        <div>
          <h2>Production workbench</h2>
          <p>
            {p.acceptedBy
              ? `Accepted by ${p.acceptedName} · ${time(p.acceptedAt)}`
              : "Review the submitted specifications before accepting."}
          </p>
        </div>
        <button
          className="icon-button"
          aria-label="Refresh Production record"
          disabled={busy}
          onClick={() => {
            void reload();
          }}
        >
          <RefreshCw size={18} />
        </button>
      </header>
      {!dialog && <Notice message={error} />}
      {order.status === "submitted" ? (
        <div className="production-start">
          <p>
            Acceptance records responsibility for this order. Assign a maker to
            each cake line after accepting.
          </p>
          {manage ? (
            <button
              className="button primary"
              disabled={busy}
              onClick={() => {
                void action("accept", {});
              }}
            >
              <ChefHat size={17} />
              {busy ? "Accepting…" : "Accept for Production"}
            </button>
          ) : (
            <p className="subtle">Waiting for Admin or Production to accept.</p>
          )}
        </div>
      ) : (
        <>
          <div className="production-progress">
            <div>
              <span className="eyebrow">LINE RELEASE</span>
              <strong>
                {released} / {order.lines.length}
              </strong>
              <span>
                {released === order.lines.length
                  ? "All Production lines released"
                  : "Maker checks required for every line"}
              </span>
            </div>
            <progress
              aria-label="Cake lines released"
              value={released}
              max={order.lines.length}
            />
          </div>
          {p.lines.map((line, index) => {
            const spec = order.lines.find((l) => l.id === line.lineId)!;
            return (
              <article
                className={
                  "production-line " +
                  (line.state === "released" ? "is-released" : "")
                }
                key={line.lineId}
              >
                <div className="production-line-heading">
                  <div>
                    <span className="eyebrow">CAKE {index + 1}</span>
                    <h3>
                      {spec.flavour}{" "}
                      <span>
                        · {spec.weightLabel} × {spec.quantity}
                      </span>
                    </h3>
                  </div>
                  <span className="status-pill status-active">
                    {states[line.state]}
                  </span>
                </div>
                <div className="exact-inscription">
                  {spec.inscription || "No inscription"}
                </div>
                <div className="production-line-facts">
                  <div>
                    <small>Assigned maker</small>
                    <strong>
                      {line.assigneeName || "Not assigned"}
                      {line.assigneeId === user.id ? " · You" : ""}
                    </strong>
                  </div>
                  <div>
                    <small>Batch reference</small>
                    <strong>{line.batch || "Not recorded"}</strong>
                  </div>
                  {line.makerName && (
                    <div>
                      <small>Checked & released by</small>
                      <strong>{line.makerName}</strong>
                      <small>
                        {time(line.releasedAt)} · revision{" "}
                        {line.releasedRevision}
                      </small>
                    </div>
                  )}
                </div>
                {line.ingredients && (
                  <div className="read-note">
                    <strong>Ingredient / lot usage notes</strong>
                    <p>{line.ingredients}</p>
                  </div>
                )}
                {line.recordedAt && (
                  <p className="subtle">
                    Notes recorded by {line.recordedName} ·{" "}
                    {time(line.recordedAt)}
                  </p>
                )}
                <div className="production-line-actions">
                  {record && line.assigneeId === user.id && (
                    <IngredientUsagePanel
                      order={order}
                      line={line}
                      onUpdated={onUpdated}
                    />
                  )}
                  {manage &&
                    order.status === "preparing" &&
                    line.state !== "released" && (
                      <button
                        className="button secondary"
                        disabled={busy}
                        onClick={() => open("assign", line)}
                      >
                        <UserRound size={16} />
                        {line.assigneeId ? "Reassign maker" : "Assign maker"}
                      </button>
                    )}
                  {record &&
                    line.assigneeId === user.id &&
                    line.state !== "released" && (
                      <button
                        className="button primary"
                        disabled={busy}
                        onClick={() => open("prepare", line)}
                      >
                        <ChefHat size={16} />
                        Record work & quality check
                      </button>
                    )}
                  {manage &&
                    ["preparing", "ready", "hold"].includes(order.status) &&
                    line.state === "released" && (
                      <button
                        className="text-button"
                        disabled={busy}
                        onClick={() => open("reopen", line)}
                      >
                        <RotateCcw size={15} /> Reopen for correction
                      </button>
                    )}
                </div>
              </article>
            );
          })}
          {order.status === "ready" && (
            <div className="production-ready">
              <Check size={20} />
              <p>
                <strong>Production complete.</strong> Continue with Packing
                checks and independent verification below.
              </p>
            </div>
          )}
        </>
      )}
      {dialog && (
        <Modal
          title={
            dialog.kind === "assign"
              ? "Assign the actual maker"
              : dialog.kind === "reopen"
                ? "Reopen this cake line"
                : "Preparation & maker quality check"
          }
          onClose={close}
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
            {order.number} · Cake{" "}
            {order.lines.findIndex((l) => l.id === dialog.line.lineId) + 1} ·
            Revision {order.revision}
          </p>
          {dialog.kind === "assign" ? (
            <>
              <Notice message={makerError} />
              {loading ? (
                <p role="status">Loading eligible makers…</p>
              ) : !makers.length ? (
                <p>
                  No active Production employees are available in ACCADIO. Admin
                  can configure Team & access.
                </p>
              ) : (
                <form
                  className="stack"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const f = new FormData(e.currentTarget);
                    void action("assign", {
                      lineId: dialog.line.lineId,
                      makerId: f.get("makerId"),
                      reason: f.get("reason") || "",
                    });
                  }}
                >
                  <label className="field">
                    <span>Production employee</span>
                    <select name="makerId" defaultValue="" required>
                      <option value="" disabled>
                        Choose a maker
                      </option>
                      {makers
                        .filter((m) => m.id !== dialog.line.assigneeId)
                        .map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.displayName}
                          </option>
                        ))}
                    </select>
                  </label>
                  {dialog.line.assigneeId && (
                    <>
                      <p className="subtle">
                        Reassignment clears working batch and ingredient notes.
                        The previous record remains in history.
                      </p>
                      <label className="field">
                        <span>Reason for reassignment</span>
                        <textarea
                          name="reason"
                          required
                          maxLength={220}
                          rows={3}
                        />
                      </label>
                    </>
                  )}
                  <button className="button primary" disabled={busy}>
                    {busy ? "Saving…" : "Confirm assignment"}
                  </button>
                </form>
              )}
            </>
          ) : dialog.kind === "reopen" ? (
            <form
              className="stack"
              onSubmit={(e) => {
                e.preventDefault();
                void action("reopen", {
                  lineId: dialog.line.lineId,
                  reason: new FormData(e.currentTarget).get("reason"),
                });
              }}
            >
              <p>
                This invalidates the line’s current release and returns the
                order to preparation. The previous release stays in history.
              </p>
              <label className="field">
                <span>Reason for correction</span>
                <textarea name="reason" required maxLength={220} rows={3} />
              </label>
              <button className="button primary" disabled={busy}>
                {busy ? "Saving…" : "Reopen line"}
              </button>
            </form>
          ) : (
            <form
              className="stack"
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                void action("release", {
                  lineId: dialog.line.lineId,
                  batch: f.get("batch"),
                  ingredients: f.get("ingredients"),
                  specificationChecked: f.get("specificationChecked") === "on",
                  inscriptionChecked: f.get("inscriptionChecked") === "on",
                  finishChecked: f.get("finishChecked") === "on",
                });
              }}
            >
              <p className="exact-inscription">
                {order.lines.find((l) => l.id === dialog.line.lineId)
                  ?.inscription || "No inscription"}
              </p>
              <label className="field">
                <span>Batch reference</span>
                <input
                  name="batch"
                  maxLength={90}
                  defaultValue={dialog.line.batch}
                  required
                />
              </label>
              <label className="field">
                <span>Ingredient / lot usage notes</span>
                <textarea
                  name="ingredients"
                  maxLength={500}
                  defaultValue={dialog.line.ingredients}
                  rows={4}
                  required
                />
              </label>
              <p className="subtle">
                Record the actual ingredients and lot references used. Saving
                notes does not deduct inventory.
              </p>
              <fieldset className="production-checks">
                <legend>Maker quality confirmation</legend>
                <label>
                  <input type="checkbox" name="specificationChecked" required />
                  Flavour, weight, design and specifications match this
                  revision.
                </label>
                <label>
                  <input type="checkbox" name="inscriptionChecked" required />
                  The exact inscription is correct, including when none is
                  required.
                </label>
                <label>
                  <input type="checkbox" name="finishChecked" required />
                  Finish, accessories and the full line quantity are checked.
                </label>
              </fieldset>
              <button
                type="button"
                className="button secondary"
                disabled={busy}
                onClick={(e) => {
                  const f = new FormData(e.currentTarget.form!);
                  void action("progress", {
                    lineId: dialog.line.lineId,
                    batch: f.get("batch"),
                    ingredients: f.get("ingredients"),
                  });
                }}
              >
                <Save size={16} />
                {busy ? "Saving…" : "Save preparation notes"}
              </button>
              <button className="button primary" disabled={busy}>
                <Check size={17} />
                {busy ? "Saving…" : "Confirm checks & release line"}
              </button>
              <small className="subtle">
                You are recorded as the actual maker. All cakes on this line are
                released together.
              </small>
            </form>
          )}
        </Modal>
      )}
    </section>
  );
}
