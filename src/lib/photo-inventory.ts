import { db, type Bill, type Location, type Movement, type Product } from "./db";
import { inStore } from "./scope";
import { isEstimate } from "./privacy";

export const galleryRate = (p: Product) => p.rate || p.wholesale_rate || 0;
const normalize = (value?: string) => (value || "").trim().toUpperCase();
export const galleryItem = (item: string) => /^N[.\s-]*SETS?$/.test(normalize(item)) ? "NECKLACE SET" : normalize(item);
export const galleryMaterial = (value?: string) => /^(A\.?\s*D\.?|AMERICAN DIAMOND)$/.test(normalize(value)) ? "AD" : normalize(value);
export const recentSalesSince = () => new Date(Date.now() - 30 * 86_400_000).toISOString();

export function matchesGalleryProduct(p: Product, filters: { search: string; item: string; material: string; min: number | null; max: number | null }) {
  const item = galleryItem(p.item);
  const material = galleryMaterial(p.material);
  const category = galleryMaterial(p.category);
  const rate = galleryRate(p);
  const searchable = normalize([p.item, item, material, category, p.collection, p.style, p.model, p.code, p.color, p.notes].filter(Boolean).join(" "));
  return (!filters.item || filters.item === item)
    && (!filters.material || (filters.material === material || filters.material === category))
    && (filters.min === null || (rate > 0 && rate >= filters.min))
    && (filters.max === null || (rate > 0 && rate <= filters.max))
    && normalize(filters.search).split(/\s+/).every(term => searchable.includes(term));
}

export async function galleryStock(store: string, floor = "") {
  const locations = await db.locations.filter(l => !l.deleted && l.kind !== "bucket" && inStore(l, store)).toArray();
  const floors = [...new Set(locations.map(l => l.floor || "unassigned"))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const matching = floor ? locations.filter(l => (l.floor || "unassigned") === floor) : locations;
  const cells = await db.stock.where("loc_id").anyOf(matching.map(l => l.id)).toArray();
  const totals = new Map<string, number>();
  for (const c of cells) totals.set(c.product_id, (totals.get(c.product_id) || 0) + c.qty);
  return { floors, totals };
}

async function visibleSales(moves: Movement[], store: string, estimates: boolean) {
  const ids = [...new Set(moves.map(m => m.ref_bill).filter((id): id is string => !!id))];
  const bills = new Map((await db.bills.bulkGet(ids)).filter((b): b is Bill => !!b).map(b => [b.id, b]));
  const completedIds = [...new Set([...bills.values()].map(b => b.converted_to || b.merged_into).filter((id): id is string => !!id))];
  const completed = new Map((await db.bills.bulkGet(completedIds)).filter((b): b is Bill => !!b).map(b => [b.id, b]));
  return moves.flatMap(move => {
    let bill = move.ref_bill ? bills.get(move.ref_bill) : undefined;
    if (bill?.converted_to || bill?.merged_into) bill = completed.get(bill.converted_to || bill.merged_into!);
    if (bill && (bill.deleted || !inStore(bill, store) || bill.status !== "final" || (!estimates && isEstimate(bill)))) return [];
    if (!bill && (move.ref_bill || (!estimates && /^EST\//i.test(move.note)))) return [];
    return [{ move, bill }];
  });
}

export async function gallerySales(store: string, estimates: boolean) {
  const moves = await db.movements.where("at").aboveOrEqual(recentSalesSince())
    .filter(m => m.kind === "sale" && !m.deleted && inStore(m, store)).toArray();
  const totals = new Map<string, number>();
  for (const { move } of await visibleSales(moves, store, estimates)) totals.set(move.product_id, (totals.get(move.product_id) || 0) + move.qty);
  return totals;
}

export async function photoItemHistory(product: Product, store: string, showSales: boolean, estimates: boolean) {
  const [locations, cells, moves] = await Promise.all([
    db.locations.filter(l => !l.deleted && inStore(l, store)).toArray(),
    db.stock.where("product_id").equals(product.id).toArray(),
    db.movements.where("product_id").equals(product.id).filter(m => !m.deleted && inStore(m, store)).reverse().sortBy("at"),
  ]);
  const locationMap = new Map(locations.map(l => [l.id, l]));
  const stock = cells.flatMap(c => {
    const location = locationMap.get(c.loc_id);
    return location && location.kind !== "bucket" && c.qty !== 0 ? [{ location, qty: c.qty }] : [];
  });
  const receipts = moves.filter(m => m.kind === "intake");
  const purchaseIds = [...new Set(receipts.map(m => m.ref_bill).filter((id): id is string => !!id))];
  const purchases = new Map((await db.purchases.bulkGet(purchaseIds)).flatMap(p => p && !p.deleted && inStore(p, store) ? [[p.id, p] as const] : []));
  const sale = showSales ? await visibleSales(moves.filter(m => m.kind === "sale"), store, estimates) : [];
  const receiptLines = receipts.filter(m => !m.ref_bill || !purchases.has(m.ref_bill)).map(m => ({
    key: m.id, qty: m.qty, at: m.at, vendor: m.person_type === "supplier" ? m.person_name : "", cost: 0, location: locationMap.get(m.to_loc || ""),
  }));
  for (const [id, p] of purchases) {
    const move = receipts.find(m => m.ref_bill === id)!;
    for (const line of p.items.filter(line => line.product_id === product.id)) receiptLines.push({
      key: id + line.id, qty: line.qty, at: move.at,
      vendor: p.supplier_name || line.intake_vendor || "",
      cost: line.cost, location: locationMap.get(move.to_loc || p.loc_id),
    });
  }
  const sold = sale.map(({ move, bill }) => {
    const rates = [...new Set(bill?.items.filter(line => line.product_id === product.id).map(line => line.rate) || [])].sort((a, b) => a - b);
    return { key: move.id, qty: move.qty, at: move.at, rates };
  });
  return {
    stock,
    received: receiptLines.sort((a, b) => b.at.localeCompare(a.at)),
    sold,
    soldRecently: sold.filter(row => row.at >= recentSalesSince()).reduce((n, row) => n + row.qty, 0),
  };
}

export const displayFloor = (floor?: Location["floor"]) => !floor || floor === "unassigned" ? "Unassigned" : floor === "G" ? "Ground floor" : floor === "GD" ? "Godown" : "Floor " + floor;
