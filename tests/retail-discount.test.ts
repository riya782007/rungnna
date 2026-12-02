import "fake-indexeddb/auto";
import { beforeEach, expect, it } from "vitest";
import { db } from "../src/lib/db";
import { DEFAULT_SHOP, newBill, newParty, saveRetailDiscount, voidBill } from "../src/lib/billing";
import { MAIN_STORE, setScope } from "../src/lib/scope";
import { ledger, receive } from "../src/lib/ledger";
import { reportData } from "../src/lib/reports";
import { tallyXml } from "../src/lib/tally";

beforeEach(async () => {
  setScope(MAIN_STORE, "owner");
  await Promise.all(db.tables.map(table => table.clear()));
});

const sale = () => ({
  ...newBill("owner", DEFAULT_SHOP, "gst"),
  status: "final" as const, no: "RJ/260001", price_level: "retail" as const,
  gross: 10000, net: 10300, gst: 300, paid: 10300, payments: [{ mode: "cash" as const, amount: 10300 }],
});

it("records a refund and preserves the printed invoice and stock", async () => {
  const source = sale();
  await db.bills.put(source);
  const credit = await saveRetailDiscount(source.id, 2500, "Agreed at counter", DEFAULT_SHOP, "owner", "cash");
  expect(credit).toMatchObject({ status: "final", bill_type: "return", src_type: "gst", net: 2500, paid: 2500, gst: 0, total_qty: 0, return_of: source.id });
  expect((await db.bills.get(source.id))).toEqual(source);
  expect(await db.movements.count()).toBe(0);
  expect(await db.products.count()).toBe(0);
  const report = tallyXml({ bills: [source, credit], receipts: [], vouchers: [], purchases: [], parties: [] });
  expect(report.xml).toContain(credit.no + "-R1");
  await voidBill(credit, "Correction", "Owner");
  expect(await db.movements.count()).toBe(0);
});

it("rejects account credits for walk-ins and serializes the remaining credit limit", async () => {
  const source = sale();
  await db.bills.put(source);
  await expect(saveRetailDiscount(source.id, 100, "Discount", DEFAULT_SHOP, "owner")).rejects.toThrow("walk-in");
  const attempts = await Promise.allSettled([1, 2].map(() => saveRetailDiscount(source.id, 6000, "Discount", DEFAULT_SHOP, "owner", "upi")));
  expect(attempts.filter(r => r.status === "fulfilled")).toHaveLength(1);
  expect(await db.bills.count()).toBe(2);
});


it("applies account credits to receipts and excludes commercial credits from GST reporting", async () => {
  const party = newParty("Tushar");
  await db.parties.put(party);
  const source = { ...sale(), party_id: party.id, party_name: party.name, paid: 0, payments: [] };
  await db.bills.put(source);
  await saveRetailDiscount(source.id, 2300, "Discount", DEFAULT_SHOP, "owner");
  expect((await ledger(party)).balance).toBe(8000);
  const receipt = await receive(party, 9000, "cash", "", "owner");
  expect(receipt.allocations[0].amount).toBe(8000);
  expect(receipt.unallocated).toBe(1000);
  const report = await reportData({ from: "2000-01-01", to: "2099-12-31" });
  expect(report.gstr.reduce((n, r) => n + r.credit_notes, 0)).toBe(0);
  expect(report.pl).toContainEqual({ name: "Post-sale discounts", amount: -2300 });
  await expect(voidBill(source, "Correction", "Owner")).rejects.toThrow("linked discount credit note");
});
