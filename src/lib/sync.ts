import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { apiUrl } from "./platform";
import { db, getSetting, setSetting, rebuildStock, now, put } from "./db";
import { rfidDefaults } from "./rfid";
import { ownerOnly } from "./scope";
import { COLUMNS } from "./columns";
import { cloudSyncEnabled, assertCloudSyncEnabled } from "./cloudMode";

/* Local-first sync.
   - Every save goes to IndexedDB + an outbox row, so the shop never waits on the internet.
   - When online, the outbox is pushed (upsert by id) and newer rows are pulled per table.
   - Conflicts: last write wins by updated_at for master data; movements are append-only,
     so two phones recording at the same time can never overwrite each other. */

const TABLES = ["stores", "config", "staff", "locations", "parties", "products", "movements", "bills", "receipts", "purchases", "purchase_returns", "vouchers", "fiscal_year_closes", "voice_notes", "store_transfers", "bank_lines", "import_batches", "dealers", "trade_orders"] as const;
const PHOTO_TABLES = ["products", "movements", "bills", "parties", "purchases"];
type T = (typeof TABLES)[number];

export type SyncState = { status: "local" | "idle" | "syncing" | "error" | "offline"; pending: number; last?: string; error?: string; user?: string; cloudEnabled?: boolean; visitorSync?: boolean };
let state: SyncState = { status: "local", pending: 0 };
const subs = new Set<(s: SyncState) => void>();
const emit = (p: Partial<SyncState>) => { state = { ...state, ...p }; subs.forEach(f => f(state)); };
export const onSync = (f: (s: SyncState) => void) => { subs.add(f); f(state); return () => { subs.delete(f); }; };

let client: SupabaseClient | null = null;

export async function cloudConfig(): Promise<{ url: string; key: string } | null> {
  const env = { url: import.meta.env.VITE_SUPABASE_URL as string, key: import.meta.env.VITE_SUPABASE_ANON_KEY as string };
  if (env.url && env.key) return env;
  const s = await getSetting<{ url: string; key: string } | null>("cloud", null);
  return s && s.url && s.key ? s : null;
}

export async function sb(): Promise<SupabaseClient | null> {
  if (client) return client;
  const c = await cloudConfig();
  if (!c) return null;
  client = createClient(c.url, c.key, { auth: { persistSession: true, storageKey: "rj_auth" } });
  return client;
}
export function resetClient() { client = null; }

/* Supabase's own words, turned into what to actually do. Each of these was hit for real. */
export function authHelp(msg: string): string {
  const m = msg || "";
  if (/email address .* is invalid|email_address_invalid/i.test(m))
    return "Supabase refused that email: it can't receive mail. Use a real address you can open, such as the owner's Gmail.";
  if (/rate limit|over_email_send_rate_limit/i.test(m))
    return "Supabase is trying to send a confirmation email and has hit its hourly limit. Switch it off once: Supabase → Authentication → Sign In / Providers → Email → turn off “Confirm email” → Save. Then press this button again.";
  if (/email not confirmed/i.test(m))
    return "This login is waiting for its confirmation email. Open that email, or switch off “Confirm email” in Supabase → Authentication → Sign In / Providers → Email, then sign in again.";
  return "";
}

export async function signIn(email: string, password: string) {
  const c = await sb(); if (!c) throw new Error("Cloud is not connected yet");
  const { error } = await c.auth.signInWithPassword({ email, password });
  if (error) throw new Error(authHelp(error.message) || error.message);
  await rememberEmail(email);
  syncNow();
}
/* Owner, 10 Nov (voice + photo): "it asks for the password — I type it from memory and it says email and password
   are not right". A second computer (DIWUJE) could not connect because nobody remembered the shop login's password.
   Now he never needs to remember it:
   - on a computer that is already connected, "Change password" sets a new one (the old one is not asked);
   - on a computer that is not, "Forgot password?" emails a sign-in code (or link) to the shop's email.
   The email used last is remembered on the computer, so it is filled in by itself. */
