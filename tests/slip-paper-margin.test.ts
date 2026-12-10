import { describe, expect, it } from "vitest";
import { slipLines, billJob, escpos } from "../src/lib/escpos";
import { newBill, fixLine, totals, DEFAULT_SHOP } from "../src/lib/billing";
import { DEFAULT_RULE, marginPct, withMargin, priceFromCost } from "../src/lib/pricing";
import type { BillLine } from "../src/lib/db";

const shop = { ...DEFAULT_SHOP, name: "RUNGNNA JEWELLERY & CO" };
const line = (i: number): BillLine => fixLine({ id: "l" + i, product_id: "p" + i, code: "", item: "N SET", type: "PCS", style: "K" + i, color: "", box_no: 1, pack: 1, pkts: 0, qty: 1, rate: 4500, disc: "", amount: 0 });
const bill = (level: "retail" | "wholesale") => totals({ ...newBill("o", shop, "estimate"), no: "EST/26/0639", status: "final" as const, price_level: level, party_name: "POOJA", items: [line(1), line(2)] }, "Delhi", "");
const cuts = (d: Uint8Array) => { let n = 0; for (let i = 0; i < d.length - 1; i++) if (d[i] === 0x1d && d[i + 1] === 0x56) n++; return n; };
const text = (d: Uint8Array) => String.fromCharCode(...d);

describe("billing counter slip (owner, 8 Dec)", () => {
  it("says BILLING COUNTER and retail or wholesale", () => {
    const r = slipLines(bill("retail"), shop, { kind: "cash" }).map(l => l.t).join("\n");
    expect(r).toContain("BILLING COUNTER"); expect(r).not.toContain("CASH COUNTER");
    expect(slipLines(bill("retail"), shop, { kind: "cash" })[0].t).toMatch(/^RJ RTL\s+BILLING COUNTER$/);   // 10 Dec: RTL / WHL on the top line
    expect(slipLines(bill("wholesale"), shop, { kind: "cash" })[0].t).toMatch(/^RJ WHL\s+BILLING COUNTER$/);
    expect(r).not.toContain("RETAIL");
  });
  it("joined: the slip is on the bill's paper below a tear line — one cut less", () => {
    const b = bill("wholesale"), slips = [{ kind: "tag" as const, n: 1 }, { kind: "cash" as const }];
    const sep = billJob(b, shop, { width: 80, feedMm: 25, cut: "partial", slips });
    const joined = billJob(b, shop, { width: 80, feedMm: 25, cut: "partial", slips, joinCash: true });
    expect(cuts(sep)).toBe(3); expect(cuts(joined)).toBe(2);
    const t = text(joined);
    expect(t).toContain("tear here"); expect(t).toContain("BILLING COUNTER");
    expect(t.indexOf("BILLING COUNTER")).toBeLessThan(t.indexOf("BAG TAG"));   // slip first, on the bill's paper; then the bag tag
  });
});

describe("margin % on the printing screens (owner, 7 + 9 Dec)", () => {
  it("reads the shop rule as a % and prices a whole bill at another %", () => {
    const rule = { ...DEFAULT_RULE, margin: { ...DEFAULT_RULE.margin, mode: "percent" as const, percent: 124, round_to: 1 as const, round_dir: "up" as const } };
    expect(marginPct(rule)).toBe(124);
    expect(marginPct({ ...rule, margin: { ...rule.margin, mode: "multiply", factor: 2.5 } })).toBe(150);
    expect(withMargin(rule, "")).toBe(rule); expect(withMargin(rule, 124)).toBe(rule);
    const r100 = withMargin(rule, "100");
    expect(marginPct(r100)).toBe(100); expect(r100.code).toEqual(rule.code);
    expect(priceFromCost(10000, r100).rate).toBe(20000);          // ₹100 cost at +100% → ₹200
    expect(priceFromCost(10000, rule).rate).toBeGreaterThan(22300); // +124% → ₹224
  });
});

