import { Switch } from "./common";
import { viaPhone, setViaPhone } from "../lib/waRelay";
import { PRINT_KINDS, directPrinter, setDirectPrinter, setTextBills } from "../lib/printing";
import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { db, put, now, getSetting, setSetting, type Party, type Product } from "../lib/db";
import { toast } from "../lib/app";
import { rupees, toPaise, when } from "../lib/format";
import { getRule, saveRule, validateKey, priceSteps, costCode, DEFAULT_RULE, type PricingRule, type RoundTo } from "../lib/pricing";
import { blankProduct } from "../lib/products";
import { setNoLessItems } from "../lib/billing";
import { DEFAULT_CFG, LabelView, loadLabelCfg, readLabelCfg, type LabelCfg } from "../pages/Labels";
import { rateMark } from "../lib/label-tspl";
import { saveLabelPatch } from "./StickerQuickBar";
import { printedCostCode } from "../lib/label-cost-code";
import { byRollNo } from "./SupplierNo";
import { RECEIPT_CUTS, receiptCut, receiptCutSetup, type ReceiptCut, RECEIPT_FEEDS, DEFAULT_RECEIPT_FEED, receiptFeed, ROLL_PAGES, rollPage, setRollMax, MAX_ROLL_PAGE } from "../lib/printing";
import { gstRequest } from "../lib/compliance";
import { getShop, saveShop } from "../lib/billing";
import { getTradeCode, saveTradeCode, DEFAULT_TRADE_CODE, type TradeCode } from "../lib/tradeCode";

/* ===========================================================================
   Settings the owner works with himself (owner, 18 Oct: "he must be able to customise it, everything well
   visible and well informed"). Every card says in plain words what it changes, shows the result before it
   is saved, and says clearly — in green — once it is saved, or in amber while a change is not saved yet.
=========================================================================== */

/** One field with its explanation underneath. */
export function Help({ label, help, children, wide }: { label: ReactNode; help?: ReactNode; children: ReactNode; wide?: boolean }) {
  return <label className="f set-field" style={wide ? { gridColumn: "1/-1" } : undefined}>{label}{children}{help && <span className="set-help">{help}</span>}</label>;
}
/** The saved / not-saved signal in a card's header. */
export function SaveState({ dirty, savedAt }: { dirty: boolean; savedAt?: string }) {
  return dirty ? <span className="pill warn">● not saved yet</span>
    : <span className="pill ok">✓ saved{savedAt ? " " + when(savedAt) : ""}</span>;
}

const r1 = (p: number) => rupees(p).replace(/\.00$/, "");