const LOGIN_EMAIL = "shop_login_email";
export const rememberedEmail = () => getSetting<string>(LOGIN_EMAIL, "");
const rememberEmail = (email?: string | null) => email ? setSetting(LOGIN_EMAIL, email) : Promise.resolve();

/** Supabase's email-sending refusals, in words for the shop. */
export function codeHelp(msg: string): string {
  const m = msg || "";
  if (/not authori[sz]ed|email_address_not_authorized/i.test(m))
    return "The cloud is not allowed to send email to this address yet (Riya switches email sending on once). Until then: on the computer that is already connected, open Settings › Backup › Change password, set a new one, and use it here.";
  if (/signups? not allowed|user not found|otp_disabled/i.test(m))
    return "There is no shop login with this email. Use the same email as on the connected computer (it is shown there under Settings › Backup).";
  if (/rate limit|over_email_send_rate_limit|security purposes|seconds/i.test(m))
    return "An email was sent a moment ago — wait a minute, check the inbox (and Spam), then try again.";
  if (/expired|invalid/i.test(m)) return "That code is not right or has expired. Press “Send code” again and use the newest email.";
  return authHelp(m) || m;
}

/** Emails a one-time sign-in code (and link) to an existing shop login. Never makes a new login. */
export async function sendLoginCode(email: string) {
  const c = await sb(); if (!c) throw new Error("Cloud is not connected yet");
  const { error } = await c.auth.signInWithOtp({ email, options: { shouldCreateUser: false, emailRedirectTo: location.origin + location.pathname } });
  if (error) throw new Error(codeHelp(error.message));
}
/** Signs in with the code from that email. */
export async function signInWithCode(email: string, code: string) {
  const c = await sb(); if (!c) throw new Error("Cloud is not connected yet");
  const { error } = await c.auth.verifyOtp({ email, token: code.replace(/\s+/g, ""), type: "email" });
  if (error) throw new Error(codeHelp(error.message));
  await rememberEmail(email); await markShopDevice();
  syncNow();
}
/** On a connected computer: a new password for the shop login, without the old one. */
export async function changePassword(password: string) {
  const c = await sb(); if (!c) throw new Error("Cloud is not connected yet");
  if (password.length < 8) throw new Error("Use at least 8 characters");
  const { error } = await c.auth.updateUser({ password });
  if (!error) return;
  if (/reauthenticat|nonce/i.test(error.message))
    throw new Error("The cloud wants a fresh sign-in before changing the password. Use “Forgot password?” on this computer once, then change it.");
  if (/same|different from the old/i.test(error.message)) return;   // already this password
  throw new Error(authHelp(error.message) || error.message);
}
/** The cloud sent the browser back from an emailed sign-in link (#access_token=… in the address). */
export async function finishEmailLink(): Promise<boolean> {
  if (!/access_token=|error_description=/.test(location.hash)) return false;
  const c = await sb(); if (!c) return false;
  const { data } = await c.auth.getSession();          // reads and clears the address
  if (/access_token=|error_description=/.test(location.hash)) history.replaceState(null, "", location.pathname + location.search + "#/settings");
  if (!data.session) return false;
  await rememberEmail(data.session.user.email); await markShopDevice();
  return true;
}

export async function signOut() { const c = await sb(); await setSetting("shop_device", false); await c?.auth.signOut(); emit({ user: undefined }); }

/* Owner, 22 Oct (voice note): "it keeps asking me to create the company again and again — three times now".
   Every new computer, browser or app install started empty, asked for the owner's name and PIN, and then
   for an email and password in Settings › Cloud backup. He made a new login each time (six logins in the
   cloud today), and the new computer's blank "Owner" replaced his real owner in the cloud.

   Now a device that has passed the shop's entry code connects itself: an old session is refreshed, and a
   device with none signs in as an unnamed shop device (Supabase anonymous sign-in). Nobody types an email
   or password to sync, read purchase bills or print their stickers. The owner's email login still works
   and is still what proves the owner (owner PIN reset, GST). */
