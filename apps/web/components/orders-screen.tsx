"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Plus,
  Search,
  ClipboardList,
  ChevronLeft,
  ChevronUp,
  ChevronDown,
  Trash2,
  Save,
  Send,
  RefreshCw,
  ImagePlus,
  Wallet,
  Check,
  Clock,
  Package,
} from "lucide-react";
import {
  emptyBooking,
  newCakeLine,
  bookingTotal,
  submissionErrors,
  rupeesToPaise,
  formatMoney,
  orderTypes,
  orderStatuses,
  paymentMethods,
  type BookingDraft,
  type CakeLine,
  type OrderDetail,
  type OrderSummary,
  type Scope,
  type StaffSession,
  type PaymentMethod,
  type DuplicateOrder,
} from "@accadio/contracts";
import { api, ApiError } from "../lib/api";
import { Modal, Notice, Submit } from "./ui";
import { OrderDocuments } from "./documents";
import { AmendmentsPanel } from "./amendments-panel";
import { HandoverPhotos } from "./handover-photos";
import { ProductionPanel } from "./production-panel";
import { PackingPanel } from "./packing-panel";
import { FulfilmentPanel } from "./fulfilment-panel";
import { StaffReturn } from "./delivery-exceptions";
import { DispatchPanel } from "./dispatch-panel";

type Options = { scopes: Scope[]; canWrite: boolean; assetsEnabled: boolean };
const dateTime = (value: string | null) =>
  value
    ? new Intl.DateTimeFormat("en-IN", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "Asia/Kolkata",
      }).format(new Date(value)) + " IST"
    : "Not scheduled";
