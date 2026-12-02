import type { Bill } from "./db";

/* Owner, 2 Dec 19:28 + 19:34 (voice): "in the evening I want to see the collection split — how much retail, how much
   wholesale" and "in the bill register, show retail / wholesale, how the bill was made". Dealer-rate bills count as
   wholesale; only bills made at the retail rate are retail. */
export const saleLevel = (b: Pick<Bill, "price_level">): "retail" | "wholesale" => b.price_level === "retail" ? "retail" : "wholesale";
/* Owner, 2 Dec 19:30 (voice): "when I open a bill in the register, to see the next one I have to go back — if the
   side arrow showed the next bill it would be very good". The list remembers the bills it showed, in order, so the
   open bill can step to its neighbours with ← → (or the buttons). */
export const NAV_KEY = "rj_bill_nav";
export const rememberNav = (ids: string[]) => { try { sessionStorage.setItem(NAV_KEY, JSON.stringify(ids)); } catch { /* private mode */ } };
export function neighbours(ids: string[], id: string): { older?: string; newer?: string } {
  const i = ids.indexOf(id); if (i < 0) return {};
  return { newer: i > 0 ? ids[i - 1] : undefined, older: i < ids.length - 1 ? ids[i + 1] : undefined };   // the list is newest first
}
