import { askText } from "../components/AskHost";
import { useEstimateAmount } from "../lib/tradeCode";
import { DeleteButton } from "../components/DeleteButton";
import { confirmDelete } from "../lib/confirm-delete";
import { SelectAll } from "../components/SelectAll";
import { useEffect, useMemo, useState } from "react";
import { fillBillNames } from "../lib/billing-products";
import { documentAmount } from "../lib/estimate-display";
import { useLiveQuery } from "dexie-react-hooks";
import { db, put, getSetting, type Bill, type BillType, type Payment } from "../lib/db";
import { BagLabels, ManyBagLabels } from "../components/BagLabels";
import { GstBill } from "../components/GstBill";
import { inStore } from "../lib/scope";
import { priceFor, wholesaleNet, canCreditDiscount, saveRetailDiscount, outstandingDiscountCredit, isDiscountCredit, due, getShop, voidBill, convertToGst, shareBill, billText, waLink, deleteEstimates, totals, gstLabel, isSale, docName, docShort, DEFAULT_SHOP, type Shop } from "../lib/billing";
import { canMerge, mergeable, mergeBills, mergeLines, splitBill, splittable, returnable, returnableBill, buildReturn, saveReturn } from "../lib/docs";
import { usePrivate, visibleBill, lockNow, isEstimate } from "../lib/privacy";
import { Icon } from "../components/Icon";
import { Modal, Switch } from "../components/common";
import { useApp, toast, go } from "../lib/app";
import { can } from "../lib/roles";
import { rupees, toPaise, when } from "../lib/format";
import { Head, Thumb } from "../components/common";
import { VoiceNotes } from "../components/Voice";
import { InvoiceSheet, PrintBill, type PrintFormat } from "../components/Invoice";
import { DeleteEstimates } from "../components/DeleteEstimates";
import { saleLevel, neighbours, rememberNav, NAV_KEY } from "../lib/bill-nav";

export default function Bills({ args }: { args: string[] }) {
  return args[0] ? <BillView id={args[0]} /> : <BillList />;
}

const RANGES: [string, number][] = [["Today", 0], ["7 days", 7], ["30 days", 30], ["All", 99999]];
const STATUS_LABEL: Record<string, string> = { void: "cancelled", merged: "merged", converted: "converted", hold: "on hold", final: "final" };
const statusText = (b: Bill) => b.status === "merged" ? `${b.bill_type === "challan" ? "invoiced" : "merged"} into ${b.merged_into_no || "…"}` : STATUS_LABEL[b.status] || b.status;