export function OrdersScreen({
  user,
  path,
}: {
  user: StaffSession;
  path: string;
}) {
  const base = "/" + user.role + "/orders";
  return path === base ? (
    <OrderList user={user} base={base} />
  ) : (
    <OrderPage
      key={path}
      user={user}
      base={base}
      id={path.slice(base.length + 1)}
    />
  );
}
function OrderList({ user, base }: { user: StaffSession; base: string }) {
  const [options, setOptions] = useState<Options | null>(null),
    [rows, setRows] = useState<{
      orders: OrderSummary[];
      total: number;
      pageSize: number;
    } | null>(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [page, setPage] = useState(1),
    [refresh, setRefresh] = useState(0);
  const [filters, setFilters] = useState({
      q: "",
      status: "",
      myWork: "",
      type: "",
      weight: "",
      dueBy: "",
      brandId: "",
      bookingBranchId: "",
      fulfilmentBranchId: "",
      from: "",
      until: "",
    }),
    [applied, setApplied] = useState(filters);
  useEffect(() => {
    let live = true;
    let sequence = 0;
    async function load(quiet = false) {
      const request = ++sequence;
      if (!quiet) setLoading(true);
      Promise.all([
        api<Options>("/orders/options"),
        api<typeof rows>(
          "/orders?" + new URLSearchParams({ ...applied, page: String(page) }),
        ),
      ])
        .then(([nextOptions, result]) => {
          if (live && request === sequence) {
            setOptions(nextOptions);
            setRows(result);
            setError("");
          }
        })
        .catch((e) => {
          if (live && request === sequence) {
            setRows(null);
            setError(e.message);
          }
        })
        .finally(() => {
          if (live && request === sequence) setLoading(false);
        });
    }
    void load();
    const poll = () => {
      if (
        document.visibilityState === "visible" &&
        !document.querySelector('[role="dialog"]')
      )
        void load(true);
    };
    const timer = setInterval(poll, 30000);
    document.addEventListener("visibilitychange", poll);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [
    applied,
    page,
    refresh,
    user.id,
    user.role,
    user.scopes
      .map((s) => s.brandId + ":" + s.branchId)
      .sort()
      .join("|"),
  ]);
  return (
    <>
      <div className="section-heading">
        <div>
          <span className="eyebrow">
            {user.role === "production"
              ? "KITCHEN HANDOVER"
              : "BOOKINGS & SPECIFICATIONS"}
          </span>
          <h1>
            {user.role === "production"
              ? "The next thing to make."
              : "Every order starts here."}
          </h1>
          <p>
            {user.role === "production"
              ? "Accept work, prepare each cake, and release every line with care."
              : "Book thoughtfully. Review every detail. Keep the handover clear."}
          </p>
        </div>
        {options?.canWrite && (
          <Link className="button primary" href={base + "/new"}>
            <Plus size={18} /> New order
          </Link>
        )}
      </div>
      <section className="team-panel order-list-panel">
        {user.role === "production" && (
          <div className="read-note">
            <button
              className="button secondary"
              onClick={() => {
                const next = { ...filters, type: "branch" };
                setFilters(next);
                setApplied(next);
                setPage(1);
              }}
            >
              Branch production sheet
            </button>
          </div>
        )}
        <div className="team-toolbar">
          <div className="table-title">
            <ClipboardList size={20} />
            <h2>
              {user.role === "production"
                ? "Production queue"
                : "Order records"}
            </h2>
            {rows && <span className="count-badge">{rows.total}</span>}
          </div>
          <button
            className="icon-button"
            aria-label="Refresh orders"
            onClick={() => setRefresh(refresh + 1)}
          >
            <RefreshCw size={18} />
          </button>
        </div>
        <form
          className="order-filters"
          onSubmit={(e) => {
            e.preventDefault();
            setPage(1);
            setApplied({ ...filters });
          }}
        >
          <label className="field filter-search">
            <span>Search</span>
            <input
              aria-label="Search orders"
              value={filters.q}
              onChange={(e) => setFilters({ ...filters, q: e.target.value })}
              placeholder={
                user.role === "production"
                  ? "Order number or flavour"
                  : "Order number, customer or flavour"
              }
            />
          </label>
          {
            <label className="field">
              <span>Status</span>
              <select
                aria-label="Status"
                value={filters.status}
                onChange={(e) =>
                  setFilters({ ...filters, status: e.target.value })
                }
              >
                <option value="">All statuses</option>
                {Object.entries(orderStatuses)
                  .filter(
                    ([id]) => user.role !== "production" || id !== "draft",
                  )
                  .map(([id, label]) => (
                    <option value={id} key={id}>
                      {label}
                    </option>
                  ))}
              </select>
            </label>
          }
          {user.role === "production" && (
            <label className="field">
              <span>Assignment</span>
              <select
                aria-label="Assignment"
                value={filters.myWork}
                onChange={(e) =>
                  setFilters({ ...filters, myWork: e.target.value })
                }
              >
                <option value="">All work</option>
                <option value="1">My unfinished work</option>
              </select>
            </label>
          )}
          <label className="field">
            <span>Receiving branch</span>
            <select
              aria-label="Order receiving branch"
              value={filters.brandId}
              onChange={(e) =>
                setFilters({ ...filters, brandId: e.target.value })
              }
            >
              <option value="">All my branches</option>
              {options?.scopes
                .filter((s) => s.kind === "branch")
                .map((s) => (
                  <option key={s.brandId} value={s.brandId}>
                    {s.brand}
                  </option>
                ))}
            </select>
          </label>
          <label className="field">
            <span>Order type</span>
            <select
              aria-label="Order type filter"
              value={filters.type}
              onChange={(e) => setFilters({ ...filters, type: e.target.value })}
            >
              <option value="">All types</option>
              {Object.entries(orderTypes).map(([v, label]) => (
                <option value={v} key={v}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Cake weight (exact label)</span>
            <input
              aria-label="Cake weight filter"
              value={filters.weight}
              maxLength={35}
              placeholder="e.g. 1 kg"
              onChange={(e) =>
                setFilters({ ...filters, weight: e.target.value })
              }
            />
          </label>
          <label className="field">
            <span>Due by time (IST)</span>
            <input
              aria-label="Due by time filter"
              type="time"
              value={filters.dueBy}
              onChange={(e) =>
                setFilters({ ...filters, dueBy: e.target.value })
              }
            />
          </label>
          {(["from", "until"] as const).map((key) => (
            <label className="field" key={key}>
              <span>{key === "from" ? "Due from" : "Due through"}</span>
              <input
                type="date"
                value={filters[key]}
                onChange={(e) =>
                  setFilters({ ...filters, [key]: e.target.value })
                }
              />
            </label>
          ))}
          <div className="filter-actions">
            <span className="subtle">
              Visible queues refresh every 30 seconds.
            </span>
            <button className="button secondary" type="submit">
              <Search size={16} /> Apply
            </button>
            <button
              className="text-button"
              type="button"
              onClick={() => {
                const empty = {
                  q: "",
                  status: "",
                  myWork: "",
                  type: "",
                  weight: "",
                  dueBy: "",
                  brandId: "",
                  bookingBranchId: "",
                  fulfilmentBranchId: "",
                  from: "",
                  until: "",
                };
                setFilters(empty);
                setApplied(empty);
                setPage(1);
              }}
            >
              Clear
            </button>
          </div>
        </form>
        <Notice message={error} />
        {loading ? (
          <div className="table-loading" role="status">
            Loading order records…
          </div>
        ) : error ? (
          <div className="empty-state">
            <h3>Order records could not be loaded.</h3>
            <button
              className="button secondary"
              onClick={() => setRefresh(refresh + 1)}
            >
              Try again
            </button>
          </div>
        ) : rows?.orders.length ? (
          <>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Order</th>
                    <th>
                      {user.role === "production"
                        ? "Specifications"
                        : "Customer"}
                    </th>
                    <th>Due in IST</th>
                    <th>Status</th>
                    {user.role !== "production" && <th>Order total</th>}
                  </tr>
                </thead>
                <tbody>
                  {rows.orders.map((order) => (
                    <tr key={order.id}>
                      <td>
                        <Link
                          className="order-reference"
                          href={base + "/" + order.id}
                        >
                          {order.number}
                        </Link>
                        <small className="cell-note">
                          {orderTypes[order.type]}
                        </small>
                      </td>
                      <td>
                        <strong className="cell-name">
                          {user.role === "production"
                            ? `${order.lineCount} cake ${order.lineCount === 1 ? "line" : "lines"}`
                            : order.customerName || "Customer to be added"}
                        </strong>
                        <small className="cell-note">ACCADIO</small>
                      </td>
                      <td>
                        <span className="due-stamp">
                          {dateTime(order.dueAt)}
                        </span>
                      </td>
                      <td>
                        <span
                          className={
                            "status-pill status-" +
                            (order.status === "draft"
                              ? "pending_setup"
                              : "active")
                          }
                        >
                          {orderStatuses[order.status]}
                        </span>
                        {order.status !== "draft" && (
                          <small className="cell-note">
                            {order.releasedCount} / {order.lineCount} lines
                            released
                          </small>
                        )}
                      </td>
                      {user.role !== "production" && (
                        <td className="money-cell">
                          {formatMoney(order.total)}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="table-footer">
              <span>
                Showing {(page - 1) * 20 + 1}–{Math.min(page * 20, rows.total)}{" "}
                of {rows.total} orders
              </span>
              <div>
                <button disabled={page === 1} onClick={() => setPage(page - 1)}>
                  Previous
                </button>
                <span>Page {page}</span>
                <button
                  disabled={page * 20 >= rows.total}
                  onClick={() => setPage(page + 1)}
                >
                  Next
                </button>
              </div>
            </div>
          </>
        ) : (
          <div className="empty-state">
            <ClipboardList size={30} />
            <h3>
              {applied.q || applied.status || applied.brandId
                ? "No matching orders"
                : "A clear start."}
            </h3>
            <p>
              {user.role === "production"
                ? "Submitted work will appear here when a booking is ready."
                : "Create a booking or adjust the filters to find an existing order."}
            </p>
            {options?.canWrite && (
              <Link className="button secondary" href={base + "/new"}>
                Book the first order
              </Link>
            )}
          </div>
        )}
      </section>
    </>
  );
}
function MoneyField({
  label,
  value,
  onChange,
  max = 100000000,
  error,
  name,
}: {
  label: string;
  value: number | null;
  onChange: (value: number | null) => void;
  max?: number;
  error?: string;
  name: string;
}) {
  const [raw, setRaw] = useState(value === null ? "" : String(value / 100));
  useEffect(() => {
    setRaw(value === null ? "" : String(value / 100));
  }, [value]);
  return (
    <label className="field" htmlFor={"booking-" + name}>
      <span>{label} (₹)</span>
      <input
        id={"booking-" + name}
        name={name}
        inputMode="decimal"
        value={raw}
        onChange={(e) => {
          setRaw(e.target.value);
          try {
            const next = rupeesToPaise(e.target.value);
            if (next !== null && next > max)
              throw new Error("This amount exceeds the allowed limit.");
            e.target.setCustomValidity("");
            onChange(next);
          } catch (error) {
            e.target.setCustomValidity((error as Error).message);
          }
        }}
      />
      {error && <small className="field-error">{error}</small>}
    </label>
  );
}
function OrderPage({
  user,
  base,
  id,
}: {
  user: StaffSession;
  base: string;
  id: string;
}) {
  const router = useRouter(),
    isNew = id === "new";
  const [options, setOptions] = useState<Options | null>(null),
    [order, setOrder] = useState<OrderDetail | null>(null),
    [draft, setDraft] = useState<BookingDraft>(emptyBooking),
    [saved, setSaved] = useState(""),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [success, setSuccess] = useState(""),
    [busy, setBusy] = useState(false),
    [fields, setFields] = useState<Record<string, string[]>>({});
  const [review, setReview] = useState(false),
    [duplicate, setDuplicate] = useState<{
      kind: "save" | "submit";
      matches: DuplicateOrder[];
    } | null>(null),
    [duplicateReason, setDuplicateReason] = useState(""),
    [receiptDialog, setReceiptDialog] = useState(false),
    [rejectId, setRejectId] = useState<string | null>(null),
    [upload, setUpload] = useState<File | null>(null);
  const formRef = useRef<HTMLFormElement>(null),
    retry = useRef(new Map<string, { fingerprint: string; id: string }>()),
    dirtyRef = useRef(false);
  const dirty =
    options?.canWrite &&
    (!order || order.status === "draft") &&
    JSON.stringify(draft) !== saved;
  dirtyRef.current = !!dirty;
  const editing = !!options?.canWrite && (!order || order.status === "draft");
  const canAttach =
    !!options?.canWrite &&
    !!order &&
    ["draft", "submitted"].includes(order.status);
  function requestId(key: string, payload: unknown) {
    const fingerprint = JSON.stringify(payload),
      previous = retry.current.get(key);
    if (previous?.fingerprint === fingerprint) return previous.id;
    const value = crypto.randomUUID();
    retry.current.set(key, { fingerprint, id: value });
    return value;
  }
  function useOrder(next: OrderDetail) {
    setOrder(next);
    if (next.booking) {
      setDraft(next.booking);
      setSaved(JSON.stringify(next.booking));
    }
    dirtyRef.current = false;
  }
  async function load() {
    setLoading(true);
    setError("");
    try {
      const access = await api<Options>("/orders/options");
      setOptions(access);
      if (!isNew) {
        useOrder(await api<OrderDetail>("/orders/" + id));
      } else {
        const first = access.scopes[0],
          initial = {
            ...emptyBooking(),
            brandId: first?.brandId || "",
            bookingBranchId: first?.branchId || "",
            fulfilmentBranchId:
              access.scopes.find(
                (s) => s.brandId === first?.brandId && s.kind === "factory",
              )?.branchId ||
              first?.branchId ||
              "",
            lines: [newCakeLine()],
          };
        setDraft(initial);
        setSaved(JSON.stringify(initial));
      }
    } catch (e) {
      if (e instanceof ApiError && [403, 404].includes(e.status))
        setOrder(null);
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void load();
  }, [
    id,
    user.id,
    user.role,
    user.scopes
      .map((s) => s.brandId + ":" + s.branchId)
      .sort()
      .join("|"),
  ]);
  useEffect(() => {
    if (isNew || !order) return;
    let live = true;
    const safe = () =>
      document.visibilityState === "visible" &&
      !dirtyRef.current &&
      !busy &&
      !upload &&
      !document.querySelector('[role="dialog"]') &&
      !document.activeElement?.matches("input,textarea,select");
    const poll = async () => {
      if (!safe()) return;
      try {
        const next = await api<OrderDetail>("/orders/" + id);
        if (live && safe() && next.version !== order.version) useOrder(next);
      } catch (e) {
        if (live) {
          if (e instanceof ApiError && [403, 404].includes(e.status))
            setOrder(null);
          setError((e as Error).message);
        }
      }
    };
    const timer = setInterval(() => void poll(), 30000);
    const visible = () => void poll();
    document.addEventListener("visibilitychange", visible);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [id, order?.version, busy, upload, isNew]);
  useEffect(() => {
    const unload = (e: BeforeUnloadEvent) => {
      if (dirtyRef.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    const leave = (event: MouseEvent) => {
      const anchor = (event.target as Element)?.closest("a");
      if (
        !dirtyRef.current ||
        !anchor ||
        anchor.target === "_blank" ||
        anchor.hasAttribute("download")
      )
        return;
      const destination = new URL(anchor.href, location.href);
      if (
        destination.origin === location.origin &&
        destination.pathname === location.pathname
      )
        return;
      if (
        !window.confirm(
          "Leave this booking? Changes since your last successful save will be lost.",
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
  }, []);
  function change<K extends keyof BookingDraft>(
    key: K,
    value: BookingDraft[K],
  ) {
    setDraft((previous) => ({ ...previous, [key]: value }));
    setFields((previous) => {
      const next = { ...previous };
      delete next[key];
      if (key === "lines")
        for (const name of Object.keys(next))
          if (name.startsWith("lines.")) delete next[name];
      return next;
    });
    setSuccess("");
  }
  function changeLine(
    index: number,
    key: keyof CakeLine,
    value: string | number | null,
  ) {
    change(
      "lines",
      draft.lines.map((line, i) =>
        i === index ? { ...line, [key]: value } : line,
      ),
    );
    setFields((previous) => {
      const next = { ...previous };
      delete next[`lines.${index}.${key}`];
      return next;
    });
  }
  function field(
    key: keyof BookingDraft,
    label: string,
    max = 350,
    type = "text",
  ) {
    return (
      <label className="field" htmlFor={"booking-" + key}>
        <span>{label}</span>
        <input
          id={"booking-" + key}
          name={key}
          type={type}
          maxLength={max}
          value={String(draft[key])}
          onChange={(e) => change(key, e.target.value as never)}
          aria-invalid={!!fields[key]}
        />
        {fields[key] && <small className="field-error">{fields[key][0]}</small>}
      </label>
    );
  }
  function note(
    key: "productionNotes" | "deliveryNotes" | "internalNotes",
    label: string,
  ) {
    return (
      <label className="field" htmlFor={"booking-" + key}>
        <span>{label}</span>
        <textarea
          id={"booking-" + key}
          maxLength={350}
          rows={3}
          value={draft[key]}
          onChange={(e) => change(key, e.target.value)}
        />
      </label>
    );
  }
  async function perform(kind: "save" | "submit", reason = "") {
    if (!formRef.current?.reportValidity()) return;
    if (kind === "submit") {
      const errors = submissionErrors(draft);
      setFields(errors);
      if (Object.keys(errors).length) {
        setReview(false);
        setError("Complete the highlighted details before submitting.");
        document.getElementById("booking-" + Object.keys(errors)[0])?.focus();
        return;
      }
    }
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      let current = order;
      if (!current || dirtyRef.current || kind === "save") {
        const payload = {
          draft,
          duplicateReason: reason,
          ...(current ? { expectedVersion: current.version } : {}),
        };
        current = await api<OrderDetail>(
          current ? "/orders/" + current.id + "/draft" : "/orders",
          current ? "PUT" : "POST",
          { ...payload, requestId: requestId("save", payload) },
        );
        useOrder(current);
      }
      if (kind === "submit") {
        const payload = {
          expectedVersion: current.version,
          duplicateReason: reason,
        };
        current = await api<OrderDetail>(
          "/orders/" + current.id + "/submit",
          "POST",
          { ...payload, requestId: requestId("submit", payload) },
        );
        useOrder(current);
        setReview(false);
      }
      setDuplicate(null);
      setSuccess(
        kind === "submit"
          ? "Order submitted. Production can now review its specifications."
          : "Draft saved.",
      );
      if (isNew) router.replace(base + "/" + current.id);
    } catch (e) {
      const failure = e as ApiError;
      setError(failure.message);
      if (failure.fieldErrors) setFields(failure.fieldErrors);
      if (failure.code === "DUPLICATE_REVIEW") {
        setReview(false);
        setDuplicate({
          kind,
          matches: (failure.details.duplicates || []) as DuplicateOrder[],
        });
      } else setReview(false);
    } finally {
      setBusy(false);
    }
  }
  async function action(
    key: string,
    url: string,
    payload: Record<string, unknown>,
    after?: () => void,
  ) {
    if (!order) return;
    setBusy(true);
    setError("");
    try {
      const data = { expectedVersion: order.version, ...payload };
      const next = await api<OrderDetail>(url, "POST", {
        ...data,
        requestId: requestId(key, data),
      });
      useOrder(next);
      setSuccess("Order updated.");
      after?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function attach() {
    if (!order || !upload) return;
    setError("");
    if (upload.size > 3145728) {
      setError("Choose an image up to 3 MB.");
      return;
    }
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1]);
      reader.onerror = () => reject(new Error("Could not read this image."));
      reader.readAsDataURL(upload);
    }).catch((e) => {
      setError(e.message);
      return null;
    });
    if (data)
      await action(
        "upload",
        "/orders/" + order.id + "/assets",
        { mime: upload.type, data },
        () => setUpload(null),
      );
  }
  if (loading)
    return (
      <div className="table-loading" role="status">
        Opening the booking…
      </div>
    );
  if (!options || (!isNew && !order))
    return (
      <>
        <Notice message={error || "Order not found."} />
        <button
          className="button secondary"
          onClick={() => {
            void load();
          }}
        >
          Try again
        </button>
        <Link className="text-button" href={base}>
          Back to orders
        </Link>
      </>
    );
  const branches = options.scopes.filter((s) => s.brandId === draft.brandId),
    total = bookingTotal(draft);
  const errors = Object.entries(fields),
    production = user.role === "production";
  return (
    <>
      <Link className="back-link" href={base}>
        <ChevronLeft size={17} /> Back to{" "}
        {production ? "Production queue" : "orders"}
      </Link>
      <div className="section-heading order-page-heading">
        <div>
          <span className="eyebrow">
            {isNew
              ? "A NEW BEGINNING"
              : order?.status !== "draft"
                ? "PRODUCTION WORKFLOW"
                : "BOOKING IN PROGRESS"}
          </span>
          <h1>{isNew ? "Let’s make it special." : order?.number}</h1>
          <p>
            {isNew
              ? "Start with what you know. Save a draft and complete the details when ready."
              : `${orderTypes[order!.type]} · ${order!.brand}`}
          </p>
        </div>
        {order && (
          <span
            className={
              "status-pill status-" +
              (order.status === "draft" ? "pending_setup" : "active")
            }
          >
            {orderStatuses[order.status]} · Revision {order.revision}
          </span>
        )}
      </div>
      <Notice message={error} />
      <Notice message={success} success />
      {error.includes("Reload") && (
        <button
          className="button secondary"
          onClick={() => {
            if (
              !dirtyRef.current ||
              confirm(
                "Reload the latest saved version and discard your unsaved edits?",
              )
            )
              void load();
          }}
        >
          <RefreshCw size={16} /> Reload saved order
        </button>
      )}
      {editing ? (
        <form
          ref={formRef}
          className="booking-layout"
          onSubmit={(e) => {
            e.preventDefault();
            void perform("save");
          }}
        >
          <div className="booking-sections">
            {errors.length > 0 && (
              <div className="validation-summary" role="alert">
                <strong>Before this order can be submitted</strong>
                <ul>
                  {errors.map(([key, messages]) => (
                    <li key={key}>
                      <a
                        href={"#booking-" + key}
                        onClick={(e) => {
                          e.preventDefault();
                          document.getElementById("booking-" + key)?.focus();
                        }}
                      >
                        {messages[0]}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <section className="booking-section">
              <header>
                <span className="section-symbol">
                  <ClipboardList size={20} />
                </span>
                <div>
                  <h2>Booking details</h2>
                  <p>
                    Select the receiving branch. All cakes are made at ACCADIO
                    Factory.
                  </p>
                </div>
              </header>
              <div className="booking-grid">
                <label className="field">
                  <span>Receiving branch</span>
                  <select
                    value={draft.bookingBranchId}
                    onChange={(e) => {
                      const scope = options.scopes.find(
                        (s) => s.branchId === e.target.value,
                      )!;
                      const factory = options.scopes.find(
                        (s) =>
                          s.brandId === scope.brandId && s.kind === "factory",
                      )!;
                      setDraft({
                        ...draft,
                        brandId: scope.brandId,
                        bookingBranchId: scope.branchId,
                        fulfilmentBranchId: factory.branchId,
                      });
                    }}
                  >
                    {options.scopes
                      .filter((s) => s.kind === "branch")
                      .map((s) => (
                        <option key={s.branchId} value={s.branchId}>
                          {s.branch}
                        </option>
                      ))}
                  </select>
                </label>
                <p className="subtle">Production: ACCADIO Factory</p>
                <label className="field">
                  <span>Order type</span>
                  <select
                    value={draft.type}
                    onChange={(e) =>
                      change("type", e.target.value as BookingDraft["type"])
                    }
                  >
                    {Object.entries(orderTypes)

                      .map(([value, label]) => (
                        <option value={value} key={value}>
                          {label}
                        </option>
                      ))}
                  </select>
                </label>
              </div>
              {!branches.length && (
                <Notice message="ACCADIO setup is unavailable. Ask the Owner to check the workspace." />
              )}
            </section>
            <section className="booking-section">
              <header>
                <span className="section-symbol">
                  <Package size={20} />
                </span>
                <div>
                  <h2>Customer & handover</h2>
                  <p>
                    {draft.type === "delivery"
                      ? "A recipient contact and address are required to submit a delivery."
                      : draft.type === "branch"
                        ? "This is a historical transfer order."
                        : "Keep the counter handover clear for your team."}
                  </p>
                </div>
              </header>
              <div className="booking-grid">
                {field("customerName", "Customer / ordering name", 120)}
                {field(
                  "customerPhone",
                  "Customer contact (optional)",
                  40,
                  "tel",
                )}
                {field("recipientName", "Recipient name", 120)}
                {field(
                  "recipientPhone",
                  draft.type === "delivery"
                    ? "Recipient contact · required to submit"
                    : "Recipient contact (optional)",
                  40,
                  "tel",
                )}
              </div>
              <button
                className="text-button copy-customer"
                type="button"
                onClick={() =>
                  setDraft({
                    ...draft,
                    recipientName: draft.customerName,
                    recipientPhone: draft.customerPhone,
                  })
                }
              >
                Use customer details for recipient
              </button>
              {draft.type === "delivery" && (
                <div className="booking-grid handover-address">
                  {field("deliveryAddress", "Delivery address", 350)}
                  {field("landmark", "Landmark / navigation notes", 250)}
                </div>
              )}
            </section>
            <section
              className="booking-section"
              id="booking-lines"
              tabIndex={-1}
            >
              <header>
                <span className="section-symbol">
                  <Package size={20} />
                </span>
                <div>
                  <h2>Cake specifications</h2>
                  <p>
                    Keep every flavour, inscription and finishing detail
                    together.
                  </p>
                </div>
                <span className="count-badge">{draft.lines.length} / 12</span>
              </header>
              <div className="cake-lines">
                {draft.lines.map((line, index) => (
                  <div className="cake-card" key={line.id}>
                    <div className="cake-card-top">
                      <h3>{line.flavour || "Cake line " + (index + 1)}</h3>
                      <div>
                        <button
                          type="button"
                          className="icon-button"
                          aria-label={"Move cake line " + (index + 1) + " up"}
                          disabled={index === 0}
                          onClick={() => {
                            const lines = [...draft.lines];
                            [lines[index - 1], lines[index]] = [
                              lines[index],
                              lines[index - 1],
                            ];
                            change("lines", lines);
                          }}
                        >
                          <ChevronUp size={17} />
                        </button>
                        <button
                          type="button"
                          className="icon-button"
                          aria-label={"Move cake line " + (index + 1) + " down"}
                          disabled={index === draft.lines.length - 1}
                          onClick={() => {
                            const lines = [...draft.lines];
                            [lines[index + 1], lines[index]] = [
                              lines[index],
                              lines[index + 1],
                            ];
                            change("lines", lines);
                          }}
                        >
                          <ChevronDown size={17} />
                        </button>
                        <button
                          type="button"
                          className="icon-button"
                          aria-label={"Remove cake line " + (index + 1)}
                          onClick={() =>
                            change(
                              "lines",
                              draft.lines.filter((l) => l.id !== line.id),
                            )
                          }
                        >
                          <Trash2 size={17} />
                        </button>
                      </div>
                    </div>
                    <div className="booking-grid">
                      {(["flavour", "weightLabel"] as const).map((key) => (
                        <label
                          className="field"
                          htmlFor={`booking-lines.${index}.${key}`}
                          key={key}
                        >
                          <span>
                            {key === "flavour"
                              ? "Flavour"
                              : "Weight (for example, 1 kg)"}
                          </span>
                          <input
                            id={`booking-lines.${index}.${key}`}
                            value={line[key]}
                            maxLength={key === "flavour" ? 80 : 35}
                            onChange={(e) =>
                              changeLine(index, key, e.target.value)
                            }
                          />
                          {fields[`lines.${index}.${key}`] && (
                            <small className="field-error">
                              {fields[`lines.${index}.${key}`][0]}
                            </small>
                          )}
                        </label>
                      ))}
                      <label
                        className="field"
                        htmlFor={`booking-lines.${index}.quantity`}
                      >
                        <span>Quantity</span>
                        <input
                          id={`booking-lines.${index}.quantity`}
                          type="number"
                          min={1}
                          max={500}
                          step={1}
                          value={line.quantity ?? ""}
                          onChange={(e) =>
                            changeLine(
                              index,
                              "quantity",
                              e.target.value === ""
                                ? null
                                : Number(e.target.value),
                            )
                          }
                        />
                        {fields[`lines.${index}.quantity`] && (
                          <small className="field-error">
                            {fields[`lines.${index}.quantity`][0]}
                          </small>
                        )}
                      </label>
                      <MoneyField
                        name={`lines.${index}.unitPricePaise`}
                        label="Unit price"
                        value={line.unitPricePaise}
                        error={fields[`lines.${index}.unitPricePaise`]?.[0]}
                        onChange={(value) =>
                          changeLine(index, "unitPricePaise", value)
                        }
                      />
                      <label className="field full-grid">
                        <span>Exact inscription</span>
                        <input
                          value={line.inscription}
                          maxLength={250}
                          onChange={(e) =>
                            changeLine(index, "inscription", e.target.value)
                          }
                          placeholder="Type the wording exactly as it should appear"
                        />
                      </label>
                    </div>
                    <details className="cake-finishing">
                      <summary>Design & finishing details</summary>
                      <div className="booking-grid">
                        {(
                          [
                            "shape",
                            "designNotes",
                            "accessories",
                            "packaging",
                          ] as const
                        ).map((key) => (
                          <label className="field" key={key}>
                            <span>
                              {
                                {
                                  shape: "Cake type / shape",
                                  designNotes: "Design notes",
                                  accessories: "Accessories",
                                  packaging: "Packaging",
                                }[key]
                              }
                            </span>
                            <textarea
                              rows={2}
                              value={line[key]}
                              maxLength={
                                key === "shape"
                                  ? 80
                                  : key === "designNotes"
                                    ? 300
                                    : 180
                              }
                              onChange={(e) =>
                                changeLine(index, key, e.target.value)
                              }
                            />
                          </label>
                        ))}
                      </div>
                    </details>
                  </div>
                ))}
              </div>
              <button
                className="button secondary"
                type="button"
                disabled={draft.lines.length >= 12}
                onClick={() => change("lines", [...draft.lines, newCakeLine()])}
              >
                <Plus size={17} /> Add cake line
              </button>
            </section>
            <section className="booking-section">
              <header>
                <span className="section-symbol">
                  <Clock size={20} />
                </span>
                <div>
                  <h2>Schedule & notes</h2>
                  <p>All order dates and times use India Standard Time.</p>
                </div>
              </header>
              <div className="booking-grid">
                {field("dueDate", "Due date", 10, "date")}
                {field("dueTime", "Due time (IST)", 5, "time")}
              </div>
              {draft.dueDate &&
                draft.dueTime &&
                Date.parse(draft.dueDate + "T" + draft.dueTime + ":00+05:30") <
                  Date.now() && (
                  <p className="overdue-note">
                    This due time has already passed. You can still record the
                    booking.
                  </p>
                )}
              <div className="booking-flags">
                <label>
                  <input
                    type="checkbox"
                    checked={draft.designOrder}
                    onChange={(e) => change("designOrder", e.target.checked)}
                  />{" "}
                  Design order
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={draft.bulkOrder}
                    onChange={(e) => change("bulkOrder", e.target.checked)}
                  />{" "}
                  Bulk order
                </label>
              </div>
              <div className="stack">
                {note(
                  "productionNotes",
                  "Production notes · shared with the kitchen",
                )}
                {note(
                  "deliveryNotes",
                  "Delivery instructions · private from Production",
                )}
                {note(
                  "internalNotes",
                  "Internal notes · Admin and Packing only",
                )}
              </div>
            </section>
          </div>
          <aside className="booking-summary">
            <div className="summary-card">
              <span className="eyebrow">THE BOOKING AT A GLANCE</span>
              <h2>Every detail counts.</h2>
              <div className="summary-lines">
                {draft.lines.map((line, index) => (
                  <div key={line.id}>
                    <span>
                      {line.flavour || "Cake line " + (index + 1)}
                      <small>
                        {line.weightLabel || "Weight to be added"} ·{" "}
                        {line.quantity ?? "—"} unit(s)
                      </small>
                    </span>
                    <strong>
                      {formatMoney(
                        line.quantity !== null && line.unitPricePaise !== null
                          ? line.quantity * line.unitPricePaise
                          : null,
                      )}
                    </strong>
                  </div>
                ))}
              </div>
              <MoneyField
                name="deliveryChargePaise"
                label="Delivery charge"
                value={draft.deliveryChargePaise}
                max={10000000}
                onChange={(value) => change("deliveryChargePaise", value ?? 0)}
              />
              <MoneyField
                name="discountPaise"
                label="Discount"
                value={draft.discountPaise}
                max={50000000}
                error={fields.discountPaise?.[0]}
                onChange={(value) => change("discountPaise", value ?? 0)}
              />
              <div className="summary-total">
                <span>Order total</span>
                <strong>{formatMoney(total)}</strong>
              </div>
              <p className="subtle">
                {total === null
                  ? "Add a quantity and price for every line to calculate the total."
                  : "Prices are checked and recalculated by the server when saved."}
              </p>
              <span className={"save-state " + (dirty ? "is-unsaved" : "")}>
                <span />
                {busy
                  ? "Saving…"
                  : isNew
                    ? "Not saved yet"
                    : dirty
                      ? "Unsaved changes"
                      : "All changes saved"}
              </span>
              <Submit busy={busy}>
                <Save size={17} /> Save draft
              </Submit>
              <button
                className="button secondary full"
                type="button"
                disabled={busy || !branches.length}
                onClick={() => {
                  if (!formRef.current?.reportValidity()) return;
                  const invalid = submissionErrors(draft);
                  setFields(invalid);
                  setError("");
                  if (Object.keys(invalid).length) {
                    setError(
                      "Complete the highlighted details before submission.",
                    );
                    document
                      .getElementById("booking-" + Object.keys(invalid)[0])
                      ?.focus();
                  } else setReview(true);
                }}
              >
                <Send size={17} /> Review & submit
              </button>
              <p className="summary-footnote">
                Saving a draft does not send it to Production.
              </p>
            </div>
          </aside>
        </form>
      ) : (
        order && <ReadOrder order={order} />
      )}
      {order && <OrderDocuments order={order} user={user} />}
      {order && <HandoverPhotos photos={order.proofs} />}
      {order && order.status !== "draft" && (
        <AmendmentsPanel
          key={"amendments:" + order.id + ":" + order.version}
          order={order}
          user={user}
          onUpdated={useOrder}
        />
      )}
      {order && order.status !== "draft" && (
        <ProductionPanel
          key={order.id + ":" + order.version}
          order={order}
          user={user}
          onUpdated={useOrder}
        />
      )}
      {order && (
        <div className="order-support-grid">
          {order.status !== "draft" &&
            user.permissions.includes("packing.manage") && (
              <FulfilmentPanel
                key={"fulfilment:" + order.version}
                order={order}
                onUpdated={useOrder}
              />
            )}
          {user.permissions.includes("delivery.manage") && (
            <StaffReturn
              key={"return:" + order.version}
              order={order}
              onUpdated={useOrder}
            />
          )}
          {order.status !== "draft" && user.role !== "production" && (
            <DispatchPanel
              key={"dispatch:" + order.version}
              order={order}
              user={user}
              onUpdated={useOrder}
            />
          )}
          {order.status !== "draft" && (
            <PackingPanel
              key={"packing:" + order.id + ":" + order.version}
              order={order}
              user={user}
              onUpdated={useOrder}
            />
          )}
          {options.assetsEnabled && (
            <section className="booking-section">
              <header>
                <span className="section-symbol">
                  <ImagePlus size={20} />
                </span>
                <div>
                  <h2>Private design references</h2>
                  <p>Visible to authorized staff on this order.</p>
                </div>
              </header>
              <div className="design-gallery">
                {order.assets.map((asset, index) => (
                  <div key={asset.id}>
                    <a href={asset.url} target="_blank" rel="noreferrer">
                      <img
                        src={asset.url}
                        alt={"Cake design reference " + (index + 1)}
                      />
                    </a>
                    {editing && (
                      <button
                        type="button"
                        className="text-button"
                        disabled={busy || !!dirty}
                        onClick={() => {
                          void action(
                            "remove-" + asset.id,
                            `/orders/${order.id}/assets/${asset.id}/remove`,
                            {},
                          );
                        }}
                      >
                        Remove reference
                      </button>
                    )}
                  </div>
                ))}
              </div>
              {!order.assets.length && (
                <p className="subtle">No design photographs attached.</p>
              )}
              {canAttach && (
                <div className="design-upload">
                  <label className="field">
                    <span>JPEG, PNG or WebP · up to 3 MB</span>
                    <input
                      aria-label="Design photo"
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      onChange={(e) => setUpload(e.target.files?.[0] || null)}
                    />
                  </label>
                  <button
                    className="button secondary"
                    disabled={!upload || busy || !!dirty}
                    type="button"
                    onClick={() => {
                      void attach();
                    }}
                  >
                    <ImagePlus size={17} /> Attach privately
                  </button>
                  {dirty && (
                    <small className="subtle">
                      Save your draft changes before attaching a photo.
                    </small>
                  )}
                </div>
              )}
            </section>
          )}
          {!production && (
            <section className="booking-section">
              <header>
                <span className="section-symbol">
                  <Wallet size={20} />
                </span>
                <div>
                  <h2>Advances & verification</h2>
                  <p>
                    Only independently verified receipts reduce the balance.
                  </p>
                </div>
              </header>
              <div className="balance-strip">
                <div>
                  <small>Verified</small>
                  <strong>{formatMoney(order.money?.verified)}</strong>
                </div>
                <div>
                  <small>Pending review</small>
                  <strong>{formatMoney(order.money?.pending)}</strong>
                </div>
                <div>
                  <small>Customer due</small>
                  <strong>{formatMoney(order.money?.due)}</strong>
                </div>
              </div>
              {order.receipts?.map((receipt) => (
                <div className="receipt-row" key={receipt.id}>
                  <div>
                    <strong>
                      {formatMoney(receipt.amountPaise)} ·{" "}
                      {paymentMethods[receipt.method]}
                    </strong>
                    <small>
                      {receipt.reference} · Reported by {receipt.reporterName}
                    </small>
                    {receipt.reviewerName && (
                      <small>Reviewed by {receipt.reviewerName}</small>
                    )}
                    {receipt.rejectionReason && (
                      <small>{receipt.rejectionReason}</small>
                    )}
                  </div>
                  <span
                    className={
                      "status-pill status-" +
                      (receipt.status === "pending"
                        ? "pending_setup"
                        : receipt.status === "verified"
                          ? "active"
                          : "suspended")
                    }
                  >
                    {receipt.status}
                  </span>
                  {receipt.status === "pending" &&
                    (receipt.reportedBy === user.id ? (
                      <small className="subtle">
                        Another employee must review
                      </small>
                    ) : (
                      <div className="receipt-actions">
                        <button
                          className="button secondary"
                          disabled={busy || !!dirty}
                          onClick={() => {
                            void action(
                              "verify-" + receipt.id,
                              `/orders/${order.id}/receipts/${receipt.id}/review`,
                              { decision: "verified" },
                            );
                          }}
                        >
                          <Check size={15} /> Verify
                        </button>
                        <button
                          className="text-button"
                          disabled={busy || !!dirty}
                          onClick={() => {
                            setError("");
                            setRejectId(receipt.id);
                          }}
                        >
                          Reject
                        </button>
                      </div>
                    ))}
                </div>
              ))}
              <button
                className="button secondary"
                type="button"
                disabled={
                  busy ||
                  !!dirty ||
                  order.money?.total === null ||
                  (order.money?.due || 0) <= (order.money?.pending || 0)
                }
                onClick={() => {
                  setError("");
                  setReceiptDialog(true);
                }}
              >
                <Plus size={17} /> Report an advance
              </button>
              {dirty && (
                <p className="subtle">
                  Save draft changes before reporting or reviewing an advance.
                </p>
              )}
            </section>
          )}
          <section className="booking-section activity-section">
            <header>
              <div>
                <h2>Activity history</h2>
                <p>Who did what, and when.</p>
              </div>
            </header>
            <ol className="order-timeline">
              {order.events.map((event) => (
                <li key={event.id}>
                  <span className="timeline-marker" />
                  <div>
                    <strong>{event.note}</strong>
                    {event.productionRecord && (
                      <details className="production-history">
                        <summary>
                          Batch & ingredient record at this action
                        </summary>
                        <p>
                          <b>Batch:</b>{" "}
                          {event.productionRecord.batch || "Not recorded"}
                        </p>
                        <p>
                          {event.productionRecord.ingredients ||
                            "No ingredient notes recorded"}
                        </p>
                      </details>
                    )}
                    <small>
                      {event.actorName} · {dateTime(event.at)} · version{" "}
                      {event.version}
                    </small>
                  </div>
                </li>
              ))}
            </ol>
          </section>
        </div>
      )}
      {review && (
        <Modal
          title="Ready for Production?"
          onClose={() => {
            if (!busy) setReview(false);
          }}
        >
          <Notice message={error} />
          <p className="subtle">
            Review the exact specifications. Submitted bookings are read-only
            until the amendment workflow is introduced.
          </p>
          <div className="review-facts">
            <strong>{draft.customerName}</strong>
            <span>
              {orderTypes[draft.type]} · {draft.dueDate} at {draft.dueTime} IST
            </span>
            <span>Recipient: {draft.recipientName || draft.customerName}</span>
            {draft.type === "delivery" && (
              <>
                <span>{draft.recipientPhone}</span>
                <span>{draft.deliveryAddress}</span>
              </>
            )}
          </div>
          {draft.lines.map((line) => (
            <div className="review-line" key={line.id}>
              <strong>
                {line.flavour} · {line.weightLabel} × {line.quantity}
              </strong>
              <span className="exact-inscription">
                {line.inscription || "No inscription"}
              </span>
              <small>
                {[
                  line.shape,
                  line.designNotes,
                  line.accessories,
                  line.packaging,
                ]
                  .filter(Boolean)
                  .join(" · ") || "No additional finishing details"}
              </small>
            </div>
          ))}
          <div className="summary-total">
            <span>Order total</span>
            <strong>{formatMoney(total)}</strong>
          </div>
          <button
            className="button primary full"
            disabled={busy}
            onClick={() => {
              void perform("submit");
            }}
          >
            <Send size={17} /> {busy ? "Submitting…" : "Submit to Production"}
          </button>
        </Modal>
      )}
      {duplicate && (
        <Modal
          title="A similar booking exists"
          onClose={() => setDuplicate(null)}
        >
          <Notice message={error} />
          <p className="subtle">
            Review these records before creating or submitting a separate order.
          </p>
          {duplicate.matches.map((match) => (
            <Link
              key={match.id}
              target="_blank"
              href={base + "/" + match.id}
              className="duplicate-match"
            >
              {match.number}
              <small>
                {dateTime(match.dueAt)} · {match.status}
              </small>
            </Link>
          ))}
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              void perform(duplicate.kind, duplicateReason);
            }}
          >
            <label className="field">
              <span>Why is this a separate booking?</span>
              <textarea
                required
                maxLength={220}
                rows={3}
                value={duplicateReason}
                onChange={(e) => setDuplicateReason(e.target.value)}
              />
            </label>
            <Submit busy={busy}>Confirm separate booking</Submit>
          </form>
        </Modal>
      )}
      {receiptDialog && order && (
        <Modal
          title="Report an advance"
          onClose={() => {
            if (!busy) setReceiptDialog(false);
          }}
        >
          <Notice message={error} />
          <p className="subtle">
            This receipt will remain pending until a different authorized
            employee verifies it.
          </p>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              try {
                const amount = rupeesToPaise(String(data.get("amount")));
                if (!amount)
                  throw new Error("Enter a positive receipt amount.");
                void action(
                  "receipt",
                  "/orders/" + order.id + "/receipts",
                  {
                    receipt: {
                      amountPaise: amount,
                      method: data.get("method"),
                      reference: data.get("reference"),
                    },
                  },
                  () => setReceiptDialog(false),
                );
              } catch (error) {
                setError((error as Error).message);
              }
            }}
          >
            <label className="field">
              <span>Amount (₹)</span>
              <input
                name="amount"
                inputMode="decimal"
                required
                pattern="[0-9]+(\.[0-9]{1,2})?"
              />
            </label>
            <label className="field">
              <span>Payment method</span>
              <select name="method">
                {Object.entries(paymentMethods).map(([id, label]) => (
                  <option value={id} key={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Reference · required for non-cash</span>
              <input name="reference" maxLength={120} />
            </label>
            <Submit busy={busy}>Report for independent review</Submit>
          </form>
        </Modal>
      )}
      {rejectId && order && (
        <Modal title="Reject this receipt" onClose={() => setRejectId(null)}>
          <Notice message={error} />
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              const reason = new FormData(e.currentTarget).get("reason");
              void action(
                "reject-" + rejectId,
                `/orders/${order.id}/receipts/${rejectId}/review`,
                { decision: "rejected", reason },
                () => setRejectId(null),
              );
            }}
          >
            <label className="field">
              <span>Reason for rejection</span>
              <textarea name="reason" maxLength={220} rows={3} required />
            </label>
            <Submit busy={busy}>Record rejection</Submit>
          </form>
        </Modal>
      )}
    </>
  );
}
function ReadOrder({ order }: { order: OrderDetail }) {
  return (
    <div className="submitted-specification">
      <div className="handoff-banner">
        <span>
          <Check size={25} />
        </span>
        <div>
          <h2>Specifications handed over.</h2>
          <p>
            {order.status === "completed"
              ? "Physical fulfilment completed. Payments remain separate."
              : order.status === "submitted"
                ? "Awaiting Production acceptance."
                : order.status === "ready"
                  ? "Every cake line is released. Ready for Packing."
                  : order.status === "verified"
                    ? order.type === "delivery"
                      ? "Packing independently verified. Ready for the dispatch stage."
                      : "Packing independently verified. Ready for counter pickup."
                    : order.status === "hold"
                      ? "On hold for correction. Handover is blocked."
                      : order.status === "assigned"
                        ? "Rider assigned. Awaiting physical custody confirmation."
                        : order.status === "picked_up"
                          ? "The assigned rider has confirmed physical receipt."
                          : [
                                "out",
                                "arrived",
                                "delivered",
                                "failed",
                                "return_pending",
                                "returned",
                                "completed",
                              ].includes(order.status)
                            ? orderStatuses[order.status] +
                              ". See the timestamped delivery journey below."
                            : "Production is preparing this order."}
          </p>
        </div>
      </div>
      <section className="booking-section">
        <header>
          <div>
            <h2>Booking & schedule</h2>
            <p>
              {order.number} · revision {order.revision}
            </p>
          </div>
        </header>
        <div className="read-facts">
          <div>
            <small>Due in IST</small>
            <strong>{dateTime(order.dueAt)}</strong>
          </div>
          {order.booking && (
            <>
              <div>
                <small>Customer</small>
                <strong>{order.booking.customerName}</strong>
              </div>
              <div>
                <small>Recipient</small>
                <strong>{order.booking.recipientName}</strong>
              </div>
              <div>
                <small>Recipient contact</small>
                <strong>
                  {order.booking.recipientPhone || "Not provided"}
                </strong>
              </div>
              <div>
                <small>Delivery address</small>
                <strong>
                  {order.booking.deliveryAddress || "Not applicable"}
                </strong>
              </div>
            </>
          )}
        </div>
      </section>
      <section className="booking-section">
        <header>
          <div>
            <h2>Cake specifications</h2>
            <p>{order.lines.length} individually recorded cake lines</p>
          </div>
        </header>
        {order.lines.map((line) => (
          <div className="read-cake" key={line.id}>
            <strong>
              {line.flavour} · {line.weightLabel} × {line.quantity}
            </strong>
            <div className="exact-inscription">
              {line.inscription || "No inscription"}
            </div>
            <p>
              {[line.shape, line.designNotes, line.accessories, line.packaging]
                .filter(Boolean)
                .join(" · ") || "No additional finishing details"}
            </p>
          </div>
        ))}
        {order.productionNotes && (
          <div className="read-note">
            <strong>Production notes</strong>
            <p>{order.productionNotes}</p>
          </div>
        )}
        {order.booking?.deliveryNotes && (
          <div className="read-note">
            <strong>Delivery notes</strong>
            <p>{order.booking.deliveryNotes}</p>
          </div>
        )}
        {order.booking?.internalNotes && (
          <div className="read-note">
            <strong>Internal notes</strong>
            <p>{order.booking.internalNotes}</p>
          </div>
        )}
        {order.money && (
          <div className="summary-total">
            <span>Order total</span>
            <strong>{formatMoney(order.money.total)}</strong>
          </div>
        )}
      </section>
    </div>
  );
}
