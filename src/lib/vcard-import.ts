/* Owner, 3 Dec 13:21 (voice): "all the numbers in my phone, with address and PIN code — how do they come into the
   system, so the tour can be planned?" The other way from vcard.ts: the phone's contacts, exported as one .vcf
   file (Contacts → Export / Share all, or contacts.google.com → Export → vCard), are read here. A number already
   in Customers only gets the address, city, state and PIN it was missing — nothing typed in the shop is
   overwritten. A new number becomes a new customer. The Map & tour page then places them by PIN code. */
import type { Party } from "./db";

export type PhoneContact = { name: string; phones: string[]; org: string; address: string; city: string; state: string; pin: string; note: string };

/** Quoted-printable (old Android exports: "N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:=E0=A4=B0…") to text. */
function qp(s: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "=" && /^[0-9A-Fa-f]{2}$/.test(s.slice(i + 1, i + 3))) { bytes.push(parseInt(s.slice(i + 1, i + 3), 16)); i += 2; }
    else bytes.push(...new TextEncoder().encode(s[i]));
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}
const unesc = (s: string) => s.replace(/\\n/gi, " ").replace(/\\([,;:\\])/g, "$1").replace(/\s+/g, " ").trim();
/** Split on ";" that is not escaped. */
const parts = (s: string) => s.split(/(?<!\\);/).map(unesc);

/** The 10-digit Indian mobile in a number as phones write it (+91 98…, 098…, 91-98…); "" when it isn't one. */
export function mobile10(raw: string): string {
  let d = (raw || "").replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("91")) d = d.slice(2);
  else if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : "";
}

export function parseVcf(text: string): PhoneContact[] {
  // unfold: a line starting with a space or tab continues the one before; "=" at the end continues a quoted-printable value
  const lines = text.replace(/\r\n?/g, "\n").replace(/\n[ \t]/g, "").replace(/=\n/g, "").split("\n");
  const out: PhoneContact[] = [];
  let c: PhoneContact | null = null;
  for (const line of lines) {
    const at = line.indexOf(":"); if (at < 0) continue;
    const head = line.slice(0, at), raw = line.slice(at + 1);
    const [key0, ...params] = head.split(";");
    const key = key0.replace(/^item\d+\./i, "").toUpperCase();
    if (key === "BEGIN" && /vcard/i.test(raw)) { c = { name: "", phones: [], org: "", address: "", city: "", state: "", pin: "", note: "" }; continue; }
    if (!c) continue;
    if (key === "END") { if (c.name || c.phones.length) out.push(c); c = null; continue; }
    const value = params.some(p => /QUOTED-PRINTABLE/i.test(p)) ? qp(raw) : raw;
    if (key === "FN") c.name = unesc(value);
    else if (key === "N" && !c.name) { const [last, first, middle] = parts(value); c.name = [first, middle, last].filter(Boolean).join(" "); }
    else if (key === "TEL") { const v = value.replace(/^tel:/i, "").trim(); if (v && !c.phones.includes(v)) c.phones.push(v); }
    else if (key === "ORG") c.org = parts(value).filter(Boolean).join(" ");
    else if (key === "NOTE") c.note = unesc(value);
    else if (key === "ADR" && !c.address && !c.pin) {
      const [pobox, ext, street, city, region, postal] = parts(value);
      c.address = [pobox, ext, street].filter(Boolean).join(", ");
      c.city = city || ""; c.state = region || "";
      c.pin = /^\d{6}$/.test((postal || "").replace(/\s/g, "")) ? postal.replace(/\s/g, "") : "";
      if (!c.pin) c.pin = (c.address.match(/\b(\d{3}\s?\d{3})\b/)?.[1] || "").replace(/\s/g, "");
    }
  }
  return out;
}

export type ContactPlan = {
  add: Party[];                                   // new customers
  fill: { party: Party; patch: Partial<Party> }[]; // existing customers that get missing address / PIN
  same: number;                                    // already in Customers with nothing new
  skipped: number;                                 // no Indian mobile number
};

/** What the import will do, before anything is saved. */
export function planContactImport(contacts: PhoneContact[], parties: Party[], make: (name: string, phone: string) => Party): ContactPlan {
  const byPhone = new Map<string, Party>();
  for (const p of parties) { const m = mobile10(p.phone); if (m && !p.deleted && !byPhone.has(m)) byPhone.set(m, p); }
  const plan: ContactPlan = { add: [], fill: [], same: 0, skipped: 0 };
  const seen = new Set<string>();
  for (const c of contacts) {
    const m = c.phones.map(mobile10).find(Boolean) || "";
    if (!m) { plan.skipped++; continue; }
    if (seen.has(m)) continue;
    seen.add(m);
    const old = byPhone.get(m);
    if (old) {
      const patch: Partial<Party> = {};
      if (!old.address.trim() && c.address) patch.address = c.address;
      if (!old.city.trim() && c.city) patch.city = c.city.toUpperCase();
      if (!old.state.trim() && c.state) patch.state = c.state;
      if (!old.pin.trim() && c.pin) patch.pin = c.pin;
      if (Object.keys(patch).length) plan.fill.push({ party: old, patch }); else plan.same++;
      continue;
    }
    const p = make((c.name || c.org || m).toUpperCase(), m);
    p.alt_name = c.org && c.org.toUpperCase() !== p.name ? c.org.toUpperCase() : "";
    p.address = c.address; p.city = c.city.toUpperCase(); p.state = c.state; p.pin = c.pin;
    p.notes = c.note ? "From phone contacts: " + c.note : "From phone contacts";
    plan.add.push(p);
  }
  return plan;
}