function BillList() {
  const { me } = useApp();
  const open = usePrivate();
  const shownNet = useEstimateAmount();   // estimate totals in the shop's trade code on this list only (lib/tradeCode)
  const [range, setRange] = useState(0);
  const [type, setType] = useState<"" | BillType>("");
  const [status, setStatus] = useState<"" | Bill["status"]>("");
  const [level, setLevel] = useState<"" | "retail" | "wholesale">("");
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [del, setDel] = useState<Bill[] | null>(null);
  const [delAll, setDelAll] = useState(false);
  const [merge, setMerge] = useState<Bill[] | null>(null);
  const since = useMemo(() => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - range); return d.toISOString(); }, [range]);
  const bills = useLiveQuery(() => db.bills.where("at").aboveOrEqual(since).reverse().sortBy("at"), [since], []);
  useEffect(() => { if (!open) { setSel(new Set()); if (type === "estimate") setType(""); } }, [open]);
  /* Owner, 14 Nov 18:06 (said "2-3 times before"): the billing counter must be able to reprint one customer's bill,
     but not see everybody's bills and the day's totals. Without "See all bills" the list stays empty until a
     customer name, mobile or bill number is typed, and the totals are not shown. */
  const all = can(me, "bills.all");
  const searchOnly = !all && q.trim().length < 3;
  const list = searchOnly ? [] : bills.filter(b => inStore(b) && visibleBill(b, open) && (!type || b.bill_type === type) && (!status || b.status === status) && (!level || saleLevel(b) === level) &&
    (!q || (b.no + " " + b.party_name + " " + b.party_phone).toLowerCase().includes(q.toLowerCase())));
  const discountCredits = new Map<string, number>();
  for (const note of bills) {
    if (!note.return_of || !inStore(note) || note.deleted || note.status !== "final" || !isDiscountCredit(note)) continue;
    discountCredits.set(note.return_of, (discountCredits.get(note.return_of) || 0) + note.net - note.paid);
  }
  const balanceDue = (bill: Bill) => due(bill) - (discountCredits.get(bill.id) || 0);
  const fin = list.filter(b => b.status === "final" && isSale(b));
  const sum = (f: (b: Bill) => number) => fin.reduce((a, b) => a + f(b), 0);
  const ests = list.filter(b => b.bill_type === "estimate");
  const cns = list.filter(b => b.status === "final" && b.bill_type === "return");
  const manage = open && can(me, "estimates.delete");
  const canBill = can(me, "bill");
  const selected = list.filter(b => sel.has(b.id));
  const selEsts = selected.filter(b => b.bill_type === "estimate");
  const allChallans = selected.length > 0 && selected.every(b => b.bill_type === "challan");
  const why = selected.length ? canMerge(selected) : null;
  const slipBills = selected.filter(b => b.status === "final" && !b.deleted && !!b.no && !!b.party_name?.trim() && b.bill_type !== "return");
  const [slips, setSlips] = useState<Bill[] | null>(null);
  // a saved bill with a customer can be ticked for its parcel slips (owner, 6 Nov), besides merging
  const slipable = (b: Bill) => b.status === "final" && !b.deleted && !!b.no && !!b.party_name?.trim() && b.bill_type !== "return";
  const tickable = (b: Bill) => (canBill && (mergeable(b) || slipable(b))) || (manage && b.bill_type === "estimate");
  useEffect(() => { setSel(new Set()); }, [range, type, status, level, q]);
  const byLevel = (l: "retail" | "wholesale") => { const xs = fin.filter(b => saleLevel(b) === l); return { n: xs.length, net: xs.reduce((a, b) => a + b.net, 0), paid: xs.reduce((a, b) => a + b.paid, 0) }; };
  const ws = byLevel("wholesale"), rt = byLevel("retail");
  const toggle = (id: string) => setSel(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  return (
    <div>
      <Head title="Bills" sub={open ? "Estimates are showing. They hide again when you lock or leave the app." : "Every bill stays on record. Cancelled bills are kept and marked."}>
        {open && me?.role !== "owner" && <button className="btn" onClick={() => lockNow()}>Close estimates</button>}
        {manage && <DeleteButton className="btn bad" onDelete={() => setDelAll(true)}>Delete all estimates</DeleteButton>}
        <button className="btn p" onClick={() => go("bill")}><Icon n="plus" size={18} />New bill</button>
      </Head>
      {all && <div className="grid g4" style={{ marginBottom: 12 }}>
        <div className="tile"><div className="k">Sales</div><div className="v">{rupees(sum(b => b.net))}</div><div className="xs mut">{fin.length} bills{cns.length ? ` · returns ${rupees(cns.reduce((a, b) => a + b.net, 0))}` : ""}</div></div>
        <div className="tile"><div className="k">GST invoices</div><div className="v">{rupees(fin.filter(b => b.bill_type === "gst").reduce((a, b) => a + b.net, 0))}</div><div className="xs mut">GST {rupees(sum(b => b.gst))}</div></div>
        {open && <div className="tile"><div className="k">Estimates</div><div className="v">{rupees(fin.filter(b => b.bill_type === "estimate").reduce((a, b) => a + b.net, 0))}</div><div className="xs mut">{fin.filter(b => b.bill_type === "estimate").length} bills</div></div>}
        <div className="tile"><div className="k">Wholesale · Retail</div><div className="v" style={{ fontSize: "1.05em" }}>{rupees(ws.net)} · {rupees(rt.net)}</div><div className="xs mut">{ws.n} + {rt.n} bills · received {rupees(ws.paid)} + {rupees(rt.paid)}</div></div>
        <div className="tile"><div className="k">Credit given</div><div className="v" style={{ color: "var(--rose)" }}>{rupees(sum(b => Math.max(0, balanceDue(b))))}</div><div className="xs mut">{sum(b => b.total_qty)} pieces sold</div></div>
      </div>}
      <div className="card pad stack" style={{ marginBottom: 12 }}>
        <div className="row">
          <div className="chips">{RANGES.map(([l, n]) => <button key={l} className="chip" aria-pressed={range === n} onClick={() => setRange(n)}>{l}</button>)}</div>
          <select className="in" style={{ width: "auto" }} value={type} onChange={e => setType(e.target.value as any)}>
            <option value="">All types</option><option value="gst">GST invoices</option>{open && <option value="estimate">Estimates</option>}<option value="challan">Challans</option><option value="return">Credit notes</option></select>
          <select className="in" style={{ width: "auto" }} value={status} onChange={e => setStatus(e.target.value as any)}><option value="">All status</option><option value="final">Final</option><option value="hold">On hold</option><option value="merged">Merged / invoiced</option><option value="void">Cancelled</option>{open && <option value="converted">Converted</option>}</select>
          <select className="in" style={{ width: "auto" }} aria-label="Retail or wholesale" value={level} onChange={e => setLevel(e.target.value as any)}><option value="">Retail + wholesale</option><option value="wholesale">Wholesale only</option><option value="retail">Retail only</option></select>
          <input className="in grow" autoFocus={!all} placeholder={all ? "Bill no, customer, phone" : "Type customer name, mobile or bill no. to find the bill"} value={q} onChange={e => setQ(e.target.value)} />
        </div>
        {canBill && <div className="row"><SelectAll ids={list.filter(tickable).map(b => b.id)} selected={sel} onChange={setSel} label="Select all eligible bills shown" />
          <span className="sm mut grow">{selected.length
            ? `${selected.length} selected${why && selected.every(mergeable) && !(manage && selEsts.length === selected.length) ? " — " + why : ""}`
            : `Tick ${open ? "estimates, " : ""}held orders or challans of one customer to merge them into one invoice${manage ? ", or estimates to delete them" : ""}.`}</span>
          {selected.length > 0 && !why && <button className="btn sm p" onClick={() => setMerge(selected)}>{allChallans ? `Convert ${selected.length > 1 ? selected.length + " challans" : "challan"} to invoice` : "Merge into one invoice"}</button>}
          {manage && selEsts.length > 0 && selEsts.length === selected.length && <DeleteButton className="btn sm bad" onDelete={() => setDel(selEsts)}>Delete selected</DeleteButton>}
          {slipBills.length > 0 && <button className="btn sm p" onClick={() => setSlips([...slipBills].sort((a, z) => (a.at < z.at ? -1 : 1)))}>Print parcel slips ({slipBills.length})</button>}
          {selected.length > 0 && <button className="btn sm" onClick={() => setSel(new Set())}>Clear</button>}
          {manage && ests.length > 0 && !selected.length && <DeleteButton className="btn sm bad" onDelete={() => setDel(ests)}>Delete all {ests.length} estimates shown</DeleteButton>}
        </div>}
      </div>
      <div className="card tw"><table>
        <thead><tr>{canBill && <th style={{ width: 36 }} />}<th>Bill</th><th>Customer</th><th>When</th><th className="r">Pcs</th><th className="r">Net</th><th className="r">Due</th><th>Status</th></tr></thead>
        <tbody>{list.map(b => (
          <tr key={b.id} className="click" onClick={() => { rememberNav(list.filter(x => x.status !== "hold").map(x => x.id)); go(b.status === "hold" ? "bill/" + b.id : "bills/" + b.id); }}>
            {canBill && <td onClick={e => e.stopPropagation()}>{tickable(b) && <input type="checkbox" style={{ width: 18, height: 18 }} checked={sel.has(b.id)} onChange={() => toggle(b.id)} aria-label={"Select " + (b.no || "held bill")} />}</td>}
            <td className="mono">{(open || b.bill_type !== "gst") && <span className={"pill " + (b.bill_type === "gst" ? "ok" : b.bill_type === "return" ? "bad" : b.bill_type === "challan" ? "warn" : "")}>{docShort(b)}</span>} {b.no || "—"} <span className={"pill " + (saleLevel(b) === "retail" ? "warn" : "")} title={saleLevel(b) === "retail" ? "Made at the retail rate" : "Made at the wholesale rate"}>{saleLevel(b) === "retail" ? "RETAIL" : "WS"}</span></td>
            <td>{b.party_name || "Walk-in"}<div className="xs mut">{b.party_phone}</div></td>
            <td className="xs">{when(b.at)}</td><td className="r mono">{b.total_qty}</td>
            <td className="r mono b" style={b.bill_type === "return" ? { color: "var(--ok)" } : undefined}>{b.bill_type === "return" ? "−" : ""}{shownNet(b.net, b, rupees)}</td>
            <td className="r mono" style={{ color: "var(--rose)" }}>{b.status === "final" && isSale(b) && balanceDue(b) > 0 ? rupees(balanceDue(b)) : ""}</td>
            <td><span className={"pill " + (b.status === "void" ? "bad" : b.status === "hold" ? "warn" : b.status === "final" ? "ok" : "")}>{statusText(b)}</span></td>
          </tr>))}
          {!list.length && <tr><td colSpan={8} className="empty">No bills in this range.</td></tr>}
        </tbody></table>{searchOnly && <div className="empty"><b>Find a customer's bill</b>Type the customer's name, mobile or the bill number above.</div>}</div>
      {del && <DeleteEstimates bills={del} onClose={() => { setDel(null); setSel(new Set()); }} />}
      {delAll && <DeleteEstimates all onClose={() => { setDelAll(false); setSel(new Set()); }} />}
      {slips && <ManyBagLabels bills={slips} onClose={() => { setSlips(null); setSel(new Set()); }} />}
      {merge && <MergeDialog sources={merge} onClose={() => setMerge(null)} onDone={b => { setMerge(null); setSel(new Set()); go("bills/" + b.id); }} />}
    </div>
  );
}

