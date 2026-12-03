import { useEffect, useRef, useState } from "react";
import { photoSrc, savePhoto } from "../lib/image";
import { Modal } from "./common";

type Point = { x: number; y: number };
type Crop = { left: number; top: number; right: number; bottom: number };
const full: Crop = { left: 0, top: 0, right: 100, bottom: 100 };

export default function CropPhoto({ photo_id, photo_url, onClose, onApply }: {
  photo_id?: string; photo_url?: string; onClose: () => void; onApply: (id: string) => void | Promise<void>;
}) {
  const [src, setSrc] = useState("");
  const [crop, setCrop] = useState(full);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const origin = useRef<Point | null>(null);
  const saving = useRef(false);
  useEffect(() => {
    let active = true;
    void photoSrc(photo_id, photo_url).then(value => {
      if (active) { setSrc(value); if (!value) setError("This photo is unavailable on this device."); }
    }).catch(() => { if (active) setError("Could not open this photo."); });
    return () => { active = false; };
  }, [photo_id, photo_url]);

  const point = (e: React.PointerEvent): Point => {
    const b = e.currentTarget.getBoundingClientRect();
    const percent = (n: number) => Math.round(Math.max(0, Math.min(100, n * 100)));
    return { x: percent((e.clientX - b.left) / b.width), y: percent((e.clientY - b.top) / b.height) };
  };
  const update = (from: Point, to: Point) => setCrop({
    left: Math.min(from.x, to.x), top: Math.min(from.y, to.y),
    right: Math.max(from.x, to.x), bottom: Math.max(from.y, to.y),
  });
  const valid = ready && crop.right - crop.left >= 2 && crop.bottom - crop.top >= 2;
  const apply = async () => {
    if (!valid || saving.current) return;
    saving.current = true; setBusy(true); setError("");
    try {
      const response = await fetch(src);
      if (!response.ok) throw new Error("Download the photo and upload it here to crop a local copy.");
      const bitmap = await createImageBitmap(await response.blob());
      try {
        const x = Math.floor(bitmap.width * crop.left / 100), y = Math.floor(bitmap.height * crop.top / 100);
        const w = Math.max(1, Math.ceil(bitmap.width * crop.right / 100) - x);
        const h = Math.max(1, Math.ceil(bitmap.height * crop.bottom / 100) - y);
        const canvas = document.createElement("canvas");
        const scale = Math.min(1, 900 / Math.max(w, h));
        canvas.width = Math.max(1, Math.round(w * scale)); canvas.height = Math.max(1, Math.round(h * scale));
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("Could not prepare the crop.");
        ctx.drawImage(bitmap, x, y, w, h, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(
          value => value ? resolve(value) : reject(new Error("Could not create the cropped image.")), "image/webp", 0.92));
        await onApply(await savePhoto(blob));
        onClose();
      } finally { bitmap.close(); }
    } catch (e) { setError(e instanceof Error ? e.message : "Could not crop the photo."); }
    finally { saving.current = false; setBusy(false); }
  };

  return <Modal title="Crop photo" onClose={() => { if (!saving.current) onClose(); }}>
    <div className="stack">
      <div className="sm mut">Drag a box around the area to keep, or adjust the four edges.</div>
      {src && <div className="photo-crop" onPointerDown={e => {
        if (!ready || busy || e.button !== 0) return;
        origin.current = point(e);
        e.currentTarget.setPointerCapture(e.pointerId);
      }} onPointerMove={e => { if (origin.current) update(origin.current, point(e)); }}
        onPointerUp={e => {
          if (origin.current) { const end = point(e); if (end.x !== origin.current.x || end.y !== origin.current.y) update(origin.current, end); }
          origin.current = null;
        }} onPointerCancel={() => { origin.current = null; }}>
        <img src={src} alt="Photo to crop" draggable={false} onLoad={() => setReady(true)} onError={() => setError("Could not open this photo.")} />
        {ready && <div className="photo-crop-box" style={{
          left: crop.left + "%", top: crop.top + "%", right: (100 - crop.right) + "%", bottom: (100 - crop.bottom) + "%",
        }} />}
      </div>}
      <div className="grid g2">{(["left", "top", "right", "bottom"] as const).map(edge => <label key={edge} className="f">
        {edge[0].toUpperCase() + edge.slice(1)} edge
        <input type="range" min={0} max={100} value={crop[edge]} onChange={e => setCrop(previous => ({ ...previous, [edge]: Number(e.target.value) }))} disabled={busy || !ready} />
      </label>)}</div>
      {error && <div className="note warn" role="alert">{error}</div>}
      <div className="row">
        <button className="btn" disabled={busy} onClick={() => setCrop(full)}>Reset crop</button>
        <button className="btn p" disabled={busy || !valid} onClick={() => void apply()}>{busy ? "Saving…" : "Use cropped photo"}</button>
      </div>
    </div>
  </Modal>;
}
