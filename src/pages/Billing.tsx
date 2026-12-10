import { GST_STATES } from "../lib/states";
import { sendToFloors, listPicks, ticketLeft, floorName } from "../lib/picking";
import { SpeakText } from "../components/Voice";
import { saveFollow } from "../lib/followup";
import { rupees } from "../lib/format";
import { partyBalance } from "../lib/ledger";
import { companyKindNow, typeForCompany, estimatesOnly } from "../lib/scope";
import { upiAccounts, qrAccount, NO_QR, type UpiAccount } from "../lib/upi";
import { askText, askChoice } from "../components/AskHost";
import { activeDraftKey, readActiveDraft, parkBillingDraft, resumeBillingDraft } from "../lib/billing-drafts";
import { publicOrigin } from "../lib/platform";
import { DeleteButton } from "../components/DeleteButton";
import { confirmDelete, confirmAsk } from "../lib/confirm-delete";
import { SelectAll } from "../components/SelectAll";
import { placeCode } from "../lib/states";
import { selectedBox, mergeBoxLine, mergeBillLines, type BillingDraft } from "../lib/billingBox";
import { inStore, storeStock, currentStore, MAIN_STORE } from "../lib/stores";
import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Calculator, Plus } from "lucide-react";
import { appendPosLine, repeatedPosLine, validatePosLines } from "../lib/pos";
import type { CalcTarget } from "../components/PosTools";
import { useLiveQuery } from "dexie-react-hooks";
import { db, put, getSetting, setSetting, type Bill, type BillLine, type Party, type Payment, type Product } from "../lib/db";
import { findByScan, fillFromItemCode, label, readItemMap, codeInfo, nameItemCode, hasProductName } from "../lib/products";
import { noteMiss, clearMiss, learnFromPick } from "../lib/scan-learn";
import { ShopDetailsAsk, shopNeedsTaxDetails } from "../components/ShopDetailsAsk";
import { NameItemCodes, unnamedCodes } from "../components/NameItemCodes";
import { isRfidTag, normTag, soldBill, TagSet, Recent } from "../lib/rfid";
import { PinField, pinCity } from "../components/PinField";
import { discError, newBill, withEstimateDiscount, lineFrom, priceFor, totals, gstLabel, fixLine, finalize, due, getShop, newParty, partyDue, shareBill, isSale, DEFAULT_SHOP, seriesOf, fy, counterCode, type Shop } from "../lib/billing";
import { voiceBill } from "../lib/ai";
import { useApp, toast, beep, go } from "../lib/app";
import { can } from "../lib/roles";
import { usePrivate, unlock, showEstimates, getPrivate, isOpen, isEstimate } from "../lib/privacy";
import { Icon } from "../components/Icon";
import { billAmount, toPaise } from "../lib/format";
import { useEstimateAmount, useTradeDivisor, toCode, fromCode, discToCode, discFromCode } from "../lib/tradeCode";
import { CameraScanner, useScanOnlyIn } from "../components/Scanner";
import { hostRemote } from "../lib/remote";
import { qrSvg } from "../lib/qr";
import { createPortal } from "react-dom";
import { MicButton } from "../components/Voice";
import { Modal, PhotoButton, Thumb, MoneyInput } from "../components/common";
import { PrintBill, byBox, type PrintFormat, type RollSlips } from "../components/Invoice";
import { resolveBillingScan, withBillNames, unnamedGroups } from "../lib/billing-products";
import { parseLabel } from "../lib/parse";
import { BagLabels } from "../components/BagLabels";
import { BAG_PREFIX, parseBagPayload } from "../lib/bag-labels";
import { BillScanNotice, type BillScanFeedback } from "../components/BillScanNotice";
import { paymentNarration } from "../lib/payment-narration";

/* The counter screen. Built like the shop's current PACKING SLIP: scan → lines → totals → save/print,
   every action on a function key, works with no internet (numbers come from this counter's own series). */

const KEYS: [string, string][] = [["F2", "New"], ["F3", "Hold"], ["F4", "Held"], ["F5", "Calculator"], ["F6", "Save"], ["F7", "Scan"],
  ["F8", "Item"], ["F9", "Save+Print"], ["F10", "WhatsApp"], ["F11", "Box summary"], ["F12", "Advance"]];
const ManualItems = lazy(() => import("../components/PosTools").then(m => ({ default: m.ManualItems })));
const PosCalculator = lazy(() => import("../components/PosTools").then(m => ({ default: m.PosCalculator })));

/* An estimate that is still empty, with no discount yet, opens with the shop's usual 50% (owner, 14 Nov: drafts
   started before the default came on kept opening at 0%). A retail bill, or one with lines, is left as it is. */
const usualOn = (x: Bill, shop: Shop): Bill =>
  x.bill_type === "estimate" && !x.items.length && !x.discount_pct && !x.discount && !x.less_pct && x.price_level !== "retail" ? withEstimateDiscount(x, shop) : x;