/* Merge several estimates / held orders / challans of one customer into one invoice (or convert challans). */
function MergeDialog({ sources, onClose, onDone }: { sources: Bill[]; onClose: () => void; onDone: (b: Bill) => void }) {
  const { me } = useApp();
  const open = usePrivate();
  const [shop, setShop] = useState<Shop>(DEFAULT_SHOP);
  const [type, setType] = useState<BillType>("gst");
  const [busy, setBusy] = useState(false);
  useEffect(() => { getShop().then(setShop); }, []);
  const lines = useMemo(() => mergeLines(sources), [sources]);
  const preview = useMemo(() => totals({ ...sources[0], items: lines, bill_type: type, gst_rate: shop.gst_rate, gst_mode: shop.gst_mode, discount_pct: 0,
    discount: sources.reduce((a, s) => a + totals(s, shop.state, shop.gstin).discount, 0), packing: sources.reduce((a, s) => a + s.packing, 0) }, shop.state, shop.gstin), [sources, lines, type, shop]);
  const already = lines.filter(l => l.stock_done).reduce((a, l) => a + l.qty, 0);
  const challans = sources.every(s => s.bill_type === "challan");
  const run = async () => {
    setBusy(true);
    try { const b = await mergeBills(sources, type, shop, me?.id || ""); toast(`${docName(b)} ${b.no} made from ${sources.length} document${sources.length > 1 ? "s" : ""}`); onDone(b); }
    catch (e: any) { toast(e.message, true); setBusy(false); }
  };
  return (
    <Modal title={challans ? "Convert challans to invoice" : "Merge into one invoice"} onClose={onClose}>
      <div className="stack">
        <div className="sm"><b>{sources[0].party_name || "Walk-in"}</b> · {sources.map(s => s.no || "held order").join(", ")}</div>
        <div className="seg" role="group" aria-label="Make">
          <button aria-pressed={type === "gst"} onClick={() => setType("gst")}>GST invoice</button>
          {open && <button aria-pressed={type === "estimate"} onClick={() => setType("estimate")}>Estimate</button>}
        </div>
        <div className="row between sm"><span>{lines.length} lines (combined from {sources.reduce((a, s) => a + s.items.length, 0)})</span><b className="mono">{preview.total_qty} pcs</b></div>
        {preview.discount ? <div className="row between sm"><span>Discount carried over</span><span className="mono">−{rupees(preview.discount)}</span></div> : null}
        {preview.gst ? <div className="row between sm"><span>GST{gstLabel(preview)}</span><span className="mono">{rupees(preview.gst)}</span></div> : null}
        <div className="net"><span>NET</span><b>{rupees(preview.net)}</b></div>
        {preview.paid || sources.some(s => s.advance) ? <div className="xs mut">Payments and advances on the sources move to the new invoice.</div> : null}
        <div className="note sm">{already ? `${already} pieces already left the racks with the sources — they won't be taken off again. ` : ""}
          The sources stay on record, marked “{challans ? "invoiced" : "merged"} into” the new number. Cancelling the new invoice brings them back.</div>
        <button className="btn p big" disabled={busy} onClick={run}>{busy ? "Saving…" : `Make ${type === "gst" ? "GST invoice" : "estimate"}`}</button>
      </div>
    </Modal>
  );
}