export function PricingCard() {
  const [rule, setRule] = useState<PricingRule>(DEFAULT_RULE);
  const [saved, setSaved] = useState<PricingRule>(DEFAULT_RULE);
  const [sample, setSample] = useState("120");   // ₹ cost to try
  const [pack, setPack] = useState("1");
  const [keyErr, setKeyErr] = useState<string | null>(null);
  const [cfg, setCfg] = useState<LabelCfg>(DEFAULT_CFG);
  const [justSaved, setJustSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const saveLock = useRef(false);
  const [letters, setLetters] = useState<string | null>(null);
  const appearance = useDeferredValue(cfg);
  const saveAppearance = async (patch: Partial<LabelCfg>) => {
    try { setCfg(await saveLabelPatch(cfg, patch)); }
    catch (e: any) { toast(e.message || "Could not save sticker settings", true); }
  };
  useEffect(() => { getRule().then(r => { setRule(r); setSaved(r); setKeyErr(validateKey(r.code.key)); }); loadLabelCfg().then(setCfg); }, []);

  const m = rule.margin, c = rule.code;
  const setM = (patch: Partial<PricingRule["margin"]>) => { setJustSaved(false); setRule(r => ({ ...r, margin: { ...r.margin, ...patch } })); };
  const setC = (patch: Partial<PricingRule["code"]>) => { setJustSaved(false); setRule(r => ({ ...r, code: { ...r.code, ...patch } })); };
  const strip = (r: PricingRule) => JSON.stringify({ ...r, updated_at: undefined, even_rate: r.even_rate !== false });
  const dirty = strip(rule) !== strip(saved);

  const cost = toPaise(sample) || 0, pk = Math.max(1, Math.floor(Number(pack)) || 1);
  const steps = cost > 0 ? priceSteps(cost, rule) : null;
  const code = cost > 0 && !(c.method === "letters" && keyErr) ? costCode(cost, rule, pk, "PCS") : "";
  const sampleProduct: Product = useMemo(() => ({ ...blankProduct(""), item: "EARRINGS", style: "K5210", color: "", type: "PCS", rate: steps?.final || 0, cost, cost_code: code, pack: pk, entry_code: "K021126" } as Product), [steps?.final, cost, code, pk]);

  const previewProduct = useDeferredValue(sampleProduct);
  const previewPack = useDeferredValue(pk);

  const save = async () => {
    if (saveLock.current) return;
    const err = c.method === "letters" ? validateKey(c.key) : null;
    if (err) { setKeyErr(err); toast(err, true); return; }
    saveLock.current = true; setSaving(true);
    try { const r = await saveRule(rule); setRule(current => current === rule ? r : current); setSaved(r); setJustSaved(true); toast("Pricing saved — every counter now prices this way"); }
    catch (e: any) { toast(e.message, true); }
    finally { saveLock.current = false; setSaving(false); }
  };
  const how = m.mode === "percent" ? `+ ${m.percent}%` : `${m.mode === "divide" ? "÷" : "×"} ${m.factor}`;

  return (
    <div className="card"><header><h3>Selling price &amp; cost code</h3><span className="grow" /><SaveState dirty={dirty} savedAt={saved.updated_at} /></header>
      <div className="pad stack">
        <div className="set-intro">When a cost is typed (Labels screen, purchase bill reader), the selling rate and the secret cost code on the sticker are worked out from these rules. One change here reaches every counter.</div>

        <div className="set-sub">1 · From cost to selling rate</div>
        <div className="grid g2">
          <Help label="Selling rate is the cost" help="How the rate is worked out from what you paid the supplier.">
            <select className="in" value={m.mode} onChange={e => setM({ mode: e.target.value as any })}>
              <option value="multiply">× a factor</option>
              <option value="divide">÷ a factor</option>
              <option value="percent">+ a percent markup</option>
            </select></Help>
          {m.mode === "percent"
            ? <Help label="Markup %" help={`150 means a ₹100 cost sells at ₹250.`}><NumberText value={m.percent} fallback={0} onValue={v => setM({ percent: v })} /></Help>
            : <Help label="Factor" help={m.mode === "divide" ? "0.4 means a ₹100 cost sells at ₹250." : `${m.factor || 2.5} means a ₹100 cost sells at ₹${Math.round(100 * (m.factor || 2.5))}.`}>
                <NumberText value={m.factor} fallback={0} onValue={v => setM({ factor: v })} /></Help>}
          <Help label="Round the rate to" help="So rates look like shop rates (₹245, not ₹243.75).">
            <select className="in" value={m.round_to} onChange={e => setM({ round_to: Number(e.target.value) as RoundTo })}>
              <option value={0}>Exact (paise)</option><option value={1}>₹1</option><option value={5}>₹5</option>
              <option value={10}>₹10</option><option value={50}>₹50</option><option value={100}>₹100</option>
            </select></Help>
          <Help label="Rounding" help={m.round_dir === "up" ? `Always up: ₹243 → ₹${m.round_to ? Math.ceil(243 / m.round_to) * m.round_to : 243}.` : `Nearest: ₹243 → ₹${m.round_to ? Math.round(243 / m.round_to) * m.round_to : 243}.`}>
            <select className="in" value={m.round_dir} onChange={e => setM({ round_dir: e.target.value as any })}>
              <option value="nearest">Nearest</option><option value="up">Always up</option>
            </select></Help>
        </div>
        <label className="set-switch"><input type="checkbox" checked={rule.even_rate !== false} onChange={e => { setJustSaved(false); setRule(r => ({ ...r, even_rate: e.target.checked })); }} />
          <span><b>Sticker rates are always even</b><span className="set-help">975 → 976, so half the rate (the wholesale rate) never has 50 paise. Applies to every sticker printed.</span></span></label>

        <div className="grid g2">
          <Help label="Retail rate = sticker rate +" help={rule.retail_pct ? `${rule.retail_pct}% means a ₹200 sticker rate is ₹${Math.ceil(200 * (1 + rule.retail_pct / 100))} for retail customers.` : "0 means retail customers pay the sticker rate. Type e.g. 20 for 20% more."}>
            <NumberText value={rule.retail_pct || 0} fallback={0} onValue={v => { setJustSaved(false); setRule(r => ({ ...r, retail_pct: Math.max(0, v) })); }} /></Help>
          <div className="set-help" style={{ alignSelf: "end" }}>Used for new products (Add inventory, purchase bills) when the retail rate is left blank, and on bills for retail customers.</div>
        </div>

        <div className="set-sub">2 · How the cost is hidden on the sticker</div>
        <div className="grid g2">
          <Help label="Hide the cost as" help={c.method === "letters" ? "Each digit of the cost becomes a letter of your code word." : c.method === "shift" ? "The cost is multiplied and added to, so only you can read it." : "The cost prints as it is — anyone can read it."}>
            <select className="in" value={c.method} onChange={e => { setC({ method: e.target.value as any }); setKeyErr(e.target.value === "letters" || e.target.value === "shift_letters" ? validateKey(c.key) : null); }}>
              <option value="letters">Code word (letters)</option>
              <option value="shift">Maths shift (× / +)</option>
              <option value="shift_letters">Maths shift, then code word letters</option>
              <option value="plain">Plain number (no hiding)</option>
            </select></Help>
          <Help label="Letters before the code (optional)" help={c.prefix ? `Every code starts with “${c.prefix}”.` : "Leave empty if you don't want any."}>
            <input className="in mono" value={c.prefix} maxLength={4} onChange={e => setC({ prefix: e.target.value.toUpperCase() })} /></Help>
          {(c.method === "letters" || c.method === "shift_letters") && (
            <Help wide label="Secret code word — 10 different letters, one for each digit 0 to 9" help={keyErr ? <span className="bad">{keyErr}</span> : undefined}>
              <input className={"in mono" + (keyErr ? " bad" : "")} value={c.key} maxLength={10}
                onChange={e => { const k = e.target.value.toUpperCase().replace(/[^A-Z]/g, ""); setC({ key: k }); setKeyErr(validateKey(k)); }} />
              {!keyErr && <span className="set-key">{c.key.split("").map((ch, i) => <span key={i}><small>{i}</small>{ch}</span>)}</span>}
            </Help>
          )}
          {(c.method === "shift" || c.method === "shift_letters") && <>
            <Help label="Multiply the cost by" help={`e.g. 2 doubles it, 1.5 adds half. ₹100 → ${Math.round(100 * (c.mult || 1) + (c.add || 0))}`}><NumberText value={c.mult} fallback={1} onValue={v => setC({ mult: v })} /></Help>
            <Help label="Then add" help="e.g. 7 — or 0 for nothing. A minus works too."><NumberText value={c.add} fallback={0} onValue={v => setC({ add: v })} /></Help>
          </>}
        </div>
        {/* moved here from printer settings (owner, 22 Oct: "printer settings only for the machine") */}
        {cfg && <div className="grid g2">
          <label className="set-switch"><input type="checkbox" checked={!!cfg.compactCostCode} onChange={e => void saveAppearance({ compactCostCode: e.target.checked })} />
            <span><b>Compact repeated letters</b><span className="set-help">A letter that repeats prints as a dash (RPP → RP-).</span></span></label>
          <Help label="Fake letters mixed in" help="Any letters A–Z; one is mixed into each sticker's code so it can't be read. Empty = none.">
            <input className="in mono" value={letters ?? cfg.fakeLetters ?? "Z"} placeholder="e.g. ZYAB"
              onChange={e => setLetters(e.target.value.toUpperCase().replace(/[^A-Z]/g, ""))}
              onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }}
              onBlur={async () => { if (letters !== null) { await saveAppearance({ fakeLetters: letters }); setLetters(current => current === letters ? null : current); } }} /></Help>
          <div className="sm mono" aria-label="Cost code examples">{[0, 1, 2].map(i => printedCostCode("RPPX1PCS", cfg, i)).join(" · ")}</div>
        </div>}
        <label className="set-switch"><input type="checkbox" checked={c.suffix_pack} onChange={e => setC({ suffix_pack: e.target.checked })} />
          <span><b>Add the packing after the code</b><span className="set-help">e.g. RPPX1PCS — X1 means one piece, X12 a packet of twelve.</span></span></label>

        <div className="set-sub">3 · Try it before saving</div>
        <div className="set-try">
          <div className="row" style={{ gap: 10, alignItems: "end" }}>
            <Help label="A cost ₹"><input className="in mono" style={{ width: 110 }} inputMode="decimal" value={sample} onChange={e => setSample(e.target.value)} /></Help>
            <Help label="Pieces per packet"><input className="in mono" style={{ width: 90 }} inputMode="numeric" value={pack} onChange={e => setPack(e.target.value)} /></Help>
          </div>
          {steps && steps.final > 0 ? <>
            <ol className="set-steps">
              <li>Cost <b>{r1(cost)}</b> {how} = <b>{rupees(steps.raw)}</b></li>
              <li>Rounded ({m.round_to ? `₹${m.round_to}, ${m.round_dir === "up" ? "always up" : "nearest"}` : "exact"}) = <b>{r1(steps.rounded)}</b></li>
              {rule.even_rate !== false && <li>Even rate = <b>{r1(steps.final)}</b>{steps.final !== steps.rounded ? " (one rupee more)" : " (already even)"} · wholesale half = {r1(steps.final / 2)}</li>}
              <li>Cost code on the sticker = <b className="mono">{code || "—"}</b></li>
            </ol>
            <div className="row" style={{ gap: 14, alignItems: "center" }}>
              <div className="label-preview" style={{ padding: 8 }}><LabelView cfg={appearance} p={previewProduct} qtyOnLabel={previewPack} line={1} /></div>
              <span className="xs mut">This is the sticker as it will print ({cfg.w}×{cfg.h} mm, “{rateMark(cfg)}” before the rate).</span>
            </div>
          </> : <div className="xs mut">{c.method === "letters" && keyErr ? "Fix the code word to see the result." : "Type a cost to see the result."}</div>}
        </div>

        <div className="row">
          <button className={"btn" + (dirty ? " p" : "")} onClick={save} disabled={saving || (c.method === "letters" && !!keyErr) || !dirty}>{saving ? "Saving…" : dirty ? "Save pricing" : "Saved"}</button>
          {dirty && <button className="linkbtn" onClick={() => { setRule(saved); setKeyErr(validateKey(saved.code.key)); }}>Undo my changes</button>}
        </div>
        {justSaved && !dirty && <div className="note ok applied-note sm" role="status">✓ Saved. Every counter prices this way from now on; stickers already printed keep their old rate.</div>}
        <div className="xs mut">The code word is the whole secret: anyone who knows it can read a cost off a sticker. Share it only with people you trust, and change it here if it ever leaks.</div>
      </div></div>
  );
}

