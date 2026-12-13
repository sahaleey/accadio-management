"use client";
import { useEffect, useState } from "react";
import { MapPin, Radio } from "lucide-react";
import { gpsFix } from "../lib/gps";
import { api } from "../lib/api";
import { Notice } from "./ui";
export function RiderShift() {
  const [active, setActive] = useState(false),
    [ready, setReady] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [last, setLast] = useState<string | null>(null),
    [accuracy, setAccuracy] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    api<{ shift: unknown }>("/rider/shift")
      .then((d) => {
        if (live) {
          setActive(!!d.shift);
          setReady(true);
        }
      })
      .catch((e) => setError(e.message));
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    if (!active) return;
    let live = true,
      inflight = false;
    async function report() {
      if (inflight) return;
      inflight = true;
      try {
        const p = await gpsFix();
        if (!live) return;
        await api("/rider/position", "POST", p);
        if (live) {
          setLast(new Date().toLocaleTimeString());
          setAccuracy(p.accuracy);
          setError("");
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      } finally {
        inflight = false;
      }
    }
    void report();
    const timer = setInterval(() => {
      void report();
    }, 20000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [active]);
  async function toggle() {
    setBusy(true);
    setError("");
    try {
      if (active) {
        await api("/rider/shift/end", "POST");
        setActive(false);
        setLast(null);
      } else {
        const p = await gpsFix();
        await api("/rider/shift/start", "POST", p);
        setActive(true);
        setAccuracy(p.accuracy);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="shift-banner">
      <div>
        <span className="eyebrow">
          <Radio size={14} />{" "}
          {active ? "ON DUTY · GPS SHARING" : "OFF DUTY · NOT TRACKING"}
        </span>
        <p>
          {active
            ? `Last update: ${last || "starting…"}${accuracy !== null ? " · accuracy ±" + Math.round(accuracy) + " m" : ""}`
            : "Start your shift to enable delivery actions and share location with authorized Admins."}
        </p>
        <small>
          Keep the browser open. Locked phones or suspended tabs may stop
          updates. Off-duty movements are not collected.
        </small>
      </div>
      <button
        className="button secondary"
        disabled={busy || !ready}
        onClick={() => {
          void toggle();
        }}
      >
        <MapPin size={16} />
        {busy ? "Please wait…" : active ? "End shift" : "Start on-duty shift"}
      </button>
      <Notice message={error} />
    </section>
  );
}