/* Owner, 13 Nov (voice): "on a retail bill I should see what the wholesale rate was — when I am not at the shop I
   want to see it". The owner sees each item's wholesale rate beside the retail rate charged, and the difference.
   Owner, 22 Nov (photo: retail ₹108 against wholesale ₹117.60, "the wholesale rate is wrong"): a wholesale estimate
   always gets the shop's usual estimate discount (50%, and any less % after it), so the wholesale customer really
   pays half the list rate. The comparison now uses that price; the list rate is shown beside it. */
function RetailVsWholesale({ b }: { b: Bill }) {
  const [shop, setShop] = useState<Shop>(DEFAULT_SHOP);
  useEffect(() => { getShop().then(setShop); }, []);
  const products = useLiveQuery(() => db.products.bulkGet(b.items.map(l => l.product_id || "")), [b.id, b.items.length], []);
  const rows = b.items.map((l, i) => { const p = products[i]; const list = p ? priceFor(p, "wholesale") : 0; return { l, list, w: wholesaleNet(list, b, shop) }; });
  const retail = rows.reduce((a, r) => a + r.l.amount, 0), whole = rows.reduce((a, r) => a + r.w * r.l.qty, 0);
  const amt = (v: number) => "₹" + documentAmount(b, v);
  const unknown = rows.filter(r => !r.w).length;
  const off = rows.some(r => r.w !== r.list);
  const offText = [shop.est_disc_pct ? shop.est_disc_pct + "%" : "", shop.est_less_pct ? "less " + shop.est_less_pct + "%" : ""].filter(Boolean).join(" + ");
  return <div className="card"><header><h3>Retail bill · wholesale rates</h3><span className="grow" />
    <span className={"pill " + (retail >= whole ? "ok" : "bad")}>{retail >= whole ? "+" : ""}{amt(retail - whole)}</span></header>
    <div className="pad stack">
      <table className="eod-t" style={{ width: "100%" }}><thead><tr><th style={{ textAlign: "left" }}>Item</th><th>Qty</th><th>Retail rate</th>{off && <th>List rate</th>}<th>{off ? "Wholesale (after " + offText + ")" : "Wholesale rate"}</th></tr></thead>
        <tbody>{rows.map(({ l, list, w }) => <tr key={l.id}><td>{[l.item, l.style].filter(Boolean).join(" · ")}</td><td className="r mono">{l.qty}</td>
          <td className="r mono">{amt(l.rate)}</td>{off && <td className="r mono mut">{list ? amt(list) : "—"}</td>}<td className={"r mono" + (w && l.rate < w ? " bad" : "")}>{w ? amt(w) : "—"}</td></tr>)}</tbody></table>
      <div className="row between sm"><span>Charged (retail)</span><b className="mono">{amt(retail)}</b></div>
      <div className="row between sm"><span>Same goods to a wholesale customer</span><b className="mono">{amt(whole)}</b></div>
      <div className="xs mut">Wholesale = today's rate in Products{off ? `, less the usual estimate discount (${offText}) every wholesale estimate gets` : ""}.{unknown ? ` ${unknown} item${unknown > 1 ? "s have" : " has"} no wholesale rate.` : ""}</div>
    </div></div>;
}

