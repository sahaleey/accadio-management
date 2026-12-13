"use client";
import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { Notice } from "./ui";
type Rider = {
  id: string;
  rider_id: string;
  display_name: string;
  latitude: number | null;
  longitude: number | null;
  accuracy: number | null;
  heading: number | null;
  received_at: string | null;
  observed_at: string | null;
  deliveries: { number: string; status: string; delivery_address: string }[];
};
export function FleetMap() {
  const [riders, setRiders] = useState<Rider[]>([]),
    [selected, setSelected] = useState(""),
    [error, setError] = useState(""),
    [messages, setMessages] = useState<
      { id: string; phone: string; body: string; expires_at: string }[]
    >([]),
    [loaded, setLoaded] = useState(false),
    [testSms, setTestSms] = useState(false);
  const host = useRef<HTMLDivElement>(null),
    map = useRef<any>(null),
    marker = useRef<any>(null),
    circle = useRef<any>(null),
    trail = useRef<any>(null),
    leaflet = useRef<any>(null),
    plottedShift = useRef("");
  useEffect(() => {
    let live = true;
    async function refresh() {
      try {
        const d = await api<{ riders: Rider[]; smsSimulation: boolean }>(
          "/admin/fleet",
        );
        if (live) {
          setRiders(d.riders);
          setTestSms(d.smsSimulation);
          setError("");
          setLoaded(true);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    }
    void refresh();
    const timer = setInterval(() => {
      void refresh();
    }, 5000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);
  const rider = riders.find((r) => r.id === selected) || riders[0];
  useEffect(() => {
    let live = true;
    void import("leaflet")
      .then((L) => {
        if (!live || !host.current) return;
        leaflet.current = L;
        const m = L.map(host.current).setView([10.0, 76.3], 10);
        map.current = m;
        L.tileLayer(
          process.env.NEXT_PUBLIC_MAP_TILE_URL ||
            "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
          {
            attribution:
              '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
            maxZoom: 19,
            referrerPolicy: "strict-origin-when-cross-origin",
          },
        ).addTo(m);
        if (rider?.latitude != null)
          m.setView([rider.latitude, rider.longitude!], 15);
      })
      .catch(() =>
        setError(
          "The map could not load. GPS coordinates remain available in the rider list.",
        ),
      );
    return () => {
      live = false;
      map.current?.remove();
      map.current = null;
    };
  }, []);
  useEffect(() => {
    let live = true;
    async function plot() {
      const L = leaflet.current,
        m = map.current;
      if (
        !rider ||
        rider.latitude == null ||
        rider.longitude == null ||
        !L ||
        !m
      )
        return;
      if (plottedShift.current !== rider.id) {
        marker.current?.remove();
        marker.current = null;
        circle.current?.remove();
        trail.current?.remove();
        plottedShift.current = rider.id;
      }
      const latlng: [number, number] = [rider.latitude, rider.longitude];
      if (marker.current) {
        marker.current.setLatLng(latlng);
      } else {
        marker.current = L.marker(latlng, {
          icon: L.divIcon({
            className: "fleet-vehicle",
            html: '<svg viewBox="0 0 50 50" width="38" height="38" aria-hidden="true"><defs><linearGradient id="van" x2="1" y2="1"><stop stop-color="#f8ffe9"/><stop offset="1" stop-color="#b5c9a4"/></linearGradient></defs><rect x="11" y="8" width="28" height="34" rx="8" fill="url(#van)" stroke="#244b38" stroke-width="1.6"/><path d="M15 17h20l-2-6H17z" fill="#365e55"/><rect x="14" y="21" width="22" height="16" rx="3" fill="#d9e5c9"/><path d="M25 22v14M15 38h20" stroke="#7c9875"/><path d="M9 18v7m32-7v7m-32 8v5m32-5v5" stroke="#24372c" stroke-width="3"/><path d="M15 9h6m8 0h6" stroke="#f4d980" stroke-width="2"/></svg>',
            iconSize: [44, 44],
            iconAnchor: [22, 22],
          }),
        }).addTo(m);
      }
      const vehicle = marker.current.getElement()?.querySelector("svg");
      if (vehicle) vehicle.style.transform = `rotate(${rider.heading ?? 0}deg)`;
      circle.current?.remove();
      circle.current = L.circle(latlng, {
        radius: rider.accuracy || 0,
        color: "#447851",
        fillOpacity: 0.1,
        weight: 1,
      }).addTo(m);
      m.panTo(latlng, {
        animate: !matchMedia("(prefers-reduced-motion: reduce)").matches,
      });
      try {
        const d = await api<{
          points: { latitude: number; longitude: number }[];
        }>(`/admin/fleet/${rider.id}/trail`);
        if (!live) return;
        trail.current?.remove();
        trail.current = L.polyline(
          d.points.map((p) => [p.latitude, p.longitude]),
          { color: "#315f47", weight: 4, opacity: 0.65 },
        ).addTo(m);
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    }
    void plot();
    const timer = setTimeout(() => {
      void plot();
    }, 700);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [rider]);
  useEffect(() => {
    if (riders.length) return;
    marker.current?.remove();
    marker.current = null;
    circle.current?.remove();
    trail.current?.remove();
  }, [riders.length]);
  async function inbox() {
    try {
      const d = await api<{ messages: typeof messages }>("/admin/test-sms");
      setMessages(d.messages);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <>
      <div className="section-heading">
        <div>
          <span className="eyebrow">ON-DUTY FLEET</span>
          <h1>Every journey, in view.</h1>
          <p>
            Reported GPS positions, not guaranteed background tracking. Updates
            every five seconds.
          </p>
        </div>
      </div>
      <Notice message={error} />
      <div className="fleet-layout">
        <section className="booking-section fleet-roster">
          <h2>Riders on duty</h2>
          {loaded && !riders.length && (
            <p>No on-duty riders are sharing location within your scopes.</p>
          )}
          {riders.map((r) => {
            const stale =
              !r.received_at ||
              Date.now() - Date.parse(r.received_at) > 90000 ||
              !r.observed_at ||
              Date.now() - Date.parse(r.observed_at) > 90000;
            return (
              <button
                key={r.id}
                className={
                  "fleet-rider " + (rider?.id === r.id ? "selected" : "")
                }
                onClick={() => setSelected(r.id)}
              >
                <strong>{r.display_name}</strong>
                {r.deliveries?.map((d) => (
                  <small key={d.number}>
                    {d.number} · {d.status}
                    <br />
                    {d.delivery_address}
                  </small>
                ))}
                <span>{stale ? "Stale / offline" : "Recently updated"}</span>
                <small>
                  {r.latitude?.toFixed(5)}, {r.longitude?.toFixed(5)} · ±
                  {Math.round(r.accuracy || 0)} m
                </small>
                <small>
                  {r.received_at
                    ? "Updated " + new Date(r.received_at).toLocaleTimeString()
                    : "Awaiting first GPS fix"}
                </small>
              </button>
            );
          })}
        </section>
        <section className="fleet-canvas">
          <div
            ref={host}
            className="fleet-map"
            aria-label="On-duty rider location map"
          />
          <p>
            Vehicle movement interpolates reported fixes. The trail joins GPS
            samples, not verified road travel. Accuracy circles show
            uncertainty. A stale marker stays at its last reported position.
          </p>
        </section>
      </div>
      {testSms && (
        <section className="booking-section">
          <h2>Local SMS test inbox</h2>
          <p>
            Development simulation only. No real SMS is sent. Never share this
            screen with a Rider.
          </p>
          <button
            className="button secondary"
            onClick={() => {
              void inbox();
            }}
          >
            Load simulated recipient messages
          </button>
          {messages.map((m) => (
            <div className="read-note" key={m.id}>
              <strong>{m.phone}</strong>
              <p>{m.body}</p>
              <small>
                Expires {new Date(m.expires_at).toLocaleTimeString()}
              </small>
            </div>
          ))}
        </section>
      )}
    </>
  );
}