import { checkBill, checkSummary } from "../src/lib/billCheck";
import { linesFromText } from "../src/lib/purchase-photo";
describe("owner, 10 Dec: line 21 F DOKIYA 262 — 12 × ₹53 read as 4 × ₹159", () => {
  const L = (sr: string, qty: string, cost: string, amount: string) => ({ sr, item: "F DOKIYA", style: sr, color: "", unit: "PCS", hsn: "", qty, pack: "", stickers: "", cost, rate: "", amount }) as any;
  const page = [L("20", "12", "98", "1176"), L("21", "12", "159", "636"), L("22", "4", "420", "1680")];
  it("both readings make ₹636: flagged on the line, never silent", () => {
    const c = checkBill(page);
    expect(c.doubts.map(d => d.line)).toEqual([2]);
    expect(c.doubts[0].why).toMatch(/4 pcs × ₹159 or 12 pcs × ₹53/);
  });
  it("the bill's Qty total settles it: 12 pieces at ₹53", () => {
    const c = checkBill(page, undefined, undefined, "28");
    expect(c.rows[1].qty).toBe("12"); expect(c.rows[1].cost).toBe("53"); expect(c.doubts).toEqual([]);
    expect(c.pieces).toBe(28);
  });
  it("a Qty total that does not match is said in the summary", () => {
    expect(checkSummary(checkBill([L("1", "12", "98", "1176")], undefined, undefined, "20"))).toMatch(/Qty total is 20 \(8 short\)/);
  });
});
describe("owner, 10 Dec: tick lines by typing 1-15", () => {
  const rows = Array.from({ length: 33 }, (_, i) => ({ review_id: "r" + i, sr: String(i + 1) }));
  it("ranges and single numbers, by the bill's Sr.", () => {
    expect(linesFromText("1-15", rows)).toHaveLength(15);
    expect(linesFromText("15 to 20, 33", rows)).toEqual(["r14", "r15", "r16", "r17", "r18", "r19", "r32"]);
    expect(linesFromText("abc", rows)).toBeNull();
    expect(linesFromText("18-20", rows.slice(17).map(r => r))).toEqual(["r17", "r18", "r19"]);
  });
});

describe("owner, 10 Dec: cut the slip off below the bill, no blank paper", () => {
  it("with the cutter gap measured, the cut is sent mid-slip, exactly when the space under the bill reaches the cutter", () => {
    const J = (n: number) => [0x1b, 0x4a, n];
    const d = Array.from(escpos([{ t: "BILL" }], { feedMm: 25, cut: "partial", cutAheadMm: 10, tail: [{ t: "S1" }, { t: "S2" }, { t: "S3" }] }));
    const at = (seq: number[], from = 0) => { for (let i = from; i <= d.length - seq.length; i++) if (seq.every((x, k) => d[i + k] === x)) return i; return -1; };
    const bill = at([66, 73, 76, 76, 0x0a]);
    // 3 mm under the bill (the cut line), 3 mm more, S1 (30 dots) = 54; S2 would pass 80 → feed 26 and cut, then S2
    const s1 = at([83, 49, 0x0a]), s2 = at([83, 50, 0x0a]), cut = at([0x1d, 0x56, 1]);
    expect(at([...J(24), ...J(24)], bill)).toBeGreaterThan(bill);
    expect(s1).toBeGreaterThan(bill);
    expect(at([...J(26), 0x1d, 0x56, 1], s1)).toBe(cut - 3);
    expect(cut).toBeLessThan(s2);
    expect(at([0x1d, 0x56, 1], cut + 1)).toBeGreaterThan(s2);     // and the final cut after the slip
  });
  it("in a bill job: no tear line, two cuts, and the end clears the cutter", () => {
    const d = billJob(bill("wholesale"), shop, { width: 80, feedMm: 25, cut: "partial", slips: [{ kind: "cash" }], joinCash: true, cutterGapMm: 44 });
    expect(text(d)).not.toContain("tear here"); expect(cuts(d)).toBe(2);
  });
  it("without a measured gap the tear line stays", () => {
    const t = text(billJob(bill("retail"), shop, { width: 80, feedMm: 25, cut: "partial", slips: [{ kind: "cash" }], joinCash: true }));
    expect(t).toContain("tear here");
  });
});
