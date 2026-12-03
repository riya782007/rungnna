import { lazy, Suspense, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { db, type Product } from "../lib/db";
import { findByScan, saveProduct, label } from "../lib/products";
import { getShop } from "../lib/billing";
import { toast, go, useApp } from "../lib/app";
import { Head, Thumb, Modal, PhotoButton, locName } from "../components/common";
import { photoSrc } from "../lib/image";
import { confirmDelete } from "../lib/confirm-delete";
import { WedgeInput } from "../components/Scanner";
import { displayFloor, galleryItem, galleryMaterial, galleryRate, gallerySales, galleryStock, matchesGalleryProduct, photoItemHistory } from "../lib/photo-inventory";
import { can } from "../lib/roles";
import { usePrivate } from "../lib/privacy";
import { when } from "../lib/format";

const CropPhoto = lazy(() => import("../components/CropPhoto"));
const Camera = lazy(() => import("../components/CustomerCamera"));

/* Owner, 24 Oct (voice): "the bangles we've stickered — how do we take their pictures in the workflow, and how do
   we share them with customers?" Two steps on one screen, nothing to set up:
   1. Scan a sticker → the camera opens → one tap saves the photo on that item → scan the next one.
   2. Tick the photographed items → "Share" sends them (photo sheets with style and rate written under each picture)
      straight to WhatsApp from a phone, or saves the sheets on a computer to attach in WhatsApp Web. */
const emptyStock = { totals: new Map<string, number>(), floors: [] as string[] };
const shopDay = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" });
const rupees = (p: number) => "₹" + (p / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 });

async function photoBlob(p: Product): Promise<Blob | null> {
  if (p.photo_id) { const row = await db.photos.get(p.photo_id); if (row?.blob) return row.blob; }
  if (p.photo_url) { try { const r = await fetch(p.photo_url, { mode: "cors" }); if (r.ok) return await r.blob(); } catch { /* not reachable */ } }
  return null;
}

/** Photo sheets: up to 9 pictures each (3 × 3), the shop's name on top, style · colour · rate under every picture. */
export async function photoSheets(items: Product[], opts: { prices: boolean; shop: string }): Promise<File[]> {
  const out: File[] = [], per = 9, cols = 3, cell = 420, cap = 64, head = 70;
  for (let s = 0; s < items.length; s += per) {
    const group = items.slice(s, s + per), rows = Math.ceil(group.length / cols);
    const c = document.createElement("canvas"); c.width = cols * cell; c.height = head + rows * (cell + cap);
    const g = c.getContext("2d")!;
    g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = "#0A4034"; g.fillRect(0, 0, c.width, head);
    g.fillStyle = "#F7EED8"; g.font = "bold 30px Arial"; g.textBaseline = "middle";
    g.fillText(opts.shop, 20, head / 2);
    g.font = "20px Arial"; const pg = `${Math.floor(s / per) + 1}/${Math.ceil(items.length / per)}`; g.fillText(pg, c.width - g.measureText(pg).width - 20, head / 2);
    for (let i = 0; i < group.length; i++) {
      const p = group[i], x = (i % cols) * cell, y = head + Math.floor(i / cols) * (cell + cap);
      const blob = await photoBlob(p);
      if (blob) {
        const bmp = await createImageBitmap(blob);
        const k = Math.max(cell / bmp.width, cell / bmp.height), w = bmp.width * k, h = bmp.height * k;   // fill the square
        g.save(); g.beginPath(); g.rect(x + 4, y + 4, cell - 8, cell - 8); g.clip();
        g.drawImage(bmp, x + (cell - w) / 2, y + (cell - h) / 2, w, h); g.restore(); bmp.close?.();
      } else { g.fillStyle = "#F2EADA"; g.fillRect(x + 4, y + 4, cell - 8, cell - 8); }
      g.fillStyle = "#241B2E"; g.font = "bold 22px Arial";
      const line1 = [p.style || p.item, p.color].filter(Boolean).join(" · ").slice(0, 34);
      g.fillText(line1, x + 12, y + cell + 20);
      g.font = "20px Arial"; g.fillStyle = "#3D3346";
      const line2 = [p.item && p.style ? p.item : "", opts.prices && p.rate ? rupees(p.rate) + (p.pack && p.pack > 1 ? ` × ${p.pack}` : "") : ""].filter(Boolean).join("  ");
      g.fillText(line2.slice(0, 36), x + 12, y + cell + 46);
    }
    const blob = await new Promise<Blob>((ok, bad) => c.toBlob(b => (b ? ok(b) : bad(new Error("sheet"))), "image/jpeg", 0.88));
    out.push(new File([blob], `rungnna-photos-${new Date().toISOString().slice(0, 10)}-${Math.floor(s / per) + 1}.jpg`, { type: "image/jpeg" }));
  }
  return out;
}

