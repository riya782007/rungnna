import type { PhotoRow } from "./purchase-photo";

/* ===========================================================================
   Checking a read bill against itself, so the owner checks only what's in doubt.

   A handwritten estimate form carries its own proof. Every line shows quantity,
   rate AND the amount, and the amounts add up to the Net at the bottom. The
   AI reads the handwriting; this file does the arithmetic, which the AI must
   never be trusted with.

     1. Ditto marks ("11", 〃, do) become the item above, written out.
     2. Each line: qty × rate must equal the amount written. When it doesn't
        and exactly one reading makes it right (amount ÷ rate is a whole number
        of pieces), that reading is used and the line is flagged. Otherwise the
        line is flagged for the owner and nothing is guessed.
     3. The lines must add up to the bill's Net. When they do, the owner can
        approve with confidence. When they don't, the difference is shown.

   Everything is in paise, so ₹24,939 is 2493900 and no rupee is ever lost to
   floating point.
=========================================================================== */

export type ReadRow = PhotoRow & { amount?: string; box?: string };
export type LineFix = { line: number; field: "qty" | "cost"; from: string; to: string; why: string };
export type BillCheck = {
  rows: ReadRow[];
  fixes: LineFix[];                 // changed, and why: shown and highlighted
  doubts: { line: number; why: string }[];   // could not be settled: the owner decides
  factor?: number;                  // every Amount on this bill is factor × Qty × Rate (see below)
  sum: number;                      // paise, after fixes
  net?: number;                     // paise, as the bill states it
  addsUp: boolean | null;           // null when the bill states no total
  pieces: number;
  less?: number;                    // paise: the bill's discount that makes the lines meet its total
  qtyTotal?: number;                // the bill's own quantity total (Total under the Qty column), when printed
};

/** "1,044" "1044.00" "₹ 1044" → 104400 paise. Anything unreadable is undefined, never 0. */
export function paise(v: unknown): number | undefined {
  const s = String(v ?? "").replace(/[₹,\s]/g, "").replace(/\/-$/, "");
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return undefined;
  const [r, p = ""] = s.split(".");
  return Number(r) * 100 + Number((p + "00").slice(0, 2));
}
const rupees = (p: number) => (p % 100 ? (p / 100).toFixed(2) : String(p / 100));
const wholeQty = (v: unknown) => { const n = Number(String(v ?? "").trim()); return Number.isSafeInteger(n) && n > 0 ? n : undefined; };