export default function Billing({ args }: { args: string[] }) {
  const { me } = useApp();
  // the custom-item row stays open on the counter PC; phones open it with "Add item"
  // the hand-entry row opens with "Add item" (F8); closed it leaves the screen to the bill's lines (owner, 25 Oct)
  const [editorOpen, setEditorOpen] = useState(() => !window.matchMedia("(max-width:860px)").matches);
  const [moreOpen, setMoreOpen] = useState(false);
  const [moneyMore, setMoneyMore] = useState(false);
  useEffect(() => { void getSetting<boolean>("bill_more_open", false).then(setMoreOpen); }, []);
  const [entryFocus, setEntryFocus] = useState(0), [calculator, setCalculator] = useState(false), [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const switchingRef = useRef(false);
  const [switching, setSwitching] = useState(false);
  const [lastSaved, setLastSaved] = useState<Bill | null>(null);
  const [shop, setShop] = useState<Shop>(DEFAULT_SHOP);
  const [b, setB] = useState<Bill | null>(null);
  const billRef = useRef(b); billRef.current = b;
  const [bagBill, setBagBill] = useState<Bill | null>(null);
  const [selectedLines, setSelectedLines] = useState<Set<string>>(new Set());
  useEffect(() => { setSelectedLines(new Set()); }, [b?.id]);
  const [box, setBox] = useState(1);
  const boxRef = useRef(box); boxRef.current = box;
  const boxCountRef = useRef(0);
  useEffect(() => { boxCountRef.current = b?.box_count || 0; }, [b?.id]);
  const rowRefs = useRef(new Map<string, HTMLTableRowElement>());
  const linesPane = useRef<HTMLDivElement>(null);
  const pendingScan = useRef<{ id: string; added: number; repeated: boolean } | null>(null);
  const scanSequence = useRef(0);
  const [scanFeedback, setScanFeedback] = useState<BillScanFeedback | null>(null);
  const dismissScanFeedback = useCallback(() => setScanFeedback(null), []);
  const [lastScanId, setLastScanId] = useState<string | null>(null);
  const [flashId, setFlashId] = useState<string | null>(null);
  /* Save/Print stopped by lines with no quantity: those lines go red, a banner says which,
     and offers to remove them (counter request 21/10/2026 — the corner toast was missed). */
  const [qtyProblem, setQtyProblem] = useState<string[]>([]);
  const noQty = (l: BillLine) => !Number.isSafeInteger(l.qty) || l.qty <= 0;
  function stopForQty(lines: BillLine[]) {
    setQtyProblem(lines.map(l => l.id));
    beep(false);
    toast(lines.length === 1 ? `Not saved — quantity missing for ${lines[0].item || lines[0].style}` : `Not saved — quantity missing on ${lines.length} lines`, true);
    requestAnimationFrame(() => {
      const row = rowRefs.current.get(lines[0].id);
      if (!row) return;
      row.scrollIntoView({ block: "center" });
      const field = [row.cells[4], row.cells[3]].map(c => c?.querySelector<HTMLInputElement>("input:not([disabled])")).find(Boolean);
      field?.focus({ preventScroll: true }); field?.select();
    });
  }
  function flashRow(row: HTMLElement, id: string) {
    row.classList.remove("flash");
    void row.offsetWidth; // restart the highlight when the same item is scanned again
    row.classList.add("flash");
    setFlashId(id);
  }

  /* Keyboard-only navigation across the bill-lines grid, so the counter can be
     worked without a mouse:
       ↑ / ↓        jump to the SAME field one row up / down (next box line)
       ← / →        jump to the field left / right in the same row
       Space        tick / untick the current row (select many lines)
       Shift+↑/↓    extend the selection over a range of rows
       Enter        step down to the next row (fast data entry)
     The arrows always move between cells (they never just move the text caret
     inside a field), so moving from box to box is immediate. */
  const selectAnchor = useRef<string | null>(null);
  function focusCell(el: HTMLElement | null) {
    if (!el) return;
    el.focus();
    if (el instanceof HTMLInputElement && el.type !== "checkbox") el.select?.();
  }
  // All editable fields in a row, in left-to-right order, each tagged with the
  // index of the <td> column it sits in. Columns are mapped by <td> position
  // (stable across rows) so Up/Down always lands in the same column even though
  // some rows hide the Pkt input or disable Qty.
  function fieldsOf(row: HTMLTableRowElement): { el: HTMLElement; col: number }[] {
    const out: { el: HTMLElement; col: number }[] = [];
    Array.from(row.children).forEach((td, col) => {
      const f = td.querySelector<HTMLElement>('input:not([type="checkbox"]):not([disabled]), select:not([disabled])');
      if (f) out.push({ el: f, col });
    });
    return out;
  }
  function onGridKey(e: React.KeyboardEvent<HTMLDivElement>) {
    const key = e.key;
    if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", " ", "Enter"].includes(key)) return;
    const el = document.activeElement as HTMLElement | null;
    const td = el?.closest("td");
    const row = el?.closest<HTMLTableRowElement>("tr.ln");
    if (!row || !el) return;
    const ids = t ? displayOrder(t.items).map(l => l.id) : [];
    const rowId = [...rowRefs.current.entries()].find(([, r]) => r === row)?.[0];
    const idx = rowId ? ids.indexOf(rowId) : -1;
    if (idx < 0) return;
    const isText = el.tagName === "INPUT" || el.tagName === "SELECT";
    const input = el as HTMLInputElement;
    const curCol = td ? Array.from(row.children).indexOf(td) : 0;

    // land on the field in the nearest column >= the current one (or the last field)
    const focusSameCol = (targetRow: HTMLTableRowElement) => {
      const fields = fieldsOf(targetRow);
      if (!fields.length) return;
      const same = fields.find(f => f.col === curCol)
        || fields.filter(f => f.col >= curCol)[0]
        || fields[fields.length - 1];
      focusCell(same.el);
    };
    const moveRow = (nextIdx: number) => {
      const nextRow = rowRefs.current.get(ids[nextIdx]);
      if (!nextRow) return;
      focusSameCol(nextRow);
      showLine(ids[nextIdx]);
    };

    if (key === "ArrowDown" || (key === "Enter" && !e.shiftKey)) {
      e.preventDefault();
      if (idx < ids.length - 1) moveRow(idx + 1);
      if (e.shiftKey && key === "ArrowDown") toggleRange(ids, idx + 1);
    } else if (key === "ArrowUp") {
      e.preventDefault();
      if (idx > 0) moveRow(idx - 1);
      if (e.shiftKey) toggleRange(ids, idx - 1);
    } else if (key === "ArrowRight") {
      const fields = fieldsOf(row); const here = fields.findIndex(f => f.el === el);
      if (here > -1 && here < fields.length - 1) { e.preventDefault(); focusCell(fields[here + 1].el); }
    } else if (key === "ArrowLeft") {
      const fields = fieldsOf(row); const here = fields.findIndex(f => f.el === el);
      if (here > 0) { e.preventDefault(); focusCell(fields[here - 1].el); }
    } else if (key === " " && (!isText || input.type === "checkbox")) {
      e.preventDefault();
      setSelectedLines(old => { const next = new Set(old); next.has(ids[idx]) ? next.delete(ids[idx]) : next.add(ids[idx]); return next; });
      selectAnchor.current = ids[idx];
    }
  }
  function toggleRange(ids: string[], toIdx: number) {
    if (toIdx < 0 || toIdx >= ids.length) return;
    const anchor = selectAnchor.current ? ids.indexOf(selectAnchor.current) : toIdx;
    const [lo, hi] = [Math.min(anchor, toIdx), Math.max(anchor, toIdx)];
    setSelectedLines(() => new Set(ids.slice(lo, hi + 1)));
  }
  function showLine(id: string) {
    const row = rowRefs.current.get(id);
    if (!row) return;
    flashRow(row, id);
    // Scroll AFTER layout has actually happened. A single rAF can fire before the
    // browser lays out a just-inserted <tr>, so the new row still measures as 0 /
    // in-view and nothing scrolls. Two frames guarantees layout is done.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const target = rowRefs.current.get(id);
      if (!target) return;
      const pane = linesPane.current;
      // On big counter screens the bill-lines table is its own scroll box — scroll that.
      if (pane && pane.scrollHeight > pane.clientHeight + 1) {
        const headH = pane.querySelector("thead")?.getBoundingClientRect().height || 0;
        const r = target.getBoundingClientRect(), p = pane.getBoundingClientRect();
        if (r.bottom > p.bottom) pane.scrollTop += r.bottom - p.bottom + 8;
        else if (r.top < p.top + headH + 8) pane.scrollTop -= p.top + headH + 8 - r.top;
      }
      // The ledger can be below the viewport on laptops. Reveal the committed
      // row below the pinned controls as well as scrolling the ledger itself.
      const r = target.getBoundingClientRect();
      const dock = counterDockRef.current?.getBoundingClientRect();
      const top = dock ? Math.max(64, dock.bottom) + 12 : 76;
      const bottomBar = document.querySelector(".pos-mbar")?.getBoundingClientRect();
      const bottom = bottomBar && bottomBar.height > 0 ? Math.min(window.innerHeight, bottomBar.top) : window.innerHeight;
      if (r.top < top || r.bottom > bottom - 12) {
        target.scrollIntoView({ block: "start", inline: "nearest", behavior: "instant" });
      }
    }));
  }
  /* Scan order: the line touched by the latest scan is shown first, right under the
     scan box, so it is visible without scrolling. Display only — the bill, its line
     numbers and the printed order stay as added. */
  /* Owner, 25 Oct (voice): "black screen = GST: when a GST invoice is being made it should look like dark mode on
     the phone; estimates white". With one company, the bill screen goes dark while a tax invoice is open. */
  useEffect(() => {
    const el = document.documentElement, mine = b?.bill_type === "gst" && companyKindNow() !== "estimate";
    if (mine) el.dataset.company = "gst"; else if (companyKindNow() !== "gst") delete el.dataset.company;
    return () => { if (companyKindNow() !== "gst") delete el.dataset.company; };
  }, [b?.bill_type]);
  const [touched, setTouched] = useState<string[]>([]);
  const [lastRead, setLastRead] = useState("");
  function displayOrder(items: BillLine[]): BillLine[] {
    const byId = new Map(items.map(l => [l.id, l]));
    const first = touched.map(id => byId.get(id)).filter((l): l is BillLine => !!l);
    const seen = new Set(first.map(l => l.id));
    return [...first, ...items.filter(l => !seen.has(l.id)).reverse()];
  }
  useEffect(() => {
    if (!pendingScan.current) return;
    const added = pendingScan.current; pendingScan.current = null;
    setTouched(old => [added.id, ...old.filter(id => id !== added.id)]);
    setLastScanId(added.id); showLine(added.id);
    const line = b?.items.find(l => l.id === added.id);
    if (line) setScanFeedback({ sequence: ++scanSequence.current, line: { ...line }, added: added.added, repeated: added.repeated });
    // keep the scan box ready for the next label, without moving the page
    const active = document.activeElement;
    if (!active || active === document.body) scanRef.current?.focus({ preventScroll: true });
  }, [b]);
  useEffect(() => { setTouched([]); setLastRead(""); }, [b?.id]);
  useEffect(() => {
    if (!flashId) return;
    const timer = setTimeout(() => { rowRefs.current.get(flashId)?.classList.remove("flash"); setFlashId(null); }, 1600);
    return () => clearTimeout(timer);
  }, [flashId, b]);
  useEffect(() => { setLastScanId(null); setFlashId(null); setScanFeedback(null); pendingScan.current = null; }, [b?.id]);
  // the scan box keeps its own text (ScanBox below): typing in it no longer redraws the whole bill screen
  const setQRef = useRef<(v: string) => void>(() => {});
  const setQ = (v: string) => setQRef.current(v);
  const pickRef = useRef<(p: Product) => void>(() => {});
  const [cam, setCam] = useState(false);
  const [held, setHeld] = useState(false);
  const [custOpen, setCustOpen] = useState(false);
  const [printing, setPrinting] = useState<{ bill: Bill; fmt: PrintFormat; bags?: boolean; slips?: RollSlips } | null>(null);
  const [bagWithBill, setBagWithBill] = useState(false);   // A4 / A5: bag stickers on the label printer
  const [tagWithRoll, setTagWithRoll] = useState(true);     // roll printer: a tag per carry bag after the bill
  const [cashWithBill, setCashWithBill] = useState(true);   // roll printer: cash-counter slip
  const [fmt, setFmt] = useState<PrintFormat>("a5");
  const [aiBusy, setAiBusy] = useState(false);
  const [nextNo, setNextNo] = useState("");
  const [due0, setDue0] = useState(0);
  const scanRef = useRef<HTMLInputElement>(null);
  const advanceRef = useRef<HTMLInputElement>(null);
  const remarksRef = useRef<HTMLTextAreaElement>(null);
  const boxSummaryRef = useRef<HTMLElement>(null);
  const counterDockRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const dock = counterDockRef.current;
    if (!dock) return;
    const measure = () => dock.parentElement?.style.setProperty("--counter-dock-height", `${dock.getBoundingClientRect().height}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(dock);
    return () => observer.disconnect();
  }, [b?.id]);
  /* private estimates: hidden until the owner's code is entered */
  const priv = usePrivate();
  const shownNet = useEstimateAmount();   // an estimate's total in the shop's trade code, on this screen only (lib/tradeCode)
  /* owner, 27 Oct: on an estimate the staff read and type every rate and amount in the trade code too (÷10: ₹680 reads
     68). cd = 0 means real rupees. Typed figures are multiplied back (fromCode) before they are stored. */
  const cd = useTradeDivisor(b ?? undefined);
  const mark = cd ? ` ÷${cd}` : "";
  const coded = (paise: number) => billAmount(toCode(paise, cd)) + mark;
  const products = useLiveQuery(() => db.products.filter(p => !p.deleted).toArray(), [], []);
  const pmap = useMemo(() => new Map(products.map(p => [p.id, p])), [products]);
  const itemNames = useLiveQuery(() => db.config.get("item_codes"), []);
  const staff = useLiveQuery(() => db.staff.filter(s => inStore(s) && !!s.active && !s.deleted).toArray(), [], []);

  const draftStore = currentStore();
  const draftKey = activeDraftKey(draftStore);
  /* load shop profile + a resumed bill (#/bill/<id>) or the unsaved draft on this device */
  useEffect(() => {
    (async () => {
      const s = await getShop(); setShop(s);
      setFmt(await getSetting<PrintFormat>("print_fmt", "80mm"));
      setBagWithBill(await getSetting<boolean>("bag_labels_with_bill", false));
      setTagWithRoll(await getSetting<boolean>("bag_tags_with_roll", true));
      setCashWithBill(await getSetting<boolean>("cash_slip_with_bill", true));
      if (args[0]) { const x = await db.bills.get(args[0]); if (x && inStore(x) && (!isEstimate(x) || isOpen())) { setBox(selectedBox(x)); setB(x.status === "hold" ? { ...x, items: mergeBillLines(x.items) } : x); return; } }
      const d = await readActiveDraft(draftStore);
      // a draft from the other company (owner, 23 Oct: two companies) stays there, kept safe in Held
      const fits = (x: Bill) => inStore(x) && typeForCompany(x.bill_type) === x.bill_type;
      if (d && inStore(d) && d.items.length && (!fits(d) || (d.bill_type === "estimate" && !isOpen()))) await parkBillingDraft(d, selectedBox(d), s).catch(() => {});
      const want = typeForCompany("gst") as Bill["bill_type"];
      const restored = d && fits(d) && d.status === "hold" && !d.no && (d.bill_type !== "estimate" || isOpen()) ? d : await resumeBillingDraft(want);
      setBox(restored ? selectedBox(restored) : 1);
      if (restored) delete (restored as BillingDraft).selected_box;   // draft-only field: never saved onto the bill
      setB(restored ? usualOn({ ...restored, items: mergeBillLines(restored.items) }, s) : withEstimateDiscount(newBill(me?.id || "", s, want), s));
    })();
  }, [args[0]]);
  // the open bill is kept for a reload/crash — written 0.4 s after the last change, not on every key (owner, 8 Dec: lag)
  useEffect(() => { if (!b || b.no) return; const snap = { ...b, selected_box: box }; const t = setTimeout(() => void setSetting(draftKey, snap), 400); return () => clearTimeout(t); }, [b, box]);
  useEffect(() => { if (!b) return; (async () => {
    const cc = await counterCode(); const n = (await getSetting<number>(`seq_${seriesOf(b.bill_type)}_${fy()}_${cc}`, 0)) + 1;
    setNextNo(`${seriesOf(b.bill_type)}/${fy().slice(0, 2)}${cc}${String(n).padStart(4, "0")}`);
  })(); }, [b?.bill_type]);
  useEffect(() => { b?.party_id ? partyDue(b.party_id).then(setDue0) : setDue0(0); }, [b?.party_id, priv]);

  const t = useMemo(() => (b ? totals(withBillNames(b, products, readItemMap(itemNames?.value)), shop.state, shop.gstin) : null), [b, shop.state, products, itemNames]);
  const billNow = b, totalsNow = t;   // doSave may be handed a bill just corrected (the usual estimate discount)
  const [askCode, setAskCode] = useState(false);
  useEffect(() => {
    if (priv || !b || b.bill_type !== "estimate") return;
    // Keep the locked estimate in Held, then return to the separate invoice draft.
    if (b.items.length) toast("Estimate kept safe — double-click Tax invoice to reopen it");
    void openDocument("gst");
  }, [priv]);
  async function openDocument(type: Bill["bill_type"], heldBill?: Bill) {
    if (savingRef.current || switchingRef.current || (type === "estimate" && !isOpen())) return;
    const current = billRef.current;
    if (!heldBill && current?.bill_type === type) return;
    switchingRef.current = true; setSwitching(true);
    try {
      const held = heldBill ? await db.bills.get(heldBill.id) : null;
      if (heldBill && (!held || held.deleted || held.no || held.status !== "hold" || !inStore(held))) throw new Error("This held bill is no longer available");
      if (current && current.id !== held?.id) await parkBillingDraft(current, boxRef.current, shop);
      const draft = held || await resumeBillingDraft(type);
      if ((type === "estimate" || (draft && isEstimate(draft))) && !isOpen()) throw new Error("Open estimates from the invoice before resuming");
      if (billRef.current?.id !== current?.id) throw new Error("Bill changed — choose the document again");
      const next = draft ? usualOn(draft, shop) : withEstimateDiscount(newBill(me?.id || "", shop, type), shop);
      setBox(selectedBox(next));
      const clean = { ...next }; delete (clean as BillingDraft).selected_box;
      setB({ ...clean, items: mergeBillLines(clean.items) });
      if (draft) toast(`Resumed ${type === "estimate" ? "estimate" : type === "gst" ? "tax invoice" : "challan"} · ${draft.party_name || "Walk-in"}`);
    } catch (error: any) { toast(error.message || "Could not switch bill", true); }
    finally { switchingRef.current = false; setSwitching(false); }
  }
  const press = useRef<any>(0);
  const openFromInvoice = () => {
    if (companyKindNow() === "gst" || (!can(me, "estimates.open") && !priv)) return;
    if (isOpen()) void openDocument("estimate"); else setAskCode(true);
  };
  const hintProps = {
    onDoubleClick: openFromInvoice,
    onPointerDown: () => { press.current = setTimeout(openFromInvoice, 700); },
    onPointerUp: () => clearTimeout(press.current), onPointerLeave: () => clearTimeout(press.current),
  };
  const set = (patch: Partial<Bill>) => setB(x => (x ? { ...x, ...patch } : x));
  const setLine = (id: string, patch: Partial<BillLine>) => setB(x => x ? { ...x, items: x.items.map(l => (l.id === id ? fixLine({ ...l, ...patch }) : l)) } : x);
  const dropLines = async (ids: string[]) => {
    const current = billRef.current, wanted = new Set(ids);
    if (!current || savingRef.current) return;
    const removed = current.items.filter(line => wanted.has(line.id));
    if (!removed.length || !await confirmDelete("Remove " + removed.length + " bill line(s)?\n" + removed.slice(0, 4).map(l => [l.item, l.style].filter(Boolean).join(" ")).join("\n"))) return;
    setB(latest => {
      if (!latest || latest.id !== current.id || savingRef.current) return latest;
      const items = latest.items.filter(line => !wanted.has(line.id));
      const removedCodes = new Set(latest.items.filter(line => wanted.has(line.id) && !items.some(keep => keep.product_id === line.product_id)).flatMap(line => line.product_id ? pmap.get(line.product_id)?.barcodes || [] : []));
      const rfid_tags = (latest.rfid_tags || []).filter(tag => !removedCodes.has(tag));
      removedCodes.forEach(tag => tagsRef.current.delete(tag));
      return { ...latest, items, rfid_tags };
    });
    setSelectedLines(new Set());
  };
  // the current box stays in sight in the box list on the right, however many boxes the bill has
  useEffect(() => { document.querySelector<HTMLElement>(".pos-box-totals [aria-pressed=true]")?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [box]);
  // what a bill row may do: one object that never changes, so a row redraws only when its own line changes
  const rowAct = useRef<RowAct>(null!);
  rowAct.current = { setLine, dropLines, merge: id => setB(x => x ? { ...x, items: mergeBoxLine(x.items, id) } : x), select: (id, on) => setSelectedLines(old => { const next = new Set(old); on ? next.add(id) : next.delete(id); return next; }), rowRefs: rowRefs.current };

  /* RFID: one tag counts once per bill, however many times the reader sees it */
  const tagsRef = useRef(new TagSet());
  const unlinked = useRef(new Recent());
  useEffect(() => { tagsRef.current = new TagSet(b?.rfid_tags || []); }, [b?.id]);

  /* Retail: the shop's usual estimate discount (50%) is for wholesale rates, so a retail bill starts without it;
     back to wholesale puts it back. Lines already on the bill keep their rates. */
  function setLevel(level: "wholesale" | "retail") {
    setB(x => {
      if (!x || (x.price_level || "wholesale") === level) return x;
      const usual = x.bill_type === "estimate" && x.status !== "final";
      if (level === "retail") return { ...x, price_level: level, ...(usual && x.discount_pct === (shop.est_disc_pct || 0) && (x.less_pct || 0) === (shop.est_less_pct || 0) ? { discount_pct: 0, less_pct: 0, discount: 0 } : {}) };
      return usual && !x.discount_pct && !x.less_pct ? withEstimateDiscount({ ...x, price_level: level }, shop) : { ...x, price_level: level };
    });
    if (level === "retail") toast("Retail bill: scan an item, then type its retail rate");
    setTimeout(() => scanRef.current?.focus(), 0);
  }
  function addProduct(p: Product, pkts = 1, pieces = 0, rate = 0, destination = { billId: billRef.current?.id, box: boxRef.current }) {
    if (savingRef.current || switchingRef.current || destination.billId !== billRef.current?.id) return false;
    const repeated = billRef.current?.items.some(l => l.product_id === p.id && l.box_no === destination.box);
    beep(repeated ? "repeat" : true);
    setB(x => {
      if (!x || x.id !== destination.billId) return x;
      let line = lineFrom(p, destination.box, pkts, x.price_level || "wholesale");
      if (pieces) line = fixLine({ ...line, pkts: 0, qty: pieces });
      if (rate) line = fixLine({ ...line, rate: toPaise(rate) });
      // Keep remainder packets, discounts and pieces already dispatched on another document distinct.
      const addition = appendPosLine(x.items, line);
      pendingScan.current = { id: addition.line.id, added: addition.added, repeated: addition.repeated };
      return { ...x, items: addition.items };
    });
    return true;
  }

  /* The scanner gun works ONLY in the scan box (counter request 21/10/2026). A scan
     while the cursor is in a Box / Qty / Rate cell, a dropdown, a button or anywhere
     else is thrown away — the field is put back as it was — and the error sound
     plays, because the biller listens rather than watches the screen. The scan box
     then takes the cursor so the next scan of the same label goes in. */
  useScanOnlyIn(scanRef, (code, from) => {
    // Owner, 28 Oct: the cursor now waits on Qty in the hand-entry row after Add; a label scanned there is a
    // scan, not typing — it goes onto the bill (the row is put back as it was) and the cursor moves to the scan box
    /* Owner, 25 Nov (video + voice): "the scanner beeps but the bill doesn't read it". After a click on a button or the
       page (Save, Box + next, a chip…) the cursor was nowhere and the scan was thrown away. Only a scan into a box being
       typed in is refused now (so typed text is never spoiled); a scan with the cursor on a button or the page goes
       onto the bill. */
    const typing = !!from && (from.matches?.("input:not([type=checkbox]):not([type=radio]):not([type=button]),textarea,select,[contenteditable=true]"));
    if (!document.querySelector(".modal,dialog[open],.ask-back") && (!typing || from?.closest("#pos-item-entry"))) {
      scanRef.current?.focus({ preventScroll: true });
      void onCodeRef.current(code);
      return;
    }
    beep(false);
    toast("Not added — scan only in the scan box. Scan this label again.", true);
    if (!document.querySelector(".modal,dialog[open]")) scanRef.current?.focus({ preventScroll: true });
  });

  /* a scan or Enter in the box: find the product; unknown shop labels create the product on the spot */
  /* the same new sticker read twice in a split second must not create two products */
  const creating = useRef(new Map<string, Promise<Product | undefined>>());
  async function resolve(r: string): Promise<Product | undefined> {
    if (creating.current.has(r)) return creating.current.get(r);
    const job = (async () => {
      return resolveBillingScan(r, me?.id || "");
    })();
    creating.current.set(r, job);
    try { return await job; } finally { setTimeout(() => creating.current.delete(r), 3000); }
  }

  function nextBox() {
    const used = Math.max(boxCountRef.current, boxRef.current, ...(billRef.current?.items.map(l => l.box_no || 1) || []));
    const next = used + 1; boxCountRef.current = next; boxRef.current = next; setBox(next); set({ box_count: next });
    return next;
  }
  async function onCode(raw: string): Promise<string> {
    const r = raw.trim(); if (!r) return "";
    if (savingRef.current || switchingRef.current) return "Please wait for the bill";
    // Capture before lookup: a fast BB scan must not move this item to the next box.
    const destination = { billId: billRef.current?.id, box: boxRef.current };
    setScanFeedback(null);
    if (r.startsWith(BAG_PREFIX)) {
      setQ("");
      try { const bag = parseBagPayload(r)!; const saved = await db.bills.get(bag.billId);
        if (!saved || saved.deleted || !inStore(saved) || (isEstimate(saved) && !isOpen())) throw new Error("Bag bill is not available on this counter");
        const text = "Bag " + bag.number + " · " + saved.party_name + " · " + saved.no; toast(text); return text;
      } catch (error: any) { toast(error.message, true); return "Bag not found"; }
    }
    if (r.toLowerCase() === "bb") {
      /* Owner, 3 Nov: "pressing for box 2, it stayed on box 1 — only the second press moved it". A new bill counts 0
         boxes while its lines go in box 1, so the first press gave box 1 again. The next box is always one more than
         the highest box in use. */
      const next = nextBox(); setQ("");
      beep(); toast("Box " + next); return "Box " + next;
    }
    if (r.startsWith("#") && r.length > 1 && companyKindNow() !== "gst") { // typed code in the scan box (not in the tax-invoice company)
      setQ("");
      if (await unlock(r.slice(1))) { showEstimates(); await openDocument("estimate"); beep(); } else { beep(false); toast("Not found", true); }
      return "";
    }
    if (isRfidTag(r)) {
      const tag = normTag(r), scanTags = tagsRef.current; setQ("");
      if (!scanTags.add(tag)) { beep("repeat"); toast("Tag already on this bill — no extra quantity added"); return "Tag already on this bill"; }
      const tp = await findByScan(tag);
      if (!tp) {
        scanTags.delete(tag);
        if (unlinked.current.first(tag)) { beep(false); toast("RFID tag not linked to a product — link it in Products", true); }
        return "Not found";
      }
      const sold = soldBill(tp, tag);
      if (sold) toast(`This tag was already sold on ${sold} — check the piece`, true);
      const fp = await fillFromItemCode(tp);
      if (!addProduct(fp, 1, 0, 0, destination)) { scanTags.delete(tag); beep(false); toast("Bill changed or saving — scan this label again", true); return "Bill changed or saving — scan again"; }
      setB(x => x && x.id === destination.billId ? { ...x, rfid_tags: [...(x.rfid_tags || []), tag] } : x);
      return "Added · " + label(fp);
    }
    // Release the scanner input immediately; earlier lookups must never erase a later burst.
    setQ("");
    let p = await resolve(r);
    const parsed = parseLabel(r);
    // Typed text may pick the one product it matches. A scanned label never does: a
    // label we couldn't read must not be swapped for some product that merely shares
    // part of its text (that is how an earring became a bali).
    const scannedLabel = parsed.how !== "code" || r.length > 20 || /[~|`^]/.test(r);
    if (!p && !scannedLabel) {
      const hits = products.filter(x => (x.style + " " + x.code + " " + x.item).toUpperCase().includes(r.toUpperCase()));
      if (hits.length === 1) p = await fillFromItemCode(hits[0]);
    }
    if (!p && parsed.how === "rungnna" && parsed.code && !parsed.item) { beep(false); toast(`This sticker's item (${parsed.code}) isn't on this counter yet. Check the internet / cloud sync, then scan again.`, true); return "Not on this counter yet"; }
    if (!p) {
      beep(false);
      if (scannedLabel) void noteMiss(r, me?.name || "");
      toast(scannedLabel ? `This sticker didn't read. Type its style or name above and pick the item once — after that this sticker scans by itself. (Scanner sent: ${r.length > 40 ? r.slice(0, 40) + "…" : r})` : "Not found — scan the label or record it in Scan & record", true);
      return "Not found";
    }
    clearMiss();
    // Owner, 27 Oct: the sticker on the goods is the price. When its QR carries a rate (old-software / long
    // Rungnna QR) a wholesale or dealer bill charges exactly that, and says so if the product's own rate differs.
    // Retail bills keep the retail rate.
    const printed = parsed.rate && ["shop label", "rungnna"].includes(parsed.how) ? toPaise(parsed.rate) : 0;
    const level = billRef.current?.price_level || "wholesale";
    const billed = priceFor(p, level);
    const useSticker = printed > 0 && level !== "retail" && printed !== billed;
    // Retail (owner, 12 Nov): the rate is typed for each new item; the same item scanned again keeps the rate typed
    let retail = 0;
    if (level === "retail") {
      const same = billRef.current?.items.find(l => l.product_id === p.id && l.rate > 0);
      if (same) retail = same.rate / 100;
      else {
        const typed = await askText(`Retail rate for ${label(p)} — ₹ for one piece`, p.retail_rate ? String(p.retail_rate / 100) : "", { numeric: true });
        if (typed === null) { scanRef.current?.focus(); return "Not added"; }
        retail = Number(typed.replace(/[^\d.]/g, ""));
        if (!(retail > 0)) { beep(false); toast("Type the retail rate, e.g. 150 — then scan the item again", true); scanRef.current?.focus(); return "No rate"; }
        setTimeout(() => scanRef.current?.focus(), 0);
      }
    }
    if (!addProduct(p, 1, 0, retail || (useSticker ? printed / 100 : 0), destination)) { beep(false); toast("Bill changed or saving — scan this label again", true); return "Bill changed or saving — scan again"; }
    if (useSticker) toast(`Billed at the sticker's rate ${billAmount(printed)} — the product list says ${billed ? billAmount(billed) : "no rate"} for ${label(p)}. Correct it in Products if the sticker is old.`, true);
    else if (level !== "retail" && printed && billed && printed !== billed) toast(`Check rate: sticker says ${billAmount(printed)}, bill uses ${billAmount(billed)} for ${label(p)}`, true);
    // show exactly what the QR carried, so a mislabelled sticker is visible at the counter
    if (["shop label", "rungnna"].includes(parsed.how)) {
      const means = parsed.icode ? codeInfo(parsed.icode, readItemMap(itemNames?.value))?.name : parsed.item?.toUpperCase();
      setLastRead(["QR: " + (parsed.icode ? `code ${parsed.icode}${means ? " = " + means : " (not named)"}` : means || "—"), parsed.rate && "₹" + parsed.rate, parsed.qty && "×" + parsed.qty, parsed.style, parsed.color].filter(Boolean).join(" · "));
    } else setLastRead("Barcode: " + r);
    return "Added · " + label(p);
  }
  const onCodeRef = useRef(onCode); onCodeRef.current = onCode;
  pickRef.current = p => { addProduct(p); void learnFromPick(p).then(ok => ok && toast(`Learnt: this sticker now scans as ${label(p)}`)); };

  /* phone-as-scanner: codes from a paired phone land on this bill */
  const [pairId, setPairId] = useState("");
  const [pairOpen, setPairOpen] = useState(false);
  const [peers, setPeers] = useState(0);
  useEffect(() => { getSetting("remote_id", "").then(setPairId); }, []);
  useEffect(() => {
    if (!pairId) return;
    let off = () => {}, dead = false;
    hostRemote(pairId, t => onCodeRef.current(t), setPeers).then(f => { if (dead) f(); else off = f; });
    return () => { dead = true; off(); };
  }, [pairId]);
  const [sheet, setSheet] = useState(false);
  const [small, setSmall] = useState(() => typeof matchMedia !== "undefined" && matchMedia("(max-width: 860px)").matches);
  useEffect(() => {
    const media = matchMedia("(max-width: 860px)"), change = () => setSmall(media.matches);
    change(); media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);


  /* Owner, 26 Oct: on the roll printer the bill is followed by a tag per carry bag and a cash-counter slip,
     each cut separately; sheets (A4 / A5) keep the bag stickers on the label printer. */
  function printWithSlips(bill: Bill) {
    const roll = fmt === "80mm" || fmt === "58mm";
    setPrinting({ bill, fmt, bags: !roll && bagWithBill && !!bill.party_name.trim(), slips: roll ? { tags: tagWithRoll, cash: cashWithBill } : undefined });
  }
  async function doSave(print = false, share = false, bags = false, fixed?: { b: Bill; t: Bill }) {
    const b = fixed?.b ?? billNow, t = fixed?.t ?? totalsNow;
    if (!b || !t) return;
    if (b.bill_type !== "challan" && b.payments.some(p => p.mode !== "credit" && p.amount <= 0)) {
      toast("Enter the amount received, or remove the unused payment row. No payment is assumed.", true);
      document.querySelector<HTMLInputElement>('.payment-row input[aria-label$="amount"]')?.focus();
      return;
    }
    if (bags && !b.party_name.trim()) return toast("Enter the customer name before printing bag labels", true);
    if (savingRef.current || switchingRef.current) return;
    if (b.status === "final") {
      beep("repeat"); toast("This bill is already saved");
      const saved = await db.bills.get(b.id);
      if (saved && bags) setBagBill(saved);
      if (saved && print) printWithSlips(saved);
      if (saved && share) await shareBill(saved, shop);
      return;
    }
    /* Owner, 10 Nov (voice): "I sent the bill and printed it, and the 50% discount was left off — I wrote it by hand."
       An estimate with no discount at all, in a shop whose estimates always carry one, asks once before saving. */
    if (!fixed && b.bill_type === "estimate" && b.price_level !== "retail" && !t.discount && !b.discount_pct && !b.less_pct && t.items.length
      && ((shop.est_disc_pct || 0) > 0 || (shop.est_less_pct || 0) > 0)) {
      const usual = [shop.est_disc_pct ? shop.est_disc_pct + "%" : "", shop.est_less_pct ? shop.est_less_pct + "% less" : ""].filter(Boolean).join(" + ");
      if (await confirmAsk(`This estimate has no discount. Put the usual ${usual} on it before saving?`,
        { title: "Usual discount", yes: `Yes, ${usual}`, no: "No, save without", startYes: true })) {
        const nb = withEstimateDiscount(b, shop);
        setB(nb);
        return doSave(print, share, bags, { b: nb, t: totals(withBillNames(nb, products, readItemMap(itemNames?.value)), shop.state, shop.gstin) });
      }
    }
    savingRef.current = true; setSaving(true);
    try {
    if (!t.items.length) return toast("No items on the bill", true);
    const empty = t.items.filter(noQty);
    if (empty.length) return stopForQty(empty);
    setQtyProblem([]);
    validatePosLines(t.items);
    /* discount above the shop's limit needs an owner/manager PIN */
    const list = t.items.reduce((a, l) => a + l.qty * l.rate, 0);
    const offPct = list ? ((list - t.gross + t.discount) / list) * 100 : 0;
    // the shop's own usual estimate discount (Settings: e.g. 50% + 3% less = 51.5% off) is the owner's decision,
    // so on an estimate the PIN is asked only above it (or above the plain limit, whichever is higher)
    /* Owner, 14 Nov (voice): "the manager PIN is asked again and again for the discount — customers are stuck waiting".
       The usual 50% (now on by default) plus the "less" given to good customers (up to 5%, or the shop's own usual
       less if higher) never asks; and a few paise of rounding on a small bill (50.2% on ₹3.41) is not a discount. */
    /* Owner, 14 Nov 15:11: "a customer saw the 50% and staff gave 10% extra — anything more than 50% needs the
       owner's password". So the free limit is exactly the shop's usual discount (+ its own usual less, if set). */
    const usualPct = b.bill_type === "estimate" ? (() => { const d = Math.min(100, shop.est_disc_pct || 0), l = Math.min(100, shop.est_less_pct || 0); return 100 - (100 - d) * (100 - l) / 100; })() : 0;
    const limit = Math.max(shop.max_disc ?? 10, usualPct);
    if (offPct > limit + 0.5 && !can(me, "discount")) {
      const pin = await askText(`Discount is ${offPct.toFixed(1)}% — above the ${+limit.toFixed(1)}% limit. Owner or manager PIN:`);
      const ok = pin && (await db.staff.filter(x => !!x.active && !x.deleted && x.login !== "role" && !!x.pin && x.pin === pin && can(x, "billing.discount_over")).count());
      if (!ok) return toast("Discount not approved", true);
    }
    /* Credit lock (owner's list R-167): a customer over their credit limit (₹2 lakh if none is set) or with
       a bill unpaid for more than 45 days can get more goods on credit only with an owner / manager PIN. */
    const unpaid = t.net - (t.advance || 0) - (t.payments || []).reduce((a, p) => a + (p.mode === "credit" ? 0 : p.amount), 0);
    if (t.party_id && unpaid > 100 && t.bill_type !== "return" && !can(me, "billing.discount_over") && (await db.bills.get(t.id))?.status !== "final") {
      const party = await db.parties.get(t.party_id);
      const owed = await partyBalance(t.party_id);
      const lim = party?.credit_limit || 200000_00;
      const old = owed > 0 ? await db.bills.where("party_id").equals(t.party_id).filter(x => !x.deleted && x.status === "final" && x.bill_type !== "return" && Date.now() - Date.parse(x.at) > 45 * 86400000).count() : 0;
      const why = owed + unpaid > lim ? `${rupees(owed)} already due + ${rupees(unpaid)} on this bill is over the ${rupees(lim)} credit limit` : old && owed > 0 ? `${rupees(owed)} is due, with bills older than 45 days` : "";
      if (why) {
        const pin = await askText(`${party?.name || "This customer"}: ${why}. Take payment, or owner / manager PIN to give credit:`);
        const ok = pin && (await db.staff.filter(x => !!x.active && !x.deleted && x.login !== "role" && !!x.pin && x.pin === pin && can(x, "billing.discount_over")).count());
        if (!ok) return toast("Credit not approved — take payment first", true);
      }
    }
    // never stop a sale over a setting: warn, and save the bill
    if (b.bill_type === "gst" && !shop.gstin?.trim()) toast("Add the shop's GSTIN in Settings → Shop profile: tax invoices should carry it.", true);
    let ready = t;
    const unnamed = unnamedGroups(t.items, products);
    if (unnamed.length) {
      // ask the name here, on top of the bill — the line may be 100 rows away (owner, 5 Nov)
      const lineNos = new Map(byBox(t.items).map((l, k) => [l.id, k + 1]));
      const names = new Map<string, string>();
      for (const g of unnamed) {
        const first = g.lines[0], more = g.lines.length - 1;
        const where = `line ${lineNos.get(first.id) ?? "?"} · box ${first.box_no || "-"} · ${g.style || first.code}${g.code ? ` (item no. ${g.code})` : ""} · ${first.qty} pcs${more ? ` · +${more} more line${more > 1 ? "s" : ""}` : ""}`;
        const typed = await askText(`No product name on ${where}. Type its name (e.g. BRACELET) — remembered for next time:`, g.guess);
        const name = typed?.trim().toUpperCase();
        if (!name) { toast("Not saved — give the product a name, or remove that line.", true); return; }
        for (const l of g.lines) names.set(l.id, name);
        try {   // remember it, so the next label / bill already has the name; never stop the sale over this
          if (g.code) await nameItemCode(g.code, name, first.type || "PCS");
          else for (const id of new Set(g.lines.map(l => l.product_id).filter(Boolean) as string[])) {
            const prod = await db.products.get(id);
            if (prod && !prod.deleted && !hasProductName(prod.item)) await put("products", { ...prod, item: name });
          }
        } catch { /* named on this bill only */ }
      }
      const named = { ...b, items: b.items.map(l => names.has(l.id) ? { ...l, item: names.get(l.id)! } : l) };
      setB(named);
      ready = totals(withBillNames(named, products, readItemMap(itemNames?.value)), shop.state, shop.gstin);
    }
    const done = await finalize(ready, shop.state, b.party_name);
    beep("saved");
    setLastSaved(done);
    toast(`Saved ${done.bill_type === "estimate" ? "estimate" : done.bill_type === "gst" ? "tax invoice" : "challan"} ${done.no} in Bills · ${billAmount(done.net)}`);
    /* Owner, 23 Nov (photo): a 100-line estimate filled the whole screen with a red list of every item "1 more than
       recorded". One short line now; the full list is on the bill (Bills › the bill) and in Stock › Products. */
    if (done.oversold?.length) { const n = done.oversold.length, pcs = done.oversold.reduce((a, o) => a + o.qty, 0);
      toast(n <= 2 ? "Billed more than in stock: " + done.oversold.map(o => `${o.item} (${o.qty})`).join(", ") : `${n} items (${pcs} pcs) billed more than was entered in stock — Stock › Products › “Stock not entered” lists them`, true); }
    await setSetting(draftKey, null);
    if (bags) setBagBill(done);
    if (print) printWithSlips(done);
    if (share) await shareBill(done, shop);
    setB(withEstimateDiscount(newBill(me?.id || "", shop, b.bill_type), shop)); setBox(1);
    setNextNo("");
    } catch (e: any) { toast(e.message || "Could not save bill", true); }
    finally { savingRef.current = false; setSaving(false); }
  }
  async function doHold() {
    if (savingRef.current || switchingRef.current) return;
    if (!b?.items.length) return toast("Nothing to hold", true);
    if (!b.remarks?.trim()) { toast("Write a remark before Hold — customer, reason or what is pending.", true); remarksRef.current?.focus(); return; }
    await parkBillingDraft(b, box, shop); await setSetting(draftKey, null);
    toast("Bill on hold — F4 to bring it back"); setB(withEstimateDiscount(newBill(me?.id || "", shop, b.bill_type), shop)); setBox(1);
  }
  async function doVoice(audio?: Blob, text?: string) {
    setAiBusy(true);
    try {
      const r = await voiceBill({ audio, text });
      let added = 0;
      for (const l of r.lines || []) {
        const cand = products.filter(p =>
          (!l.style || p.style.replace(/\s/g, "") === l.style.toUpperCase().replace(/\s/g, "")) &&
          (!l.item || p.item.toUpperCase().includes(l.item.toUpperCase()) || !!l.style) &&
          (!l.color || !p.color || p.color.toUpperCase().includes(l.color.toUpperCase().split(" ")[0])));
        const p = cand[0];
        if (!p) { toast(`Couldn't match: ${[l.item, l.style, l.color].filter(Boolean).join(" ")}`, true); continue; }
        addProduct(p, l.packets || (l.pieces ? 0 : 1), l.packets ? 0 : l.pieces || 0, l.rate || 0); added++;
      }
      if (r.customer?.name && !b?.party_name) set({ party_name: r.customer.name, party_phone: r.customer.phone || "" });
      if (r.remarks) set({ remarks: [b?.remarks, r.remarks].filter(Boolean).join(" · ") });
      toast(`${added} line${added === 1 ? "" : "s"} added${r.heard ? " — heard: " + r.heard : ""}`);
    } catch (e: any) { toast(e.message, true); } finally { setAiBusy(false); }
  }

  /* Owner, 3 Nov (voice): "twice we pressed F6 instead of F7 and the bill got saved — make it ask us again".
     A key that finishes the bill (F6 save, F9 save & print, F10 WhatsApp) must be pressed twice: the first press only
     says "press F6 again to save"; a second press of the same key within 4 seconds saves. The buttons save at once. */
  const armedKey = useRef<{ key: string; at: number } | null>(null);
  const confirmKey = (key: string, what: string) => {
    const a = armedKey.current;
    if (a && a.key === key && Date.now() - a.at < 4000) { armedKey.current = null; return true; }
    armedKey.current = { key, at: Date.now() };
    toast(`Press ${key} again to ${what} — or carry on scanning`);
    return false;
  };
  /* function keys */
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      const k = e.key;
      if (!/^F\d+$/.test(k)) return;
      e.preventDefault();
      if (calculator || savingRef.current || switchingRef.current || document.querySelector('.modal,dialog[open]')) return;
      if (k === "F2") startNewBill();
      if (k === "F3") doHold();
      if (k === "F4") setHeld(true);
      if (k === "F5") setCalculator(true);
      if (k !== "F6" && k !== "F9" && k !== "F10") armedKey.current = null;   // any other key cancels a pending save
      if (k === "F6" && confirmKey("F6", "save this bill")) doSave(false);
      if (k === "F7") scanRef.current?.focus();
      if (k === "F8") { setEditorOpen(true); setEntryFocus(n => n + 1); }
      if (k === "F9" && confirmKey("F9", "save and print this bill")) doSave(true);
      if (k === "F10" && confirmKey("F10", "save and send this bill on WhatsApp")) doSave(false, true);
      if (k === "F11") boxSummaryRef.current?.focus({ preventScroll: true });
      if (k === "F12") { setMoneyMore(true); setTimeout(() => advanceRef.current?.focus(), 0); }
    };
    addEventListener("keydown", f); return () => removeEventListener("keydown", f);
  });

  if (!b || !t || switching || (!priv && isEstimate(b))) return <div className="card pad">Loading bill…</div>;
  const documentName = b.bill_type === "estimate" ? "estimate" : b.bill_type === "gst" ? "tax invoice" : "challan";
  const unnamed = unnamedCodes(t.items, id => (id ? pmap.get(id)?.item_code : undefined));
  const boxes = [...new Set([...t.items.map(l => l.box_no), box])].sort((a, z) => a - z);
  /* Owner, 26 Oct (voice): each box shows which bill line numbers (#) it holds — "box 4: 23 to 28" */
  // the # shown on screen is the # the printed bill gives the line: box by box, 1, 2, 3… (owner, 3 Nov)
  const printNo = new Map(byBox(t.items).map((l, k) => [l.id, k + 1]));
  const boxLines = (n: number) => boxLineRange(byBox(t.items).map((l, k) => l.box_no === n ? k + 1 : 0).filter(Boolean));
  const balance = due(t);
  const lastScan = t.items.find(l => l.id === lastScanId);
  /* F2, and the "New bill" button on phones (owner, 19 Nov: "on the mobile only the one estimate that was going on
     opens, after that I don't know how to make another") */
  function startNewBill() {
    const snapshot = billRef.current;
    void (async () => {
      if (snapshot?.items.length && !await confirmDelete("Clear the current bill and start a new one? Use Hold to keep it.")) return;
      if (billRef.current?.id !== snapshot?.id) return;
      setB(withEstimateDiscount(newBill(me?.id || "", shop, priv ? snapshot?.bill_type || "gst" : "gst"), shop)); setBox(1);
      window.scrollTo({ top: 0 });
    })();
  }
  const itemEditor = <Suspense fallback={<div className="pos-entry-loading" role="status">Loading items…</div>}><ManualItems key={b.id} inline persistent focusRequest={entryFocus} products={products} box={box} level={b.price_level || "wholesale"} canRates={can(me, "billing.rates")} codeDiv={cd} onClose={() => {}}
    onProduct={(p, count, pieces, rate) => {
      void learnFromPick(p).then(ok => ok && toast(`Learnt: this sticker now scans as ${label(p)}`));
      const line = fixLine({ ...lineFrom(p, box, pieces ? 0 : count, b.price_level || "wholesale"), ...(pieces ? { qty: count, pkts: 0 } : {}), rate });
      if (savingRef.current) throw new Error("Wait for the bill to finish saving");
      const repeated = repeatedPosLine(b.items, line);
      beep(repeated ? "repeat" : true);
      setB(x => {
        if (!x) return x;
        const addition = appendPosLine(x.items, line);
        pendingScan.current = { id: addition.line.id, added: addition.added, repeated: addition.repeated };
        return { ...x, items: addition.items };
      });
    }} onCustom={line => {
      if (savingRef.current) throw new Error("Wait for the bill to finish saving");
      const repeated = repeatedPosLine(b.items, line);
      beep(repeated ? "repeat" : true);
      setB(x => { if (!x) return x; const addition = appendPosLine(x.items, line); pendingScan.current = { id: addition.line.id, added: addition.added, repeated: addition.repeated }; return { ...x, items: addition.items }; });
    }} /></Suspense>;

  return (
    <div className="pos">
      {scanFeedback && createPortal(<BillScanNotice key={scanFeedback.sequence} feedback={scanFeedback} onClose={dismissScanFeedback} />, document.body)}
      <div className="pos-counter-dock" ref={counterDockRef}>
      {b.bill_type === "gst" && shopNeedsTaxDetails(shop) && <ShopDetailsAsk shop={shop} onSaved={setShop} />}
      <div className="pos-top card">
        {companyKindNow() === "estimate" || estimatesOnly() ? <div className="row" style={{ gap: 8 }}><div className="pos-title"><b>Estimate</b><span className="xs mut">{companyKindNow() === "estimate" ? "estimate company" : "estimates"}</span></div></div>
        : priv && companyKindNow() !== "gst" ? <div className="seg" role="group" aria-label="Bill type">
          <button aria-pressed={b.bill_type === "estimate"} onClick={() => void openDocument("estimate")}>Estimate</button>
          <button aria-pressed={b.bill_type === "gst"} onDoubleClick={openFromInvoice} onClick={() => void openDocument("gst")}>GST Invoice</button>
          <button aria-pressed={b.bill_type === "challan"} onClick={() => void openDocument("challan")}>Challan</button>

        </div> : <div className="row" style={{ gap: 8, flexWrap: "nowrap" }}>
          {/* no lock sign anywhere (owner, 23 Oct): someone allowed to open estimates double-clicks or holds the title */}
          <div className="pos-title" {...hintProps}><b>{b.bill_type === "challan" ? "Delivery challan" : "Tax invoice"}</b><span className="xs mut">{b.bill_type === "challan" ? "goods out · no money" : b.gst_rate + "% GST"}</span></div>
          <div className="seg" role="group" aria-label="Document">
            <button aria-pressed={b.bill_type !== "challan"} onClick={() => void openDocument("gst")}>Invoice</button>
            <button aria-pressed={b.bill_type === "challan"} onClick={() => void openDocument("challan")} title="Send goods now, invoice later">Challan</button>
          </div></div>}
        {small && <button type="button" className="btn sm" onClick={startNewBill} title="Start a new bill (Hold keeps this one)"><Plus size={16} />New bill</button>}
        <div className="pos-no"><span className="xs mut">{b.no ? "Bill no" : "Next no"}</span><b className="mono">{b.no || nextNo}</b>
          {b.bill_type === "estimate" && (moreOpen || !!b.inv_no) && <input className="in xs mono" style={{ marginTop: 4, maxWidth: 170 }} aria-label="Invoice no. for this estimate" placeholder="Invoice no. (optional)" value={b.inv_no || ""} onChange={e => set({ inv_no: e.target.value.toUpperCase().slice(0, 24) })} />}</div>
        {/* Owner, 12 Nov (voice): a retail customer's bill — tap Retail, scan, and type the rate we give for each item */}
        {b.bill_type !== "challan" && <div className="seg pos-level" role="group" aria-label="Rates">
          <button aria-pressed={(b.price_level || "wholesale") !== "retail"} onClick={() => setLevel("wholesale")}>Wholesale</button>
          <button aria-pressed={b.price_level === "retail"} onClick={() => setLevel("retail")} title="Scan, then type the retail rate for each item">Retail</button>
        </div>}
        <button className="pos-cust" onClick={() => setCustOpen(true)}>
          <span className="xs mut">Client name</span>
          <b>{b.party_name || "Walk-in / cash"}</b>
          <span className="xs">{b.party_phone}{due0 > 0 ? <span className="pill bad" style={{ marginLeft: 6 }}>Due {billAmount(due0)}</span> : null}</span>
        </button>
        {/* Karan, 26 Oct: names are typed on the spot, hand to hand — the people list only suggests */}
        <label className="f" style={{ minWidth: 130 }}>Salesman
          <input className="in" list="pos-names-salesman" autoComplete="off" placeholder="Type or pick" value={b.salesman || ""} onChange={e => set({ salesman: e.target.value.toUpperCase().slice(0, 60) })} />
          <datalist id="pos-names-salesman">{staff.map(s => <option key={s.id} value={s.name} />)}</datalist></label>
        {/* Owner, 10 Nov (voice): "on the mobile there is no place to write the narration" — on a phone the box at the foot
            of the bill sits under the Save bar and the bottom tabs. Phones get it here, under the customer. */}
        {small && <label className="f pos-remarks-top">Remarks / narration
          <textarea ref={remarksRef} className="in" rows={2} aria-label="Remarks (phone)" value={b.remarks} onChange={e => set({ remarks: e.target.value })} placeholder="Narration, reason, what is pending…" /></label>}
        {/* Owner, 25 Oct (voice): "after 3–4 scans the lines go below and I scroll up and down — at least 8–10 lines
            must be in front of me". The rarely-changed fields fold away under "More" so the lines get the screen. */}
        <button type="button" className="linkbtn sm" aria-expanded={moreOpen} onClick={() => { setMoreOpen(o => !o); void setSetting("bill_more_open", !moreOpen); }}>{moreOpen ? "Less ▴" : "More ▾"}</button>
        {/* who worked the bill, in counter order: salesman → helper → packed by → rechecked by */}

        {moreOpen && <div className="pos-box"><span className="xs mut">Box qty: {b.box_count} · Current box {box}</span>
          <div className="row" style={{ gap: 4 }}>{boxes.map(x => <button key={x} className="chip" aria-pressed={x === box} onClick={() => setBox(x)}>{x}</button>)}
            <button className="chip" onClick={() => setBox(Math.max(...boxes) + 1)}>+</button></div></div>}
      </div>
            <div className="pos-scanhead stack" style={{ gap: 8 }}>
            <div className="row scanrow">
              <div className="wedge grow" style={{ position: "relative" }}>
                <Icon n="scan" size={16} />
                <ScanBox inputRef={scanRef} setRef={setQRef} onCodeRef={onCodeRef} pickRef={pickRef} products={products} cd={cd} />
              </div>
              <button className={"btn " + (cam || sheet ? "p" : "g")} onClick={() => (small ? setSheet(true) : setCam(!cam))} title="Scan with the camera"><Icon n="scan" size={20} />Scan</button>
              {/* Owner, 23 Nov (voice + photo): "in the old software the box number ran at the top like a serial number; here we
                  go down to the boxes every time to see where we are". The box the next scans go into, always in sight;
                  a tap starts the next box (same as scanning BB). */}
              <button type="button" className="btn box-now" title="The box the next scans go into. Tap for the next box (or scan BB)." aria-label={`Box ${box}. Start box ${Math.max(boxCountRef.current, box, ...b.items.map(l => l.box_no || 1)) + 1}`}
                onClick={() => { const n = nextBox(); beep(); toast("Box " + n); scanRef.current?.focus(); }}>Box <b style={{ fontSize: "1.25em" }}>{box}</b> <span className="xs">+ next</span></button>
              {!small && <button className={"btn " + (peers ? "p" : "")} onClick={() => setPairOpen(true)} title="Use a phone as the scanner"><Icon n="sell" size={18} />{peers ? "Phone linked" : "Phone as scanner"}</button>}
              <MicButton onAudio={a => doVoice(a)} busy={aiBusy} label="🎙 Speak order" />
              <button className="btn" aria-pressed={editorOpen} aria-expanded={editorOpen} aria-controls="pos-item-entry" disabled={saving} onClick={() => { setEditorOpen(x => small ? !x : true); setEntryFocus(n => n + 1); if (small) setTimeout(() => { const el = document.getElementById("pos-item-entry"); if (el) window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - 180, behavior: "smooth" }); }, 120); }}><Plus size={18} />Add item</button>
              <button className="btn" disabled={saving} title="POS calculator" aria-label="POS calculator" onClick={() => setCalculator(true)}><Calculator size={20} /></button>
            </div>
            <div className={"lastscan" + (lastScan ? " has-item" : "")} role="status" aria-live="polite" aria-atomic="true">
              <span>{lastScan ? <><b>Added: {lastScan.item || lastScan.style || lastScan.code}</b><span className="xs">{[lastScan.style, lastScan.color, `Box ${lastScan.box_no}`, `${lastScan.qty} ${lastScan.type || "PCS"} × ${coded(lastScan.rate)}`, coded(lastScan.amount)].filter(Boolean).join(" · ")}</span>{lastRead && <span className="xs mono qr-read">{lastRead}</span>}</> : <span className="mut">{t.items.length} bill lines · {t.total_qty} units</span>}</span>
              {lastScan && <button className="btn sm" onClick={() => showLine(lastScan.id)}>Show line</button>}
            </div>
            </div>
      </div>

          {(cam && !small || editorOpen) && <div className="pos-entry stack" style={{ gap: 8 }}>
            {cam && !small && <div className="pos-cam"><CameraScanner onCode={c => onCode(c)} /></div>}
            {editorOpen && itemEditor}
          </div>}

      <div className="pos-main">
        <div className="stack pos-workspace" style={{ minWidth: 0 }}>


          <NameItemCodes codes={unnamed} onNamed={(code, name, unit) => setB(x => x && { ...x, items: x.items.map(l =>
            (l.item === "ITEM " + code || (!l.item && l.product_id && pmap.get(l.product_id)?.item_code === code)) ? { ...l, item: name, type: unit } : l) })} />

          {(() => { const stuck = t.items.filter(l => qtyProblem.includes(l.id) && noQty(l)); return stuck.length ? (
            <div className="note bad pos-qty-problem" role="alert">
              <b>Not saved — quantity missing on {stuck.length === 1 ? "this line" : stuck.length + " lines"}:</b> {stuck.slice(0, 3).map(l => [l.item, l.style].filter(Boolean).join(" ")).join(", ")}{stuck.length > 3 ? "…" : ""}. Enter the quantity, or remove the line, then save / print again.
              <span className="row" style={{ gap: 6, marginTop: 6 }}>
                <button className="btn sm bad" disabled={saving} onClick={() => dropLines(stuck.map(l => l.id))}>Remove {stuck.length === 1 ? "this line" : "these lines"}</button>
                <button className="btn sm" onClick={() => setQtyProblem([])}>Close</button></span>
            </div>) : null; })()}
          <div className="tw pos-lines" ref={linesPane} role="region" aria-label="Bill items" tabIndex={0} onKeyDown={onGridKey}>
            <table className="pos-t" aria-label="Bill items">
              <thead><tr><th>#</th><th>Box</th><th>Item</th><th>Type</th><th>Style</th><th>Colour / Art no.</th><th className="r">Pkt</th><th className="r">Qty</th><th className="r">Rate{cd ? <span className="trade-mark">{mark}</span> : null}</th><th className="r">Disc</th><th className="r">Amount{cd ? <span className="trade-mark">{mark}</span> : null}</th><th>{!small && <SelectAll compact ids={t.items.map(l => l.id)} selected={selectedLines} onChange={setSelectedLines} label="Select all bill lines" />}</th></tr></thead>
              <tbody>
                {(() => { const at = new Map(t.items.map((l, k) => [l.id, k])); const rates = can(me, "billing.rates");
                  return displayOrder(t.items).map(l => { const i = at.get(l.id) ?? 0; return <BillRow key={l.id} l={l} i={i} no={printNo.get(l.id) ?? i + 1} act={rowAct}
                    cls={"ln" + (lastScanId === l.id ? " scanned" : "") + (flashId === l.id ? " flash" : "") + (noQty(l) ? (qtyProblem.includes(l.id) ? " noqty stop" : " noqty") : "")}
                    current={lastScanId === l.id} selected={selectedLines.has(l.id)} cd={cd}
                    rateLocked={!rates && !!(l.product_id && pmap.get(l.product_id)?.rate)} dead={!!(l.product_id && pmap.get(l.product_id)?.tk?.trim())} />; }); })()}
                {!t.items.length && <tr><td colSpan={12} className="mut" style={{ padding: 28, textAlign: "center" }}>No items yet</td></tr>}
              </tbody>
            </table>
          </div>

        </div>

        {/* Karan, 26 Oct: the box summary stands at the right, full height, so box 5, 6, 7… show without scrolling;
            Save / Print / WhatsApp moved down into the totals panel in its place. */}
        <section className="pos-box-summary counter-boxes" ref={boxSummaryRef} tabIndex={-1} aria-label="Box summary">
          <b>Boxes <span className="xs mut">· qty</span></b>
          <div className="pos-box-totals">{boxes.map(n => { const lines = boxLines(n); return <button key={n} className="chip" aria-pressed={n === box} onClick={() => setBox(n)} title={lines ? `Box ${n}: bill lines ${lines}` : `Box ${n}: no lines yet`} aria-label={`Box ${n}${lines ? ", lines " + lines : ""}, quantity ${t.items.filter(l => l.box_no === n).reduce((a, l) => a + l.qty, 0)}`}>
            <span className="box-name">Box {n}{lines && <small className="box-range mono">#{lines}</small>}</span> <b>{t.items.filter(l => l.box_no === n).reduce((a, l) => a + l.qty, 0)}</b>
          </button>; })}</div>
          <button className="chip counter-box-new" title="Next scans go into a new box" onClick={() => setBox(Math.max(...boxes) + 1)}>+ New box</button>
        </section>
        <aside className="pos-sum card" aria-label="Bill totals and payment">
          <div className="counter-actions">          <div className="pos-actions" aria-label="Print and save">
            <select className="in" aria-label="Print size" title="Roll printer: choose 58 mm or 80 mm thermal to match your paper. Enable auto-cut in the printer's preferences." value={fmt} onChange={e => { setFmt(e.target.value as PrintFormat); setSetting("print_fmt", e.target.value); }}>
              <option value="a5">A5 invoice</option><option value="a4">A4 invoice</option><option value="80mm">80 mm thermal</option><option value="58mm">58 mm thermal</option><option value="packing">Packing slip (no rates)</option></select>
            <button className="btn" disabled={saving} onClick={doHold}>Hold · F3</button>
            <button className="btn" disabled={saving} onClick={() => setHeld(true)}>Held · F4</button>
            <button className="btn" disabled={saving || !b.items.length} title="Send these lines to each floor's picking screen (KOT): rack, box, pieces" onClick={async () => {
              const ts = await sendToFloors({ source: "bill", id: b.id, no: b.no || "T" + b.id.slice(0, 4).toUpperCase(), party: b.party_name, by: me?.name || "" }, b.items.filter(l => !l.stock_done).map(l => ({ product_id: l.product_id, code: l.code, item: l.item, style: l.style, color: l.color, qty: l.qty })));
              toast(ts.length ? `Sent to ${ts.map(t => floorName(t.floor)).join(", ")} — Stock › Picking` : "Nothing to pick");
            }}>Floors · KOT</button>
            <PickStatus billId={b.id} />
            <button className="btn p" disabled={saving} title={"Saves to Bills → " + (b.bill_type === "estimate" ? "Estimates" : b.bill_type === "gst" ? "Tax invoices" : "Challans")} onClick={() => doSave(false)}>{saving ? "Saving…" : `Save ${documentName}`}</button>
            {/* Owner, 10 Dec 12:51 (voice): a click on Print by mistake finished the bill while items were still to be added.
                The button now asks once: Enter prints, Esc goes back to the bill to keep adding. F9 still needs two presses. */}
            <button className="btn dk" disabled={saving} onClick={async () => {
              if (await askChoice(`Print this ${documentName.toLowerCase()} now?\nEnter = Print · Esc = back to the bill`, [`Print ${documentName}`, "Back to the bill — add more items"]) !== `Print ${documentName}`) return;
              doSave(true);
            }}>Print {documentName}</button>
            <button className="btn g" disabled={saving} onClick={() => doSave(false, true)}>WhatsApp · F10</button>
            <span className="pos-actions-bags">
              {/* Owner, 26 Oct: bags are counted by hand — the bag tags say "BAG 1 OF 2" from this, not from the boxes */}
              <label className="row sm pos-carry-bags" title="How many carry bags this customer's goods went into">Carry bags
                <input className="in mono" inputMode="numeric" aria-label="Carry bags" placeholder="1" style={{ width: 40, height: 26, padding: "0 4px", textAlign: "center" }}
                  value={b.carry_bags || ""} onChange={e => set({ carry_bags: Math.min(99, parseInt(e.target.value.replace(/\D/g, "")) || 0) })} /></label>
              {fmt === "80mm" || fmt === "58mm" ? <>
                <label className="row sm" title="Roll printer: a tag for each carry bag, cut after the bill"><input type="checkbox" checked={tagWithRoll} onChange={event => { setTagWithRoll(event.target.checked); void setSetting("bag_tags_with_roll", event.target.checked); }} /> + bag tags</label>
                <label className="row sm" title="Roll printer: a slip with the customer's name, bill no. and amount for the cash counter"><input type="checkbox" checked={cashWithBill} onChange={event => { setCashWithBill(event.target.checked); void setSetting("cash_slip_with_bill", event.target.checked); }} /> + cash slip</label></>
                : <label className="row sm" title="Also print customer bag stickers with the bill"><input type="checkbox" checked={bagWithBill} onChange={event => { setBagWithBill(event.target.checked); void setSetting("bag_labels_with_bill", event.target.checked); }} /> + bags</label>}
              <button className="btn" disabled={saving || !t.items.length} onClick={() => doSave(false, false, true)}>Bag stickers</button>
            </span>
            {lastSaved && (priv || !isEstimate(lastSaved)) && <button className="linkbtn sm" onClick={() => go("bills/" + lastSaved.id)}>View saved {lastSaved.bill_type === "estimate" ? "estimate" : lastSaved.bill_type === "gst" ? "tax invoice" : "challan"} {lastSaved.no}</button>}
          </div></div>
          <div className="counter-box-tools stack">          <div className={"pos-notes" + (small ? " pos-notes-phone" : "")}>
            <label className="f"><textarea ref={small ? undefined : remarksRef} className="in" rows={2} aria-label="Remarks" value={b.remarks} onChange={e => set({ remarks: e.target.value })} placeholder="Remarks / narration — required before Hold" /></label>
            {paymentNarration(b.payments) && <div className="xs payment-narration" aria-label="Automatic payment narration">{paymentNarration(b.payments)}</div>}
            {/* Owner, 16 Nov (photo + voice): helper / packing / rechecking were folded under "More" and got missed —
                always here, in one line under the remarks, and printed on the bill */}
            <div className="grid g3" style={{ gap: 6 }}>{([["Helper", "helper", "helper"], ["Packed by", "packed_by", "packer"], ["Checked by", "checked_by", ""]] as const).map(([title, key, prefer]) =>
              <label key={key} className="f xs" style={{ minWidth: 0 }}>{title}
                <input className="in" style={{ minWidth: 0 }} list={"pos-names-" + key} autoComplete="off" placeholder="Name" value={b[key] || ""} onChange={e => set({ [key]: e.target.value.toUpperCase().slice(0, 60) } as Partial<Bill>)} />
                <datalist id={"pos-names-" + key}>
                  {[...staff].sort((x, y) => Number(!!prefer && y.role === prefer) - Number(!!prefer && x.role === prefer)).map(s => <option key={s.id} value={s.name}>{prefer && s.role === prefer ? prefer : ""}</option>)}</datalist></label>)}</div>
          </div>

          {selectedLines.size > 0 && <div className="selection-bar"><span className="sm">{t.items.filter(l => selectedLines.has(l.id)).length} selected</span><DeleteButton className="btn sm bad" disabled={saving || !t.items.some(l => selectedLines.has(l.id))} onDelete={() => dropLines(t.items.filter(l => selectedLines.has(l.id)).map(l => l.id))}>Delete selected</DeleteButton><span className="xs mut keys-hint" style={{ marginLeft: "auto" }}>Keys: ↑↓ rows · ←→ fields · Space select · Shift+↑↓ range</span></div>}
{small && <SelectAll ids={t.items.map(l => l.id)} selected={selectedLines} onChange={setSelectedLines} label="Select all bill lines" />}
          <div className="sumrow"><span>Pieces · Boxes</span><b className="mono">{t.total_qty} · {t.box_count}</b></div>
          {b.rfid_tags?.length ? <div className="sumrow"><span>RFID tags</span><b className="mono">{b.rfid_tags.length}</b></div> : null}
          </div>
          <div className="counter-amounts stack">
          {cd ? <div className="note sm trade-note" role="note"><b>Trade code ÷{cd}</b> — rates and amounts down to NET. Payments and balance are real ₹.</div> : null}
          <div className="sumrow"><span>Total amount</span><b className="mono">{coded(t.gross)}</b></div>
          {/* Owner, 23 Oct: he typed 50 for a 50% discount (his old software's discount box is a percentage; half
              the sticker rate is the wholesale rate) and it took off ₹50 from the small "Amount" box. Percent is
              now the main box, first and labelled; a rupee amount is the smaller "or ₹" box. */}
          <div className="sumrow"><span>Discount %</span>
            <span className="row" style={{ gap: 4, flexWrap: "nowrap", alignItems: "center" }}>
              <MoneyInput className={"cell r disc-pct" + (b.discount_pct > 100 ? " bad" : "")} style={{ width: 64 }} placeholder="%" aria-label="Discount percent" paise={Math.round((b.discount_pct || 0) * 100)} onPaise={v => set({ discount_pct: v / 100, ...(v ? { discount: 0 } : {}) })} />
              <b className="sm">%</b>
              {b.discount_pct ? <span className="mono sm mut" title="Discount in rupees">= {coded(t.discount)}</span>
                : <MoneyInput className="cell r" style={{ width: 64 }} placeholder={cd ? "or ÷" + cd : "or ₹"} aria-label="Discount in rupees" paise={toCode(b.discount, cd)} onPaise={v => set({ discount: fromCode(v, cd) })} />}</span></div>
          {/* Owner, 25 Oct: the extra 2–3% for good customers, cut on what is left after the discount */}
          <div className="sumrow"><span title="Cut after the discount, on what is left. Items set as 'no extra less' (Settings › Prices) are left out.">Less % <span className="xs mut">after discount</span></span>
            <span className="row" style={{ gap: 4, flexWrap: "nowrap", alignItems: "center" }}>
              <MoneyInput className="cell r" style={{ width: 64 }} placeholder="%" aria-label="Less percent after discount" paise={Math.round((b.less_pct || 0) * 100)} onPaise={v => set({ less_pct: v / 100 })} />
              <b className="sm">%</b></span></div>
          {(moneyMore || !!b.packing) && <div className="sumrow"><span>Packing{mark}</span><MoneyInput className="cell r" style={{ width: 80 }} paise={toCode(b.packing, cd)} onPaise={v => set({ packing: fromCode(v, cd) })} /></div>}
          {b.bill_type === "gst" && <div className="sumrow"><span>GST{gstLabel(t)} <button className="linkbtn" onClick={() => set({ gst_mode: b.gst_mode === "exclusive" ? "inclusive" : "exclusive" })}>{b.gst_mode === "exclusive" ? "added" : "included"}</button></span><b className="mono">{billAmount(t.gst)}</b></div>}
          {b.bill_type === "gst" && b.party_state && !placeCode(b.party_gstin, b.party_state) && <div className="xs" style={{ textAlign: "right", color: "var(--bad)" }}>Check buyer state “{b.party_state}” — not recognised, GST type may be wrong</div>}
          {t.igst ? <div className="xs mut" style={{ textAlign: "right" }}>IGST (other state)</div> : t.gst ? <div className="xs mut" style={{ textAlign: "right" }}>CGST {billAmount(t.cgst)} + SGST {billAmount(t.sgst)}</div> : null}
          {t.adjust ? <div className="sumrow"><span>Round off</span><span className="mono">{coded(t.adjust)}</span></div> : null}
          <div className="net"><span>{b.bill_type === "challan" ? "VALUE" : "NET"}</span><b>{shownNet(t.net, b)}</b></div>
          </div><div className="counter-payments stack">
          {b.bill_type === "challan" ? <div className="note sm">A challan sends the goods out with no money taken. Convert it to an invoice from Bills when the customer is billed.</div> : <>
          {(moneyMore || !!b.advance) ? <div className="sumrow"><span>Advance</span><MoneyInput inputRef={advanceRef} className="cell r" style={{ width: 80 }} paise={b.advance} onPaise={v => set({ advance: v })} /></div>
            : <button type="button" className="linkbtn xs" style={{ alignSelf: "flex-end" }} onClick={() => setMoneyMore(true)}>+ Packing / advance</button>}
          <Payments pays={b.payments} left={t.net - b.advance} onChange={payments => set({ payments })}
            accounts={b.bill_type === "return" ? [] : upiAccounts(shop)} qr={qrAccount(b, shop)?.name || NO_QR} onQr={pay_to => set({ pay_to })} />
          <div className={"sumrow " + (balance > 0 ? "due" : "")}><span>{balance > 0 ? "Balance (credit)" : balance < 0 ? "Return to customer" : "Balance"}</span><b className="mono">{billAmount(Math.abs(balance))}</b></div></>}
          {b.party_id && isSale(b) && <OldBalance bill={b} shop={shop} onChange={v => set({ prev_due: v ? undefined : 0 })} />}
          </div>
        </aside>
      </div>

      <div className="fkeys">{KEYS.map(([k, v]) => <span key={k}><kbd>{k}</kbd>{v}</span>)}</div>
      <div className="pos-mbar"><div><span className="xs">{t.total_qty} pcs · {t.items.length} lines</span><b>{shownNet(t.net, b)}</b></div>
        <button className="btn g" disabled={saving} onClick={() => doSave(false, true)}>Save & Send</button><button className="btn p" disabled={saving} onClick={() => doSave(false)}>{saving ? "Saving…" : `Save ${documentName}`}</button></div>
      <Suspense fallback={<div className="toast" role="status">Loading billing tool…</div>}>
        {calculator && <PosCalculator lines={t.items} onClose={() => setCalculator(false)} onApply={(value, target: CalcTarget, id) => {
          if (value < 0) throw new Error("Billing amounts cannot be negative");
          if (target === "rate") { const l = t.items.find(l => l.id === id); if (!l) throw new Error("Select an item"); if (!can(me, "billing.rates") && l.product_id && pmap.get(l.product_id)?.rate) throw new Error("Owner approval is required to change this price"); setLine(id, { rate: fromCode(value, cd) }); }
          if (target === "packing") set({ packing: fromCode(value, cd) });
          if (target === "discount") set({ discount: fromCode(value, cd), discount_pct: 0 });
        }} />}
      </Suspense>

      {custOpen && <CustomerPicker bill={b} onPick={p => { set(p); setCustOpen(false); scanRef.current?.focus(); }} onClose={() => setCustOpen(false)} />}
      {sheet && <ScanSheet onCode={onCode} onClose={() => setSheet(false)} lines={t.items.length} pcs={t.total_qty} net={shownNet(t.net, b)} last={t.items[t.items.length - 1]} />}
      {pairOpen && <PairPhone id={pairId} peers={peers} onNew={async () => { const id = Math.random().toString(36).slice(2, 10); await setSetting("remote_id", id); setPairId(id); }} onClose={() => setPairOpen(false)} />}
      {askCode && <CodePrompt pin={me?.pin} onDone={ok => { setAskCode(false); if (ok) void openDocument("estimate"); }} />}
      {held && <HeldBills activeId={b.id} onPick={x => { setHeld(false); void openDocument(x.bill_type, x); }} onClose={() => setHeld(false)} />}
      {bagBill && <BagLabels bill={bagBill} onClose={() => setBagBill(null)} />}
      {printing && <PrintBill b={printing.bill} shop={shop} format={printing.fmt} slips={printing.slips} onDone={() => { setPrinting(null); if (printing.bags) setBagBill(printing.bill); }} />}
    </div>
  );
}