function BillView({ id }: { id: string }) {
  const { me } = useApp();
  const b = useLiveQuery(async () => { const bill = await db.bills.get(id); return bill ? fillBillNames(bill) : undefined; }, [id]);
  const related = useLiveQuery(() => db.bills.where("return_of").equals(id).filter(x => !x.deleted).toArray(), [id], []);
  const sources = useLiveQuery(async () => (b?.merged_from?.length ? ((await db.bills.bulkGet(b.merged_from)).filter(Boolean) as Bill[]) : []), [b?.merged_from?.join()], []);
  const [shop, setShop] = useState<Shop>(DEFAULT_SHOP);
  const [printing, setPrinting] = useState<PrintFormat | null>(null);
  const [bags, setBags] = useState(false);
  const [payAmt, setPayAmt] = useState("");
  const [payRecipient, setPayRecipient] = useState("");
  const [split, setSplit] = useState(false);
  const [ret, setRet] = useState(false);
  const [discount, setDiscount] = useState(false);
  const [conv, setConv] = useState(false);
  useEffect(() => { getShop().then(setShop); }, []);
  const openP = usePrivate();
  const nav = useMemo(() => { try { return neighbours(JSON.parse(sessionStorage.getItem(NAV_KEY) || "[]"), id); } catch { return {}; } }, [id]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || printing || document.querySelector(".modal, dialog[open]")) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.closest("input, textarea, select, [contenteditable=true]"))) return;
      const to = e.key === "ArrowRight" ? nav.newer : e.key === "ArrowLeft" ? nav.older : undefined;
      if (to) { e.preventDefault(); go("bills/" + to); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [nav, printing]);
  if (!b) return <div className="card pad">Loading…</div>;
  if (!inStore(b) || !visibleBill(b, openP)) return <div className="card empty"><b>Not available</b>This bill can't be opened here.</div>;
  const d = isSale(b) ? due(b) - outstandingDiscountCredit(related.filter(x => inStore(x))) : 0;
  const boss = can(me, "void");
  const cns = related.filter(x => x.status === "final" && (openP || !isEstimate(x)));
  const addPayment = async (mode: Payment["mode"]) => {
    const amt = toPaise(payAmt); if (!amt) return toast("Enter the amount received first", true);
    try {
      await db.transaction("rw", db.bills, db.outbox, async () => {
        const current = await db.bills.get(id);
        if (!current || current.deleted || !inStore(current) || current.status !== "final" || !isSale(current)) throw new Error("Bill is no longer available");
        const credits = await db.bills.where("return_of").equals(id).filter(x => inStore(x)).toArray();
        const discountCredit = outstandingDiscountCredit(credits);
        if (discountCredit && amt > due(current) - discountCredit) throw new Error("Payment exceeds the balance after the discount");
        await put("bills", { ...current, payments: [...current.payments, { mode, amount: amt, ...(mode === "upi" && payRecipient.trim() ? { recipient: payRecipient.trim() } : {}), ref: "Received " + new Date().toLocaleDateString("en-IN"), at: new Date().toISOString() }], paid: current.paid + amt });
      });
      setPayAmt(""); setPayRecipient(""); toast("Payment recorded");
    } catch (error) { toast(error instanceof Error ? error.message : "Could not record payment", true); }
  };
  return (
    <div>
      <Head eyebrow={docName(b)} title={b.no || "Draft"} sub={`${b.party_name || "Walk-in"} · ${when(b.at)} · ${b.status === "void" ? "CANCELLED" : statusText(b)}${b.price_level === "retail" ? " · RETAIL" : ""}`}>
        {(nav.older || nav.newer) && <div className="row" style={{ gap: 4 }} role="group" aria-label="Other bills in the list">
          <button className="btn" disabled={!nav.older} title="Previous bill (← key)" onClick={() => nav.older && go("bills/" + nav.older)}>‹ Prev</button>
          <button className="btn" disabled={!nav.newer} title="Next bill (→ key)" onClick={() => nav.newer && go("bills/" + nav.newer)}>Next ›</button>
        </div>}
        <button className="btn" onClick={() => setPrinting("a5")}>Print A5</button>
        <button className="btn" onClick={async () => setPrinting(await getSetting<PrintFormat>("thermal_width", "80mm"))}>Thermal</button>
        <button className="btn" onClick={() => setPrinting("packing")}>Packing slip</button>
        {b.status === "final" && <button className="btn" onClick={() => setBags(true)}>Bag labels</button>}
        <button className="btn g" onClick={() => void shareBill(b, shop)}>WhatsApp</button>
      </Head>
      <div className="split">
        <div className="card pad" style={{ overflow: "auto" }}><div className="inv-preview"><InvoiceSheet b={b} shop={shop} format="a5" /></div></div>
        <div className="stack">
          {b.price_level === "retail" && boss && <RetailVsWholesale b={b} />}
          <GstBill b={b} shop={shop} />
          {b.status === "final" && d > 0 && <div className="card"><header><h3>Receive payment</h3><span className="pill bad">Due {rupees(d)}</span></header>
            <div className="pad stack"><input className="in mono" aria-label="Amount received" inputMode="decimal" placeholder="Amount received" value={payAmt} onChange={e => setPayAmt(e.target.value)} />
              <button type="button" className="linkbtn sm" onClick={() => setPayAmt(String(d / 100))}>Use balance {rupees(d)}</button>
              <input className="in" aria-label="UPI received by" placeholder="UPI received by / name (optional)" value={payRecipient} onChange={e => setPayRecipient(e.target.value)} />
              <div className="chips">{(["cash", "upi", "card", "bank"] as const).map(m => <button key={m} className="chip" onClick={() => addPayment(m)}>{m.toUpperCase()}</button>)}</div>
              {b.party_phone && <a className="btn sm" target="_blank" rel="noreferrer" href={waLink(b.party_phone, `Namaste ${b.party_name}, a gentle reminder: ${rupees(d)} is pending on bill ${b.no}.${shop.upi ? `\nUPI: upi://pay?pa=${shop.upi}&am=${(d / 100).toFixed(2)}&cu=INR` : ""}\n— ${shop.name}`)}>💬 Send payment reminder</a>}
            </div></div>}
          <div className="card"><header><h3>Actions</h3></header>
            <div className="pad stack">
              {b.status === "final" && b.bill_type === "estimate" && <button className="btn p" onClick={async () => {
                if (!confirm("Make a GST invoice for this estimate? The estimate stays on record as 'converted'.")) return;
                try { if (!shop.gstin?.trim()) toast("Add the shop's GSTIN in Settings → Shop profile: tax invoices should carry it.", true); const g = await convertToGst(b, shop, me?.id || ""); toast("GST invoice " + g.no); go("bills/" + g.id); }
                catch (e: any) { toast(e.message || "Could not make the GST invoice", true); }
              }}>Convert to GST invoice</button>}
              {b.bill_type === "challan" && mergeable(b) && <button className="btn p" onClick={() => setConv(true)}>Convert challan to invoice</button>}
              {canCreditDiscount(b) && can(me, "billing.returns") && <button className="btn" onClick={() => setDiscount(true)}>Discount after printing</button>}
              {returnableBill(b) && can(me, "billing.returns") && <button className="btn" onClick={() => setRet(true)}>Sales return (credit note)</button>}
              {splittable(b) && b.items.length > 1 && can(me, "billing.merge") && <button className="btn" onClick={() => setSplit(true)}>Split — move lines to a new bill</button>}
              {b.status === "final" && (boss ? <DeleteButton className="btn bad" onDelete={async () => {
                if (!await confirmDelete("Cancel this saved bill and reverse its stock movements?")) return;
                const r = await askText(b.merged_from?.length ? "Reason for cancelling (the merged bills / challans come back as they were):" : "Reason for cancelling this bill (kept on record):"); if (!r) return;
                await voidBill(b, r, me?.name || ""); toast(b.bill_type === "return" ? "Credit note cancelled — pieces taken off the racks again" : "Bill cancelled — pieces returned to their racks");
              }}>Cancel {b.bill_type === "return" ? "credit note" : "bill"} (void)</DeleteButton> : <div className="xs mut">Only the owner or a manager can cancel a bill.</div>)}
              <button className="btn" onClick={() => { navigator.clipboard?.writeText(billText(b, shop)); toast("Bill text copied"); }}>Copy bill text</button>
              {b.converted_from && <a className="btn sm" href={"#/bills/" + b.converted_from}>Open original estimate</a>}
              {b.converted_to && <a className="btn sm" href={"#/bills/" + b.converted_to}>Open GST invoice</a>}
              {b.merged_into && <a className="btn sm" href={"#/bills/" + b.merged_into}>Open {b.merged_into_no || "invoice"} (merged into)</a>}
              {b.return_of && <a className="btn sm" href={"#/bills/" + b.return_of}>Open {b.return_of_no || "original bill"}</a>}
              {sources.filter(s => openP || !isEstimate(s)).map(s => <a key={s.id} className="btn sm" href={"#/bills/" + s.id}>Made from {s.no || "held order"}</a>)}
              {cns.map(c => <a key={c.id} className="btn sm" href={"#/bills/" + c.id}>{isDiscountCredit(c) ? "Discount credit note" : "Credit note"} {c.no} · −{rupees(c.net)}</a>)}
              {b.void_reason && <div className="note bad sm">Cancelled: {b.void_reason}</div>}
            </div></div>
          {(b.photo_id || b.photo_url) && <div className="card pad"><b className="sm">Parcel photo</b><div style={{ marginTop: 8 }}><Thumb photo_id={b.photo_id} url={b.photo_url} size={200} /></div></div>}
          <div className="card pad"><VoiceNotes entity="bill" entityId={b.id} /></div>
        </div>
      </div>
      {bags && <BagLabels bill={b} onClose={() => setBags(false)} />}
      {printing && <PrintBill b={b} shop={shop} format={printing} onDone={() => setPrinting(null)} />}
      {split && <SplitDialog b={b} shop={shop} onClose={() => setSplit(false)} />}
      {discount && <RetailDiscountDialog b={b} shop={shop} onClose={() => setDiscount(false)} />}
      {ret && <ReturnDialog b={b} cns={related} shop={shop} onClose={() => setRet(false)} />}
      {conv && <MergeDialog sources={[b]} onClose={() => setConv(false)} onDone={x => { setConv(false); go("bills/" + x.id); }} />}
    </div>
  );
}

function RetailDiscountDialog({ b, shop, onClose }: { b: Bill; shop: Shop; onClose: () => void }) {
  const { me } = useApp();
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [refund, setRefund] = useState<"" | "cash" | "upi" | "bank" | "card">("");
  const [busy, setBusy] = useState(false);
  return <Modal title="Discount after printing" onClose={onClose}>
    <form className="stack" onSubmit={async e => {
      e.preventDefault();
      if (busy) return;
      setBusy(true);
      try {
        const note = await saveRetailDiscount(b.id, toPaise(amount), reason, shop, me?.id || "", refund || undefined);
        onClose();
        go("bills/" + note.id);
      } catch (error) { toast(error instanceof Error ? error.message : "Could not save credit note", true); }
      finally { setBusy(false); }
    }}>
      <div className="sm">Issue a commercial credit note against {b.no}. The original invoice, GST and stock movements stay as recorded. Select a refund method to record money already returned to the customer.</div>
      <label className="f">Discount ₹<input autoFocus required className="in" inputMode="decimal" pattern="[0-9]+([.][0-9]{1,2})?" value={amount} onChange={e => setAmount(e.target.value)} /></label>
      <label className="f">Reason<input required className="in" value={reason} onChange={e => setReason(e.target.value)} /></label>
      <label className="f">Apply discount as<select className="in" value={refund} onChange={e => setRefund(e.target.value as typeof refund)}>
        <option value="">{b.party_id ? "Credit to customer account" : "Choose refund method"}</option>
        <option value="cash">Cash refund</option><option value="upi">UPI refund</option><option value="bank">Bank refund</option><option value="card">Card refund</option>
      </select></label>
      <button className="btn p" disabled={busy || (!b.party_id && !refund)}>{busy ? "Saving…" : "Save credit note"}</button>
    </form>
  </Modal>;
}

/* Split: tick lines → they move to a new bill for the same customer. */
function SplitDialog({ b, shop, onClose }: { b: Bill; shop: Shop; onClose: () => void }) {
  const { me } = useApp();
  const [pick, setPick] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const moving = b.items.filter(l => pick.has(l.id));
  return (
    <Modal title="Split — move lines to a new bill" onClose={onClose}>
      <div className="stack">
        <div className="stack" style={{ gap: 4, maxHeight: 320, overflow: "auto" }}>{b.items.map(l => (
          <label key={l.id} className="row sm" style={{ flexWrap: "nowrap", gap: 8 }}>
            <input type="checkbox" style={{ width: 18, height: 18 }} checked={pick.has(l.id)} onChange={() => setPick(s => { const n = new Set(s); n.has(l.id) ? n.delete(l.id) : n.add(l.id); return n; })} />
            <span className="grow"><b>{l.item || "—"}</b> <span className="mono">{l.style}</span> <span className="mut">{l.color}</span> · box {l.box_no}</span>
            <span className="mono">{l.qty} pcs</span><span className="mono b">{rupees(l.amount)}</span></label>))}</div>
        {moving.length > 0 && <div className="row between sm"><span>Moving {moving.length} line{moving.length > 1 ? "s" : ""} · {moving.reduce((a, l) => a + l.qty, 0)} pcs</span><b className="mono">{rupees(moving.reduce((a, l) => a + l.amount, 0))}</b></div>}
        <div className="xs mut">{b.status === "hold" ? "Both bills stay on hold." : `The new bill gets the next ${docName(b).toLowerCase()} number; this one keeps ${b.no}. No stock moves — the pieces already left. Payments stay on ${b.no}.`}
          {b.bill_type === "gst" && b.status === "final" ? " Changing a filed tax invoice may need a credit note instead — check with your accountant." : ""}</div>
        <button className="btn p big" disabled={busy || !moving.length || moving.length === b.items.length} onClick={async () => {
          setBusy(true);
          try { const r = await splitBill(b, [...pick], shop, me?.id || ""); toast(`Moved to ${r.split.no || "a new held bill"}`); onClose(); go(r.split.status === "hold" ? "bill/" + r.split.id : "bills/" + r.split.id); }
          catch (e: any) { toast(e.message, true); setBusy(false); }
        }}>{moving.length === b.items.length ? "Leave at least one line here" : busy ? "Moving…" : "Move to a new bill"}</button>
      </div>
    </Modal>
  );
}

/* Sales return: pick lines and how many pieces came back → credit note; optional refund now. */
function ReturnDialog({ b, cns, shop, onClose }: { b: Bill; cns: Bill[]; shop: Shop; onClose: () => void }) {
  const { me } = useApp();
  const left = useMemo(() => returnable(b, cns), [b, cns]);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [refund, setRefund] = useState<"" | Payment["mode"]>("");
  const [busy, setBusy] = useState(false);
  const picks = b.items.map(l => ({ line_id: l.id, qty: parseInt(qty[l.id] || "") || 0 })).filter(p => p.qty > 0);
  const cn = useMemo(() => totals(buildReturn(b, picks, left, shop, me?.id || ""), shop.state, shop.gstin), [JSON.stringify(picks), left, shop]);
  const owed = Math.max(0, due(b));
  return (
    <Modal title={`Sales return · ${b.no}`} onClose={onClose}>
      <div className="stack">
        <div className="stack" style={{ gap: 4, maxHeight: 320, overflow: "auto" }}>{b.items.map(l => { const max = left.get(l.id) || 0; return (
          <div key={l.id} className="row sm" style={{ flexWrap: "nowrap", gap: 8, opacity: max ? 1 : 0.5 }}>
            <span className="grow"><b>{l.item || "—"}</b> <span className="mono">{l.style}</span> <span className="mut">{l.color}</span>
              <div className="xs mut">{l.qty} sold · {rupees(l.rate)} each{max < l.qty ? ` · ${l.qty - max} already returned` : ""}</div></span>
            <button className="btn sm" disabled={!max} onClick={() => setQty(x => ({ ...x, [l.id]: String(max) }))}>All</button>
            <input className="cell r" style={{ width: 56 }} inputMode="numeric" placeholder="0" disabled={!max} value={qty[l.id] || ""}
              onChange={e => { const n = Math.min(max, parseInt(e.target.value.replace(/\D/g, "")) || 0); setQty(x => ({ ...x, [l.id]: n ? String(n) : "" })); }} />
          </div>); })}</div>
        <div className="row between sm"><span>{cn.total_qty} pcs coming back{cn.discount ? ` · bill discount −${rupees(cn.discount)}` : ""}{cn.gst ? ` · GST ${rupees(cn.gst)}` : ""}</span><b className="mono">Credit {rupees(cn.net)}</b></div>
        <label className="f">Money back now? <span className="xs mut">(otherwise the customer's account is credited{owed ? ` — they owe ${rupees(owed)} on this bill` : ""})</span>
          <select className="in" value={refund} onChange={e => setRefund(e.target.value as any)}>
            <option value="">No — credit their account</option>{(["cash", "upi", "bank"] as const).map(m => <option key={m} value={m}>Refund {rupees(cn.net)} by {m.toUpperCase()}</option>)}</select></label>
        <div className="xs mut">Pieces go back to the racks they were sold from.</div>
        <button className="btn p big" disabled={busy || !cn.items.length} onClick={async () => {
          setBusy(true);
          try {
            const draft = buildReturn(b, picks, left, shop, me?.id || "");
            const done = await saveReturn(draft, b, shop, refund ? { mode: refund, amount: totals(draft, shop.state, shop.gstin).net } : undefined);
            toast(`Credit note ${done.no} · ${rupees(done.net)}`); onClose(); go("bills/" + done.id);
          } catch (e: any) { toast(e.message, true); setBusy(false); }
        }}>{busy ? "Saving…" : "Save credit note"}</button>
      </div>
    </Modal>
  );
}
