import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db, now } from "../src/lib/db";
import { newParty } from "../src/lib/billing";
import { blankProduct } from "../src/lib/products";
import { MAIN_STORE, setScope } from "../src/lib/scope";
import { packsToPieces, piecesInPack, repricePhotoRows, preparePhotoRows, savePhotoPurchase, validatePhotoRows, labelCountFor, type PhotoRow } from "../src/lib/purchase-photo";
import { purchaseLabelJobs } from "../src/lib/purchase-labels";
import { DEFAULT_RULE, type PricingRule } from "../src/lib/pricing";

/* Owner, 5 Dec (voice notes, video, photo of the Juri Delhi bill TF0195OR12260001): "Pack (12 Pcs)", Quantity 13,
   Rate 414, Total 5382 — 27 lines like it. */
const line = (sr: string, style: string, qty: string, cost: string): PhotoRow =>
  ({ item: "HAIR CLUTCHER", style, color: "", unit: "PACK", hsn: "", qty, cost, billCost: cost, rate: "", pack: "12", sr });
const bill = [line("1", "T312407927", "13", "414"), line("2", "T312407831", "18", "284"), line("3", "T312407944", "10", "234")];
const rule124: PricingRule = { ...DEFAULT_RULE, margin: { mode: "percent", percent: 124, factor: 0, round_to: 1, round_dir: "up" } };   // his screen: +124% · round ₹1 up
const priced = (rows: PhotoRow[]) => repricePhotoRows(packsToPieces(rows).rows, rule124).rows;

beforeEach(async () => {
  await Promise.all(db.tables.map(t => t.clear())); setScope(MAIN_STORE, "owner");
  await db.parties.put({ ...newParty("JURI DELHI"), id: "supplier", kind: "supplier" });
  await db.locations.put({ id: "rack", store_id: MAIN_STORE, floor: "1", rack: "1", box: "", kind: "rack", code: "F1-R01", name: "", updated_at: now() });
});

describe("a supplier bill counted in packs of 12", () => {
  it("knows the pieces in a pack from the unit, the pack column or a dozen", () => {
    expect(piecesInPack({ unit: "PACK", pack: "12" })).toBe(12);
    expect(piecesInPack({ unit: "Pack (12 Pcs)", pack: "" })).toBe(12);
    expect(piecesInPack({ unit: "DOZEN", pack: "" })).toBe(12);
    expect(piecesInPack({ unit: "BOX", pack: "6" })).toBe(6);
    expect(piecesInPack({ unit: "PCS", pack: "12" })).toBe(0);    // pieces in boxes of 12: already pieces
    expect(piecesInPack({ unit: "PACK", pack: "" })).toBe(0);     // pack size unknown: left for the owner
  });
  it("turns 13 packs at ₹414 into 156 pieces at ₹34.50, keeping the line total, with 13 stickers", () => {
    const { rows, changed } = packsToPieces(bill);
    expect(changed).toBe(3);
    expect(rows[0]).toMatchObject({ unit: "PCS", qty: "156", cost: "34.5", billCost: "34.5", pack: "12", stickers: "" });
    expect(rows[1]).toMatchObject({ qty: "216", cost: "23.67" });
    for (const [i, r] of rows.entries()) expect(Math.abs(Number(r.qty) * Number(r.cost) - Number(bill[i].qty) * Number(bill[i].cost))).toBeLessThan(1);
    expect(labelCountFor(validatePhotoRows(repricePhotoRows(rows, rule124).rows))).toBe(13 + 18 + 10);   // one sticker per pack, not "1+1"
    expect(packsToPieces(rows).changed).toBe(0);                          // pressing it twice changes nothing
  });
  it("prices every line that has a cost — +124% on ₹234 a pack is ₹524.16 a pack, ₹43.68 a piece → ₹44", () => {
    const asPacks = repricePhotoRows(bill, rule124);
    expect(asPacks.priced).toBe(3);                                       // was "0 lines priced"
    const pieces = repricePhotoRows(packsToPieces(bill).rows, rule124);
    expect(pieces.rows[2].rate).toBe("44.00");                            // 19.50 × 2.24 = 43.68, even rate up
    expect(pieces.rows[0].rate).toBe("78.00");                            // 34.50 × 2.24 = 77.28 → 78, as he typed by hand
  });
  it("saves 156 pieces in stock and prints 13 X12 stickers", async () => {
    const ready = await preparePhotoRows(priced([bill[0]]), "supplier", "1");
    const saved = await savePhotoPurchase(ready, { by: "o", rack: "rack", supplierId: "supplier", billNo: "TF0195OR12260001", note: "" });
    expect((await db.stock.toArray())[0].qty).toBe(156);
    expect(purchaseLabelJobs(saved, await db.products.toArray())).toMatchObject([{ qtyOnLabel: 12, copies: 13 }]);
  });
  it("an article first saved in PACK with no stock takes PCS instead of refusing the whole bill", async () => {
    await db.products.put({ ...blankProduct("o"), id: "old", vendor_id: "supplier", item: "HAIR CLUTCHER", type: "PACK", style: "T312407927", model: "T312407927", color: "" });
    const ready = await preparePhotoRows(priced([bill[0]]), "supplier", "1");
    await savePhotoPurchase(ready, { by: "o", rack: "rack", supplierId: "supplier", billNo: "B2", note: "" });
    expect((await db.products.get("old"))?.type).toBe("PCS");
  });
  it("an article already in stock in another unit never stops the bill: it saves, keeps its unit, and adds the stock", async () => {
    await db.products.put({ ...blankProduct("o"), id: "old", vendor_id: "supplier", item: "HAIR CLUTCHER", type: "PACKET", style: "T312407927", model: "T312407927", color: "" });
    await db.stock.put({ key: "old|rack", product_id: "old", loc_id: "rack", qty: 5 } as any);
    const ready = await preparePhotoRows(priced([bill[0]]), "supplier", "1");
    const saved = await savePhotoPurchase(ready, { by: "o", rack: "rack", supplierId: "supplier", billNo: "B3", note: "" });
    expect((await db.products.get("old"))?.type).toBe("PACKET");
    expect((await db.stock.where("product_id").equals("old").toArray()).reduce((n, c) => n + c.qty, 0)).toBe(5 + 156);
    expect(purchaseLabelJobs(saved, await db.products.toArray())).toMatchObject([{ qtyOnLabel: 12, copies: 13 }]);
  });
});
