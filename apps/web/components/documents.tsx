"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Printer, FileText, QrCode, ArrowLeft } from "lucide-react";
import {
  formatMoney,
  orderTypes,
  safeDestination,
  type OrderDocument,
  type StaffSession,
  type OrderDetail,
} from "@accadio/contracts";
import { api } from "../lib/api";
import { Notice, BrandLogo } from "./ui";
const stamp = (s: string) =>
  new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Kolkata",
  }).format(new Date(s)) + " IST";
export function OrderDocuments({
  order,
  user,
}: {
  order: OrderDetail;
  user: StaffSession;
}) {
  if (!["owner", "admin", "packing"].includes(user.role)) return null;
  const verified =
    order.packing.checks.some(
      (c) => c.revision === order.revision && c.verifiedAt && !c.invalidatedAt,
    ) &&
    [
      "verified",
      "assigned",
      "picked_up",
      "out",
      "arrived",
      "delivered",
      "completed",
      "failed",
      "return_pending",
      "returned",
    ].includes(order.status);
  return (
    <section className="booking-section">
      <header>
        <FileText size={22} />
        <div>
          <span className="eyebrow">DOCUMENTS & HANDOVER</span>
          <h2>Ready for the next pair of hands.</h2>
          <p>
            Customer invoices and internal packing slips, with separate document
            numbers.
          </p>
        </div>
      </header>
      {verified ? (
        <>
          <div className="document-link-grid">
            {[
              ["invoice", "Customer invoice"],
              ["packing", "Internal packing slip"],
            ].map(([kind, label]) => (
              <article key={kind}>
                <h3>{label}</h3>
                <p className="subtle">
                  {kind === "invoice"
                    ? "Cake prices, totals and verified payment balance."
                    : "Specifications, batches, makers and staff handover QR. No prices."}
                </p>
                <div className="production-line-actions">
                  {["a4", "thermal"].map((format) => (
                    <Link
                      key={format}
                      target="_blank"
                      rel="noopener"
                      className="button secondary"
                      href={`/${user.role}/orders/${order.id}/documents/${kind}?format=${format}`}
                    >
                      <Printer size={16} />
                      {format === "a4" ? "A4" : "76 mm thermal"}
                    </Link>
                  ))}
                </div>
              </article>
            ))}
          </div>
          <p className="subtle">
            Scanning the packing-slip QR opens the order for an authorized
            employee. Custody must still be confirmed in the workspace.
          </p>
        </>
      ) : (
        <p className="read-note">
          Documents open after independent Packing verification of the current
          revision. Held or reopened work must be checked and verified again.
        </p>
      )}
    </section>
  );
}
export function HandoverPage({ id, user }: { id: string; user: StaffSession }) {
  const router = useRouter(),
    [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    api<{ path: string }>(`/orders/${id}/handover-link`)
      .then((r) => {
        if (live) router.replace(safeDestination(r.path, user));
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [id, user, router]);
  return (
    <main id="main" className="handover-entry">
      <QrCode size={34} />
      <h1>Staff handover</h1>
      {error ? (
        <>
          <Notice message={error} />
          <Link className="button secondary" href={user.homePath}>
            Return to my workspace
          </Link>
        </>
      ) : (
        <p role="status">Checking your account and opening this order…</p>
      )}
      <p className="subtle">
        Opening a handover link does not accept custody, confirm delivery or
        record payment.
      </p>
    </main>
  );
}
export function DocumentPage({
  id,
  kind,
  user,
}: {
  id: string;
  kind: "invoice" | "packing";
  user: StaffSession;
}) {
  const [data, setData] = useState<OrderDocument | null>(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [printing, setPrinting] = useState(false),
    [format, setFormat] = useState<"a4" | "thermal">("a4");
  const path = `/orders/${id}/documents/${kind}`;
  useEffect(() => {
    setFormat(
      new URLSearchParams(location.search).get("format") === "thermal"
        ? "thermal"
        : "a4",
    );
    let live = true;
    async function load() {
      try {
        const d = await api<OrderDocument>(path);
        if (live) {
          setData(d);
          setError("");
        }
      } catch (e) {
        if (live) {
          setData(null);
          setError((e as Error).message);
        }
      } finally {
        if (live) setLoading(false);
      }
    }
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 30000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [path]);
  async function print() {
    setPrinting(true);
    setError("");
    try {
      const d = await api<OrderDocument>(path);
      setData(d);
      await document.fonts.ready;
      await new Promise<void>((r) =>
        requestAnimationFrame(() => requestAnimationFrame(() => r())),
      );
      for (const img of Array.from(
        document.querySelectorAll<HTMLImageElement>(".document-sheet img"),
      ))
        await img.decode();
      window.print();
    } catch (e) {
      setData(null);
      setError((e as Error).message);
    } finally {
      setPrinting(false);
    }
  }
  return (
    <main id="main" className={"document-page document-" + format}>
      <style media="print">
        {format === "a4"
          ? "@page {size:A4;margin:12mm}"
          : "@page {size:auto;margin:0}"}
      </style>
      <div className="document-controls">
        <Link className="button secondary" href={`/${user.role}/orders/${id}`}>
          <ArrowLeft size={16} />
          Back to order
        </Link>
        <label className="field">
          <span>Paper layout</span>
          <select
            value={format}
            onChange={(e) => {
              const f = e.target.value as "a4" | "thermal";
              setFormat(f);
              history.replaceState(
                null,
                "",
                location.pathname + "?format=" + f,
              );
            }}
          >
            <option value="a4">A4</option>
            <option value="thermal">76 mm thermal</option>
          </select>
        </label>
        <button
          className="button primary"
          disabled={!data || printing}
          onClick={print}
        >
          <Printer size={17} />
          {printing ? "Checking document…" : "Print / Save as PDF"}
        </button>
        <p>
          Use the matching paper size in your printer settings. This view does
          not send a job to a printer automatically.
        </p>
      </div>
      <Notice message={error} />
      {loading ? (
        <p role="status">Checking the current Packing verification…</p>
      ) : !data ? (
        <div className="document-unavailable">
          <h1>Document unavailable</h1>
          <p>
            Return to the order and review its current verification and access.
          </p>
        </div>
      ) : (
        <article
          className="document-sheet"
          aria-label={
            data.kind === "invoice"
              ? "Customer invoice"
              : "Internal packing slip"
          }
        >
          <header className="document-heading">
            <div>
              <div className="document-identity">
                <BrandLogo ink />
                <span className="document-brand">{data.branch}</span>
              </div>
              <h1>
                {data.kind === "invoice"
                  ? "Customer Invoice"
                  : "Internal Packing Slip"}
              </h1>
              <p>Produced at {data.factory}</p>
            </div>
            <strong className="document-number">{data.number}</strong>
          </header>
          <dl className="document-facts">
            <div>
              <dt>Order</dt>
              <dd>{data.orderNumber}</dd>
            </div>
            <div>
              <dt>Revision</dt>
              <dd>{data.revision}</dd>
            </div>
            <div>
              <dt>Order type</dt>
              <dd>
                {orderTypes[data.orderType as keyof typeof orderTypes] ||
                  data.orderType}
              </dd>
            </div>
            <div>
              <dt>Due</dt>
              <dd>{stamp(data.dueAt)}</dd>
            </div>
            <div>
              <dt>Issued</dt>
              <dd>{stamp(data.issuedAt)}</dd>
            </div>
            <div>
              <dt>Packing verified</dt>
              <dd>{stamp(data.verifiedAt)}</dd>
            </div>
          </dl>
          {data.kind === "invoice" ? (
            <>
              <section className="document-recipient">
                <h2>Billed to</h2>
                <p>{data.customerName}</p>
                {data.customerPhone && <p>{data.customerPhone}</p>}
              </section>
              <table className="document-table">
                <thead>
                  <tr>
                    <th>Cake</th>
                    <th>Qty</th>
                    <th>Unit price</th>
                    <th>Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {data.lines.map((l, i) => (
                    <tr key={i}>
                      <td>
                        {l.flavour}
                        <small>{l.weight}</small>
                      </td>
                      <td>{l.quantity}</td>
                      <td>{formatMoney(l.unitPricePaise)}</td>
                      <td>{formatMoney(l.amountPaise)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <dl className="document-money">
                {[
                  ["Cake subtotal", data.money.subtotalPaise],
                  ["Delivery charge", data.money.deliveryChargePaise],
                  ["Discount", -data.money.discountPaise],
                  ["Order total", data.money.totalPaise],
                  ["Verified receipts", data.money.verifiedPaise],
                  [
                    "Reported payments awaiting verification",
                    data.money.pendingPaise,
                  ],
                  ["Balance due", data.money.duePaise],
                ].map(([name, value]) => (
                  <div key={String(name)}>
                    <dt>{name}</dt>
                    <dd>{formatMoney(value as number)}</dd>
                  </div>
                ))}
              </dl>
              <p className="document-footnote">
                Payment summary as of {stamp(data.generatedAt)}. Pending reports
                do not reduce the balance due. Fulfilment and payment are
                recorded separately.
              </p>
            </>
          ) : (
            <>
              <section className="document-recipient">
                <h2>Receiving details</h2>
                <p>{data.recipientName}</p>
                {data.recipientPhone && <p>{data.recipientPhone}</p>}
                {data.address && <p>{data.address}</p>}
                {data.landmark && <p>{data.landmark}</p>}
                {data.deliveryInstructions && (
                  <p>Delivery instructions: {data.deliveryInstructions}</p>
                )}
              </section>
              <table className="document-table">
                <thead>
                  <tr>
                    <th>Cake specifications</th>
                    <th>Qty</th>
                    <th>Batch / maker</th>
                  </tr>
                </thead>
                <tbody>
                  {data.lines.map((l, i) => (
                    <tr key={i}>
                      <td>
                        <strong>
                          {l.flavour} · {l.weight}
                        </strong>
                        {l.inscription && (
                          <small className="document-inscription">
                            Inscription: {l.inscription}
                          </small>
                        )}
                        {[l.shape, l.design, l.accessories, l.packaging]
                          .filter(Boolean)
                          .map((s, n) => (
                            <small key={n}>{s}</small>
                          ))}
                      </td>
                      <td>{l.quantity}</td>
                      <td>
                        {l.batch}
                        <small>{l.maker}</small>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <dl className="document-facts">
                <div>
                  <dt>Booked by</dt>
                  <dd>{data.bookedBy}</dd>
                </div>
                <div>
                  <dt>Prepared by</dt>
                  <dd>{data.preparedBy.join(", ")}</dd>
                </div>
                <div>
                  <dt>Packed by</dt>
                  <dd>{data.packedBy}</dd>
                </div>
                <div>
                  <dt>Verified by</dt>
                  <dd>{data.verifiedBy}</dd>
                </div>
                <div>
                  <dt>Assigned rider</dt>
                  <dd>{data.rider || "Not assigned"}</dd>
                </div>
                <div>
                  <dt>Custody accepted by</dt>
                  <dd>
                    {data.custodyAcceptedBy
                      ? data.custodyAcceptedBy + " · " + stamp(data.custodyAt!)
                      : "Not accepted"}
                  </dd>
                </div>
              </dl>
              <section className="document-qr">
                <img
                  src={data.qrSvgDataUrl}
                  width={210}
                  height={210}
                  alt="Staff handover QR code"
                />
                <div>
                  <h2>Staff handover</h2>
                  <p>Scan to open the current order after sign-in.</p>
                  <p>
                    Check the order and confirm physical receipt in the
                    workspace. Scanning alone does not transfer custody.
                  </p>
                  <small className="document-handover-url">
                    {data.handoverUrl}
                  </small>
                </div>
              </section>
            </>
          )}
          <footer className="document-footer">
            {data.number} · {data.orderNumber} · revision {data.revision}
            <br />
            Generated {stamp(data.generatedAt)}. Check the current revision in
            the workspace before handover.
          </footer>
        </article>
      )}
    </main>
  );
}