/** Line numbers [23,24,25,26,27,28] → "23–28"; gaps are kept honest: [1,2,3,7] → "1–3, 7". */
function boxLineRange(nums: number[]): string {
  const runs: string[] = [];
  for (let i = 0; i < nums.length; i++) {
    const start = nums[i];
    while (i + 1 < nums.length && nums[i + 1] === nums[i] + 1) i++;
    runs.push(start === nums[i] ? String(start) : `${start}–${nums[i]}`);
  }
  return runs.join(", ");
}

function Payments({ pays, left, onChange, accounts = [], qr = NO_QR, onQr }: { pays: Payment[]; left: number; onChange: (p: Payment[]) => void; accounts?: UpiAccount[]; qr?: string; onQr?: (name: string) => void }) {
  const paymentInputs = useRef<HTMLDivElement>(null);
  const focusNew = useRef(false);
  useEffect(() => {
    if (!focusNew.current) return;
    focusNew.current = false;
    const inputs = paymentInputs.current?.querySelectorAll<HTMLInputElement>('.payment-row input[aria-label$="amount"]');
    inputs?.[inputs.length - 1]?.focus();
  }, [pays.length]);
  const paid = pays.reduce((a, p) => a + (p.mode === "credit" ? 0 : p.amount), 0);
  const rest = Math.max(0, left - paid);
  // a UPI payment is tagged with the account whose QR is on the bill; one tap changes it (owner, 5 Nov)
  const add = (mode: Payment["mode"]) => { focusNew.current = true; onChange([...pays, { mode, amount: 0, at: new Date().toISOString(), ...(mode === "upi" && qr !== NO_QR ? { recipient: qr } : {}) }]); };
  const setPay = (i: number, patch: Partial<Payment>) => onChange(pays.map((x, j) => j === i ? { ...x, ...patch } : x));
  return (
    <div ref={paymentInputs} className="stack" style={{ gap: 4 }}>
      {pays.map((p, i) => (
        <div key={i} className="payment-row"><div className="sumrow"><span className="pill">{p.mode.toUpperCase()}</span>
          <span className="row" style={{ gap: 4, flexWrap: "nowrap" }}>
            <MoneyInput className="cell r" aria-label={`${p.mode.toUpperCase()} payment ${i + 1} amount`} style={{ width: 90 }} paise={p.amount} onPaise={v => onChange(pays.map((x, j) => j === i ? { ...x, amount: v } : x))} />
            <DeleteButton className="x" aria-label="Remove payment" onDelete={async () => { if (await confirmDelete("Remove this payment from the bill?")) onChange(pays.filter((_, j) => j !== i)); }}>✕</DeleteButton></span></div>
          {p.mode === "upi" && accounts.length > 0 && <div className="chips upi-to" role="group" aria-label={`UPI payment ${i + 1} went to`}>
            <span className="xs mut">Went to</span>
            {accounts.map(a => <button key={a.name} type="button" className={"chip" + (p.recipient === a.name ? " on" : "")} aria-pressed={p.recipient === a.name} onClick={() => setPay(i, { recipient: a.name })}>{a.name}</button>)}</div>}
          {p.mode === "upi" && <input className="in payment-recipient" aria-label={`UPI payment ${i + 1} received by`} placeholder="Received by / UPI name" value={p.recipient || ""} onChange={e => setPay(i, { recipient: e.target.value })} />}
          {!p.amount && rest > 0 && <button type="button" className="linkbtn xs" onClick={() => onChange(pays.map((x, j) => j === i ? { ...x, amount: rest } : x))}>Use balance {billAmount(rest)}</button>}
        </div>))}
      <div className="chips">{(["cash", "upi", "card", "bank"] as const).map(m => <button key={m} className="chip" onClick={() => add(m)} disabled={!rest}>+ {m.toUpperCase()}</button>)}</div>
      {accounts.length > 0 && onQr && <div className="chips qr-on-bill" role="group" aria-label="Pay QR printed on the bill">
        <span className="xs mut">QR on bill</span>
        {[...accounts.map(a => a.name), NO_QR].map(n => <button key={n} type="button" className={"chip" + (qr === n ? " on" : "")} aria-pressed={qr === n} title={accounts.find(a => a.name === n)?.upi || "No pay-QR on this bill"} onClick={() => onQr(n)}>{n === NO_QR ? "No QR" : n}</button>)}</div>}
    </div>
  );
}

