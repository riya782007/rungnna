import { PinField, pinCity } from "../components/PinField";
import { SalesSummaryButton } from "../components/SalesSummary";
import { customerProfit, type CustomerProfit } from "../lib/customerProfit";
import { can } from "../lib/roles";
import { vcards, saveContacts } from "../lib/vcard";
import { askText, askChoice } from "../components/AskHost";
import { parseVcf, planContactImport } from "../lib/vcard-import";
import { loadPins, placeOfPin } from "../lib/pincode";
import { stateCode, GST_STATES } from "../lib/states";
import { inStore, storeStock, currentStore, MAIN_STORE } from "../lib/stores";
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useLiveQuery } from "dexie-react-hooks";
import { db, put, type Party, type Payment } from "../lib/db";
import { newParty, waLink, normPhone, getShop, DEFAULT_SHOP, type Shop } from "../lib/billing";
import { ledger, receive, balances, statementRange, rangeText, statementPdf, localDay, type Entry } from "../lib/ledger";
import { sharePdf, downloadPdf, loadPdfFonts } from "../lib/pdf";
import { Modal , MoneyInput } from "../components/common";
import { isSale } from "../lib/billing";
import { go, toast, useApp } from "../lib/app";
import { rupees, toPaise, when } from "../lib/format";
import { Head, PhotoButton, Thumb } from "../components/common";
import { Icon } from "../components/Icon";
import { VoiceNotes, SpeakText } from "../components/Voice";
import { getFollow, saveFollow, dueCallbacks, type FollowUp } from "../lib/followup";
import { usePrivate, isEstimate } from "../lib/privacy";
import { usePrintJob } from "../lib/printing";
import { customerStats, type CustomerStat } from "../lib/customerRank";
import { newRoom } from "./Call";
import { partyItems, billItemsText } from "../lib/itemSummary";

/* Customers: who buys, what they owe, one tap to collect or remind. */
export default function Customers({ args }: { args: string[] }) {
  return args[0] && args[0] !== "calls" ? <PartyView id={args[0]} /> : <PartyList />;
}

