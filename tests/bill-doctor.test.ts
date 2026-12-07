import { describe, expect, it } from "vitest";
import { repairRows, splitForSave, billCheck, applyBillCheck, packsToPieces, repricePhotoRows, labelCountFor, validatePhotoRows, type PhotoRow } from "../src/lib/purchase-photo";
import { DEFAULT_RULE, type PricingRule } from "../src/lib/pricing";

/* Owner, 5–7 Dec: Juri Delhi bill TF0195OR12260001, 27 lines, "Pack (12 Pcs)", supplier total ₹92,032.
   [quantity in packs, rate per pack] exactly as printed. */
const BILL: [number, number][] = [[13,414],[18,284],[7,358],[22,288],[6,288],[25,254],[23,334],[5,334],[17,268],[33,268],[12,514],[10,468],[16,358],[7,358],[4,584],[4,534],[4,474],[2,498],[3,448],[3,568],[2,434],[10,178],[2,854],[2,748],[10,254],[5,328],[10,234]];
const rule: PricingRule = { ...DEFAULT_RULE, margin: { mode: "percent", percent: 124, factor: 0, round_to: 1, round_dir: "up" } };
const row = (i: number, o: Partial<PhotoRow>): PhotoRow => ({ item: "HAIR CLUTCHER", style: "T3124" + String(i).padStart(5, "0"), color: "", unit: "PCS", hsn: "", qty: "", cost: "", rate: "", pack: "12", sr: String(i + 1), ...o });

describe("bill doctor — one tap for all lines, one line never stops the bill", () => {
  it("the printed bill adds up to the supplier's total", () => {
    expect(BILL.reduce((n, [q, r]) => n + q * r, 0)).toBe(92032);
  });
  it("his 7 Dec draft (qty in packs, cost per piece): the bill check names it and one tap fixes all 27 lines", () => {
    const draft = BILL.map(([q, r], i) => row(i, { qty: String(q), cost: String(Math.round((r / 12) * 100) / 100) }));
    const c = billCheck(draft, "92032");
    expect(c).toMatchObject({ kind: "qty-in-packs", pack: 12, lines: 27 });
    expect(Math.round(c!.goods)).toBe(7669);                                  // ≈ the ₹7,654 on his screen
    const fixed = repricePhotoRows(applyBillCheck(draft, c!), rule).rows;
    expect(fixed[0]).toMatchObject({ qty: "156", rate: "78.00" });
    expect(billCheck(fixed, "92032")?.kind).toBe("ok");
    expect(labelCountFor(validatePhotoRows(fixed))).toBe(275);               // one sticker per pack of 12
  });
  it("costs typed per pack with quantities in pieces: one tap divides all of them", () => {
    const draft = BILL.map(([q, r], i) => row(i, { qty: String(q * 12), cost: String(r) }));
    const c = billCheck(draft, "92,032");
    expect(c).toMatchObject({ kind: "cost-per-pack", pack: 12, lines: 27 });
    expect(billCheck(applyBillCheck(draft, c!), "92032")?.kind).toBe("ok");
  });
  it("a bill read the new way (packs → pieces) already matches", () => {
    const read = packsToPieces(BILL.map(([q, r], i) => row(i, { unit: "PACK", qty: String(q), cost: String(r) }))).rows;
    expect(billCheck(read, "92032")?.kind).toBe("ok");
  });
  it("repairs every line at once: ₹ and commas, double dots, bad HSN, non-numeric old code, unclear unit", () => {
    const { rows, fixes } = repairRows([row(0, { qty: "1,200", cost: "₹34..50", rate: "78", hsn: "71A", item_code: "AB", unit: "PCS." }), row(1, { qty: "12.0", cost: "20", rate: "46", unit: "pair" })]);
    expect(rows[0]).toMatchObject({ qty: "1200", cost: "34.50", hsn: "", item_code: undefined, unit: "PCS" });
    expect(rows[1]).toMatchObject({ qty: "12", unit: "PAIR" });
    expect(fixes.length).toBeGreaterThan(2);
    expect(() => validatePhotoRows(rows)).not.toThrow();
  });
  it("a line that still cannot be saved waits with its reason; all the others save", () => {
    const rows = [row(0, { qty: "12", cost: "20", rate: "46" }), row(1, { style: "", qty: "12", cost: "20", rate: "46" }), row(2, { qty: "24", cost: "30", rate: "68" })];
    const { ok, held } = splitForSave(rows);
    expect(ok.map(r => r.sr)).toEqual(["1", "3"]);
    expect(held).toHaveLength(1);
    expect(held[0].why).toMatch(/article\/style/);
  });
  it("a typo in the supplier total never blocks: no check, nothing stopped", () => {
    expect(billCheck([row(0, { qty: "12", cost: "20" })], "abc")).toBeNull();
  });
});
