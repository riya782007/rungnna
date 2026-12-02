import { DeleteButton } from "../components/DeleteButton";
import { confirmDelete } from "../lib/confirm-delete";
import { useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { db, type StoreTransfer } from "../lib/db";
import { currentStore, dispatchTransfer, receiveTransfer, storeStock } from "../lib/stores";
import { CompaniesAdmin } from "../components/CompaniesAdmin";
import { findByScan } from "../lib/products";
import { isRfidTag, normTag } from "../lib/rfid";
import { useApp, toast } from "../lib/app";
import { Head, LocationSelect } from "../components/common";
import { CameraScanner } from "../components/Scanner";
export default function Stores() {
  const { me, store } = useApp(); const owner = me?.role === "owner";
  const stores = useLiveQuery(() => db.stores.filter(s => !s.deleted && !!s.active && s.kind !== "estimate").toArray(), [], []);
  const transfers = useLiveQuery(() => db.store_transfers.filter(t => !t.deleted && (t.from_store === store || t.to_store === store)).reverse().sortBy("at"), [store], []);
  const [dest, setDest] = useState(""), [rack, setRack] = useState(""), [items, setItems] = useState<StoreTransfer["items"]>([]), [scan, setScan] = useState(false), [raw, setRaw] = useState(""), [busy, setBusy] = useState(false), [racks, setRacks] = useState<Record<string, string>>({});
  const run = async (f: () => Promise<void>) => { setBusy(true); try { await f(); } catch (e: any) { toast(e.message, true); } finally { setBusy(false); } };
  const add = async (raw: string) => { if (!rack) throw new Error("Choose source rack first"); const tag = isRfidTag(raw) ? normTag(raw) : "", p = await findByScan(raw); if (!p) throw new Error("Item not found"); setItems(rows => { if (tag && rows.some(r => r.tags?.includes(tag))) return rows; const old = rows.find(r => r.product_id === p.id && r.from_loc === rack); return old ? rows.map(r => r === old ? { ...r, qty: r.qty + 1, tags: tag ? [...(r.tags || []), tag] : r.tags } : r) : [...rows, { product_id: p.id, qty: 1, from_loc: rack, tags: tag ? [tag] : undefined }]; }); setRaw(""); };
  const stock = useLiveQuery(() => storeStock(store), [store], []);
  const products = useLiveQuery(() => db.products.toArray(), [], []);
  return <div className="stack"><Head title="Companies & transfers" sub="Master view: only you see this. Moving goods between companies is a transfer; between two GSTINs, ask your CA how to bill it." />
    {owner && <>
      <details className="card pad stack">
        <summary className="b">Daily work, accounts and stock transfers</summary>
        <ol className="stack sm">
          <li>Open the day-to-day company in one browser profile and the accounts company in a separate browser profile. Sign in with the appropriate company entry code and PIN in each profile.</li>
          <li>For sales already recorded, use <a href="#/reports">Reports</a>, select the source company and date range, then export Sales register to Excel for reconciliation (set Factor to 1) or use Tally for recorded GST transactions. Review the export with your accountant before importing or posting entries.</li>
          <li>To transfer unsold stock, open the source company as master owner, choose the destination company and source rack, and add the pieces below. Dispatch, then switch to the destination company, select its receiving racks, and use Receive into racks.</li>
        </ol>
        <p className="sm mut">Stock transfers record physical inventory. Existing invoices stay with the issuing company. The Tally export excludes estimates.</p>
      </details>
      <CompaniesAdmin />
    </>}
    <section className="stack"><h3>Transfer out</h3><label className="f">To company<select className="in" value={dest} onChange={e => setDest(e.target.value)}><option value="">Choose company</option>{stores.filter(s => s.id !== currentStore()).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
      <LocationSelect value={rack} onChange={setRack} buckets={false} label="Source rack" />
      {!!rack && <details className="card pad">
        <summary>Choose from source rack stock</summary>
        {stock.filter(c => c.loc_id === rack && c.qty > 0).map(c => {
          const p = products.find(p => p.id === c.product_id && !p.deleted);
          if (!p) return null;
          const added = items.some(x => x.product_id === p.id && x.from_loc === rack);
          return <div className="row item" key={c.key}><span className="grow">{[p.item, p.style, p.color].filter(Boolean).join(" · ")} · {c.qty} pcs</span>
            <button className="btn sm" disabled={busy || added} onClick={() => setItems(old => [...old, { product_id: p.id, from_loc: rack, qty: c.qty }])}>{added ? "Added" : "Add stock line"}</button></div>;
        })}
      </details>}
      <form className="row" onSubmit={e => { e.preventDefault(); run(() => add(raw)); }}><input className="in grow" value={raw} onChange={e => setRaw(e.target.value)} placeholder="Item barcode / RFID" /><button className="btn" disabled={busy || !raw}>Add</button><button type="button" className="btn" onClick={() => setScan(true)}>Scan</button></form>
      {items.map((item, i) => <div className="row" key={i}><span className="grow">{products.find(p => p.id === item.product_id)?.item} · {products.find(p => p.id === item.product_id)?.code}</span><input aria-label="Pieces" className="in" style={{ width: 90 }} type="number" min={1} disabled={!!item.tags?.length} value={item.qty} onChange={e => setItems(items.map((x, j) => j === i ? { ...x, qty: Number(e.target.value) } : x))} /><DeleteButton className="btn" onDelete={async () => { if (await confirmDelete("Remove this transfer line?")) setItems(old => old.filter(x => x !== item)); }}>Remove</DeleteButton></div>)}
      <button className="btn p" disabled={busy || !dest || !items.length} onClick={() => run(async () => { await dispatchTransfer(dest, items, me!.id); setItems([]); toast("Stock in transit"); })}>Dispatch transfer</button>
    </section>
    <section className="stack"><h3>Transfers</h3>{transfers.map(t => <div className="stack transfer-row" key={t.id}><div className="row"><b>{t.no}</b><span>{stores.find(s => s.id === t.from_store)?.name} → {stores.find(s => s.id === t.to_store)?.name}</span><span className="pill">{t.status.replace(/_/g, " ")}</span></div>
      {t.status === "in_transit" && t.to_store === currentStore() && <>{t.items.map((x, i) => <LocationSelect key={i} value={racks[t.id + i] || ""} onChange={v => setRacks({ ...racks, [t.id + i]: v })} label={`${products.find(p => p.id === x.product_id)?.item || "Item"} · ${x.qty} pcs`} buckets={false} />)}<button className="btn p" disabled={busy || t.items.some((_, i) => !racks[t.id + i])} onClick={() => run(async () => { await receiveTransfer(t.id, Object.fromEntries(t.items.map((_, i) => [String(i), racks[t.id + i]])), me!.id); toast("Stock received"); })}>Receive into racks</button></>}
    </div>)}</section>
    {scan && <section className="stack"><CameraScanner onCode={r => run(() => add(r))} paused={busy} /><button className="btn" onClick={() => setScan(false)}>Close camera</button></section>}
  </div>;
}