/* Owner, 23 Nov (voice + photo): "the customer told me everything, I typed it all, and suddenly the window jumped and
   everything was gone — no way to save it". The new customer's form is kept on this computer as it is typed; if the
   form closes by itself (estimates locked, app reloaded, another window), opening it again brings it all back.
   Saving or pressing Close throws the kept copy away. */
const CUST_DRAFT = "rj_new_customer_draft";
type CustDraft = { form: Party; fu: { wants: string; callback: string }; at: number };
export function readCustDraft(): CustDraft | null {
  try { const d = JSON.parse(localStorage.getItem(CUST_DRAFT) || "null") as CustDraft | null; return d && Date.now() - d.at < 12 * 3600_000 ? d : null; } catch { return null; }
}
const keepCustDraft = (d: CustDraft | null) => { try { d ? localStorage.setItem(CUST_DRAFT, JSON.stringify(d)) : localStorage.removeItem(CUST_DRAFT); } catch { /* private mode */ } };
function CustomerPicker({ bill, onPick: onPick0, onClose: onClose0 }: { bill: Bill; onPick: (p: Partial<Bill>) => void; onClose: () => void }) {
  const onPick = (p: Partial<Bill>) => { keepCustDraft(null); onPick0(p); };
  const onClose = () => { keepCustDraft(null); onClose0(); };
  const [q, setQ] = useState(bill.party_phone || bill.party_name || "");
  const [photo, setPhoto] = useState<string | undefined>();
  const parties = useLiveQuery(() => db.parties.filter(p => !p.deleted && p.kind !== "supplier").toArray(), [], []);
  const list = useMemo(() => { const x = q.trim().toLowerCase(); return x ? parties.filter(p => (p.name + " " + p.phone + " " + p.city).toLowerCase().includes(x)).slice(0, 12) : parties.slice(0, 12); }, [q, parties]);
  const pick = (p: Party) => onPick({ party_id: p.id, party_name: p.name, party_phone: p.phone, party_gstin: p.gstin, party_state: p.state, party_address: [p.address, p.city, p.pin].filter(Boolean).join(", "), price_level: p.tier });
  /* Owner, 5 Nov (voice): a new customer stands at the counter and tells everything at once — the whole profile opens
     here, not just name and number. Enter goes to the next box; the bill stays as it is underneath. */
  const [draft0] = useState(readCustDraft);
  const [form, setForm] = useState<Party | null>(draft0?.form || null);
  const [fu, setFu] = useState(draft0?.fu || { wants: "", callback: "" });
  useEffect(() => { if (draft0) toast("The customer you were typing is back — check and save"); }, []);
  useEffect(() => { if (form && (form.name || form.phone || form.address || form.city)) keepCustDraft({ form, fu, at: Date.now() }); }, [form, fu]);
  const create = () => {
    const isPhone = /^\+?\d[\d\s]{7,}$/.test(q.trim());
    // State stays empty until the PIN fills it or it is typed (owner, 16 Nov: "Delhi" pre-filled sent a Meerut
    // address to a Delhi PIN); a customer saved with no state is a Delhi customer
    setForm({ ...newParty(isPhone ? "" : q.trim().toUpperCase(), isPhone ? q.replace(/\D/g, "") : ""), photo_id: photo, state: "" } as Party);
  };
  const saveNew = async () => {
    if (!form) return;
    if (!form.name.trim()) return toast("Write the customer's name", true);
    const phone = form.phone.replace(/\D/g, "").replace(/^91(?=\d{10}$)/, "");
    if (phone && phone.length !== 10) return toast("Mobile number should have 10 digits", true);
    const same = phone ? parties.find(p => p.phone.replace(/\D/g, "").endsWith(phone)) : undefined;
    if (same && !await confirmAsk(`${same.name} already uses ${phone}. Save a separate customer with the same mobile number?`, { yes: "Save separate customer" })) return;
    const p = { ...form, name: form.name.trim().toUpperCase(), phone, gstin: form.gstin.trim().toUpperCase(), state: form.state.trim() || "Delhi" };
    await put("parties", p);
    if (fu.wants.trim() || fu.callback) await saveFollow(p.id, { wants: fu.wants.trim(), callback: fu.callback, note: "", by: "" });
    pick(p);
  };
  if (form) {
    const f = <K extends keyof Party>(k: K, v: Party[K]) => setForm({ ...form, [k]: v });
    const next = (e: React.KeyboardEvent<HTMLElement>) => {
      if (e.key !== "Enter" || (e.target as HTMLElement).tagName === "TEXTAREA" && !e.ctrlKey) return;
      e.preventDefault();
      if (e.ctrlKey) return void saveNew();
      const boxes = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>("input,select,textarea")];
      const i = boxes.indexOf(e.target as HTMLElement);
      if (i >= 0 && i < boxes.length - 1) boxes[i + 1].focus(); else void saveNew();
    };
    return <Modal title="New customer" onClose={onClose}>
      <div className="stack new-customer" onKeyDown={next}>
        <div className="grid g2">
          <label className="f">Mobile / WhatsApp<input className="in mono" inputMode="tel" autoFocus={!form.phone} value={form.phone} onChange={e => f("phone", e.target.value.replace(/[^\d+]/g, ""))} /></label>
          <label className="f">Name<input className="in" autoFocus={!!form.phone} value={form.name} onChange={e => f("name", e.target.value.toUpperCase())} /></label>
          <label className="f">Shop / firm name<input className="in" value={form.alt_name} onChange={e => f("alt_name", e.target.value.toUpperCase())} /></label>
          <label className="f">City / area<input className="in" value={form.city} onChange={e => f("city", e.target.value.toUpperCase())} /></label>
          <label className="f">Address <SpeakText label="🎙" onText={t => setForm(x => x && { ...x, address: (x.address ? x.address + " " : "") + t })} /><input className="in" value={form.address} onChange={e => f("address", e.target.value)} /></label>
          <PinField pin={form.pin} address={form.address || form.city ? [form.address, form.city, form.state].join(" ") : ""} onPin={v => setForm(x => x && { ...x, pin: v })}
            onPlace={pl => setForm(x => x && { ...x, city: x.city || pinCity(pl), state: pl.state || x.state })} />
          <label className="f">State<input className="in" list="gst-state-list" value={form.state} onChange={e => f("state", e.target.value)} onBlur={e => { const m = Object.values(GST_STATES).find(n => n.toLowerCase() === e.target.value.trim().toLowerCase()); if (m) f("state", m); }} />
            <datalist id="gst-state-list">{Object.values(GST_STATES).map(n => <option key={n} value={n} />)}</datalist></label>
          <label className="f">GSTIN<input className="in mono" value={form.gstin} onChange={e => f("gstin", e.target.value.toUpperCase())} placeholder="if they have one" /></label>
          <label className="f">Type<select className="in" value={form.kind} onChange={e => f("kind", e.target.value as Party["kind"])}><option value="customer">Customer</option><option value="dealer">Dealer</option></select></label>
          <label className="f">Price<select className="in" value={form.tier} onChange={e => f("tier", e.target.value as Party["tier"])}><option value="retail">Retail</option><option value="wholesale">Wholesale</option><option value="dealer">Dealer</option></select></label>
        </div>
        <label className="f">Notes <SpeakText label="🎙 Speak" onText={t => setForm(x => x && { ...x, notes: (x.notes ? x.notes + " " : "") + t })} /><input className="in" value={form.notes} onChange={e => f("notes", e.target.value)} placeholder="Likes kundan sets, pays on Saturdays…" /></label>
        <div className="grid g2">
          <label className="f">Products they want / buy <SpeakText label="🎙" onText={t => setFu(x => ({ ...x, wants: (x.wants ? x.wants + ", " : "") + t }))} /><input className="in" value={fu.wants} onChange={e => setFu({ ...fu, wants: e.target.value })} placeholder="bracelets, finger rings" /></label>
          <label className="f">Call back on<input className="in" type="date" value={fu.callback} onChange={e => setFu({ ...fu, callback: e.target.value })} /></label>
        </div>
        <PhotoButton webcam value={form.photo_id} onChange={v => f("photo_id", v)} label="Customer photo" />
        <div className="row"><button className="btn p" onClick={saveNew}>Save & use on this bill</button>
          <button className="btn" onClick={() => setForm(null)}>Back</button>
          <span className="xs mut">Enter → next box · Ctrl + Enter saves</span></div>
      </div>
    </Modal>;
  }
  return (
    <Modal title="Customer" onClose={onClose}>
      <div className="stack">
        <input className="in" autoFocus placeholder="Name, mobile or city" value={q} onChange={e => setQ(e.target.value)}
          onKeyDown={e => {
            if (e.key !== "Enter" || !q.trim()) return;
            e.preventDefault();
            if (list.length === 1) pick(list[0]);
            else if (!list.length) create();
            else toast("Several customers match. Select one by mobile or create a new customer.");
          }} />
        <div className="stack" style={{ gap: 6, maxHeight: 320, overflow: "auto" }}>
          {list.map(p => <button key={p.id} className="item" onClick={() => pick(p)}><Thumb photo_id={p.photo_id} url={p.photo_url} text={p.name} size={36} />
            <span className="grow"><b>{p.name}</b><div className="xs mut">{[p.phone, p.city, p.id.slice(-6).toUpperCase()].filter(Boolean).join(" · ")}</div></span><span className="pill">{p.tier}</span></button>)}
          {!list.length && <div className="mut sm">No match.</div>}
        </div>
        <PhotoButton webcam value={photo} onChange={setPhoto} label="Customer photo" />
        <div className="row"><button className="btn p" onClick={create}>+ New customer “{q || "…"}”</button>
          <button className="btn" onClick={() => onPick({ party_id: undefined, party_name: "", party_phone: "", party_gstin: "", party_state: "", party_address: "" })}>Walk-in / cash</button>
          <button className="btn" onClick={() => go("customers")}>Manage customers</button></div>
      </div>
    </Modal>
  );
}

