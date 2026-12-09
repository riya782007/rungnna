import { describe, expect, it } from "vitest";
import { slipLines, billJob } from "../src/lib/escpos";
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
    expect(r).toContain("BILLING COUNTER"); expect(r).not.toContain("CASH COUNTER"); expect(r).toContain("RETAIL");
    expect(slipLines(bill("wholesale"), shop, { kind: "cash" }).map(l => l.t).join("\n")).toContain("WHOLESALE");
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
