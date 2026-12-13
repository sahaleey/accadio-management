"use client";
import { useRef, useState } from "react";
import { Camera, Upload, CheckCircle2 } from "lucide-react";
import type { HandoverProof } from "@accadio/contracts";
import { api } from "../lib/api";
import { Notice } from "./ui";
export function HandoverPhotoPicker({
  endpoint,
  version,
  value,
  onChange,
  onUploading,
}: {
  endpoint: string;
  version: number;
  value: HandoverProof | null;
  onChange: (v: HandoverProof | null) => void;
  onUploading: (v: boolean) => void;
}) {
  const [file, setFile] = useState<File | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const retry = useRef({ hash: "", id: "" });
  async function upload() {
    if (!file || busy) return;
    setBusy(true);
    onUploading(true);
    setError("");
    try {
      if (file.size > 3145728) throw new Error("Choose a photo up to 3 MB.");
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",")[1]);
        reader.onerror = () =>
          reject(new Error("This photo could not be read."));
        reader.readAsDataURL(file);
      });
      const payload = { expectedVersion: version, mime: file.type, data },
        hash = JSON.stringify(payload);
      if (hash !== retry.current.hash)
        retry.current = { hash, id: crypto.randomUUID() };
      onChange(
        await api<HandoverProof>(endpoint, "POST", {
          ...payload,
          requestId: retry.current.id,
        }),
      );
      setFile(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      onUploading(false);
    }
  }
  return (
    <div className="handover-photo-picker">
      <header>
        <Camera size={21} />
        <div>
          <strong>
            Handover photo <span className="subtle">optional</span>
          </strong>
          <p>
            A photo supports the handover record. All physical and
            recipient-code checks still apply.
          </p>
        </div>
      </header>
      <Notice message={error} />
      {value ? (
        <div className="handover-photo-preview">
          <img src={value.url} alt="Selected handover photo" />
          <p>
            <CheckCircle2 size={16} />
            Uploaded privately; linked when you confirm handover.
          </p>
          <button
            className="text-button"
            type="button"
            disabled={busy}
            onClick={() => onChange(null)}
          >
            Continue without this photo
          </button>
        </div>
      ) : (
        <>
          <label className="field">
            <span>Handover photo · JPEG, PNG or WebP · up to 3 MB</span>
            <input
              aria-label="Handover photo"
              type="file"
              accept="image/jpeg,image/png,image/webp"
              capture="environment"
              disabled={busy}
              onChange={(e) => setFile(e.target.files?.[0] || null)}
            />
          </label>
          <button
            type="button"
            className="button secondary"
            disabled={!file || busy}
            onClick={() => void upload()}
          >
            <Upload size={16} />
            {busy ? "Uploading photo…" : "Upload handover photo"}
          </button>
        </>
      )}
    </div>
  );
}
export function HandoverPhotos({ photos }: { photos: HandoverProof[] }) {
  if (!photos.length) return null;
  return (
    <section className="booking-section handover-photo-record">
      <header>
        <Camera size={22} />
        <div>
          <span className="eyebrow">PRIVATE HANDOVER RECORD</span>
          <h2>Handover photographs</h2>
          <p>
            Linked to the confirmed handover. Photos do not change payment
            status.
          </p>
        </div>
      </header>
      <div className="handover-photo-grid">
        {photos.map((p) => (
          <figure key={p.id}>
            <a href={p.url} target="_blank" rel="noreferrer">
              <img src={p.url} alt="Recorded handover photo" loading="lazy" />
            </a>
            <figcaption>
              <strong>
                {p.uploadedBy} · revision {p.revision}
              </strong>
              <small>
                {new Intl.DateTimeFormat("en-IN", {
                  dateStyle: "medium",
                  timeStyle: "short",
                  timeZone: "Asia/Kolkata",
                }).format(new Date(p.linkedAt || p.createdAt))}{" "}
                IST
              </small>
              <a href={p.url} target="_blank" rel="noreferrer">
                View original record
              </a>
            </figcaption>
          </figure>
        ))}
      </div>
    </section>
  );
}