/* A line discount box that shows and takes a rupee discount in the trade code (lib/tradeCode); "10%" is unchanged. */
/* The scan box. Owner, 19 Nov (voice): "after every scan we have to wait for the screen before the next item can be
   scanned". A scanner types a whole label (a QR is 40–60 letters) in a few milliseconds, and every letter used to
   redraw the full bill screen; on the counter PC that was a second or two per scan. The box now keeps its own text,
   so only the box redraws while a label comes in. The suggestions (with photos) wait for typing to pause, which a
   scanner never does before its Enter. */
const ScanBox = memo(function ScanBox({ inputRef, setRef, onCodeRef, pickRef, products, cd }: {
  inputRef: React.RefObject<HTMLInputElement>; setRef: React.MutableRefObject<(v: string) => void>;
  onCodeRef: React.MutableRefObject<(raw: string) => Promise<string>>; pickRef: React.MutableRefObject<(p: Product) => void>; products: Product[]; cd: number;
}) {
  const [q, setQ] = useState(""); setRef.current = setQ;
  const [sq, setSq] = useState("");
  useEffect(() => { if (!q) { setSq(""); return; } const timer = setTimeout(() => setSq(q), 160); return () => clearTimeout(timer); }, [q]);
  const suggestions = useMemo(() => {
    const w = sq.trim().toUpperCase().split(/\s+/).filter(Boolean);
    if (!w.length || sq !== q || q.length >= 25) return [];
    return products.filter(p => w.every(x => (p.style + " " + p.item + " " + p.color + " " + p.code).toUpperCase().includes(x))).slice(0, 8);
  }, [sq, q, products]);
  return <>
    <input ref={inputRef} autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Scan label, or type style / item (F7)"
      onKeyDown={e => { if (e.key === "Tab" && isRfidTag(q)) { e.preventDefault(); void onCodeRef.current(q); return; } if (e.key === "Enter") { e.preventDefault(); void onCodeRef.current(q); } }} />
    {suggestions.length > 0 && (
      <div className="sugg">{suggestions.map(p => (
        <button key={p.id} onClick={() => { pickRef.current(p); setQ(""); inputRef.current?.focus(); }}>
          <Thumb photo_id={p.photo_id} url={p.photo_url} text={p.item} size={34} />
          <span className="grow"><b>{p.style || p.code}</b> <span className="mut">{p.item} · {p.color}</span></span>
          <span className="mono">{p.rate ? billAmount(toCode(p.rate, cd)) + (cd ? ` ÷${cd}` : "") : ""}{p.pack ? " ×" + p.pack : ""}</span></button>))}</div>)}
  </>;
});