/* What his stickers look like on this computer, and where to change it. */
export function StickerLookCard() {
  const cfg = useLiveQuery(readLabelCfg, []);
  if (!cfg) return null;
  const shown = Object.entries({ item: "Item", style: "Style", color: "Colour", cost_code: "Cost code", line: "Line no.", rate: "Rate", qty: "X packing", shop: "Shop name", code: "Barcode no.", tk: "TK" })
    .filter(([k]) => (cfg.show as any)[k] ?? (k === "line")).map(([, v]) => v);
  const p = { ...blankProduct(""), item: "BAHUBALI", style: "6061", color: "K5210/2T", type: "PCS", rate: 25000, cost_code: "RPPX1PCS", pack: 1 } as Product;
  return (
    <div className="card"><header><h3>Stickers on this computer</h3></header>
      <div className="pad stack">
        <div className="label-preview" style={{ padding: 8, alignSelf: "flex-start" }}><LabelView cfg={cfg} p={p} qtyOnLabel={1} line={1} /></div>
        <dl className="set-dl">
          <dt>Sticker size</dt><dd>{cfg.w} × {cfg.h} mm{cfg.mode === "roll" ? " · roll" : " · sheet"}</dd>
          <dt>Before the rate</dt><dd>“{rateMark(cfg)}”</dd>
          <dt>Printed on it</dt><dd>{shown.join(" · ")}</dd>
          <dt>Printer</dt><dd>{cfg.output === "tspl" ? "Straight to the TSC printer" : "Through the browser print window"}</dd>
        </dl>
        <a className="btn" href="#/labels">Change sticker size, layout or printer →</a>
        <div className="xs mut">These are kept per computer, because each counter's printer is set up on its own. Open Labels → Printer settings on the computer that prints.</div>
      </div></div>
  );
}

