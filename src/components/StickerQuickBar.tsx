import { useApp } from "../lib/app";
import { can } from "../lib/roles";
import { useState } from "react";
import { db, getSetting, setSetting } from "../lib/db";
import { DEFAULT_LABEL_DENSITY } from "../lib/label-darkness";
import type { LabelCfg } from "../pages/Labels";
import { labelOrder, PART_NAMES, type LabelPart } from "../lib/label-order";

/* ===========================================================================
   The sticker settings he actually changes, on the print screen itself.

   Owner, 21 Oct (voice note): going to Labels › Printer settings again and again while printing a bill
   wasted his time — and the cloud log shows the same bill saved twice that evening (bill no. given a
   trailing "/") just to print its stickers again after a settings change. These are the everyday ones:
   what is printed on the sticker, where it sits, how big the words are, how dark. Each tap is saved on
   this computer at once and the preview above the Approve button shows it straight away. Size, paper,
   printer and the rest stay on the Labels page ("All printer settings").
=========================================================================== */

const FIELDS: [keyof LabelCfg["show"], string][] = [
  ["style", "Style"], ["ref", "Reference"], ["color", "Colour"], ["collection", "Collection"], ["material", "Material"], ["cost_code", "Cost code"], ["line", "Line no."],
  ["rate", "Rate"], ["qty", "X qty"], ["code", "Product code"], ["shop", "RUNGNNA"],
];

/** Save a change to this computer's sticker settings (merged into what is saved, so nothing else changes). */
export async function saveLabelPatch(base: LabelCfg, patch: Partial<LabelCfg>): Promise<LabelCfg> {
  return db.transaction("rw", db.settings, async () => {
    const saved = await getSetting<Partial<LabelCfg> | null>("label_cfg", null);
    const next = { ...base, ...saved, ...patch, show: { ...base.show, ...saved?.show, ...patch.show } };
    await setSetting("label_cfg", next);
    return next;
  });
}