const SHOP_DEVICE = "shop_device";
export const markShopDevice = () => setSetting(SHOP_DEVICE, true);
let anonRefused = 0;   // the project has anonymous sign-ins switched off: don't ask again for 10 minutes
export async function ensureSession(): Promise<boolean> {
  const c = await sb(); if (!c || !navigator.onLine) return false;
  if ((await c.auth.getSession()).data.session) return true;
  if (!await getSetting<boolean>(SHOP_DEVICE, false)) return false;   // only after this device passed the entry code
  if (Date.now() - anonRefused < 600_000) return false;
  try {
    const { data, error } = await c.auth.signInAnonymously();
    if (error || !data.session) { anonRefused = Date.now(); return false; }
    return true;
  } catch { anonRefused = Date.now(); return false; }
}
/** Who this device is connected as, in words for the screen. */
export const deviceLabel = (u?: { email?: string | null; is_anonymous?: boolean } | null) => u?.email || (u ? "this shop device" : "");

/* The shop's cloud login has to exist before anything can sync, and before the AI
   can read a purchase bill — the bill reader checks this session before it spends a
   single rupee of AI credit. Making it from inside the app means the password is
   typed once, here, by the owner: it never goes through a dashboard, a message or
   anyone else's hands. First time only; afterwards this is an ordinary sign-in. */
export async function createShopLogin(email: string, password: string): Promise<"ready" | "confirm"> {
  const c = await sb(); if (!c) throw new Error("Cloud is not connected yet");
  if (password.length < 8) throw new Error("Use at least 8 characters, and keep it somewhere safe — it is the shop's own login");
  const { data, error } = await c.auth.signUp({ email, password });
  if (error) {
    const why = authHelp(error.message);
    if (why) throw new Error(why);
    // already made on another device (or an earlier try): this is simply a sign-in
    if (/already registered|already exists|user already/i.test(error.message)) { await signIn(email, password); return "ready"; }
    if (/signups? not allowed|disabled/i.test(error.message))
      throw new Error("This project does not allow creating a login from the app. Turn on sign-ups in Supabase → Authentication → Sign In / Providers, or add the user there.");
    throw error;
  }
  if (!data.session) return "confirm";          // e-mail confirmation is switched on
  syncNow();
  return "ready";
}

const visitorRow = (row: { table: string; row_id: string }) => row.table === "config" && row.row_id.startsWith("visit:");
async function pendingCount() {
  const n = state.visitorSync ? await db.outbox.count() : await db.outbox.filter(row => !visitorRow(row)).count();
  emit({ pending: n });
  return n;
}

async function visitorSyncReady(c: SupabaseClient) {
  try {
    const { data, error } = await c.rpc("rj_visitor_sync_ready");
    return !error && data === true;
  } catch {
    return false;
  }
}

/* ---------- push ---------- */
/* Product / bill / party photos go to Cloudflare R2 through our own /api/media
   function (which holds the R2 keys). Images are never stored in Supabase.
   If R2 isn't set up yet, or the upload fails, photos simply stay on this device
   and are retried next sync — stock and bill sync is never held up by a photo. */
const blobB64 = (b: Blob) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1] || ""); r.onerror = rej; r.readAsDataURL(b); });
let r2Off = 0; // time R2 last said "not configured" — don't ask again for 10 minutes

async function uploadPhotos(c: SupabaseClient) {
  if (Date.now() - r2Off < 600_000) return;
  const list = await db.photos.where("uploaded").equals(0).limit(20).toArray();
  if (!list.length) return;
  const token = (await c.auth.getSession()).data.session?.access_token || "";
  for (const p of list) {
    await assertCloudSyncEnabled();
    let url = "";
    try {
      const r = await fetch(apiUrl("media"), {
        method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + token },
        body: JSON.stringify({ data: await blobB64(p.blob), mime: p.blob.type || "image/jpeg", key: `photos/${p.created_at.slice(0, 7)}/${p.id}` }),
      });
      const j: any = await r.json().catch(() => ({}));
      if (r.status === 503 && j.code === "no_r2") { r2Off = Date.now(); return; }
      if (!r.ok || !j.url) { console.warn("photo upload failed", j.error || r.status); return; }
      url = j.url;
    } catch (e) { console.warn("photo upload failed", e); return; }
    await db.photos.update(p.id, { uploaded: 1, url });
    // stamp the url onto whatever row uses this photo (raw photo or polished catalogue photo)
    for (const t of PHOTO_TABLES) {
      const rows = await (db as any)[t].filter((r: any) => r.photo_id === p.id || r.pro_photo_id === p.id).toArray();
      for (const r of rows) {
        if (r.photo_id === p.id) r.photo_url = url;
        if (r.pro_photo_id === p.id) r.pro_photo_url = url;
        r.updated_at = now();
        await (db as any)[t].put(r);
        await db.outbox.add({ table: t, row_id: r.id, at: r.updated_at, tries: 0 });
      }
    }
  }
}

