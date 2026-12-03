import "fake-indexeddb/auto";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

/* Owner, 3 Dec (voice): a PIN or role changed in People & Safety "does not update". A shop device the cloud no
   longer counts as the shop's had every change refused silently; now it is told to type the entry code again. */
const cloud = vi.hoisted(() => ({ member: true, upserts: [] as any[], refuse: false }));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({
  auth: { getSession: async () => ({ data: { session: { user: { id: "anon-1", is_anonymous: true } } } }) },
  rpc: async (name: string) => ({ data: name === "rj_member" ? cloud.member : false, error: null }),
  storage: { from: () => ({ upload: async () => ({ error: null }) }) },
  from: () => {
    const q: any = {
      select: () => q, not: () => q, gt: () => q, or: () => q, order: () => q, eq: () => q,
      limit: async () => ({ data: [], error: null }),
      upsert: async (rows: any[]) => cloud.refuse ? { error: { message: "new row violates row-level security policy" } } : (cloud.upserts.push(...rows), { error: null }),
    };
    return q;
  },
}) }));
import { db, getSetting, put, setSetting } from "../src/lib/db";
import { MAIN_STORE, setScope } from "../src/lib/scope";
import { onSync, resetClient, syncNow, ENTRY_CODE_NEEDED, type SyncState } from "../src/lib/sync";

beforeEach(async () => {
  await Promise.all(db.tables.map(t => t.clear()));
  setScope(MAIN_STORE, "owner"); resetClient();
  cloud.member = true; cloud.upserts = []; cloud.refuse = false;
  vi.stubGlobal("navigator", { onLine: true });
  await setSetting("cloud", { url: "https://shop.supabase.co", key: "anon-test" });
  await setSetting("company_binding", { store: MAIN_STORE, master: false });
});
afterEach(() => vi.unstubAllGlobals());

describe("a shop device the cloud no longer counts as the shop's", () => {
  it("asks for the entry code instead of silently keeping a new PIN on this device only", async () => {
    cloud.member = false;
    await put("staff", { id: "raj", name: "RAJ", role: "salesman", pin: "4321", active: 1 } as any);
    let last: SyncState | undefined; const stop = onSync(s => { last = s; });
    await syncNow();
    (stop as any)?.();
    expect(last?.error).toBe(ENTRY_CODE_NEEDED);
    expect(await getSetting("company_binding", "x")).toBeNull();
    expect(cloud.upserts).toEqual([]);
    expect(await db.outbox.where("table").equals("staff").count()).toBe(1);   // kept, sent after the code is typed
  });
  it("sends the new PIN when the cloud still counts it", async () => {
    await put("staff", { id: "raj", name: "RAJ", role: "salesman", pin: "4321", active: 1 } as any);
    await syncNow();
    expect(cloud.upserts.find(r => r.id === "raj")?.pin).toBe("4321");
    expect(await db.outbox.count()).toBe(0);
  });
});
