"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  Bell,
  CheckCheck,
  ArrowUpRight,
  RefreshCw,
  Volume2,
  VolumeX,
  Clock3,
} from "lucide-react";
import type { AlertInbox, StaffSession } from "@accadio/contracts";
import { api } from "../lib/api";
import { Notice } from "./ui";

export function useAlerts(user: StaffSession) {
  const [data, setData] = useState<AlertInbox | null>(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(false),
    [page, setPage] = useState(1),
    [view, setView] = useState("unread"),
    [kind, setKind] = useState(""),
    [version, setVersion] = useState(0),
    [sound, setSound] = useState(false),
    [soundError, setSoundError] = useState("");
  const audio = useRef<AudioContext | null>(null),
    enabled = useRef(false),
    seen = useRef(new Set<string>()),
    identity = useRef("");
  const scopeKey = user.scopes
    .map((s) => s.brandId + ":" + s.branchId)
    .sort()
    .join("|");
  const key = user.id + ":" + user.role + ":" + scopeKey;
  function chime() {
    const ctx = audio.current;
    if (!ctx || ctx.state !== "running") return;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.045, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.55);
    gain.connect(ctx.destination);
    for (const [offset, freq] of [
      [0, 660],
      [0.16, 880],
    ]) {
      const o = ctx.createOscillator();
      o.frequency.value = freq;
      o.connect(gain);
      o.start(ctx.currentTime + offset);
      o.stop(ctx.currentTime + offset + 0.25);
    }
  }
  useEffect(() => {
    identity.current = key;
    enabled.current = false;
    setSound(false);
    seen.current = new Set();
    setData(null);
    setPage(1);
    try {
      seen.current = new Set(
        JSON.parse(
          sessionStorage.getItem("accadio.alerts.seen:" + key) || "[]",
        ),
      );
    } catch {}
    return () => {
      void audio.current?.close();
      audio.current = null;
    };
  }, [key]);
  useEffect(() => {
    if (!user.scopes.length) return;
    let live = true,
      sequence = 0,
      timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      const request = ++sequence;
      setLoading(true);
      try {
        const result = await api<AlertInbox>(
          `/alerts?page=${page}&view=${view}&kind=${kind}`,
        );
        if (!live || request !== sequence || identity.current !== key) return;
        setData(result);
        setError("");
        const fresh = result.readyUnreadIds.some((id) => !seen.current.has(id));
        for (const id of result.readyUnreadIds) seen.current.add(id);
        if (seen.current.size > 5000)
          seen.current = new Set([...seen.current].slice(-5000));
        try {
          sessionStorage.setItem(
            "accadio.alerts.seen:" + key,
            JSON.stringify([...seen.current]),
          );
        } catch {}
        if (fresh && enabled.current && document.visibilityState === "visible")
          chime();
      } catch (e) {
        if (live && request === sequence) {
          setData(null);
          setError((e as Error).message);
        }
      } finally {
        if (live && request === sequence) setLoading(false);
      }
    }
    const refresh = () => {
      if (document.visibilityState === "visible") {
        clearTimeout(timer);
        timer = setTimeout(() => void load(), 100);
      }
    };
    void load();
    const interval = setInterval(refresh, 30000);
    window.addEventListener("accadio:workflow-changed", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      live = false;
      clearTimeout(timer);
      clearInterval(interval);
      window.removeEventListener("accadio:workflow-changed", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [key, page, view, kind, version]);
  async function toggleSound() {
    if (enabled.current) {
      enabled.current = false;
      setSound(false);
      return;
    }
    try {
      if (!audio.current) audio.current = new AudioContext();
      await audio.current.resume();
      if (audio.current.state !== "running")
        throw new Error(
          "Your browser could not enable sound. Try again from this tab.",
        );
      enabled.current = true;
      setSound(true);
      setSoundError("");
      chime();
    } catch (e) {
      enabled.current = false;
      setSound(false);
      setSoundError((e as Error).message);
    }
  }
  return {
    data,
    error,
    loading,
    page,
    view,
    kind,
    sound,
    soundError,
    toggleSound,
    setPage,
    setView,
    setKind,
    refresh: () => setVersion((v) => v + 1),
  };
}
export function AlertsScreen({
  state,
}: {
  state: ReturnType<typeof useAlerts>;
}) {
  const [busy, setBusy] = useState(""),
    [error, setError] = useState("");
  const { data, loading } = state;
  const stamp = (v: string) =>
    new Intl.DateTimeFormat("en-IN", {
      day: "numeric",
      month: "short",
      hour: "numeric",
      minute: "2-digit",
      timeZone: "Asia/Kolkata",
    }).format(new Date(v)) + " IST";
  async function acknowledge(id: string) {
    setBusy(id);
    setError("");
    try {
      await api("/alerts/acknowledge", "POST", { alertId: id });
      state.refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  return (
    <div className="alerts-workspace">
      <header className="alerts-hero">
        <div>
          <span className="eyebrow">YOUR OPERATIONS, IN FOCUS</span>
          <h1>Nothing slips past.</h1>
          <p>
            Order alerts for your workspace. Acknowledging an alert records that
            you have seen it; the work stays open until it is resolved.
          </p>
        </div>
        <div className="alerts-orbit" aria-hidden="true">
          <Bell size={38} />
          <span>{data?.unread ?? "—"}</span>
        </div>
      </header>
      <div className="alerts-toolbar">
        <label className="field">
          <span>Show alerts</span>
          <select
            aria-label="Show alerts"
            value={state.view}
            onChange={(e) => {
              state.setView(e.target.value);
              state.setPage(1);
            }}
          >
            <option value="unread">Unacknowledged</option>
            <option value="all">All current alerts</option>
          </select>
        </label>
        <label className="field">
          <span>Alert type</span>
          <select
            aria-label="Alert type"
            value={state.kind}
            onChange={(e) => {
              state.setKind(e.target.value);
              state.setPage(1);
            }}
          >
            <option value="">All types</option>
            {[
              ["ready", "Ready for Packing"],
              ["revision", "Revised inscriptions"],
              ["design", "Design / bulk reminders"],
              ["overdue", "Overdue work"],
              ["failed", "Delivery follow-up"],
              ["cash", "Overdue rider cash"],
            ].map(([value, label]) => (
              <option value={value} key={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <button
          className="button secondary"
          onClick={state.refresh}
          disabled={loading}
        >
          <RefreshCw size={16} />
          Refresh alerts
        </button>
        <button
          className="button secondary"
          aria-pressed={state.sound}
          onClick={() => void state.toggleSound()}
        >
          {state.sound ? <Volume2 size={16} /> : <VolumeX size={16} />}Readiness
          sound {state.sound ? "on" : "off"}
        </button>
      </div>
      <Notice message={error || state.error || state.soundError} />
      <p className="subtle">
        Sound is off by default. Enable it in this tab for newly seen readiness
        alerts. Alerts refresh every 30 seconds while visible. Resolved
        conditions leave this inbox automatically.
      </p>
      {loading && !data ? (
        <p role="status">Checking your current order alerts…</p>
      ) : (
        data && (
          <>
            <div className="alerts-summary">
              <strong>{data.unread} unacknowledged</strong>
              <span>{data.total} matching current alerts</span>
            </div>
            <div className="alerts-list">
              {data.alerts.map((a) => (
                <article
                  className={
                    "alert-card alert-" +
                    a.kind +
                    (a.acknowledgedAt ? " acknowledged" : "")
                  }
                  key={a.id}
                >
                  <span className="alert-symbol" aria-hidden="true">
                    {a.acknowledgedAt ? (
                      <CheckCheck size={22} />
                    ) : a.kind === "ready" ? (
                      <Bell size={22} />
                    ) : (
                      <Clock3 size={22} />
                    )}
                  </span>
                  <div className="alert-copy">
                    <span className="eyebrow">
                      {a.branch} · {a.number} · revision {a.revision}
                    </span>
                    <h2>{a.message}</h2>
                    {a.dueAt && <p>Scheduled {stamp(a.dueAt)}</p>}
                    {a.acknowledgedAt && (
                      <p className="subtle">
                        You acknowledged this {stamp(a.acknowledgedAt)}
                      </p>
                    )}
                  </div>
                  <div className="alert-actions">
                    <Link className="button secondary" href={a.href}>
                      Open order
                      <ArrowUpRight size={16} />
                    </Link>
                    {!a.acknowledgedAt && (
                      <button
                        className="text-button"
                        disabled={!!busy}
                        onClick={() => void acknowledge(a.id)}
                      >
                        {busy === a.id ? "Saving…" : "Acknowledge alert"}
                      </button>
                    )}
                  </div>
                </article>
              ))}
            </div>
            {!data.alerts.length && (
              <div className="alerts-empty">
                <CheckCheck size={36} />
                <h2>All clear in this view.</h2>
                <p>There are no matching alerts requiring your attention.</p>
              </div>
            )}
            {data.total > 20 && (
              <div className="alerts-pagination">
                <button
                  className="button secondary"
                  disabled={state.page === 1 || loading}
                  onClick={() => state.setPage((p) => p - 1)}
                >
                  Previous
                </button>
                <span>
                  Page {state.page} of {Math.ceil(data.total / 20)}
                </span>
                <button
                  className="button secondary"
                  disabled={state.page * 20 >= data.total || loading}
                  onClick={() => state.setPage((p) => p + 1)}
                >
                  Next
                </button>
              </div>
            )}
          </>
        )
      )}
    </div>
  );
}