/** Marks that mean "same as above" on Indian handwritten bills. */
const DITTO = /^\s*(11|〃|"|''|”|“|do\.?|-do-|ditto)\s*(.*)$/i;

/** Write ditto marks out as the item above. The rest of the text (a size, a variant) is kept. */
export function resolveDitto(rows: ReadRow[]): ReadRow[] {
  /* `base` is the last item actually written out. A ditto copies THAT, never the line above it:
     "KAMAR BELT", "11 3-2", "11 4" is KAMAR BELT 3-2 then KAMAR BELT 4, not KAMAR BELT 3-2 4. */
  let base = "";
  return rows.map(r => {
    const m = r.item.match(DITTO);
    const rest = m ? m[2].trim().replace(/\.$/, "") : "";
    // "11" is also how a size starts ("11 MM PEARL", "11 INCH MALA"): followed by a unit it is a
    // measurement, not a ditto. Anything else after it ("1", "3-2", "GOLD") is the variant of the
    // item above, which is how these bills are written. 〃, " and "do" are always dittos.
    const measurement = m?.[1] === "11" && /^(MM|CM|INCH|INCHES|IN|LINE|LINES|LAYER|LAYERS|STEP|STEPS|NO|NOS)\b/i.test(rest);
    const isDitto = !!m && !!base && !measurement;
    if (isDitto) return { ...r, item: rest ? `${base} ${rest}` : base };
    if (r.item.trim()) base = r.item.trim();
    return r;
  });
}

/** Check every line and the total. Returns corrected rows plus what changed and what's in doubt. */
/* Owner, 24 Oct (calls): "the bill says 24, 11, 12 … but the software shows 120, 55, 60", and "this supplier keeps
   his rate divided by 5". On such a bill every Amount is 5 × Qty × Rate, so "fixing" each quantity from its amount
   multiplied all of them by 5. When most lines share one whole-number factor, the printed Qty is right and the
   real cost of one piece is Amount ÷ Qty (= Rate × 5): that is what he pays, and what the selling rate is worked
   out from. The owner is told once. */
export function sharedFactor(rows: ReadRow[]): number | undefined {
  /* Owner, 29 Oct (TIKA/NATH bill, "Box 1 · Pcs 12 · Qty 12PC"): when the box count was read as the quantity,
     every line is off by the pieces in a box (×12). That is a misread quantity, not a supplier who multiplies his
     rates: such lines are left out here, and the line check below sets qty = amount ÷ rate. */
  const boxesAsQty = (r: ReadRow, k: number) => { const b = wholeQty(r.box), p = wholeQty(r.pack), q = wholeQty(r.qty); return (!!b && b === q) || (!!p && p === k); };
  const ks = rows.map(r => { const q = wholeQty(r.qty), c = paise(r.cost), a = paise(r.amount); const k = q && c && a ? a / (q * c) : NaN; return Number.isFinite(k) && boxesAsQty(r, k) ? NaN : k; }).filter(k => Number.isFinite(k));
  if (ks.length < 3) return undefined;
  const counts = new Map<number, number>();
  for (const k of ks) if (Number.isInteger(k) && k >= 2 && k <= 100) counts.set(k, (counts.get(k) || 0) + 1);
  const [best, n] = [...counts].sort((a, b) => b[1] - a[1])[0] || [0, 0];
  return best && n >= 3 && n / ks.length >= 0.6 ? best : undefined;
}
/** discount: the bill's own discount line ("% -1,834.00" or "Less 10%"), so a total after discount still adds up. */
export function checkBill(input: ReadRow[], netTotal?: string, discount?: { amount?: unknown; pct?: unknown }, qtyTotalText?: unknown): BillCheck {
  const qtyTotal = wholeQty(String(qtyTotalText ?? "").replace(/[,\s]/g, ""));
  const fixes: LineFix[] = [], doubts: { line: number; why: string }[] = [];
  const ambiguous: { line: number; byQty: number; byCost: number }[] = [];
  const resolved = resolveDitto(input), factor = sharedFactor(resolved);
  const rows = resolved.map((r, i): ReadRow => {
    const line = i + 1;
    const qty = wholeQty(r.qty), cost = paise(r.cost), amount = paise(r.amount);
    if (amount === undefined || amount === 0) return r;            // the bill gave no amount to check against
    if (qty && cost && qty * cost === amount) return r;            // agrees with itself
    if (factor && qty && cost && qty * cost * factor === amount) return r;   // printed rate × factor: the costing box multiplies
    /* Owner, 10 Dec (bill line 21 "F DOKIYA 262 · 12 × ₹53 = ₹636"): the rate was misread as ₹159, and 636 ÷ 159 = 4
       turned 12 pieces into 4. When BOTH readings make the amount (4 × ₹159 and 12 × ₹53), it is a guess: the line is
       left as a doubt naming both, and the bill's quantity total (if printed) settles it below. */
    const byQty = cost && amount % cost === 0 ? wholeQty(amount / cost) : undefined;
    const byCost = qty && amount % (qty * 50) === 0 ? amount / qty : undefined;   // a rate in whole rupees (or ₹.50)
    const packN = wholeQty(r.pack), boxN = wholeQty(r.box);
    const boxRead = !!qty && ((!!packN && byQty === qty * packN) || (!!boxN && boxN === qty));   // TIKA, 29 Oct: boxes read as pieces
    if (byQty && byCost && byQty !== qty && !boxRead) {
      ambiguous.push({ line, byQty, byCost });
      fixes.push({ line, field: "qty", from: r.qty || "blank", to: String(byQty), why: `${rupees(amount)} ÷ ₹${rupees(cost!)} = ${byQty} pieces` });
      doubts.push({ line, why: `either ${byQty} pcs × ₹${r.cost} or ${r.qty} pcs × ₹${rupees(byCost)} makes the ₹${rupees(amount)} on the bill — check Qty and Rate on the photo` });
      return { ...r, qty: String(byQty) };
    }
    // exactly one sensible reading fixes the line: take it, and say so
    if (cost && amount % cost === 0 && wholeQty(amount / cost)) {
      const to = String(amount / cost);
      fixes.push({ line, field: "qty", from: r.qty || "blank", to, why: `${rupees(amount)} ÷ ₹${rupees(cost)} = ${to} pieces` });
      return { ...r, qty: to };
    }
    if (qty && amount % qty === 0) {
      const to = rupees(amount / qty);
      fixes.push({ line, field: "cost", from: r.cost || "blank", to, why: `${rupees(amount)} ÷ ${qty} pieces = ₹${to}` });
      return { ...r, cost: to };
    }
    doubts.push({ line, why: `${r.qty || "?"} × ₹${r.cost || "?"} does not make the ₹${rupees(amount)} written on the bill` });
    return r;
  });

  // the bill's quantity total picks between the two readings of each doubtful line (only one way may fit)
  if (qtyTotal && ambiguous.length && ambiguous.length <= 8) {
    // rows hold the qty reading (byQty) for each doubtful line; the other reading keeps the printed qty
    const base = rows.reduce((a, r) => a + (wholeQty(r.qty) || 0), 0);
    const printed = (x: { line: number }) => wholeQty(resolved[x.line - 1].qty) || 0;
    const fits: number[] = [];
    for (let m = 0; m < 1 << ambiguous.length; m++) {       // bit set = keep the printed qty, take the cost from the amount
      const t = base + ambiguous.reduce((a, x, k) => a + (m >> k & 1 ? printed(x) - x.byQty : 0), 0);
      if (t === qtyTotal) fits.push(m);
    }
    if (fits.length === 1) {
      ambiguous.forEach((x, k) => {
        const src = resolved[x.line - 1];
        const di = doubts.findIndex(d => d.line === x.line); if (di >= 0) doubts.splice(di, 1);
        const fi = fixes.findIndex(f => f.line === x.line); if (fi >= 0) fixes.splice(fi, 1);
        if (fits[0] >> k & 1) {
          rows[x.line - 1] = { ...rows[x.line - 1], qty: src.qty, cost: rupees(x.byCost) };
          fixes.push({ line: x.line, field: "cost", from: src.cost || "blank", to: rupees(x.byCost), why: `₹${rupees(paise(src.amount)!)} ÷ ${src.qty} pieces = ₹${rupees(x.byCost)} — the bill's Qty total ${qtyTotal} agrees` });
        } else fixes.push({ line: x.line, field: "qty", from: src.qty || "blank", to: String(x.byQty), why: `₹${rupees(paise(src.amount)!)} ÷ ₹${src.cost} = ${x.byQty} pieces — the bill's Qty total ${qtyTotal} agrees` });
      });
    }
  }

  let sum = 0, pieces = 0;
  for (const r of rows) {
    const q = wholeQty(r.qty), c = paise(r.cost);
    if (q) pieces += q;
    if (q && c) sum += q * c;
  }
  const net = paise(netTotal);
  // owner's TIKA/NATH bill, 29 Oct: Total 18,336 · % −1,834 · Amount 16,502 — the lines add up once the discount is off
  const dAmt = paise(String(discount?.amount ?? "").replace(/[-−,\s]/g, "")) || 0, dPct = Number(String(discount?.pct ?? "").replace(/[%\s-]/g, "")) || 0;
  const near = (a: number, b: number) => Math.abs(a - b) <= 100;   // a rupee of rounding
  const less = net === undefined || sum === net ? 0 : dAmt && near(sum - dAmt, net) ? dAmt : dPct > 0 && dPct < 100 && near(Math.round(sum * (1 - dPct / 100)), net) ? sum - net : 0;
  const addsUp = net === undefined ? null : sum === net || !!less || (!!factor && sum * factor === net);
  return { rows, fixes, doubts, sum, net, addsUp, pieces, ...(less ? { less } : {}), ...(factor ? { factor } : {}), ...(qtyTotal ? { qtyTotal } : {}) };
}

/** The one line the owner reads before approving. */
export function checkSummary(c: BillCheck): string {
  const q = c.qtyTotal && c.qtyTotal !== c.pieces ? ` · ⚠ quantities add up to ${c.pieces}, the bill's Qty total is ${c.qtyTotal} (${c.pieces < c.qtyTotal ? c.qtyTotal - c.pieces + " short" : c.pieces - c.qtyTotal + " extra"}) — check the lines` : "";
  return checkLine(c) + q;
}
function checkLine(c: BillCheck): string {
  if (c.factor) return `${c.rows.length} lines · ${c.pieces} pieces as printed · this bill multiplies every rate by ${c.factor} (Amount = ${c.factor} × Qty × Rate): "Multiply ×${c.factor}" is set in Bill costing below${c.doubts.length ? ` · ${c.doubts.length} line${c.doubts.length > 1 ? "s" : ""} to check` : ""}`;
  const total = `₹${(c.sum / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
  if (c.addsUp === true && !c.doubts.length)
    return `${c.rows.length} lines · ${c.pieces} pieces · adds up to ${total}${c.less ? ` − ₹${(c.less / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })} discount = ₹${((c.net || 0) / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}` : ""}, the bill's own total${c.fixes.length ? ` (after ${c.fixes.length} correction${c.fixes.length > 1 ? "s" : ""} shown below)` : ""}`;
  if (c.addsUp === false)
    return `Lines add up to ${total}, but the bill says ₹${((c.net || 0) / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })} (difference ₹${(Math.abs(c.sum - (c.net || 0)) / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}). Check the highlighted lines`;
  return `${c.rows.length} lines · ${c.pieces} pieces · ${total}${c.doubts.length ? ` · ${c.doubts.length} line${c.doubts.length > 1 ? "s" : ""} to check` : " · the bill shows no total to check against"}`;
}

/* ---------------- supplier and bill number ---------------- */

const SHOPWORDS = /\b(JEWELLERS?|JEWELLERY|JEWELERS?|JEW|JEWEL|AND|CO|COMPANY|TRADERS?|ENTERPRISES?|MS|M\/S|SONS?)\b/g;
const supKey = (s: string) => (s || "").toUpperCase().replace(/[.&/,'-]/g, " ").replace(SHOPWORDS, " ").replace(/[^A-Z0-9]/g, "");

/** Find the supplier a bill names, forgiving "Suhag Jew." for "SUHAG JEWELLERS". Never a guess between two. */
export function matchSupplier<T extends { id: string; name: string; vendor_code?: string }>(name: string, suppliers: T[]): T | undefined {
  // the shop's own short codes ("51" for Solanki) are exact or nothing
  const code = name.trim().toUpperCase();
  const byCode = suppliers.filter(s => !!s.vendor_code && s.vendor_code.toUpperCase() === code);
  if (byCode.length === 1) return byCode[0];
  const k = supKey(name);
  if (k.length < 3) return undefined;
  // every supplier the name could mean: the same name, or one a prefix of the other ("SUHAG" / "SUHAGJEW")
  const could = suppliers.filter(s => { const sk = supKey(s.name); return sk === k || (sk.length >= 4 && (sk.startsWith(k) || k.startsWith(sk))); });
  return could.length === 1 ? could[0] : undefined;      // two candidates is a guess, and a wrong supplier owes the wrong money
}

/** Estimate forms carry no bill number. Date + total identifies the bill, so uploading it twice is still caught. */
export function fallbackBillNo(date: string, net?: number) {
  const d = (date || "").trim().replace(/\s+/g, "") || new Date().toLocaleDateString("en-GB");
  return `EST ${d}${net ? ` ₹${net / 100}` : ""}`;
}