type RowAct = { setLine: (id: string, patch: Partial<BillLine>) => void; dropLines: (ids: string[]) => void; merge: (id: string) => void; select: (id: string, on: boolean) => void; rowRefs: Map<string, HTMLTableRowElement> };
type RowProps = { l: BillLine; i: number; no: number; cls: string; current: boolean; selected: boolean; cd: number; rateLocked: boolean; dead: boolean; act: React.MutableRefObject<RowAct> };
const amountFmt = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2 });
/* One bill line. Drawn again only when something about it changed: a 150-line bill no longer redraws every row for
   each letter the scanner types or each new scan (owner, 19 Nov: "we have to wait for the screen after every scan"). */
const BillRow = memo(function BillRow({ l, i, no, cls, current, selected, cd, rateLocked, dead, act }: RowProps) {
  const a = () => act.current;
  return <tr className={cls} aria-current={current ? "true" : undefined} ref={row => { if (row) a().rowRefs.set(l.id, row); else a().rowRefs.delete(l.id); }}>
    <td className="mut" data-l="#"><span className="line-no">{no}</span></td>
    <td data-l="Box"><input className="cell" style={{ width: 38 }} inputMode="numeric" value={l.box_no} onChange={e => a().setLine(l.id, { box_no: Math.max(1, parseInt(e.target.value) || 1) })}
      onBlur={() => a().merge(l.id)} /></td>
    <td data-l=""><input className="cell" style={{ width: "100%", fontWeight: 700 }} title={l.item} aria-label={`Product name for line ${i + 1}`} placeholder="Product name" value={/^ITEM\s+\d+$/i.test(l.item || "") ? "" : l.item || ""} onChange={e => a().setLine(l.id, { item: e.target.value })} />{!l.product_id && <span className="pill">Custom</span>}{dead ? <span className="pill warn" style={{ marginLeft: 6 }}>dead stock</span> : null}</td>
    <td data-l="Type">{l.type}</td><td data-l="Style" className="mono">{l.style || "—"}</td><td data-l="Colour / Art no.">{l.color || "—"}</td>
    <td className="r" data-l="Packets">{l.pack > 1 ? <span className="row" style={{ gap: 2, justifyContent: "flex-end", flexWrap: "nowrap" }}>
      <input className="cell r" style={{ width: 44 }} inputMode="numeric" value={l.pkts || ""} onChange={e => a().setLine(l.id, { pkts: parseInt(e.target.value) || 0 })} /><span className="xs mut">×{l.pack}</span></span> : <span className="mut">—</span>}</td>
    <td className="r" data-l={l.type || "Quantity"}><input className="cell r" style={{ width: 56 }} inputMode="numeric" value={l.qty || ""} disabled={l.pack > 1 && l.pkts > 0}
      onChange={e => a().setLine(l.id, { qty: parseInt(e.target.value) || 0, pkts: 0 })} /></td>
    <td className="r" data-l="Rate"><MoneyInput className="cell r" style={{ width: 70 }} disabled={rateLocked} title={cd ? `Rate in the trade code (÷${cd}). Saved as the real rate ${billAmount(l.rate)}` : undefined} paise={toCode(l.rate, cd)} onPaise={v => a().setLine(l.id, { rate: fromCode(v, cd) })} /></td>
    <td className="r" data-l="Disc"><CodedDisc className={"cell r" + (discError(l.disc) ? " bad" : "")} style={{ width: 54 }} placeholder="—" title={discError(l.disc) || (cd ? `10% or amount ÷${cd}` : "10% or amount")} disc={l.disc} div={cd} onDisc={disc => a().setLine(l.id, { disc })} /></td>
    <td className="r mono b" data-l="Amount">{amountFmt.format(toCode(l.amount, cd) / 100)}</td>
    <td data-l="Select" className="pos-line-actions"><input type="checkbox" aria-label={"Select bill line " + (i + 1)} checked={selected} onChange={event => a().select(l.id, event.target.checked)} /><DeleteButton className="x" aria-label="Remove line" onDelete={() => a().dropLines([l.id])}>✕</DeleteButton></td>
  </tr>;
}, (x, y) => {
  for (const k of Object.keys(y) as (keyof RowProps)[]) if (k !== "l" && x[k] !== y[k]) return false;
  if (x.l === y.l) return true;
  const kl = Object.keys(y.l) as (keyof BillLine)[];
  return kl.length === Object.keys(x.l).length && kl.every(k => x.l[k] === y.l[k]);
});

