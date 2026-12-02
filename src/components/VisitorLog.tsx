import { useEffect, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { db, now, put, uid } from "../lib/db";
import { toast, useApp } from "../lib/app";
import { currentStore, inStore } from "../lib/scope";
import { onSync } from "../lib/sync";
import { when } from "../lib/format";

type Visit = {
  name: string;
  partyId?: string;
  arrivedAt: string;
  people: number;
  staffId?: string;
  assignedAt?: string;
  attendedAt?: string;
};

const shopDay = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata", dateStyle: "short" });
const dayOf = (iso: string) => shopDay.format(new Date(iso));
const minutes = (from: string, to: string) => Math.max(0, Math.floor((Date.parse(to) - Date.parse(from)) / 60_000));

export function VisitorLog() {
  const { me } = useApp();
  const store = currentStore();
  const prefix = "visit:" + store + ":";
  const [day, setDay] = useState(() => dayOf(now()));
  const [name, setName] = useState("");
  const [partyId, setPartyId] = useState("");
  const [people, setPeople] = useState("1");
  const [visitorSync, setVisitorSync] = useState(false);
  useEffect(() => onSync(state => setVisitorSync(!!state.visitorSync)), []);
  const rows = useLiveQuery(() => db.config.where("id").startsWith(prefix).filter(r => !r.deleted && dayOf(r.value.arrivedAt) === day).toArray(), [prefix, day], []);
  const parties = useLiveQuery(() => db.parties.filter(p => !p.deleted && p.kind !== "supplier").sortBy("name"), [], []);
  const staff = useLiveQuery(() => db.staff.filter(p => !p.deleted && !!p.active && p.login !== "role" && (inStore(p, store) || !!p.stores?.includes(store) || p.role === "owner")).sortBy("name"), [store], []);
  const matching = name.trim() ? parties.filter(p => `${p.name} ${p.phone}`.toLowerCase().includes(name.trim().toLowerCase())).slice(0, 20) : [];
  const save = async (id: string, change: (visit: Visit) => Visit) => {
    try {
      await db.transaction("rw", db.config, db.outbox, async () => {
        const row = await db.config.get(id);
        if (row && !row.deleted && id.startsWith("visit:" + currentStore() + ":")) await put("config", { ...row, value: change(row.value) });
      });
    } catch (error) { toast(error instanceof Error ? error.message : "Could not update visit", true); }
  };
  const total = rows.reduce((sum, row) => sum + row.value.people, 0);
  return <section className="card pad stack">
    {!visitorSync && <div className="note sm" role="status">Visits are saved on this device. They sync once the company’s visitor sync is available.</div>}
    <div className="row between"><label className="f">Visit date<input className="in" type="date" value={day} onChange={e => setDay(e.target.value)} /></label>
      <b>{total} {total === 1 ? "person" : "people"} · {rows.length} {rows.length === 1 ? "visit" : "visits"}</b></div>
    <form className="row" onSubmit={async e => {
      e.preventDefault();
      const count = Number(people), at = now(), party = parties.find(p => p.id === partyId);
      if (!Number.isSafeInteger(count) || count < 1 || count > 100) return toast("Enter the number of people (1–100)", true);
      try {
        const visit: Visit = { name: party?.name || name.trim() || "Walk-in", partyId: party?.id, arrivedAt: at, people: count };
        await put("config", { id: prefix + uid(), value: visit, updated_at: at });
        setName(""); setPartyId(""); setPeople("1"); setDay(dayOf(at));
      } catch (error) { toast(error instanceof Error ? error.message : "Could not log arrival", true); }
    }}>
      <label className="f grow">Customer name or mobile<input className="in" value={name} onChange={e => { setName(e.target.value); setPartyId(""); }} placeholder="Optional for walk-ins" /></label>
      {!!matching.length && <label className="f">Link customer<select className="in" value={partyId} onChange={e => setPartyId(e.target.value)}>
        <option value="">Unlinked visit</option>{matching.map(p => <option key={p.id} value={p.id}>{p.name} · {p.phone || p.city || p.id.slice(-6)}</option>)}
      </select></label>}
      <label className="f">People<input className="in" type="number" min={1} max={100} value={people} onChange={e => setPeople(e.target.value)} /></label>
      <button className="btn p" disabled={!me}>Log arrival</button>
    </form>
    {[...rows].sort((a, b) => b.value.arrivedAt.localeCompare(a.value.arrivedAt)).map(row => {
      const v: Visit = row.value, party = parties.find(p => p.id === v.partyId);
      return <div className="item row" key={row.id}>
        <div className="grow"><b>{v.name} · {party?.phone || row.id.slice(-6).toUpperCase()}</b>
          <div className="xs mut">{when(v.arrivedAt)} · {v.people} {v.people === 1 ? "person" : "people"}</div>
          {v.assignedAt && <div className="xs mut">Assigned after {minutes(v.arrivedAt, v.assignedAt)} min{v.attendedAt ? ` · Attended after ${minutes(v.assignedAt, v.attendedAt)} min from assignment (${minutes(v.arrivedAt, v.attendedAt)} min from arrival)` : " · Waiting for service"}</div>}
        </div>
        <label className="f">Assigned staff<select className="in" value={v.staffId || ""} disabled={!!v.attendedAt} onChange={e => {
          const staffId = e.target.value || undefined;
          void save(row.id, visit => visit.attendedAt || visit.staffId === staffId ? visit : { ...visit, staffId, assignedAt: staffId ? now() : undefined });
        }}><option value="">Unassigned</option>{v.staffId && !staff.some(p => p.id === v.staffId) && <option value={v.staffId}>Former staff</option>}{staff.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        {!v.attendedAt && <button className="btn" disabled={!v.staffId} onClick={() => void save(row.id, visit => !visit.assignedAt || visit.attendedAt ? visit : { ...visit, attendedAt: now() })}>Mark attended</button>}
      </div>;
    })}
  </section>;
}