export default function PhotoRound() {
  const [current, setCurrent] = useState<Product | null>(null);
  const [cam, setCam] = useState(false);
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [prices, setPrices] = useState(true);
  const [busy, setBusy] = useState(false);
  const { me, store } = useApp();
  const canEdit = can(me, "products.edit");
  const showStock = can(me, "stock.view");
  const showSales = showStock && (can(me, "sales.today") || can(me, "bills.all"));
  const estimates = usePrivate();
  const [open, setOpen] = useState("");
  const [search, setSearch] = useState(""), [item, setItem] = useState(""), [material, setMaterial] = useState("");
  const [min, setMin] = useState(""), [max, setMax] = useState(""), [floor, setFloor] = useState("");
  const [sort, setSort] = useState("recent"), [limit, setLimit] = useState(60);
  const filter = useDeferredValue(search);
  const { totals: stock, floors } = useLiveQuery(() => showStock ? galleryStock(store, floor) : undefined, [showStock, store, floor])
    || emptyStock;
  const needsPace = showSales && sort !== "recent";
  const sales = useLiveQuery(() => needsPace ? gallerySales(store, estimates) : new Map<string, number>(), [needsPace, store, estimates], new Map<string, number>());
  const withPhotos = useLiveQuery(() => db.products.filter(p => !p.deleted && !!(p.photo_id || p.photo_url)).toArray(), [], [] as Product[]);
  const options = useMemo(() => ({
    items: [...new Set(withPhotos.map(p => galleryItem(p.item)).filter(Boolean))].sort(),
    materials: [...new Set(withPhotos.flatMap(p => [galleryMaterial(p.material), galleryMaterial(p.category)]).filter(Boolean))].sort(),
  }), [withPhotos]);
  const list = useMemo(() => {
    const lo = min ? Math.round(Number(min) * 100) : null, hi = max ? Math.round(Number(max) * 100) : null;
    return withPhotos.filter(p => (!floor || (stock.get(p.id) || 0) > 0)
      && matchesGalleryProduct(p, { search: filter, item, material, min: lo, max: hi })).sort((a, b) => {
      const pace = (sales.get(b.id) || 0) - (sales.get(a.id) || 0);
      return (needsPace ? (sort === "fast" ? pace : -pace) : 0) || b.updated_at.localeCompare(a.updated_at);
    });
  }, [withPhotos, filter, item, material, min, max, floor, stock, needsPace, sales, sort]);
  useEffect(() => { setLimit(60); }, [filter, item, material, min, max, floor, sort]);
  const today = shopDay.format(new Date());
  const chosen = useMemo(() => picked ?? new Set(withPhotos.filter(p => Number.isFinite(Date.parse(p.updated_at)) && shopDay.format(new Date(p.updated_at)) === today).map(p => p.id)), [picked, withPhotos, today]);
  const sel = list.filter(p => chosen.has(p.id));
  const index = list.findIndex(p => p.id === open);
  const stockCount = list.reduce((n, p) => n + Math.max(0, stock.get(p.id) || 0), 0);

  const onCode = async (raw: string) => {
    const r = raw.trim(); if (!r) return;
    let p = await findByScan(r).catch(() => undefined);
    if (!p) {   // a style typed by hand
      const same = await db.products.filter(x => !x.deleted && (x.style || "").toUpperCase() === r.toUpperCase()).toArray();
      p = same.length === 1 ? same[0] : undefined;
    }
    if (!p) return toast("Not found — scan the item's sticker", true);
    setCurrent(p); setCam(true);
  };
  const savePic = async (photo_id: string) => {
    if (!current || !canEdit) return;
    const fresh = await db.products.get(current.id);
    if (!fresh || fresh.deleted) return toast("This product is no longer available", true);
    await saveProduct({ ...fresh, photo_id, photo_url: undefined });
    setPicked(s => (s ? new Set([...s, fresh.id]) : s));
    toast(`Photo saved · ${label(fresh)} — scan the next sticker`);
    setCam(false); setCurrent(null);
  };
  const share = async () => {
    if (!sel.length) return toast("Tick the items to send", true);
    setBusy(true);
    try {
      const shop = (await getShop()).name || "RUNGNNA JEWELLERY & CO";
      const files = await photoSheets(sel, { prices, shop });
      const text = `${shop} — ${sel.length} design${sel.length === 1 ? "" : "s"}`;
      if (navigator.canShare?.({ files })) { await navigator.share({ files, text }); return; }
      for (const f of files) { const a = document.createElement("a"); a.href = URL.createObjectURL(f); a.download = f.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); }
      toast(`${files.length} photo sheet${files.length === 1 ? "" : "s"} saved in Downloads — attach them in WhatsApp`);
    } catch (e: any) { if (!/abort|cancel/i.test(String(e?.name || e?.message))) toast(e.message || "Could not share", true); }
    finally { setBusy(false); }
  };

  return <div className="stack">
    <Head eyebrow="Catalogue" title="Photos → customers" sub="Find photographed products, check stock and share selected photos on WhatsApp.">
      {canEdit && <a className="btn" href="#/add">Add inventory with photo</a>}
    </Head>
    {canEdit && <div className="card pad stack">
      <b>1. Take photos</b>
      <WedgeInput onCode={c => void onCode(c)} placeholder="Scan the item's sticker (or type its style) and press Enter" />
      {current && <div className="row" style={{ gap: 10 }}><Thumb photo_id={current.photo_id} url={current.photo_url} text={current.item} size={56} />
        <span className="grow"><b>{label(current)}</b><div className="xs mut">{current.rate ? rupees(current.rate) : ""}</div></span>
        <button className="btn p" onClick={() => setCam(true)}>Take photo</button></div>}
      {cam && current && <Suspense fallback={<div role="status">Opening camera…</div>}>
        <Camera title={`Photo · ${label(current)}`} facing="environment" settingKey="product_camera" onPhoto={id => savePic(id).catch(e => toast(e.message || "Could not save the photo", true))} onClose={() => { setCam(false); }} />
      </Suspense>}
    </div>}
    <div className="card pad stack">
      <div className="grid g3">
        <label className="f">Find product<input className="in" value={search} onChange={e => setSearch(e.target.value)} placeholder="Item, material, style or code" /></label>
        <label className="f">Product name<select className="in" value={item} onChange={e => setItem(e.target.value)}><option value="">All items</option>{options.items.map(x => <option key={x}>{x}</option>)}</select></label>
        <label className="f">Material / category<select className="in" value={material} onChange={e => setMaterial(e.target.value)}><option value="">All materials</option>{options.materials.map(x => <option key={x}>{x}</option>)}</select></label>
        <label className="f">Minimum rate ₹<input className="in" type="number" min="0" step="0.01" value={min} onChange={e => setMin(e.target.value)} /></label>
        <label className="f">Maximum rate ₹<input className="in" type="number" min="0" step="0.01" value={max} onChange={e => setMax(e.target.value)} /></label>
        {showStock && <label className="f">Stock floor<select className="in" value={floor} onChange={e => setFloor(e.target.value)}><option value="">All floors</option>{floors.map(f => <option key={f} value={f}>{displayFloor(f)}</option>)}</select></label>}
      </div>
      <div className="row">
        <span className="grow sm"><b>{list.length} {list.length === 1 ? "design" : "designs"}{showStock ? ` · ${stockCount} in stock` : ""}</b>{showStock && <span className="mut"> · {floor ? displayFloor(floor) : "all floors"}</span>}</span>
        {showSales && <label className="f">Order<select className="in" value={sort} onChange={e => setSort(e.target.value)}>
          <option value="recent">Recently updated</option><option value="fast">Most sold in 30 days</option><option value="slow">Least sold in 30 days</option>
        </select></label>}
      </div>
      {min && max && Number(min) > Number(max) && <div className="note warn">Maximum rate must be at least the minimum.</div>}
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <b className="grow">Send to customers · {sel.length} ticked</b>
        <label className="row xs"><input type="checkbox" checked={prices} onChange={e => setPrices(e.target.checked)} /> Show rates</label>
        <button className="linkbtn" onClick={() => setPicked(new Set([...chosen, ...list.map(p => p.id)]))}>Tick matches</button>
        <button className="linkbtn" onClick={() => setPicked(new Set())}>Untick all</button>
        <button className="btn p" disabled={busy || !sel.length} onClick={() => void share()}>{busy ? "Making…" : "Share on WhatsApp"}</button>
      </div>
      {!list.length && <div className="xs mut">{withPhotos.length ? "No photographed products match these filters." : "No photos yet."}</div>}
      <div className="photo-grid">{list.slice(0, limit).map(p => <div key={p.id} className={"photo-tile" + (chosen.has(p.id) ? " on" : "")}>
        <input type="checkbox" aria-label={"Tick " + label(p)} checked={chosen.has(p.id)} onChange={e => setPicked(() => { const n = new Set(chosen); e.target.checked ? n.add(p.id) : n.delete(p.id); return n; })} />
        <button type="button" className="linkbtn" aria-label={"Open photo " + label(p)} style={{ padding: 0 }} onClick={() => setOpen(p.id)}><Thumb photo_id={p.photo_id} url={p.photo_url} text={p.item} size={120} /></button>
        <span className="xs"><b>{p.item}</b>{p.style ? " · " + p.style : ""}</span>
        <span className="xs mut">{[p.material || p.category, galleryRate(p) > 0 ? rupees(galleryRate(p)) : "", showStock ? `${stock.get(p.id) || 0} in stock` : ""].filter(Boolean).join(" · ")}</span>
        {needsPace && <span className="xs mut">{sales.get(p.id) || 0} sold in 30 days</span>}
      </div>)}</div>
      {list.length > limit && <button className="btn" onClick={() => setLimit(n => n + 60)}>Show more photos ({list.length - limit})</button>}
      {index >= 0 && <PhotoOpen key={open} product={list[index]} store={store} canEdit={canEdit} showStock={showStock} showSales={showSales} seeCost={can(me, "rates.view")} estimates={estimates}
        index={index} total={list.length} onStep={delta => { const next = list[index + delta]; if (next) setOpen(next.id); }} onClose={() => setOpen("")} />}

    </div>
  </div>;
}