function CodedDisc({ disc, div, onDisc, ...rest }: { disc: string; div: number; onDisc: (disc: string) => void } & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  const [text, setText] = useState<string | null>(null);
  return <input {...rest} value={text ?? discToCode(disc, div)} onChange={e => { setText(e.target.value); onDisc(discFromCode(e.target.value, div)); }} onBlur={() => setText(null)} />;
}

function HeldBills({ activeId, onPick, onClose }: { activeId: string; onPick: (b: Bill) => void; onClose: () => void }) {
  const open = usePrivate();
  const shownNet = useEstimateAmount();
  const list = useLiveQuery(() => db.bills.where("status").equals("hold").filter(b => b.id !== activeId && inStore(b) && !b.deleted && !b.no && (open || !isEstimate(b))).reverse().sortBy("at"), [open, activeId], []);
  return (
    <Modal title="Bills on hold" onClose={onClose}>
      <div className="stack" style={{ gap: 6 }}>
        {list.map(b => (
          <div key={b.id} className="item">
            <span className="grow"><span className="pill">{b.bill_type === "estimate" ? "Estimate" : b.bill_type === "gst" ? "Tax invoice" : "Challan"}</span> <b>{b.party_name || "Walk-in"}</b><div className="xs mut">{b.items.length} lines · {b.total_qty} pcs · {new Date(b.at).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}</div>{b.remarks && <div className="sm" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{b.remarks}</div>}</span>
            <b className="mono">{shownNet(b.net, b)}</b>
            <button className="btn sm p" onClick={() => onPick(b)}>Resume</button>
            <DeleteButton className="btn sm bad" onDelete={async () => { if (await confirmDelete("Discard this held bill?")) await put("bills", { ...b, deleted: 1 }); }}>Discard</DeleteButton>
          </div>))}
        {!list.length && <div className="mut sm">Nothing on hold.</div>}
      </div>
    </Modal>
  );
}