function PartyList() {
  const { me } = useApp();
  const [q, setQ] = useState("");
  const [onlyDue, setOnlyDue] = useState(false);
  const [view, setView] = useState<"dues" | "rank" | "gone" | "calls">(location.hash.includes("calls") ? "calls" : "dues");
  const calls = useLiveQuery(() => dueCallbacks(), [], [] as Awaited<ReturnType<typeof dueCallbacks>>);
  const callIds = new Map(calls.map(c => [c.party_id, c]));
  const [stats, setStats] = useState<Map<string, CustomerStat>>(new Map());
  const parties = useLiveQuery(() => db.parties.filter(p => !p.deleted && p.kind !== "supplier").toArray(), [], []);
  const stamp = useLiveQuery(async () => (await db.bills.count()) + ":" + (await db.receipts.count()) + ":" + (await db.bills.orderBy("updated_at").last())?.updated_at, [], "");
  const [bal, setBal] = useState<Map<string, number>>(new Map());
  const priv = usePrivate();
  useEffect(() => { balances().then(setBal); }, [stamp, parties.length, priv]);
  useEffect(() => { customerStats().then(r => setStats(new Map(r.map(x => [x.party_id, x])))); }, [stamp, parties.length]);
  const gone = [...stats.values()].filter(x => x.notReturning).length;
  const seeDues = can(me, "customers.dues");
  const list = useMemo(() => parties
    .filter(p => (!q || (p.name + " " + p.phone + " " + p.city + " " + (stats.get(p.id)?.top.join(" ") || "")).toLowerCase().includes(q.toLowerCase())) && (!onlyDue || (bal.get(p.id) || 0) > 0)
      && (view !== "gone" || stats.get(p.id)?.notReturning) && (view !== "calls" || callIds.has(p.id)) && (view !== "rank" || stats.has(p.id)))
    .sort((a, z) => view !== "dues" || !seeDues ? (stats.get(a.id)?.rank || 1e9) - (stats.get(z.id)?.rank || 1e9) : (bal.get(z.id) || 0) - (bal.get(a.id) || 0) || a.name.localeCompare(z.name)), [parties, q, onlyDue, bal, view, stats, calls, seeDues]);
  const toCollect = [...bal.values()].reduce((a, v) => a + Math.max(0, v), 0);
  return (
    <div>
      <Head title="Customers" sub={`${parties.length} customers${seeDues ? ` · ${rupees(toCollect)} to collect` : ""}`}>
        <button className="btn p" onClick={async () => { const n = await askText("Customer / shop name"); if (!n) return; const ph = await askText("Mobile number", "", { numeric: true }) || ""; const p = newParty(n.toUpperCase(), ph.replace(/\D/g, "")); await put("parties", p); go("customers/" + p.id); }}><Icon n="plus" size={18} />Add</button>
        {can(me, "void") && <button className="btn" title="Every customer's mobile number as a phone contact" onClick={async () => {
          const { text, count } = vcards(parties);
          if (!count) return toast("No customer has a mobile number yet", true);
          const r = await saveContacts(text, `rungnna-customers-${new Date().toISOString().slice(0, 10)}.vcf`);
          if (r === "downloaded") toast(`${count} contacts saved as a file. Phone: open the file and choose Contacts. Computer: contacts.google.com → Import → this file.`);
          else if (r === "shared") toast(`${count} contacts sent — choose Contacts to add them`);
        }}>Save to phone contacts</button>}
        {can(me, "customers.manage") && <label className="btn" title="Bring the phone's contacts (name, mobile, address, PIN code) into Customers, for the map and tour">
          Add from phone contacts
          <input type="file" accept=".vcf,text/vcard,text/x-vcard" hidden onChange={async e => {
            const f = e.target.files?.[0]; e.target.value = ""; if (!f) return;
            try {
              const contacts = parseVcf(await f.text());
              if (!contacts.length) return toast("No contacts in this file. Export the contacts as a .vcf (vCard) file and choose that.", true);
              const all = await db.parties.filter(p => !p.deleted).toArray();
              const plan = planContactImport(contacts, all, newParty);
              const pins = await loadPins().catch(() => null);
              const place = (pin: string) => pins && /^\d{6}$/.test(pin) ? placeOfPin(pins, pin) : undefined;
              const lines = [`${contacts.length} contacts in the file:`, `• ${plan.add.length} new customers`, `• ${plan.fill.length} customers already here get their missing address / PIN`, `• ${plan.same} already here, nothing new`, `• ${plan.skipped} without an Indian mobile number are left out`];
              if (!plan.add.length && !plan.fill.length) return toast(lines.join("  "));
              if (await askChoice(lines.join("\n") + "\n\nNothing already typed in Customers is changed.", ["Add them", "Cancel"]) !== "Add them") return;
              for (const p of plan.add) { const pl = place(p.pin); if (pl) { p.city ||= pl.district.toUpperCase(); p.state ||= pl.state; } await put("parties", p); }
              for (const { party, patch } of plan.fill) { const pl = place(patch.pin || party.pin); if (pl) { if (!party.city && !patch.city) patch.city = pl.district.toUpperCase(); if (!party.state && !patch.state) patch.state = pl.state; } await put("parties", { ...party, ...patch }); }
              toast(`${plan.add.length} customers added, ${plan.fill.length} got address / PIN. Map & tour places them by PIN code.`);
            } catch (x: any) { toast(x?.message || "Could not read the contacts file", true); }
          }} />
        </label>}
      </Head>
      <div className="row" style={{ marginBottom: 12, flexWrap: "nowrap" }}>
        <div className="wedge grow"><Icon n="search" size={18} /><input placeholder="Name, mobile or city" value={q} onChange={e => setQ(e.target.value)} /></div>
        {seeDues && <button className="chip" aria-pressed={onlyDue} onClick={() => setOnlyDue(!onlyDue)}>With dues</button>}
      </div>
      <div className="row" style={{ marginBottom: 12 }}>
        <div className="seg" role="group" aria-label="Order">
          <button aria-pressed={view === "dues"} onClick={() => setView("dues")}>{seeDues ? "By dues" : "All"}</button>
          <button aria-pressed={view === "rank"} onClick={() => setView("rank")}>Ranking (A / B / C)</button>
          <button aria-pressed={view === "gone"} onClick={() => setView("gone")}>Not coming back {gone ? `· ${gone}` : ""}</button>
          <button aria-pressed={view === "calls"} onClick={() => setView("calls")}>Call back {calls.length ? `· ${calls.length}` : ""}</button>
        </div>
        <a className="btn sm" href="#/tour">Map &amp; tour</a>
        <a className="btn sm" href="#/desk">Repairs &amp; complaints</a>
        <a className="btn sm" href="#/desk/visits">Visitor log</a>
      </div>
      {view !== "dues" && <div className="xs mut" style={{ marginBottom: 8 }}>Last 12 months. A = top 20% by purchase, B = next 30%, C = rest. Points = 1 per ₹1,000 bought. "Not coming back" = no bill for twice their usual gap (at least 30 days).</div>}
      <div className="list">
        {list.map(p => { const b = bal.get(p.id) || 0; return (
          <a key={p.id} href={"#/customers/" + p.id}>
            <Thumb photo_id={p.photo_id} url={p.photo_url} text={p.name} size={40} />
            <span className="grow"><b className="sm">{p.name}</b> {stats.get(p.id) && <span className={"pill " + (stats.get(p.id)!.grade === "A" ? "ok" : "")}>{stats.get(p.id)!.grade} · #{stats.get(p.id)!.rank}</span>}
              <div className="xs mut">{[p.phone || p.id.slice(-6).toUpperCase(), p.city || p.tier].join(" · ")}{stats.get(p.id) ? ` · ${stats.get(p.id)!.points} pts · buys ${stats.get(p.id)!.top.join(", ").toLowerCase() || "—"}${stats.get(p.id)!.gapDays ? ` · comes every ~${stats.get(p.id)!.gapDays} days` : ""}` : ""}</div>
              {callIds.has(p.id) && <div className="xs" style={{ color: "var(--warn, #b7791f)" }}>Call back {callIds.get(p.id)!.callback}{callIds.get(p.id)!.wants ? " · wants " + callIds.get(p.id)!.wants : ""}</div>}
              {view === "gone" && stats.get(p.id) && <div className="xs" style={{ color: "var(--bad)" }}>Last bill {stats.get(p.id)!.daysSince} days ago · {stats.get(p.id)!.why.filter(w => seeDues || !w.includes("due")).join(" · ")}</div>}</span>
            {!seeDues ? null : b > 0 ? <b className="mono" style={{ color: "var(--bad)" }}>{rupees(b)}</b> : b < 0 ? <span className="pill ok">advance {rupees(-b)}</span> : <span className="xs mut">clear</span>}
            <Icon n="chev" size={16} />
          </a>); })}
        {!list.length && <div className="empty"><b>No customers yet</b>They're added from Client name on a bill or with Add.</div>}
      </div>
    </div>
  );
}

function PartyView({ id }: { id: string }) {
  const { me } = useApp();
  const p0 = useLiveQuery(() => db.parties.get(id), [id]);
  const priv = usePrivate();
  const bills = useLiveQuery(() => db.bills.where("party_id").equals(id).filter(b => inStore(b) && !b.deleted && (priv || !isEstimate(b))).reverse().sortBy("at"), [id, priv], []);
  const rc = useLiveQuery(() => db.receipts.where("party_id").equals(id).count(), [id], 0);
  const [p, setP] = useState<Party | null>(null);
  const [led, setLed] = useState<{ entries: Entry[]; balance: number } | null>(null);
  const [shop, setShop] = useState<Shop>(DEFAULT_SHOP);
  const [amt, setAmt] = useState("");
  const [mode, setMode] = useState<Payment["mode"]>("cash");
  const [note, setNote] = useState("");
  const [tab, setTab] = useState<"account" | "profit" | "bills" | "items" | "details">("account");
  const [pl, setPl] = useState<CustomerProfit | null>(null);
  const [printing, setPrinting] = useState(false);
  const [share, setShare] = useState(false);
  useEffect(() => { if (p0) setP({ ...p0 }); }, [p0?.updated_at]);
  useEffect(() => { if (p0) ledger(p0).then(setLed); }, [p0?.updated_at, bills, rc, priv]);
  useEffect(() => { getShop().then(setShop); }, []);
  useEffect(() => { if (tab === "profit") void customerProfit(id, led?.balance || 0).then(setPl); }, [tab, id, bills, led?.balance]);
  usePrintJob(printing, () => setPrinting(false));
  if (!p || !p0) return <div className="skel" style={{ height: 200 }} />;
  const set = (k: keyof Party, v: any) => setP({ ...p, [k]: v });
  const bal = led?.balance || 0;
  const collect = async () => {
    const a = toPaise(amt); if (!a) return toast("Enter the amount", true);
    const r = await receive(p0, a, mode, note, me?.id || "");
    toast(`Received ${rupees(a)} · ${r.no}${r.unallocated ? " · " + rupees(r.unallocated) + " kept as advance" : ""}`);
    setAmt(""); setNote("");
  };
  return (
    <div>
      <Head title={p.name} sub={[p.phone, p.city, p.kind].filter(Boolean).join(" · ")}>
        {p.phone && <a className="btn" href={"tel:" + p.phone}>Call</a>}
        {p.phone && <a className="btn" target="_blank" rel="noreferrer" href={waLink(p.phone, `Namaste ${p.name} ji,`)}><Icon n="wa" size={18} />WhatsApp</a>}
        <a className="btn" href={`#/callhost/${newRoom()}/${encodeURIComponent(p.phone || "")}/${encodeURIComponent(p.name)}`}>Video call</a>
        <button className="btn p" onClick={() => go("bill")}>New bill</button>
      </Head>

      <div className="hero three">
        <div><span className="k">{bal >= 0 ? "Balance due" : "Advance with us"}</span><b>{can(me, "customers.dues") ? rupees(Math.abs(bal)) : "—"}</b><span className="xs">{bills.filter(b => b.status === "final" && isSale(b)).length} bills</span></div>
        <div><span className="k">Bought (all time)</span><b>{rupees(bills.filter(b => b.status === "final" && isSale(b)).reduce((a, b) => a + b.net, 0) - bills.filter(b => b.status === "final" && b.bill_type === "return").reduce((a, b) => a + b.net, 0))}</b></div>
        <div><span className="k">Last bill</span><b style={{ fontSize: 18 }}>{bills[0] ? when(bills[0].at) : "—"}</b></div>
      </div>

      <div className="tabs" style={{ marginBottom: 14 }}>
        {/* owner, 23 Oct (voice): the customer's profit is for the owner only; staff see the khata (payments, receipts) */}
        {(["account", "profit", "bills", "items", "details"] as const).filter(t => t !== "profit" || me?.role === "owner").map(t => <a key={t} href={"#/customers/" + id} className={tab === t ? "on" : ""} onClick={e => { e.preventDefault(); setTab(t); }}>{t === "account" ? "Khata (journal)" : t === "profit" ? "Profit & pattern" : t === "bills" ? "Bills" : t === "items" ? "Items bought" : "Details"}</a>)}
      </div>

      {tab === "items" && <PartyItems bills={bills} />}
      {tab === "account" && <div className="split">
        <div className="card pad stack">
          <b>Receive payment</b>
          <input className="in mono" style={{ fontSize: 22, height: 54 }} inputMode="decimal" placeholder={bal > 0 ? String(bal / 100) : "0"} value={amt} onChange={e => setAmt(e.target.value)} />
          <div className="seg">{(["cash", "upi", "bank", "card"] as const).map(m => <button key={m} aria-pressed={mode === m} onClick={() => setMode(m)}>{m.toUpperCase()}</button>)}</div>
          <input className="in" placeholder="Note (cheque no., UTR…)" value={note} onChange={e => setNote(e.target.value)} />
          <button className="btn p big" onClick={collect}>Receive {amt ? rupees(toPaise(amt)) : ""}</button>
          <div className="xs mut">Clears the opening balance first, then the oldest bills. Any extra is kept as advance.</div>
          <div className="row">
            <button className="btn sm g" onClick={() => setShare(true)}><Icon n="wa" size={16} />Share statement</button>
            <button className="btn sm" onClick={() => setPrinting(true)}><Icon n="print" size={16} />Print statement</button>
          </div>
          <div><SalesSummaryButton party={p0} shop={shop} /></div>
        </div>
        <div className="card tw"><table>
          <thead><tr><th>Date</th><th>Entry · narration</th><th className="r">Debit</th><th className="r">Credit</th><th className="r">Balance</th></tr></thead>
          <tbody>{(led?.entries || []).slice().reverse().map((e, i) => (
            <tr key={i} className={e.kind === "bill" ? "click" : ""} onClick={() => e.kind === "bill" && go("bills/" + e.id)}>
              <td className="xs mut">{e.kind === "opening" ? "—" : new Date(e.at).toLocaleDateString("en-IN", { day: "2-digit", month: "short" })}</td>
              <td className="sm">{e.ref}{e.note ? <div className="xs mut">{e.note}</div> : null}</td>
              <td className="r mono">{e.debit ? rupees(e.debit) : ""}</td><td className="r mono" style={{ color: "var(--ok)" }}>{e.credit ? rupees(e.credit) : ""}</td>
              <td className="r mono b">{rupees(e.balance)}</td></tr>))}
            {!led?.entries.length && <tr><td colSpan={5} className="empty">No entries yet.</td></tr>}
          </tbody></table></div>
      </div>}

      {tab === "profit" && me?.role === "owner" && (pl ? <div className="split">
        <div className="card pad stack">
          <b>What the shop sees in {p.name}</b>
          <ul className="stack" style={{ margin: 0, paddingLeft: 18 }}>{pl.advice.map((a, i) => <li key={i} className="sm">{a}</li>)}</ul>
          <div className="grid g2">
            <div><span className="xs mut">Sold (before tax)</span><div className="b mono">{rupees(pl.sales)}</div></div>
            <div><span className="xs mut">Returns</span><div className="b mono">{rupees(pl.returns)}</div></div>
            {can(me, "rates") && <><div><span className="xs mut">Cost of those goods</span><div className="b mono">{rupees(pl.cost)}</div></div>
              <div><span className="xs mut">Profit {pl.margin ? `· ${pl.margin}%` : ""}</span><div className={"b mono " + (pl.profit < 0 ? "bad-text" : "ok-text")}>{rupees(pl.profit)}</div></div></>}
            <div><span className="xs mut">Bills</span><div className="b">{pl.bills}</div></div>
            <div><span className="xs mut">Comes every</span><div className="b">{pl.everyDays ? `${pl.everyDays} days` : "—"}</div></div>
          </div>
        </div>
        <div className="card pad stack">
          <b>Last 6 months</b>
          <div className="pl-bars">{pl.months.map(m => { const max = Math.max(1, ...pl.months.map(x => x.amount)); return <div key={m.label} className="pl-bar"><span style={{ height: `${Math.round(m.amount / max * 100)}%` }} title={rupees(m.amount)} /><small>{m.label}</small></div>; })}</div>
          <b>What he buys</b>
          <table className="pos-t"><tbody>{pl.items.map(i => <tr key={i.name}><td>{i.name}</td><td className="r mono">{i.qty} pcs</td><td className="r mono">{rupees(i.amount)}</td></tr>)}</tbody></table>
        </div>
      </div> : <div className="skel" style={{ height: 160 }} />)}

      {tab === "bills" && <div className="list">
        {bills.map(b => <a key={b.id} href={"#/bills/" + b.id}><span className="grow"><b className="mono sm">{b.no || "on hold"}</b><div className="xs mut">{when(b.at)} · {b.total_qty} pcs · {b.status}</div></span><b className="mono">{rupees(b.net)}</b><Icon n="chev" size={16} /></a>)}
        {!bills.length && <div className="empty"><b>No bills yet</b></div>}
      </div>}

      {tab === "details" && <div className="split">
        <div className="card pad stack">
          <div className="row"><Thumb photo_id={p.photo_id} url={p.photo_url} text={p.name} size={72} /><PhotoButton webcam value={p.photo_id} onChange={v => set("photo_id", v)} label="Photo" /></div>
          <div className="grid g2">
            <label className="f">Name<input className="in" value={p.name} onChange={e => set("name", e.target.value.toUpperCase())} /></label>
            <label className="f">Mobile / WhatsApp<input className="in mono" inputMode="tel" value={p.phone} onChange={e => set("phone", e.target.value.replace(/[^\d+]/g, ""))} /></label>
            <label className="f">Type<select className="in" value={p.kind} onChange={e => set("kind", e.target.value)}><option value="customer">Customer</option><option value="dealer">Dealer</option><option value="supplier">Supplier</option></select></label>
            <label className="f">Price tier<select className="in" value={p.tier} onChange={e => set("tier", e.target.value)}><option value="retail">Retail</option><option value="wholesale">Wholesale</option><option value="dealer">Dealer</option></select></label>
            <label className="f">GSTIN<input className="in mono" value={p.gstin} onChange={e => set("gstin", e.target.value.toUpperCase())} /></label>
            <label className="f">State<input className={"in" + (p.state && !stateCode(p.state) ? " bad" : "")} list="gst-states" value={p.state} onChange={e => set("state", e.target.value)} placeholder="Delhi" title={p.state && !stateCode(p.state) ? "Not a recognised state — pick from the list so GST is right" : ""} />
              <datalist id="gst-states">{Object.entries(GST_STATES).map(([c, n]) => <option key={c} value={n} />)}</datalist></label>
            <label className="f">City<input className="in" value={p.city} onChange={e => set("city", e.target.value)} /></label>
            <PinField pin={p.pin || ""} address={p.address || p.city ? [p.address, p.city, p.state].join(" ") : ""} onPin={v => set("pin", v)}
              onPlace={pl => setP(x => x && { ...x, city: x.city || pinCity(pl), state: pl.state || x.state })} />
            <label className="f">Credit limit ₹<MoneyInput className="in mono" paise={p.credit_limit} onPaise={v => set("credit_limit", v)} /></label>
            <label className="f">Opening balance ₹ (old khata)<MoneyInput signed className="in mono" placeholder="0" paise={p.opening_balance || 0} onPaise={v => set("opening_balance", v)} /></label>
          </div>
          <label className="f">Address<textarea className="in" rows={2} value={p.address} onChange={e => set("address", e.target.value)} /></label>
          <label className="f">Notes<textarea className="in" rows={2} value={p.notes} onChange={e => set("notes", e.target.value)} placeholder="Likes kundan sets, pays on Saturdays…" /></label>
          <button className="btn p" onClick={async () => { await put("parties", { ...p, phone: normPhone(p.phone).replace(/^91(?=\d{10}$)/, "") }); toast("Saved"); }}>Save</button>
        </div>
        <FollowCard partyId={p.id} />
        <div className="card pad"><VoiceNotes entity="party" entityId={p.id} /></div>
      </div>}

      {share && <ShareStatement party={p0} entries={led?.entries || []} shop={shop} onClose={() => setShare(false)} />}
      {printing && createPortal(
        <div className="inv">
          <style>{"@page{size:A5;margin:8mm}"}</style>
          <div className="inv-head"><div><div className="inv-shop">{shop.name}</div><div className="inv-sub">{[shop.address, shop.phone].filter(Boolean).join(" · ")}</div></div><div className="inv-title">STATEMENT</div></div>
          <div className="inv-meta"><div><b>{p.name}</b><br />{p.phone}</div><div>{new Date().toLocaleDateString("en-IN")}</div></div>
          <table className="inv-t"><thead><tr><th>Date</th><th>Entry</th><th>Debit</th><th>Credit</th><th>Balance</th></tr></thead>
            <tbody>{(led?.entries || []).map((e, i) => <tr key={i}><td>{e.kind === "opening" ? "" : new Date(e.at).toLocaleDateString("en-IN")}</td><td>{e.ref}</td><td style={{ textAlign: "right" }}>{e.debit ? (e.debit / 100).toFixed(2) : ""}</td><td style={{ textAlign: "right" }}>{e.credit ? (e.credit / 100).toFixed(2) : ""}</td><td style={{ textAlign: "right" }}>{(e.balance / 100).toFixed(2)}</td></tr>)}</tbody></table>
          <div className="inv-foot"><div /><table className="inv-sum"><tbody><tr className="inv-net"><td>{bal >= 0 ? "Balance due" : "Advance"}</td><td style={{ textAlign: "right" }}>{rupees(Math.abs(bal))}</td></tr></tbody></table></div>
        </div>, document.getElementById("printroot")!)}
    </div>
  );
}

/* Statement for any date range: PDF (share sheet → WhatsApp on phones, download on computers) and a WhatsApp text. */
function ShareStatement({ party, entries, shop, onClose }: { party: Party; entries: Entry[]; shop: Shop; onClose: () => void }) {
  const today = localDay(new Date().toISOString());
  const d = new Date();
  const monthStart = localDay(new Date(d.getFullYear(), d.getMonth(), 1).toISOString());
  const lastStart = localDay(new Date(d.getFullYear(), d.getMonth() - 1, 1).toISOString()), lastEnd = localDay(new Date(d.getFullYear(), d.getMonth(), 0).toISOString());
  const fyStart = localDay(new Date(d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1, 3, 1).toISOString());
  const first = entries.find(e => e.kind !== "opening");
  const allStart = first ? localDay(first.at) : monthStart;
  useEffect(() => { loadPdfFonts(); }, []);
  const [from, setFrom] = useState(fyStart);
  const [to, setTo] = useState(today);
  const presets: [string, string, string][] = [["This month", monthStart, today], ["Last month", lastStart, lastEnd], ["This year (FY)", fyStart, today], ["Everything", allStart < fyStart ? allStart : fyStart, today]];
  const st = useMemo(() => statementRange(entries, from, to), [entries, from, to]);
  const name = `Statement-${party.name.replace(/[^A-Za-z0-9]+/g, "-")}-${from}-to-${to}.pdf`;
  const text = rangeText(party, st, from, to, shop);
  const bad = from > to;
  return (
    <Modal title={"Statement · " + party.name} onClose={onClose}>
      <div className="stack">
        <div className="chips">{presets.map(([l, f, t]) => <button key={l} className="chip" aria-pressed={from === f && to === t} onClick={() => { setFrom(f); setTo(t); }}>{l}</button>)}</div>
        <div className="grid g2">
          <label className="f">From<input className="in" type="date" value={from} max={to} onChange={e => e.target.value && setFrom(e.target.value)} /></label>
          <label className="f">To<input className="in" type="date" value={to} min={from} max={today} onChange={e => e.target.value && setTo(e.target.value)} /></label>
        </div>
        {bad ? <div className="note warn sm">“From” is after “To”.</div> : <>
          <div className="row between sm"><span>Opening</span><b className="mono">{rupees(st.opening)}</b></div>
          <div className="row between sm"><span>{st.rows.length} entries · billed</span><span className="mono">{rupees(st.debit)}</span></div>
          <div className="row between sm"><span>Paid / credited</span><span className="mono" style={{ color: "var(--ok)" }}>{rupees(st.credit)}</span></div>
          <div className="net"><span>{st.closing >= 0 ? "BALANCE DUE" : "ADVANCE"}</span><b>{rupees(Math.abs(st.closing))}</b></div></>}
        <button className="btn p big" disabled={bad} onClick={async () => {
          await loadPdfFonts();
          const r = await sharePdf(statementPdf(party, st, from, to, shop), name, text);
          if (r === "downloaded") toast("PDF saved — attach it in WhatsApp");
        }}><Icon n="wa" size={18} />Share PDF</button>
        <div className="row">
          {party.phone && <a className={"btn grow" + (bad ? " dis" : "")} target="_blank" rel="noreferrer" href={waLink(party.phone, text)}>WhatsApp text</a>}
          <button className="btn grow" disabled={bad} onClick={async () => { await loadPdfFonts(); downloadPdf(statementPdf(party, st, from, to, shop), name); }}>Download PDF</button>
        </div>
        <div className="xs mut">On a phone, Share PDF opens WhatsApp with the file attached.</div>
      </div>
    </Modal>
  );
}

/* Products they want + call-back date (owner, 14 Nov 14:24), with a mic so nothing has to be typed. */
function FollowCard({ partyId }: { partyId: string }) {
  const { me } = useApp();
  const [f, setF] = useState<FollowUp>({ wants: "", callback: "", note: "", by: "", at: "" });
  useEffect(() => { getFollow(partyId).then(x => x && setF(x)); }, [partyId]);
  return <div className="card pad stack">
    <b className="sm">Follow-up</b>
    <label className="f">Products they want / buy <SpeakText label="🎙" onText={t => setF(x => ({ ...x, wants: (x.wants ? x.wants + ", " : "") + t }))} /><input className="in" value={f.wants} onChange={e => setF({ ...f, wants: e.target.value })} /></label>
    <div className="grid g2">
      <label className="f">Call back on<input className="in" type="date" value={f.callback} onChange={e => setF({ ...f, callback: e.target.value, done: "" })} /></label>
      <label className="f">Note <SpeakText label="🎙" onText={t => setF(x => ({ ...x, note: (x.note ? x.note + " " : "") + t }))} /><input className="in" value={f.note} onChange={e => setF({ ...f, note: e.target.value })} /></label>
    </div>
    <div className="row"><button className="btn p" onClick={async () => { await saveFollow(partyId, { ...f, by: me?.name || "" }); toast("Saved"); }}>Save</button>
      {f.callback && !f.done && <button className="btn" onClick={async () => { const n = { ...f, done: new Date().toISOString().slice(0, 10), by: me?.name || "" }; await saveFollow(partyId, n); setF(n); toast("Call-back marked done"); }}>Called — done</button>}
      {f.done && <span className="xs mut">Called on {f.done}</span>}</div>
  </div>;
}

/* Owner, 24 Nov (voice): how many bangles, chain lockets… this party took — all bills together, and bill by bill. */
function PartyItems({ bills }: { bills: import("../lib/db").Bill[] }) {
  const rows = partyItems(bills);
  const sold = bills.filter(b => !b.deleted && b.status === "final" && isSale(b) && !b.converted_to && !b.merged_into);
  return <div className="split">
    <div className="card tw"><table>
      <thead><tr><th>Item</th><th className="r">Pieces</th><th className="r">Value</th><th className="r">Bills</th><th>Last bought</th></tr></thead>
      <tbody>{rows.map(r => <tr key={r.item}><td className="b">{r.item}</td><td className="r mono b">{r.qty}</td><td className="r mono">{rupees(r.value)}</td><td className="r mono">{r.bills}</td><td className="xs mut">{r.last ? new Date(r.last).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "2-digit" }) : "—"}</td></tr>)}
        {!rows.length && <tr><td colSpan={5} className="empty">No bills yet.</td></tr>}</tbody></table></div>
    <div className="card pad stack" style={{ gap: 8 }}>
      <b>Bill by bill</b>
      {sold.slice(0, 60).map(b => <a key={b.id} href={"#/bills/" + b.id} className="item" style={{ textDecoration: "none", display: "block" }}>
        <div className="row between sm"><b>{b.no}</b><span className="xs mut">{new Date(b.at).toLocaleDateString("en-IN", { day: "2-digit", month: "short" })} · {b.total_qty} pcs</span></div>
        <div className="xs">{billItemsText(b)}</div></a>)}
      {!sold.length && <div className="mut sm">No bills yet.</div>}
    </div>
  </div>;
}