export function StickerQuickBar({ cfg, onChange, onSettings }: { cfg: LabelCfg; onChange?: (c: LabelCfg) => void; onSettings?: () => void }) {
  const { me } = useApp();
  const [tick, setTick] = useState("");
  const apply = async (patch: Partial<LabelCfg>, what: string) => {
    const next = await saveLabelPatch(cfg, patch);
    onChange?.(next);
    setTick(what);
    window.setTimeout(() => setTick(t => (t === what ? "" : t)), 2500);
  };
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const step = (key: "offX" | "offY" | "font", d: number, what: string, min = -20, max = 20) =>
    apply({ [key]: Math.max(min, Math.min(max, r2((Number(cfg[key]) || 0) + d))) } as Partial<LabelCfg>, what);
  const direct = cfg.output === "qz" || cfg.output === "tspl";
  const on = (k: LabelPart) => k === "collection" ? !!cfg.show.collection : k === "material" ? !!cfg.show.material : k === "item" ? cfg.show.item : k === "ref" ? (cfg.show.ref ?? cfg.show.style) : k === "style" ? cfg.show.style : k === "color" ? cfg.show.color
    : k === "tk" ? cfg.show.tk : k === "cost" ? cfg.show.cost_code || !!cfg.show.line : cfg.show.code;
  const order = labelOrder(cfg.order), shown = order.filter(on);
  // jump over hidden parts, so one tap always visibly moves it past its visible neighbour
  const shift = (k: LabelPart, by: -1 | 1): LabelPart[] => {
    const target = shown[shown.indexOf(k) + by]; if (!target) return order;
    const o = order.filter(x => x !== k), t = o.indexOf(target);
    o.splice(by < 0 ? t : t + 1, 0, k); return o;
  };
  const up = (k: LabelPart) => shift(k, -1), down = (k: LabelPart) => shift(k, 1);
  const dark = cfg.density ?? DEFAULT_LABEL_DENSITY;
  if (!can(me, "printers.manage")) return null;   // printer & sticker settings are their own permission (owner, 22 Oct)
  return (
    <div className="sticker-quick" aria-label="Sticker settings">
      <div className="sq-row">
        <span className="sq-h">On the sticker</span>
        {FIELDS.map(([k, label]) => (
          <button key={k} type="button" className="chip" aria-pressed={k === "ref" ? !!(cfg.show.ref ?? cfg.show.style) : !!cfg.show[k]}
            onClick={() => { const on = k === "ref" ? (cfg.show.ref ?? cfg.show.style) : !!cfg.show[k]; void apply({ show: { ...cfg.show, [k]: !on } }, `${label} ${on ? "off" : "on"}`); }}>{label}</button>))}
      </div>
      {cfg.mode === "roll" && cfg.cols > 1 && <div className="sq-row">
        <span className="sq-h">New line</span>
        <button type="button" className="chip" aria-pressed={cfg.newRow ?? true} onClick={() => void apply({ newRow: !(cfg.newRow ?? true) }, (cfg.newRow ?? true) ? "Lines run on" : "Each line on a new row")}>Each line starts a new row (blanks left)</button>
      </div>}
      {/* where each thing sits, top to bottom (owner, 22 Oct) */}
      <div className="sq-row sq-order">
        <span className="sq-h">Order, top to bottom</span>
        {shown.map((k, i) => <span key={k} className="sq-part">
          <button type="button" className="btn sm" title={`Move ${PART_NAMES[k]} up`} disabled={i === 0} onClick={() => void apply({ order: up(k) }, `${PART_NAMES[k]} moved up`)}>‹</button>
          <b className="xs">{i + 1}. {PART_NAMES[k]}</b>
          <button type="button" className="btn sm" title={`Move ${PART_NAMES[k]} down`} disabled={i === shown.length - 1} onClick={() => void apply({ order: down(k) }, `${PART_NAMES[k]} moved down`)}>›</button>
        </span>)}
        {cfg.order && <button type="button" className="linkbtn xs" onClick={() => void apply({ order: undefined }, "Usual order")}>Usual order</button>}
      </div>
      {cfg.show.code && <div className="xs mut">“Product code” (letters like RUCJJMEGSEY) is this app's own number for the product. The QR already carries it, so it can be switched off: tap <b>Product code</b>.</div>}
      {cfg.show.rate && <div className="xs mut">Big line at the bottom, e.g. <b className="mono">{cfg.cur ?? "₹"}426{cfg.show.qty ? "X1PCS" : ""}</b>: {cfg.cur === "9" ? <>“9” is only the old stickers’ mark, then </> : null}the selling rate ₹426 — the bill’s selling rate, or your shop pricing worked out from the cost (Settings › Prices){cfg.show.qty ? <>, then X and the pieces in each packet (the X column)</> : null}.</div>}
      <div className="sq-row">
        <span className="sq-h">Position</span>
        <span className="sq-pair"><button type="button" className="btn sm" title="Move the print left" onClick={() => void step("offX", -0.25, "Moved left")}>←</button>
          <span className="mono xs">{cfg.offX || 0} mm</span>
          <button type="button" className="btn sm" title="Move the print right" onClick={() => void step("offX", 0.25, "Moved right")}>→</button></span>
        <span className="sq-pair"><button type="button" className="btn sm" title="Move the print up" onClick={() => void step("offY", -0.25, "Moved up")}>↑</button>
          <span className="mono xs">{cfg.offY || 0} mm</span>
          <button type="button" className="btn sm" title="Move the print down" onClick={() => void step("offY", 0.25, "Moved down")}>↓</button></span>
        <span className="sq-h">Text</span>
        <span className="sq-pair"><button type="button" className="btn sm" title="Smaller words" onClick={() => void step("font", -0.5, "Smaller text", 3, 14)}>A−</button>
          <span className="mono xs">{cfg.font} pt</span>
          <button type="button" className="btn sm" title="Bigger words" onClick={() => void step("font", 0.5, "Bigger text", 3, 14)}>A+</button></span>
        {direct && <><span className="sq-h">Dark</span>
          <span className="sq-pair"><button type="button" className="btn sm" title="Lighter print" onClick={() => void apply({ density: Math.max(0, dark - 1) }, "Lighter")}>−</button>
            <span className="mono xs">{dark}</span>
            <button type="button" className="btn sm" title="Darker print" onClick={() => void apply({ density: Math.min(15, dark + 1) }, "Darker")}>+</button></span></>}
        <span className="grow" />
        {tick ? <span className="xs ok-text" role="status">✓ {tick} · saved</span> : <span className="xs mut">Saved on this computer as you tap</span>}
        {onSettings ? <button className="linkbtn xs" onClick={onSettings}>All printer settings</button> : <a className="xs" href="#/labels">All printer settings</a>}
      </div>
    </div>
  );
}