/* Voice notes: small Opus/AAC clips, uploaded once, then the note row gets the link. */
async function uploadVoice(c: SupabaseClient) {
  const list = await db.voice_blobs.where("uploaded").equals(0).limit(10).toArray();
  for (const v of list) {
    await assertCloudSyncEnabled();
    const ext = v.blob.type.includes("mp4") ? "m4a" : v.blob.type.includes("ogg") ? "ogg" : "webm";
    const path = `${v.created_at.slice(0, 7)}/${v.id}.${ext}`;
    const up = await c.storage.from("voice").upload(path, v.blob, { contentType: (v.blob.type || "audio/webm").split(";")[0], upsert: true, cacheControl: "31536000" });
    if (up.error) throw up.error;
    const url = c.storage.from("voice").getPublicUrl(path).data.publicUrl;
    await db.voice_blobs.update(v.id, { uploaded: 1, url });
    const n = await db.voice_notes.get(v.id);
    if (n) { n.url = url; n.updated_at = now(); await db.voice_notes.put(n); await db.outbox.add({ table: "voice_notes", row_id: n.id, at: n.updated_at, tries: 0 }); }
  }
}

/* Only columns the cloud table really has are sent: a field kept only on this device (a draft marker,
   a newer app version's field) must never stop the whole shop's sync. */
const missingTable = (e: { code?: string; message?: string }) => e.code === "PGRST205" || e.code === "42P01" || /could not find the table|does not exist/i.test(e.message || "");

/* A column added by a newer migration that this shop's cloud hasn't run yet (e.g. bills.helper).
   The cloud answers "Could not find the 'helper' column"; we stop sending just that column
   instead of refusing whole bills. It is kept on the device and sent once the column exists. */
const missingCols: Record<string, Set<string>> = {};
export function missingColumn(t: string, message?: string): string | undefined {
  const m = /could not find the '(\w+)' column/i.exec(message || "") || /column "?(\w+)"? of relation "?\w+"? does not exist/i.exec(message || "");
  if (!m || !COLUMNS[t]?.includes(m[1]) || missingCols[t]?.has(m[1])) return undefined;
  (missingCols[t] ||= new Set()).add(m[1]);
  return m[1];
}
export const strip = (t: T, r0: any) => {
  const { photo_id, ...rest } = rfidDefaults(t, r0);
  const row: any = PHOTO_TABLES.includes(t) ? { ...rest, photo_id: photo_id || null } : rest;
  const cols = COLUMNS[t];
  if (!cols) return row;
  const out: any = {};
  for (const k of cols) if (k in row && row[k] !== undefined && !missingCols[t]?.has(k)) out[k] = row[k];
  return out;
};