/* The discreet door to estimates: the owner's hint, then the code. Nothing on screen says "estimate". */
function CodePrompt({ pin, onDone }: { pin?: string; onDone: (ok: boolean) => void }) {
  const { me } = useApp();
  const canUseEstimatePin = me?.role === "owner";
  const [hint, setHint] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [bad, setBad] = useState(false);
  useEffect(() => { getPrivate().then(c => setHint(c ? c.hint || "" : null)); }, []);
  return (
    <Modal title="Enter code" onClose={() => onDone(false)}>
      <form className="stack" onSubmit={async e => { e.preventDefault(); if ((pin && code === pin && canUseEstimatePin) || await unlock(code)) { showEstimates(); onDone(isOpen()); } else { setBad(true); setCode(""); } }}>
        {hint === null && !(pin && canUseEstimatePin) ? <div className="sm mut">No code has been set on this system yet. The owner sets it in Settings.</div>
          : <>{hint && <div className="sm mut">Hint: {hint}</div>}
            <input className={"in mono" + (bad ? " bad" : "")} type="password" aria-label="PIN or estimate code" autoFocus autoComplete="off" value={code} onChange={e => { setCode(e.target.value); setBad(false); }} />
            {bad && <span role="alert" className="sm bad">PIN or code not recognised</span>}
            <button className="btn p">Open</button></>}
      </form>
    </Modal>
  );
}

/* Phones: the whole screen becomes the scanner; the bill keeps count underneath. */
function ScanSheet({ onCode, onClose, lines, pcs, net }: { onCode: (t: string) => Promise<string>; onClose: () => void; lines: number; pcs: number; net: string; last?: BillLine }) {
  const [msg, setMsg] = useState("");
  const bad = /not found/i.test(msg);
  return createPortal(
    <div className="scansheet">
      <div className="row between"><b style={{ fontSize: 17 }}>Scan to bill</b><button className="btn sm" onClick={onClose}>Done</button></div>
      <CameraScanner tall gap={1500} onCode={async c => setMsg(await onCode(c))} />
      <div className="card pad stack" style={{ gap: 6 }}>
        {msg && <div className="sm b" style={{ color: bad ? "var(--bad)" : "var(--ok)" }}>{msg}</div>}
        {!msg && <div className="xs mut">Point at one sticker at a time. The same sticker counts again after it leaves the picture.</div>}
        <div className="row between"><span className="sm">{lines} lines · {pcs} pcs</span><b style={{ fontSize: 24 }}>{net}</b></div>
        <button className="btn p big" onClick={onClose}>Done — go to bill</button>
      </div>
    </div>, document.body);
}

/* Laptop / counter PC: pair a phone as the camera. */
function PairPhone({ id, peers, onNew, onClose }: { id: string; peers: number; onNew: () => void; onClose: () => void }) {
  useEffect(() => { if (!id) onNew(); }, [id]);
  const url = id ? `${publicOrigin()}/#/remote/${id}` : "";
  return (
    <Modal title="Use a phone as the scanner" onClose={onClose}>
      <div className="stack" style={{ alignItems: "center", textAlign: "center" }}>
        {url && <div style={{ width: 220, height: 220 }} dangerouslySetInnerHTML={{ __html: qrSvg(url).svg }} />}
        <div className="sm">On the phone (signed in to the shop app), scan this code with the phone camera — or open <b className="mono">{url.replace(/^https?:\/\//, "")}</b></div>
        <div className={"pill " + (peers ? "ok" : "warn")}>{peers ? `${peers} phone${peers > 1 ? "s" : ""} connected` : "Waiting for a phone…"}</div>
        <div className="xs mut">Every sticker the phone reads is added to the bill on this screen instantly. Needs internet on both. The link stays the same, so the phone can keep it open all day.</div>
        <button className="btn sm" onClick={onNew}>Make a new link</button>
      </div>
    </Modal>
  );
}

/* Which floors still have to send goods for this bill (KOT). */
function PickStatus({ billId }: { billId: string }) {
  const ts = useLiveQuery(() => listPicks().then(r => r.filter(t => t.source_id === billId && t.status !== "cancelled")), [billId], []);
  if (!ts.length) return null;
  return <span className="row" style={{ gap: 4 }}>{ts.map(t => <span key={t.id} className={"pill " + (t.status === "done" ? "ok" : "warn")}>{floorName(t.floor)} {t.status === "done" ? "✓" : ticketLeft(t)}</span>)}</span>;
}

/* The customer's old balance on this bill: shown here, printed only when ticked (owner, 15 Nov). */
function OldBalance({ bill, shop, onChange }: { bill: Bill; shop: Shop; onChange: (add: boolean) => void }) {
  const owed = useLiveQuery(() => partyBalance(bill.party_id), [bill.party_id], 0);
  const add = bill.prev_due !== 0;
  useEffect(() => { if (bill.prev_due === undefined && bill.status !== "final" && !shop.old_balance_on_bill) onChange(false); }, [bill.id, bill.party_id]);
  if (!owed || bill.status === "final") return null;
  return <label className="sumrow" style={{ cursor: "pointer" }}><span><input type="checkbox" checked={add} onChange={e => onChange(e.target.checked)} /> Add old balance on the bill</span><b className="mono">{billAmount(owed)}</b></label>;
}