/* Every supplier's terms in one list: rate ÷ and less %, used by "Apply vendor terms" in the bill reader. */
export function SupplierTermsCard() {
  const suppliers = useLiveQuery(() => db.parties.filter(p => !p.deleted && p.kind === "supplier").toArray(), [], []);
  const [q, setQ] = useState("");
  const list = useMemo(() => [...suppliers].sort(byRollNo).filter(s => !q.trim() || [s.vendor_code, s.name, s.city].join(" ").toLowerCase().includes(q.trim().toLowerCase())), [suppliers, q]);
  return (
    <div className="card set-wide"><header><h3>Supplier terms</h3><span className="grow" /><span className="pill">{suppliers.length} suppliers</span></header>
      <div className="pad stack">
        <div className="set-intro">
          Used by <b>Apply vendor terms</b> when a supplier's bill is read. <b>Rate ÷ 1.2</b>: the bill says ₹120, it really costs ₹100. <b>Less 5%</b>: ₹100 becomes ₹95.
          Press <i>Apply vendor terms</i> once per bill; it shows a green tick when done and won't divide twice.
        </div>
        <input className="in" placeholder="Find by roll no. or name" value={q} onChange={e => setQ(e.target.value)} />
        <div className="set-terms">
          <div className="set-terms-h"><span>Roll no.</span><span>Supplier</span><span>Rate ÷</span><span>Less %</span><span /></div>
          {list.slice(0, 200).map(s => <TermsRow key={s.id} p={s} />)}
          {!list.length && <div className="xs mut" style={{ padding: 8 }}>{suppliers.length ? "No supplier matches." : "No suppliers yet. Add them on the Suppliers page."}</div>}
        </div>
        <a className="btn" href="#/suppliers">Open the Suppliers page →</a>
      </div></div>
  );
}
function TermsRow({ p }: { p: Party }) {
  const [div, setDiv] = useState(String(p.rate_divisor || 1)), [less, setLess] = useState(String(p.less_pct || 0));
  const [ok, setOk] = useState(false);
  useEffect(() => { setDiv(String(p.rate_divisor || 1)); setLess(String(p.less_pct || 0)); }, [p.updated_at]);
  const d = Number(div), l = Number(less), bad = !(d > 0 && d <= 10) || !(l >= 0 && l < 100);
  const dirty = d !== (p.rate_divisor || 1) || l !== (p.less_pct || 0);
  const save = async () => {
    if (bad) return toast("Rate ÷ must be between 0 and 10, less % between 0 and 99", true);
    await put("parties", { ...p, rate_divisor: d, less_pct: l, updated_at: now() }); setOk(true); toast(`${p.vendor_code || p.name}: terms saved`);
  };
  return (
    <div className={"set-terms-r" + (dirty ? " dirty" : "")}>
      <span className="mono b">{p.vendor_code || "—"}</span>
      <span className="sm" style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.name}</span>
      <input className={"in mono" + (bad ? " bad" : "")} inputMode="decimal" aria-label={`Rate divisor ${p.name}`} value={div} onChange={e => { setOk(false); setDiv(e.target.value); }} onKeyDown={e => { if (e.key === "Enter") void save(); }} />
      <input className={"in mono" + (bad ? " bad" : "")} inputMode="decimal" aria-label={`Less percent ${p.name}`} value={less} onChange={e => { setOk(false); setLess(e.target.value); }} onKeyDown={e => { if (e.key === "Enter") void save(); }} />
      {dirty ? <button className="btn sm p" disabled={bad} onClick={save}>Save</button> : <span className={"xs " + (ok ? "ok-text" : "mut")}>{ok ? "✓ saved" : ""}</span>}
    </div>
  );
}