async function push(c: SupabaseClient, visitorSync: boolean) {
  const skip = new Set<number>(); // rows the cloud refused this round: kept in the outbox, retried next sync
  for (;;) {
    await assertCloudSyncEnabled();
    const batch = await db.outbox.orderBy("seq")
      .filter(row => !skip.has(row.seq!) && (visitorSync || !visitorRow(row)))
      .limit(200).toArray();
    if (!batch.length) break;
    const done: number[] = [];
    for (const t of TABLES) {
      await assertCloudSyncEnabled();
      const items = batch.filter(b => b.table === t);
      if (!items.length) continue;
      const ids = [...new Set(items.map(i => i.row_id))];
      const local = (await (db as any)[t].bulkGet(ids)).filter(Boolean);
      let rows = local.map((r: any) => strip(t, r));
      let error = rows.length ? (await c.from(t).upsert(rows, { onConflict: "id" })).error : null;
      while (error && missingColumn(t, error.message)) {   // cloud is behind on a migration: drop that column, retry
        rows = local.map((r: any) => strip(t, r));
        error = (await c.from(t).upsert(rows, { onConflict: "id" })).error;
      }
      if (error && /fetch|network|timeout|jwt|auth/i.test(error.message || "")) throw error; // offline / signed out: try everything later
      if (!error) { done.push(...items.map(i => i.seq!)); continue; }
      // one bad row must not hold back the rest: send them one by one and park only the refused ones
      for (const r of rows) {
        await assertCloudSyncEnabled();
        const e = (await c.from(t).upsert([r], { onConflict: "id" })).error;
        const mine = items.filter(i => i.row_id === r.id);
        if (e && t === "products" && isCodeClash(e) && await adoptCloudProduct(c, r.id, r.code)) { done.push(...mine.map(i => i.seq!)); continue; }
        if (!e) done.push(...mine.map(i => i.seq!));
        else for (const i of mine) { skip.add(i.seq!); await db.outbox.update(i.seq!, { tries: (i.tries || 0) + 1, last_error: e.message }); }
      }
      error = null;
    }
    // outbox rows whose record no longer exists locally are done too
    done.push(...batch.filter(b => !done.includes(b.seq!) && !skip.has(b.seq!)).map(b => b.seq!));
    await db.outbox.bulkDelete(done);
    await pendingCount();
  }
  if (skip.size) throw new Error(`${skip.size} change${skip.size > 1 ? "s" : ""} could not be saved to the cloud — see Settings › Sync`);
}

/* The same product made on two devices (22 Oct: the new Windows app had 17 products whose codes were
   already in the cloud under other ids, so "Sync problem · 20" never cleared and their stock movements
   were refused too). A product code is the product — it is on its printed stickers — so this device takes
   the cloud's product and moves its own stock, bills and purchases onto it. Nothing is lost: this device's
   newer details are kept on the cloud's row. */
export const isCodeClash = (e: { code?: string; message?: string }) => /products_code_uq/i.test(e.message || "");
export async function adoptCloudProduct(c: SupabaseClient, localId: string, code: string): Promise<boolean> {
  if (!code) return false;
  const { data, error } = await c.from("products").select("*").eq("code", code).limit(1);
  const cloud: any = !error && data?.[0];
  if (!cloud || cloud.id === localId) return false;
  const local: any = await db.products.get(localId);
  const newer = !!local && local.updated_at > cloud.updated_at;
  const swap = (row: any) => JSON.parse(JSON.stringify(row).split(localId).join(cloud.id));
  for (const t of TABLES) {
    if (t === "products") continue;
    const table = (db as any)[t];
    const rows = await table.filter((r: any) => JSON.stringify(r).includes(localId)).toArray();
    for (const r of rows) await put(t as any, swap(r));
  }
  await db.transaction("rw", db.products, db.outbox, async () => {
    await db.products.delete(localId);
    await db.outbox.where("table").equals("products").filter(x => x.row_id === localId).delete();
  });
  if (newer) await put("products", { ...cloud, ...local, id: cloud.id, code: cloud.code, created_at: cloud.created_at });
  else await db.products.put({ ...cloud, photo_id: local?.photo_id || cloud.photo_id || undefined });
  await rebuildStock();
  return true;
}

