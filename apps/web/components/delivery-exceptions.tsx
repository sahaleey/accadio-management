"use client";
import { useRef, useState } from "react";
import { TriangleAlert, RotateCcw, PackageCheck } from "lucide-react";
import {
  type DispatchAssignment,
  type RiderDelivery,
  type OrderDetail,
} from "@accadio/contracts";
import { api } from "../lib/api";
import { Modal, Notice } from "./ui";
const categories = {
  customer_unavailable: "Customer unavailable",
  address_issue: "Address or contact issue",
  transport_issue: "Vehicle / transport issue",
  damaged_goods: "Damaged goods",
  location_issue: "GPS / location problem",
  other: "Other",
};
const at = (v: string | null) =>
  v
    ? new Intl.DateTimeFormat("en-IN", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "Asia/Kolkata",
      }).format(new Date(v)) + " IST"
    : "";
export function ExceptionEvidence({
  assignment: a,
}: {
  assignment: DispatchAssignment;
}) {
  if (!a.failureAt) return null;
  return (
    <div className="exception-evidence">
      <strong>
        Delivery exception ·{" "}
        {categories[a.failureCategory as keyof typeof categories] ||
          a.failureCategory}
      </strong>
      <p>{a.failureReason}</p>
      <small>
        Reported by {a.riderName} · {at(a.failureAt)}
      </small>
      {a.returnRequestedAt && (
        <>
          <p>
            <b>Return requested:</b> {a.returnReason}
          </p>
          <small>{at(a.returnRequestedAt)}</small>
        </>
      )}
      {a.inspectedAt && (
        <>
          <p>
            <b>Inspected by {a.inspectorName}:</b> {a.returnCondition}
          </p>
          <p>{a.inspectionNotes}</p>
          <small>{at(a.inspectedAt)}</small>
        </>
      )}
    </div>
  );
}
export function RiderExceptions({
  job,
  onUpdated,
}: {
  job: RiderDelivery;
  onUpdated: (j: RiderDelivery) => void;
}) {
  const [form, setForm] = useState<"fail" | "request_return" | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const retry = useRef<{ hash: string; id: string } | null>(null);
  const a = job.assignment;
  async function send(f: FormData) {
    if (!form || busy) return;
    setBusy(true);
    setError("");
    const data = {
        expectedVersion: job.version,
        assignmentId: a.id,
        action: form,
        reason: f.get("reason"),
        ...(form === "fail" ? { category: f.get("category") } : {}),
      },
      hash = JSON.stringify(data);
    const requestId =
      retry.current?.hash === hash ? retry.current.id : crypto.randomUUID();
    retry.current = { hash, id: requestId };
    try {
      onUpdated(
        await api<RiderDelivery>(`/deliveries/${job.id}/exception`, "POST", {
          ...data,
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
  return (
    <section className="booking-section exception-panel">
      <header>
        <span className="section-symbol">
          <TriangleAlert size={20} />
        </span>
        <div>
          <h2>Delivery help & returns</h2>
          <p>
            Record what happened. Keep responsibility and physical handover
            clear.
          </p>
        </div>
      </header>
      <ExceptionEvidence assignment={a} />
      {job.status === "failed" && (
        <p>
          {a.custodyAt
            ? "You still have custody. Request a return, then hand the goods to Packing for inspection."
            : "You have not accepted custody. Contact Packing/Admin for reassignment or withdrawal."}
        </p>
      )}
      {job.status === "return_pending" && (
        <p>
          Return requested. You retain responsibility until Packing/Admin
          inspects the returned goods.
        </p>
      )}
      {job.status === "returned" && (
        <p>
          Return inspected. No refund, inventory movement or cash settlement was
          created.
        </p>
      )}
      <div className="production-line-actions">
        {["assigned", "picked_up", "out", "arrived"].includes(job.status) && (
          <button
            className="button secondary"
            onClick={() => {
              setError("");
              setForm("fail");
            }}
          >
            <TriangleAlert size={16} />
            Report delivery problem
          </button>
        )}
        {job.status === "failed" && a.custodyAt && (
          <button
            className="button primary"
            onClick={() => {
              setError("");
              setForm("request_return");
            }}
          >
            <RotateCcw size={16} />
            Request return inspection
          </button>
        )}
      </div>
      {form && (
        <Modal
          title={
            form === "fail"
              ? "Report a delivery problem"
              : "Request return inspection"
          }
          onClose={() => {
            if (!busy && confirm("Discard this exception form?")) setForm(null);
          }}
        >
          <Notice message={error} />
          <p className="subtle">
            {job.number} · No fresh GPS fix is required to report this problem.
          </p>
          {error.includes("Reload") && (
            <p>
              Close this form and use Refresh deliveries to review the latest
              state.
            </p>
          )}
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              void send(new FormData(e.currentTarget));
            }}
          >
            {form === "fail" && (
              <label className="field">
                <span>Problem category</span>
                <select name="category" required defaultValue="">
                  <option value="" disabled>
                    Choose what happened
                  </option>
                  {Object.entries(categories).map(([k, v]) => (
                    <option value={k} key={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="field">
              <span>
                {form === "fail" ? "What happened?" : "Reason for returning"}
              </span>
              <textarea name="reason" required maxLength={500} rows={4} />
            </label>
            <p className="subtle">
              {form === "fail"
                ? "Reporting failure blocks normal delivery confirmation and invalidates any handover code."
                : "Requesting a return does not confirm that Packing has received it."}
            </p>
            <button className="button primary" disabled={busy}>
              {busy
                ? "Saving…"
                : form === "fail"
                  ? "Confirm delivery problem"
                  : "Confirm return request"}
            </button>
          </form>
        </Modal>
      )}
    </section>
  );
}
export function StaffReturn({
  order,
  onUpdated,
}: {
  order: OrderDetail;
  onUpdated: (o: OrderDetail) => void;
}) {
  const a = order.dispatch.find((d) => !d.endedAt);
  const [open, setOpen] = useState(false),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const retry = useRef<{ hash: string; id: string } | null>(null);
  if (!a || !a.failureAt) return null;
  async function send(f: FormData) {
    if (!a || busy) return;
    setBusy(true);
    setError("");
    const data = {
        expectedVersion: order.version,
        assignmentId: a.id,
        condition: f.get("condition"),
        notes: f.get("notes"),
        inspected: f.get("inspected") === "on",
      },
      hash = JSON.stringify(data);
    const requestId =
      retry.current?.hash === hash ? retry.current.id : crypto.randomUUID();
    retry.current = { hash, id: requestId };
    try {
      onUpdated(
        await api<OrderDetail>(
          `/orders/${order.id}/dispatch/inspect-return`,
          "POST",
          { ...data, requestId },
        ),
      );
      setOpen(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="booking-section packing-panel exception-panel">
      <header>
        <span className="section-symbol">
          <RotateCcw size={20} />
        </span>
        <div>
          <h2>Delivery exception & return</h2>
          <p>
            Record the physical inspection separately from money and inventory.
          </p>
        </div>
      </header>
      <ExceptionEvidence assignment={a} />
      {order.status === "failed" && (
        <p>
          {a.custodyAt
            ? "Rider retains custody. Await the rider’s return request."
            : "No rider custody was accepted. Reassign or withdraw in Dispatch."}
        </p>
      )}
      {order.status === "return_pending" && (
        <>
          <p>
            Inspect the actual returned goods and record any damage or missing
            items before confirming.
          </p>
          <button
            className="button primary"
            onClick={() => {
              setError("");
              setOpen(true);
            }}
          >
            <PackageCheck size={17} />
            Inspect returned goods
          </button>
        </>
      )}
      {order.status === "returned" && (
        <p>
          Inspection recorded. Redelivery, refunds, disposal and stock
          adjustments require a separate follow-up workflow.
        </p>
      )}
      {open && (
        <Modal
          title="Inspect returned goods"
          onClose={() => {
            if (!busy && confirm("Discard this inspection form?"))
              setOpen(false);
          }}
        >
          <Notice message={error} />
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              void send(new FormData(e.currentTarget));
            }}
          >
            <label className="field">
              <span>Observed return condition</span>
              <select name="condition" required defaultValue="">
                <option value="" disabled>
                  Choose observed condition
                </option>
                <option value="intact">Intact — goods returned</option>
                <option value="damaged">Damaged goods returned</option>
                <option value="partial">Partial — some goods missing</option>
                <option value="none">
                  No goods received — record the discrepancy
                </option>
              </select>
            </label>
            <label className="field">
              <span>Inspection notes / missing goods</span>
              <textarea name="notes" required maxLength={500} rows={4} />
            </label>
            <fieldset className="production-checks">
              <legend>Physical inspection</legend>
              <label>
                <input type="checkbox" name="inspected" required />I inspected
                the returned goods and accurately recorded their condition and
                any missing items.
              </label>
            </fieldset>
            <p className="subtle">
              No automatic refund, stock credit or settlement will be recorded.
            </p>
            <button className="button primary" disabled={busy}>
              {busy ? "Saving…" : "Confirm return inspection"}
            </button>
          </form>
        </Modal>
      )}
    </section>
  );
}