/* Bills and receipts. */
export function PrintingCard() {
  const [width, setWidth] = useState("80mm");
  const [cut, setCut] = useState<ReceiptCut>("partial");
  const [feed, setFeed] = useState<number>(DEFAULT_RECEIPT_FEED);
  const [rollPg, setRollPage] = useState<number>(MAX_ROLL_PAGE);
  const [copies, setCopies] = useState("1");
  const [ok, setOk] = useState("");
  const [lines, setLines] = useState<"item" | "full">("item");
  const [joined, setJoined] = useState(true);
  useEffect(() => {
    getSetting<boolean>("cash_slip_joined", true).then(v => setJoined(v !== false)).catch(() => {});
    getShop().then(s => setLines(s.bill_lines === "full" ? "full" : "item")).catch(() => {});
    getSetting("invoice_copies", 1).then(n => setCopies(String(n || 1)));
    getSetting("thermal_width", "80mm").then(setWidth);
    getSetting("receipt_cut", "partial").then(value => setCut(receiptCut(value)));
    getSetting("receipt_feed", DEFAULT_RECEIPT_FEED).then(value => setFeed(receiptFeed(value)));
    getSetting("roll_max_page", MAX_ROLL_PAGE).then(value => setRollPage(rollPage(value)));
  }, []);
  const done = (what: string) => { setOk(what); toast(what); };
  return (
    <div className="card"><header><h3>Bill printing</h3>{ok && <><span className="grow" /><span className="pill ok">✓ {ok}</span></>}</header>
      <div className="pad stack">
        <Help label="Item lines on bills" help={lines === "item" ? "One short line per item: name, unit, quantity, rate. Long bills (100–150 lines) stay short. Every counter, every bill format." : "The item's style and colour are printed under its name. Every counter, every bill format."}>
          <select className="in" value={lines} onChange={async e => {
            const v = e.target.value as "item" | "full"; setLines(v);
            try { const s = await getShop(); await saveShop({ ...s, bill_lines: v }); done(v === "item" ? "Bills show item names only" : "Bills show style and colour"); }
            catch (x: any) { toast(x.message, true); }
          }}>
            <option value="item">Item name only (short bills)</option>
            <option value="full">Item + style + colour</option>
          </select></Help>
        <Help label="Tax invoice copies (A4 / A5)" help="How many copies print for one GST invoice. Each is headed Original / Duplicate / Triplicate.">
          <select className="in" value={copies} onChange={async e => { setCopies(e.target.value); await setSetting("invoice_copies", Number(e.target.value)); done("Copies saved"); }}>
            <option value="1">1 — Original only</option><option value="2">2 — Original + Duplicate (transporter)</option><option value="3">3 — Original, Duplicate, Triplicate (GST rule 48)</option></select></Help>
        <Help label="Small receipt printer paper" help="The width of the roll in the small bill printer, if the counter has one.">
          <select className="in" value={width} onChange={async e => { const value = e.target.value; setWidth(value); await db.transaction("rw", db.settings, async () => { await setSetting("thermal_width", value); await setSetting("print_fmt", value); }); done("Paper width saved"); }}>
            <option value="58mm">58 mm</option><option value="80mm">80 mm</option></select></Help>
        <Help label="Receipt cutter" help={receiptCutSetup(cut)}>
          <select className="in" value={cut} onChange={async e => {
            const value = receiptCut(e.target.value);
            try { await setSetting("receipt_cut", value); setCut(value); done("Cutter saved"); } catch { toast("Could not save cutter preference", true); }
          }}>{Object.entries(RECEIPT_CUTS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Help>
        <Help label="Blank paper after the bill" help="Extra paper after the last line of every slip, so the totals come out past the cutter / tear bar before it is cut or torn. Increase it if the last lines still stay inside; lower it to save paper.">
          <select className="in" value={feed} onChange={async e => {
            const value = receiptFeed(e.target.value);
            try { await setSetting("receipt_feed", value); setFeed(value); done("Paper after bill saved"); } catch { toast("Could not save paper after bill", true); }
          }}>{RECEIPT_FEEDS.map(mm => <option key={mm} value={mm}>{mm ? mm + " mm" : "None"}</option>)}</select></Help>
        <Help label="Billing counter slip (+ cash slip)" help="Joined: the slip prints right after the bill — no blank paper (8 Dec). With the cutter gap measured below (bills as text), the printer cuts it off; otherwise a 'tear here' line. On a computer without a bill printer chosen (Print box), the slip is cut on its own. Separate: the slip is cut as its own piece (more paper). Bag tags are always separate.">
          <select className="in" value={joined ? "joined" : "separate"} onChange={async e => {
            const v = e.target.value === "joined";
            try { await setSetting("cash_slip_joined", v); setJoined(v); done(v ? "Slip joins the bill (saves paper)" : "Slip cut separately"); } catch { toast("Could not save", true); }
          }}><option value="joined">Joined below the bill — saves paper</option><option value="separate">Separate piece (own cut)</option></select></Help>
        <CutterGap />
        <Help label="Longest bill page the printer takes" help="A long bill is printed in pieces of this length. With the printer set to its long roll paper in Windows (Printer → Printing preferences → Paper size: 80 x 3276 mm), choose 1 m: each piece ends right after its last row, so there is no blank gap. Longer than 1 m in one piece is not offered: the roll printer loses part of such a long page and prints junk letters (24 Nov)">
          <select className="in" value={rollPg} onChange={async e => {
            const value = rollPage(e.target.value);
            try { await setSetting("roll_max_page", value); setRollPage(value); setRollMax(value); done("Page length saved"); } catch { toast("Could not save page length", true); }
          }}>{ROLL_PAGES.map(mm => <option key={mm} value={mm}>{mm === 280 ? "28 cm (printer set to short paper)" : mm >= 1000 ? `${mm / 1000} m (long roll paper)` : `${mm / 10} cm`}</option>)}</select></Help>
        <DirectPrinters />
        <WaViaPhone />
        <div className="xs mut">These are kept on this computer. The receipt length always fits the bill.</div>
      </div></div>
  );
}

/* Owner, 14 Nov: "print straight to the right printer, no Print box". Only in the Windows app (installer 1.1.0+). */
function DirectPrinters() {
  const desk = (window as any).rungnnaDesktop;
  const [list, setList] = useState<{ name: string; label: string }[]>([]);
  const [pick, setPick] = useState<Record<string, string>>(() => Object.fromEntries(PRINT_KINDS.map(([k]) => [k, directPrinter(k)])));
  const [text, setText] = useState(() => { try { return localStorage.getItem("rj_bill_text") !== "0"; } catch { return true; } });
  useEffect(() => { desk?.printers?.().then(setList).catch(() => {}); }, []);
  if (!desk?.printers) return <div className="xs mut">Printing straight to a printer (no Print box) works in the Windows app from version 1.1.0.</div>;
  return <div className="stack" style={{ gap: 6 }}>
    <b className="sm">Print straight to (no Print box)</b>
    {PRINT_KINDS.map(([k, l]) => <label key={k} className="f">{l}<select className="in" value={pick[k] || ""} onChange={e => { setDirectPrinter(k, e.target.value); setPick({ ...pick, [k]: e.target.value }); toast(e.target.value ? `${l.split(" (")[0]} → ${e.target.value}` : "Print box will show"); }}>
      <option value="">Ask every time (Print box)</option>{list.map(p => <option key={p.name} value={p.name}>{p.label}</option>)}</select></label>)}
    <div className="xs mut">With a bill printer chosen here, a long bill prints as one piece of its own length — no gap, no cut in the middle.</div>
    {desk.rawPrint ? <label className="row sm"><input type="checkbox" checked={text} onChange={e => { setTextBills(e.target.checked); setText(e.target.checked); toast(e.target.checked ? "Bills print as text on the roll printer" : "Bills print as a picture"); }} />
      Bills as text — the printer's own letters: fast, one piece, no junk letters (recommended)</label>
      : <div className="xs mut">Bills as text (no junk letters, no gaps) needs the Windows app 1.1.1 or newer.</div>}
  </div>;
}

export function GstCard() {
  const [status, setStatus] = useState<{ t: string; ok: boolean }>({ t: "Checking…", ok: false });
  useEffect(() => { gstRequest().then(j => setStatus(j.configured ? { t: j.sandbox ? "Test provider connected" : "Connected", ok: true } : { t: "Not connected", ok: false })).catch(() => setStatus({ t: "Can't check right now", ok: false })); }, []);
  return (
    <div className="card"><header><h3>E-invoice &amp; e-way bill</h3><span className="grow" /><span className={"pill " + (status.ok ? "ok" : "warn")}>{status.t}</span></header>
      <div className="pad stack">
        <div className="set-intro">{status.ok
          ? "E-way bills and e-invoices are made from the bill screen and sent to the government portal directly."
          : "Bills give you the e-way bill / e-invoice file (JSON) to upload on the government portal yourself. Sending it directly needs a GST provider account, which Riya connects for you."}</div>
      </div></div>
  );
}

/* A number box that lets you type "1.5", "0." or clear it first (owner, 22 Oct: "the point is not working" — every
   key press was turned into a number at once, so the "." vanished). The number is taken when it is a number. */
export function NumberText({ value, onValue, fallback = 0 }: { value: number; onValue: (v: number) => void; fallback?: number }) {
  const [text, setText] = useState(String(value ?? ""));
  useEffect(() => { if (Number(text) !== value && !(text.trim() === "" && value === fallback)) setText(String(value ?? "")); }, [value]);
  return <input className="in mono" inputMode="decimal" value={text} onChange={e => {
    const t = e.target.value.replace(/[^0-9.\-]/g, "");
    setText(t);
    const n = Number(t);
    onValue(t.trim() === "" || t === "-" || t === "." || !Number.isFinite(n) ? fallback : n);
  }} />;
}

/* Owner, 25 Oct (voice): "some items have no margin left — they must never get the extra 2–3% less". */
export const NO_LESS_KEY = "no_less_items";
export function NoLessCard() {
  const row = useLiveQuery(() => db.config.get(NO_LESS_KEY), []);
  const saved = ((row?.value as string[]) || []).join(", ");
  const [text, setText] = useState<string | null>(null);
  const save = async () => {
    const names = [...new Set((text ?? saved).split(/[,\n]/).map(x => x.trim().toUpperCase()).filter(Boolean))];
    await put("config", { id: NO_LESS_KEY, value: names, updated_at: now() } as any);
    setNoLessItems(names); setText(null); toast(names.length ? `${names.length} item${names.length === 1 ? "" : "s"} never get the extra less` : "Every item gets the extra less");
  };
  return <div className="card"><header><h3>Items with no extra less</h3></header>
    <div className="pad stack">
      <div className="xs mut">The bill's "Less % after discount" (2–3% for good customers) is never cut on these items. Write item names, separated by commas.</div>
      <textarea className="in" rows={3} value={text ?? saved} placeholder="e.g. BRIDAL SET, KUNDAN SET" onChange={e => setText(e.target.value)} />
      <div className="row"><button className="btn p sm" disabled={text === null} onClick={() => void save()}>Save</button></div>
    </div></div>;
}

/* Owner only (lib/tradeCode): estimate totals on the counter screens in the shop's own trade code. */
export function TradeCodeCard() {
  const row = useLiveQuery(getTradeCode, [], DEFAULT_TRADE_CODE);
  const [draft, setDraft] = useState<TradeCode | null>(null);
  const t = draft || row;
  const save = async () => {
    try { await saveTradeCode(t); setDraft(null); toast(t.on ? `Estimate rates and totals show ÷${t.divisor} on the counter screens` : "Estimates show the real amounts"); }
    catch (e: any) { toast(e.message, true); }
  };
  return <div className="card"><header><h3>Estimate trade code</h3></header>
    <div className="pad stack">
      <div className="xs mut">Only the counter screens show an estimate in the shop's code: with ÷10, a ₹680 item rate reads 68 and a ₹10,000 estimate reads "1,000.00 ÷10". Staff also type rates in the code; they are saved ×10. Every amount is still saved as it really is, and every printed or shared bill, report, khata, payment, balance and GST figure shows the real amount.</div>
      <label className="row sm" style={{ gap: 6 }}><input type="checkbox" checked={t.on} onChange={e => setDraft({ ...t, on: e.target.checked })} />Show estimate rates and totals in the trade code</label>
      <label className="f">Divide by<input className="in mono" inputMode="decimal" value={String(t.divisor)} onChange={e => setDraft({ ...t, divisor: Number(e.target.value.replace(/[^\d.]/g, "")) || 0 })} /></label>
      <label className="row sm" style={{ gap: 6 }}><input type="checkbox" checked={t.owner_real} onChange={e => setDraft({ ...t, owner_real: e.target.checked })} />I (the owner) see real rates and totals</label>
      <div className="row"><button className="btn p sm" disabled={!draft} onClick={() => void save()}>Save</button></div>
    </div></div>;
}

function WaViaPhone() {
  const [on, setOn] = useState(viaPhone());
  return <Switch on={on} onChange={v => { setViaPhone(v); setOn(v); toast(v ? "WhatsApp bills from this computer go to the shop phone" : "WhatsApp opens on this computer"); }}
    label="WhatsApp from the shop phone" hint="This computer has no WhatsApp: the WhatsApp button sends the bill to the shop phone, which shows 'bills to send' — one tap each." />;
}

/* Owner, 10 Dec (photo): "cut the slip, don't make us tear it — and no blank paper". The cutter sits a fixed distance
   above the print head; measured once here, bills as text cut the slip off exactly between bill and slip. */
function CutterGap() {
  const [mm, setMm] = useState("");
  useEffect(() => { void getSetting<number>("cutter_gap_mm", 0).then(v => setMm(v ? String(v) : "")); }, []);
  const desk = typeof window !== "undefined" ? (window as any).rungnnaDesktop : undefined;
  const save = async (v: string) => {
    const n = Number(v);
    if (v.trim() && (!Number.isFinite(n) || n < 5 || n > 120)) { toast("Cutter gap is a number of mm, 5 to 120", true); return; }
    try { await setSetting("cutter_gap_mm", v.trim() ? Math.round(n) : 0); toast(v.trim() ? `Cutter gap ${Math.round(n)} mm — the billing slip is cut, no blank paper` : "Cutter gap cleared — the slip keeps the tear line"); } catch { toast("Could not save", true); }
  };
  return <Help label="Cutter gap (mm) — cut the billing slip without blank paper" help="Press Print test: a strip with marks 0–100 mm comes out, cut. Type the LAST number at the bottom edge of that piece. Then a joined billing slip is cut off right below the bill, with no blank paper (needs bills as text on this computer). Empty = tear line.">
    <div className="row" style={{ gap: 6 }}>
      <input className="in mono" style={{ width: 90 }} inputMode="numeric" value={mm} placeholder="e.g. 44" onChange={e => setMm(e.target.value.replace(/\D/g, "").slice(0, 3))} onBlur={() => void save(mm)} onKeyDown={e => { if (e.key === "Enter") void save(mm); }} />
      {desk?.rawPrint && directPrinter("bill") ? <button type="button" className="btn sm" onClick={async () => {
        try { const { cutterTestJob } = await import("../lib/escpos"); await desk.rawPrint({ deviceName: directPrinter("bill"), data: cutterTestJob() }); toast("Test strip sent — read the last number at the bottom edge of the cut piece"); } catch (e: any) { toast("Could not print: " + (e?.message || e), true); }
      }}>Print test</button> : <span className="xs mut">Choose the bill printer above (Print straight to → Bills) to print the test.</span>}
    </div>
  </Help>;
}