/* ---------- pull ---------- */
async function pull(c: SupabaseClient, tables: readonly T[] = TABLES, visitorSync = false) {
  let movedStock = false;
  try {
    for (const t of tables) {
      const cursorKey = t === "config" && visitorSync ? "cursor_config_with_visits" : "cursor_" + t;
      const cursor = await getSetting<string>(cursorKey, "1970-01-01T00:00:00Z");
      // Replay one fixed overlap window per run; pages then move strictly forward within it.
      const since = new Date(new Date(cursor).getTime() - 5000).toISOString();
      let after: { updated_at: string; id: string } | undefined;
      let newest = cursor;
      for (;;) {
        await assertCloudSyncEnabled();
        let query = c.from(t).select("*").gt("updated_at", since);
        if (t === "config" && !visitorSync) query = query.not("id", "like", "visit:%");
        if (after) {
          // PostgREST quoted literals also support text config IDs containing commas/quotes/backslashes.
          const time = JSON.stringify(after.updated_at), id = JSON.stringify(after.id);
          query = query.or(`updated_at.gt.${time},and(updated_at.eq.${time},id.gt.${id})`);
        }
        const { data, error } = await query.order("updated_at").order("id").limit(1000);
        if (error && missingTable(error)) break;
        if (error) throw error;
        if (!data || !data.length) break;
        const table = (db as any)[t];
        const locals = await table.bulkGet(data.map((r: any) => r.id));
        /* People (names, PINs, owners): a laptop whose clock runs ahead stamped its own copy "later" than the
           cloud's, so another computer's new PIN never replaced it and the right PIN was refused (27 Oct, Raj
           made at home could not open at the shop). A person this device has no unsent change for always
           takes the cloud's copy; one with an unsent change keeps it, and it is sent next. */
        const unsent = t === "staff" ? new Set((await db.outbox.where("table").equals("staff").toArray()).map(o => o.row_id)) : null;
        const fresh = data.map((r: any, i: number) => ({ r, l: locals[i] }))
          .filter(({ r, l }: any) => !l || (unsent ? !unsent.has(r.id) : l.updated_at < r.updated_at))
          .map(({ r, l }: any) => ({ ...(unsent ? l : {}), ...r, photo_id: l?.photo_id || r.photo_id || undefined }));
        if (fresh.length) { await table.bulkPut(fresh); if (t === "movements") movedStock = true; }
        const last = data[data.length - 1];
        if (after && last.updated_at === after.updated_at && last.id === after.id) throw new Error("Cloud pagination did not advance for " + t);
        after = { updated_at: last.updated_at, id: last.id };
        if (Date.parse(last.updated_at) >= Date.parse(newest)) newest = last.updated_at;
        if (data.length < 1000) break;
      }
      // Commit the high-water mark only after draining the table; failed runs can replay safely.
      if (newest !== cursor) await setSetting(cursorKey, newest);
    }
  } finally {
    // Applied movement pages must update stock even if a later page fails or the owner pauses sync.
    if (movedStock) await rebuildStock();
  }
}

/* One sync at a time. A caller that asks while one is running gets that same run to wait on
   (it used to return at once, so "sync, then check" checked before anything had arrived). */
let running: Promise<void> | null = null;
let again = false;   // a person was saved while a sync was already past sending: run once more after it
export function syncNow(): Promise<void> {
  if (!running) running = (async () => { do { again = false; await runSync(); } while (again); })().finally(() => { running = null; });
  return running;
}

/* The sign-in screen, before it says "Name or PIN not recognised": bring just the people and roles from the
   cloud (a few rows, a second or two), so a person or PIN made on another computer a minute ago opens here
   now instead of after the next full sync. False when this computer can't ask the cloud. */