function PhotoOpen({ product, store, canEdit, showStock, showSales, seeCost, estimates, index, total, onStep, onClose }: {
  product: Product; store: string; canEdit: boolean; showStock: boolean; showSales: boolean; seeCost: boolean; estimates: boolean;
  index: number; total: number; onStep: (delta: number) => void; onClose: () => void;
}) {
  const p = useLiveQuery(() => db.products.get(product.id), [product.id]) || product;
  const history = useLiveQuery(() => showStock ? photoItemHistory(p, store, showSales, estimates) : undefined, [p.id, store, showStock, showSales, estimates]);
  const [src, setSrc] = useState<string | null>(null), [crop, setCrop] = useState(false);
  const [moreHistory, setMoreHistory] = useState(false);
  const swipe = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => { let on = true; setSrc(null); photoSrc(p.photo_id, p.photo_url).then(s => on && setSrc(s || "")).catch(() => on && setSrc("")); return () => { on = false; }; }, [p.photo_id, p.photo_url]);
  useEffect(() => {
    if (crop) return;
    const key = (e: KeyboardEvent) => {
      if (!(e.key === "ArrowLeft" || e.key === "ArrowRight") || (e.target instanceof HTMLElement && e.target.closest("input,textarea,select,[contenteditable]"))) return;
      e.preventDefault(); onStep(e.key === "ArrowLeft" ? -1 : 1);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [crop, onStep]);
  const put = async (photo_id: string | undefined) => {
    const fresh = await db.products.get(p.id);
    if (!fresh || fresh.deleted) throw new Error("This product is no longer available");
    await saveProduct({ ...fresh, photo_id, photo_url: undefined });
    toast(photo_id ? `Photo saved · ${label(fresh)}` : `Photo removed · ${label(fresh)}`);
    if (!photo_id) onClose();
  };
  const updatePhoto = (id?: string) => void put(id).catch(e => toast(e.message || "Could not update the photo", true));
  if (crop) return <Suspense fallback={<div role="status">Opening crop…</div>}>
    <CropPhoto photo_id={p.photo_id} photo_url={p.photo_url} onApply={put} onClose={() => setCrop(false)} />
  </Suspense>;
  return <Modal title={label(p)} onClose={onClose}>
    <div className="stack">
      <div className="photo-stage" onTouchStart={e => {
        const first = e.touches[0]; swipe.current = e.touches.length === 1 ? { x: first.clientX, y: first.clientY } : null;
      }} onTouchCancel={() => { swipe.current = null; }} onTouchEnd={e => {
        const first = swipe.current, last = e.changedTouches[0]; swipe.current = null;
        if (!first || !last) return;
        const dx = last.clientX - first.x, dy = last.clientY - first.y;
        if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 1.4) onStep(dx > 0 ? -1 : 1);
      }}>
        {src ? <img src={src} alt={label(p)} draggable={false} />
          : <div className="pad" style={{ color: "#eee", textAlign: "center" }}>{src === null ? "Loading…" : "Photo unavailable on this device."}</div>}
      </div>
      <div className="row between">
        <button className="btn sm" onClick={() => onStep(-1)} disabled={index === 0}>← Previous photo</button>
        <span className="xs mut">{index + 1} of {total}</span>
        <button className="btn sm" onClick={() => onStep(1)} disabled={index + 1 >= total}>Next photo →</button>
      </div>
      <div className="sm">{[p.code, p.material || p.category, p.color, galleryRate(p) ? rupees(galleryRate(p)) + " per unit" : ""].filter(Boolean).join(" · ")}</div>
      {p.notes && <div className="sm" style={{ whiteSpace: "pre-wrap" }}>{p.notes}</div>}
      {showStock && (p.vendor_name || (seeCost && p.cost)) && <div className="sm">
        {[p.vendor_name && "Product vendor · " + p.vendor_name, seeCost && p.cost && "Last recorded cost " + rupees(p.cost) + " per unit"].filter(Boolean).join(" · ")}
      </div>}
      {history && <div className="stack">
        <div className="sm"><b>In stock</b> · {history.stock.reduce((n, row) => n + row.qty, 0)}{history.stock.length ? " · " + history.stock.map(row => `${locName(row.location) || displayFloor(row.location.floor)} ${row.qty}`).join(" · ") : ""}</div>
        <section className="stack">
          <b className="sm">Stock received</b>
          {!history.received.length && <span className="sm mut">No intake recorded in this company.</span>}
          {history.received.slice(0, moreHistory ? undefined : 3).map(row => <div className="sm" key={row.key}>
            {when(row.at)} · {row.qty} {p.type}{row.vendor ? " · " + row.vendor : ""}{seeCost && row.cost ? " · " + rupees(row.cost) + " cost per unit" : ""}
          </div>)}
        </section>
        {showSales && <section className="stack">
          <b className="sm">Sold · {history.soldRecently} in the last 30 days</b>
          {!history.sold.length && <span className="sm mut">No recorded sales in this company.</span>}
          {history.sold.slice(0, moreHistory ? undefined : 3).map(row => <div className="sm" key={row.key}>
            {when(row.at)} · {row.qty} {p.type}{row.rates.length ? " · " + rupees(row.rates[0]) + (row.rates.length > 1 ? "–" + rupees(row.rates[row.rates.length - 1]) : "") + " per unit" : ""}
          </div>)}
        </section>}
        {(history.received.length > 3 || history.sold.length > 3) && <button className="btn sm" onClick={() => setMoreHistory(value => !value)}>{moreHistory ? "Show recent activity" : "Show all activity"}</button>}
      </div>}
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        {canEdit && <><PhotoButton webcam label="Retake / change photo" onChange={updatePhoto} />
          <button className="btn" disabled={!src} onClick={() => setCrop(true)}>Crop photo</button>
          <button className="btn bad" onClick={async () => { if (await confirmDelete("Take this photo off " + label(p) + "?")) updatePhoto(); }}>Remove photo</button></>}
        {showStock && <button className="btn" onClick={() => go("product/" + p.id)}>Open product</button>}
      </div>
    </div>
  </Modal>;
}
