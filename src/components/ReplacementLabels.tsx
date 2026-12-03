import { useRef, useState } from "react";
import type { Job } from "../pages/Labels";
import { Modal } from "./common";

export function ReplacementLabels({ title, jobs, onClose, print }: {
  title: string; jobs: Job[]; onClose: () => void; print: (jobs: Job[]) => Promise<unknown>;
}) {
  const [copies, setCopies] = useState("1"), [variant, setVariant] = useState(0);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const printing = useRef(false);
  const count = Number(copies);
  const job = jobs[variant];
  const valid = job && Number.isSafeInteger(count) && count >= 1 && count <= 5000;
  return <Modal title={title} onClose={() => { if (!printing.current) onClose(); }}>
    <form className="stack" onSubmit={async e => {
      e.preventDefault();
      if (!valid || printing.current) return;
      printing.current = true; setBusy(true); setError("");
      try { await print([{ ...job, copies: count }]); onClose(); }
      catch (e) { setError(e instanceof Error ? e.message : "Could not start printing"); }
      finally { printing.current = false; setBusy(false); }
    }}>
      {jobs.length > 1 && <label className="f">Pieces on each sticker
        <select className="in" value={variant} onChange={e => setVariant(Number(e.target.value))}>
          {jobs.map((j, i) => <option key={i} value={i}>{j.qtyOnLabel} · {j.p.type}</option>)}
        </select>
      </label>}
      {jobs.length === 1 && <span className="sm">{job.qtyOnLabel} {job.p.type} per sticker</span>}
      <label className="f">Replacement stickers<input className="in mono" type="number" min={1} max={5000} step={1} autoFocus value={copies} onChange={e => setCopies(e.target.value)} onFocus={e => e.target.select()} /></label>
      <span className="xs mut">Only the requested stickers are printed. Stock quantities stay the same.</span>
      {error && <div className="note warn" role="alert">{error}</div>}
      <button className="btn p" disabled={busy || !valid}>Print {valid ? count : ""} replacement{count === 1 ? "" : "s"}</button>
    </form>
  </Modal>;
}