export async function refreshPeople(ms = 8000): Promise<boolean> {
  if (!navigator.onLine || !await cloudSyncEnabled()) return false;
  const work = (async () => {
    const c = await sb(); if (!c) return false;
    if (!(await c.auth.getSession()).data.session && !await ensureSession()) return false;
    await pull(c, ["stores", "config", "staff"]);
    return true;
  })().catch(() => false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>(res => { timer = setTimeout(() => res(false), ms); });
  try { return await Promise.race([work, late]); } finally { clearTimeout(timer); }
}

/* ---------- companies kept apart by the cloud (migration 20261027120000) ----------
   The entry code typed on this counter is also checked by the cloud (join_company), which then sends this device
   only that company's records. When the company changes, the records that belong to a company are pulled again
   from the start, so the new company's older bills and stock arrive too. Offline: the code is kept in memory
   (never saved) and sent with the next sync. */
export type CloudEntry = { store: string; master: boolean };
const COMPANY_TABLES: T[] = ["stores", "config", "staff", "locations", "movements", "bills", "receipts", "purchases", "purchase_returns", "vouchers", "store_transfers", "bank_lines", "import_batches"];
let pendingCode = "";
let refetch = false;   // the company changed while a sync may have been running: start its tables again before the next run
async function restartCompanyTables() {
  for (const t of COMPANY_TABLES) await setSetting("cursor_" + t, "1970-01-01T00:00:00Z");
  await setSetting("cursor_config_with_visits", "1970-01-01T00:00:00Z");
}
/** null: the cloud says the code is wrong. undefined: the cloud could not be asked (offline, no cloud, not set up yet). */
export const ENTRY_CODE_NEEDED = "This computer needs the shop's entry code once more before it can sync. Press “Type entry code” below.";
/** Asks for the shop's entry code and lets the cloud check it, so an unnamed shop device may sync. */
export async function enterShopCode(ask: (q: string) => Promise<string | null>): Promise<boolean> {
  const code = await ask("The shop's entry code (the one typed when the app opens)");
  if (!code) return false;
  const e = await joinCompany(code);
  if (e === null) throw new Error("That entry code is not right");
  if (e === undefined) throw new Error(navigator.onLine ? "The cloud did not answer — try again in a minute" : "No internet — try again when it is back");
  void syncNow();
  return true;
}
export async function joinCompany(code: string, ms = 8000): Promise<CloudEntry | null | undefined> {
  pendingCode = code;
  if (!navigator.onLine || !await cloudSyncEnabled()) return undefined;
  const work = (async (): Promise<CloudEntry | null | undefined> => {
    const c = await sb(); if (!c) return undefined;
    if (!(await c.auth.getSession()).data.session) {
      // the cloud itself checks the code, so a new counter may ask before it has passed the code here
      await markShopDevice();
      if (!await ensureSession()) return undefined;
    }
    const { data, error } = await c.rpc("join_company", { code });
    if (error) {
      if (/join_company|PGRST202|could not find the function/i.test((error.code || "") + " " + error.message)) pendingCode = "";   // cloud migration not run yet
      if (/too many wrong/i.test(error.message)) throw new Error("Too many wrong entry codes on this device. Try again in a few minutes.");
      return undefined;
    }
    pendingCode = "";
    if (!data) return null;
    const e: CloudEntry = { store: String((data as any).store_id), master: !!(data as any).master };
    const was = await getSetting<CloudEntry | null>("company_binding", null);
    if (!was || was.store !== e.store || was.master !== e.master) {
      await restartCompanyTables();
      await setSetting("company_binding", e);
      refetch = true; if (running) again = true; void syncNow();
    }
    return e;
  })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>(res => { timer = setTimeout(() => res(undefined), ms); });
  try { return await Promise.race([work, late]); } finally { clearTimeout(timer); }
}

/* Owner, 3 Dec (voice, "said many days ago"): in People & Safety a new PIN or role "does not update". A device that
   had passed the entry code kept believing it was connected after the cloud stopped counting it as the shop's
   (its unnamed sign-in was replaced, or its company link was cleared): the cloud then refused everything it sent
   and sent it nothing back, without one error that said why — "Sync problem · 21", while a PIN changed there
   stayed on that one device. The cloud is asked now and then whether this device is still the shop's; when it
   says no, the entry code is asked for again, and everything waiting is sent once it is typed. */
let memberCheck = { user: "", at: 0 };
async function stillMember(c: SupabaseClient, user: string): Promise<boolean> {
  const refused = await db.outbox.filter(o => !!o.last_error).count();
  if (memberCheck.user === user && Date.now() - memberCheck.at < (refused ? 60_000 : 300_000)) return true;
  const { data, error } = await c.rpc("rj_member");
  if (error) return true;   // an older cloud without the check: carry on as before
  if (data === false) { memberCheck = { user: "", at: 0 }; return false; }
  memberCheck = { user, at: Date.now() };
  return true;
}

async function runSync() {
  if (pendingCode) await joinCompany(pendingCode).catch(() => undefined);
  if (refetch) { refetch = false; await restartCompanyTables(); }
  try {
    await pendingCount();
    const enabled = await cloudSyncEnabled();
    emit({ cloudEnabled: enabled });
    if (!enabled) { emit({ status: "local", error: undefined }); return; }
    if (!navigator.onLine) { emit({ status: "offline", error: undefined }); return; }
    const c = await sb();
    if (!c) { emit({ status: "local", error: undefined }); return; }
    let { data } = await c.auth.getSession();
    if (!data.session && await ensureSession()) data = (await c.auth.getSession()).data;
    if (!data.session) { emit({ status: "idle", error: "Sign in to sync", user: undefined }); return; }
    // an unnamed shop device gets the shop's data only after the cloud has checked its entry code (10 Nov)
    if (data.session.user.is_anonymous && !await getSetting<CloudEntry | null>("company_binding", null)) {
      emit({ status: "error", error: ENTRY_CODE_NEEDED, user: deviceLabel(data.session.user) }); return;
    }
    if (data.session.user.is_anonymous && !await stillMember(c, data.session.user.id)) {
      await setSetting("company_binding", null);
      emit({ status: "error", error: ENTRY_CODE_NEEDED, user: deviceLabel(data.session.user) }); return;
    }
    emit({ status: "syncing", error: undefined, user: deviceLabel(data.session.user) });
    await assertCloudSyncEnabled();
    await uploadPhotos(c);
    await uploadVoice(c).catch(() => { /* voice bucket missing must never block stock sync */ });
    const visitorSync = await visitorSyncReady(c);
    emit({ visitorSync });
    await push(c, visitorSync);
    await pull(c, TABLES, visitorSync);
    emit({ status: "idle", last: now() });
  } catch (e: any) {
    const enabled = await cloudSyncEnabled();
    emit(enabled ? { status: "error", error: e?.message || String(e) } : { status: "local", cloudEnabled: false, error: undefined });
  } finally { await pendingCount(); }
}

let started = false;
let soon: ReturnType<typeof setTimeout> | undefined;
export function startSync() {
  if (started) return; started = true;
  void syncNow();
  setInterval(() => void syncNow(), 20_000);
  window.addEventListener("online", () => void syncNow());
  window.addEventListener("offline", () => emit({ status: "offline" }));
  // also when the window is hidden or closed: a person made just before the laptop is shut still reaches the cloud
  document.addEventListener("visibilitychange", () => void syncNow());
  window.addEventListener("pagehide", () => void syncNow());
  /* A new or changed person (name, PIN, owner) or role is sent within a couple of seconds instead of on the next
     20-second round, so it can open on the other computers straight away. */
  db.outbox.hook("creating", (_key, row) => {
    if (row.table !== "staff" && row.table !== "config") return;
    clearTimeout(soon);
    soon = setTimeout(() => { if (running) again = true; void syncNow(); }, 1500);
  });
}

/* ---------- backup: the shop's data can always leave the building on a pen drive ---------- */
export async function exportAll() {
  ownerOnly();
  const out: any = { app: "rungnna", version: 1, at: now() };
  for (const t of [...TABLES, "settings"] as const) out[t] = await (db as any)[t].toArray();
  return new Blob([JSON.stringify(out)], { type: "application/json" });
}
export async function importAll(file: File) {
  ownerOnly();
  const j = JSON.parse(await file.text());
  if (j.app !== "rungnna") throw new Error("Not a Rungnna backup file");
  for (const t of TABLES) if (Array.isArray(j[t])) {
    await (db as any)[t].bulkPut(j[t]);
    await db.outbox.bulkAdd(j[t].map((r: any) => ({ table: t, row_id: r.id, at: now(), tries: 0 })));
  }
  await rebuildStock();
}
