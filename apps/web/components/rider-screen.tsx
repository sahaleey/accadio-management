"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { RiderCollectionForm } from "./collections-screen";
import { RiderExceptions } from "./delivery-exceptions";
import { DeliveryJourney } from "./delivery-journey";
import { HandoverPhotos } from "./handover-photos";
import { api, ApiError } from "../lib/api";
import {
  formatMoney,
  orderStatuses,
  type RiderDelivery,
} from "@accadio/contracts";
import { Modal, Notice } from "./ui";
const when = (v: string) =>
  new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Kolkata",
  }).format(new Date(v)) + " IST";
export function RiderScreen({ path }: { path: string }) {
  const id = path.startsWith("/rider/deliveries/")
    ? path.slice("/rider/deliveries/".length)
    : "";
  const [job, setJob] = useState<RiderDelivery | null>(null),
    [rows, setRows] = useState<{
      deliveries: Pick<
        RiderDelivery,
        | "id"
        | "number"
        | "status"
        | "dueAt"
        | "recipientName"
        | "fulfilmentBranch"
      >[];
      total: number;
    } | null>(null),
    [page, setPage] = useState(1),
    [status, setStatus] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(true),
    [form, setForm] = useState(false),
    [refresh, setRefresh] = useState(0);
  const retry = useRef<{ hash: string; id: string } | null>(null);
  useEffect(() => {
    let live = true;
    const safe = () =>
      document.visibilityState === "visible" &&
      !busy &&
      !form &&
      !document.querySelector('[role="dialog"]') &&
      !document.activeElement?.matches("input,textarea,select");
    const poll = async () => {
      if (!safe()) return;
      try {
        if (id) {
          const next = await api<RiderDelivery>("/deliveries/" + id);
          if (live && safe() && next.version !== job?.version) setJob(next);
        } else {
          const next = await api<typeof rows>(
            "/deliveries?" +
              new URLSearchParams({ page: String(page), status }),
          );
          if (live && safe()) setRows(next);
        }
      } catch (e) {
        if (live) {
          if (e instanceof ApiError && [403, 404].includes(e.status)) {
            setJob(null);
            setRows(null);
          }
          setError((e as Error).message);
        }
      }
    };
    const timer = setInterval(() => void poll(), 30000),
      visible = () => void poll();
    document.addEventListener("visibilitychange", visible);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [id, page, status, job?.version, busy, form]);
  useEffect(() => {
    let live = true;
    setLoading(true);
    setError("");
    (id
      ? api<RiderDelivery>("/deliveries/" + id)
      : api<typeof rows>(
          "/deliveries?" + new URLSearchParams({ page: String(page), status }),
        )
    )
      .then((d) => {
        if (live) {
          if (id) setJob(d as RiderDelivery);
          else setRows(d as typeof rows);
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
  }, [id, page, status, refresh]);
  async function accept(f: FormData) {
    if (!job || busy) return;
    setBusy(true);
    setError("");
    const data = {
        assignmentId: job.assignment.id,
        expectedVersion: job.version,
        receivedFrom: f.get("receivedFrom"),
        cakesChecked: f.get("cakesChecked") === "on",
        transportChecked: f.get("transportChecked") === "on",
        received: f.get("received") === "on",
      },
      hash = JSON.stringify(data);
    const requestId =
      retry.current?.hash === hash ? retry.current.id : crypto.randomUUID();
    retry.current = { hash, id: requestId };
    try {
      setJob(
        await api<RiderDelivery>(`/deliveries/${job.id}/custody`, "POST", {
          ...data,
          requestId,
        }),
      );
      setForm(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="section-heading">
        <div>
          <span className="eyebrow">YOUR ASSIGNED DELIVERIES</span>
          <h1>{id ? job?.number || "Delivery details" : "My deliveries"}</h1>
          <p>
            Confirm physical custody only after receiving the actual cakes and
            boxes.
          </p>
        </div>
        <button
          className="button secondary"
          disabled={busy}
          onClick={() => {
            if (form && !confirm("Discard this form and reload?")) return;
            setForm(false);
            setRefresh(refresh + 1);
          }}
        >
          Refresh deliveries
        </button>
      </div>
      {!form && <Notice message={error} />}
      {loading ? (
        <p role="status">Loading your deliveries…</p>
      ) : id ? (
        job && !error ? (
          <>
            <Link href="/rider/deliveries" className="back-link">
              Back to My deliveries
            </Link>
            <DeliveryJourney
              key={job.id + ":" + job.version}
              job={job}
              onUpdated={setJob}
            />
            <RiderExceptions
              key={"exceptions:" + job.id + ":" + job.version}
              job={job}
              onUpdated={setJob}
            />
            <section className="booking-section">
              <header>
                <div>
                  <h2>{orderStatuses[job.status]}</h2>
                  <p>
                    {job.brand} · {when(job.dueAt)}
                  </p>
                </div>
              </header>
              <div className="read-facts">
                <div>
                  <small>Recipient</small>
                  <strong>{job.recipientName}</strong>
                  <br />
                  <a href={"tel:" + job.recipientPhone}>{job.recipientPhone}</a>
                </div>
                <div>
                  <small>Delivery address</small>
                  <strong>{job.deliveryAddress}</strong>
                  <p>{job.landmark}</p>
                  {job.deliveryAddress && (
                    <a
                      className="button secondary rider-navigation"
                      href={
                        "https://maps.apple.com/directions?" +
                        new URLSearchParams({
                          destination: job.deliveryAddress,
                          mode: "driving",
                        })
                      }
                      target="_blank"
                      rel="noreferrer"
                    >
                      Open directions · Apple Maps
                    </a>
                  )}
                </div>
                <div>
                  <small>Vehicle</small>
                  <strong>{job.assignment.vehicle}</strong>
                </div>
                <div>
                  <small>Assigned by</small>
                  <strong>{job.assignment.assignerName}</strong>
                </div>
              </div>
              <HandoverPhotos photos={job.proofs} />
              {job.deliveryNotes && (
                <div className="read-note">
                  <strong>Delivery instructions</strong>
                  <p>{job.deliveryNotes}</p>
                </div>
              )}
              {job.lines.map((l) => (
                <div className="read-cake" key={l.id}>
                  <strong>
                    {l.flavour} · {l.weightLabel} × {l.quantity}
                  </strong>
                  <p>{l.packaging}</p>
                </div>
              ))}
              <div className="balance-strip">
                <div>
                  <small>Due at assignment</small>
                  <strong>
                    {formatMoney(job.assignment.collectiblePaise)}
                  </strong>
                </div>
                <div>
                  <small>Current customer due</small>
                  <strong>{formatMoney(job.currentDuePaise)}</strong>
                </div>
              </div>
              <p className="subtle">
                The current due reflects verified receipts. This handover does
                not record payment or a collection.
              </p>
              {job.status === "assigned" ? (
                <button
                  className="button primary"
                  onClick={() => {
                    setError("");
                    setForm(true);
                  }}
                >
                  Accept physical custody
                </button>
              ) : job.status === "returned" ? (
                <div className="production-ready">
                  <p>
                    <strong>Return inspection recorded.</strong>
                    <br />
                    {when(job.assignment.inspectedAt!)} · Inspected by{" "}
                    {job.assignment.inspectorName}
                  </p>
                </div>
              ) : job.assignment.custodyAt ? (
                <div className="production-ready">
                  <p>
                    <strong>Physical custody accepted.</strong>
                    <br />
                    {when(job.assignment.custodyAt!)} · Received from{" "}
                    {job.assignment.receivedFrom}
                    <br />
                    Follow your delivery progress above.
                  </p>
                </div>
              ) : (
                <p className="subtle">
                  No physical custody was accepted for this assignment.
                </p>
              )}
            </section>
            <RiderCollectionForm
              job={job}
              onRecorded={() => setRefresh((v) => v + 1)}
            />
          </>
        ) : null
      ) : (
        <section className="booking-section">
          <label className="field">
            <span>Delivery status</span>
            <select
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                setPage(1);
              }}
            >
              <option value="">All my assignments</option>
              <option value="assigned">Awaiting custody</option>
              <option value="picked_up">In my custody</option>
              <option value="out">On the way</option>
              <option value="arrived">Arrived</option>
              <option value="delivered">Delivered</option>
              <option value="failed">Delivery failed</option>
              <option value="return_pending">Return awaiting inspection</option>
              <option value="returned">Return inspected</option>
              <option value="completed">Fulfilment completed</option>
            </select>
          </label>
          {rows?.deliveries.map((d) => (
            <div className="read-cake" key={d.id}>
              <Link
                className="order-reference"
                href={"/rider/deliveries/" + d.id}
              >
                {d.number}
              </Link>
              <p>{d.recipientName}</p>
              <p>{when(d.dueAt)}</p>
              <span className="status-pill status-active">
                {orderStatuses[d.status]}
              </span>
            </div>
          ))}
          {!error && !rows?.deliveries.length && (
            <p>
              No deliveries match. Packing/Admin assigns independently verified
              orders to your individual account.
            </p>
          )}
          <div className="production-line-actions">
            <button
              className="button secondary"
              disabled={page === 1}
              onClick={() => setPage(page - 1)}
            >
              Previous
            </button>
            <span>
              Page {page} · {rows?.total || 0} deliveries
            </span>
            <button
              className="button secondary"
              disabled={page * 20 >= (rows?.total || 0)}
              onClick={() => setPage(page + 1)}
            >
              Next
            </button>
          </div>
        </section>
      )}
      {form && job && (
        <Modal
          title="Confirm physical cake handover"
          onClose={() => {
            if (!busy && confirm("Discard this handover form?")) setForm(false);
          }}
        >
          <Notice message={error} />
          <p>
            {job.number} · {job.lines.length} cake lines
          </p>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              void accept(new FormData(e.currentTarget));
            }}
          >
            <label className="field">
              <span>Employee handing over the cakes</span>
              <input name="receivedFrom" required maxLength={120} />
            </label>
            <fieldset className="production-checks">
              <legend>Your personal confirmation</legend>
              <label>
                <input type="checkbox" name="cakesChecked" required />
                Cake lines, quantities and boxes match this delivery.
              </label>
              <label>
                <input type="checkbox" name="transportChecked" required />
                Boxes are secure and transport is ready.
              </label>
              <label>
                <input type="checkbox" name="received" required />I have
                physically received the cakes and accept custody.
              </label>
            </fieldset>
            <button className="button primary" disabled={busy}>
              {busy ? "Saving…" : "Confirm physical receipt"}
            </button>
          </form>
        </Modal>
      )}
    </>
  );
}
