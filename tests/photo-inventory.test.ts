import "fake-indexeddb/auto";
import { beforeEach, expect, it } from "vitest";
import { db, now } from "../src/lib/db";
import { blankProduct } from "../src/lib/products";
import { MAIN_STORE, setScope } from "../src/lib/scope";
import { gallerySales, galleryStock, matchesGalleryProduct, photoItemHistory } from "../src/lib/photo-inventory";
import { createDesign } from "../src/lib/inventory";
import { DEFAULT_SHOP, finalize, lineFrom, newBill, voidBill } from "../src/lib/billing";

beforeEach(async () => {
  await Promise.all(db.tables.map(table => table.clear()));
  setScope(MAIN_STORE, "owner");
  const base = { rack: "1", box: "", kind: "rack" as const, name: "", updated_at: now() };
  await db.locations.bulkPut([
    { ...base, id: "floor1", floor: "1", code: "F1-R01", store_id: MAIN_STORE },
    { ...base, id: "floor2", floor: "2", code: "F2-R01", store_id: MAIN_STORE },
    { ...base, id: "other", floor: "1", code: "OTHER/F1-R01", store_id: "other-company" },
  ]);
});

it("matches legacy necklace and AD category names with a per-unit rate range", () => {
  const p = { ...blankProduct("o"), item: "N SET", material: "Brass", category: "American Diamond", rate: 22500 };
  const filters = { search: "necklace ad", item: "NECKLACE SET", material: "AD", min: 20000, max: 25000 };
  expect(matchesGalleryProduct(p, filters)).toBe(true);
  expect(matchesGalleryProduct(p, { ...filters, max: 20000 })).toBe(false);
  expect(matchesGalleryProduct(p, { ...filters, material: "SILVER" })).toBe(false);
});

it("shows only current-company floor stock and keeps original vendor and cost in history", async () => {
  const result = await createDesign({
    item: "TOPS", style: "A1", type: "PAIR", rack: "floor1", pack: 1, cost: 5500, rate: 10000, by: "o",
    vendor_name: "VENDOR A", variants: [{ color: "", size: "", qty: 10 }],
  });
  const p = result.products[0];
  await db.stock.bulkPut([{ key: p.id + "|floor2", product_id: p.id, loc_id: "floor2", qty: 3 }, { key: p.id + "|other", product_id: p.id, loc_id: "other", qty: 80 }]);
  expect((await galleryStock(MAIN_STORE, "1")).totals.get(p.id)).toBe(10);
  expect((await galleryStock(MAIN_STORE)).totals.get(p.id)).toBe(13);
  const sold = await finalize({ ...newBill("o", DEFAULT_SHOP, "gst"), items: [lineFrom(p)] }, "");
  const history = await photoItemHistory({ ...p, vendor_name: "OTHER VENDOR", cost: 9200 }, MAIN_STORE, true, false);
  expect(history.received[0]).toMatchObject({ vendor: "VENDOR A", cost: 5500, qty: 10 });
  expect(history.sold[0]).toMatchObject({ qty: 1, rates: [p.rate] });
  expect((await gallerySales(MAIN_STORE, false)).get(p.id)).toBe(1);
  await voidBill(sold, "Cancelled", "o");
  expect((await gallerySales(MAIN_STORE, false)).get(p.id)).toBeUndefined();
});
