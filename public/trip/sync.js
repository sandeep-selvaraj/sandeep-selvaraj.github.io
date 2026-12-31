import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './config.js';
import { seal, open } from './crypto.js';

const POLL_MS = 3000;

export const configured = Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY);

async function rpc(name, args) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', apikey: SUPABASE_PUBLISHABLE_KEY },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const err = new Error(`Server answered ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

export const roomExists = async (room) =>
  (await rpc('trip_pull', { p_room: room, p_since: Number.MAX_SAFE_INTEGER })) !== null;

/* ---- This device's copy, so edits survive a closed tab or no signal ---- */

function store(mode, run) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('trip', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('kv');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction('kv', mode);
      const r = run(tx.objectStore('kv'));
      tx.oncomplete = () => { db.close(); resolve(r.result); };
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}
export const loadLocal = () => store('readonly', (s) => s.get('trip')).catch(() => undefined);
export const clearLocal = () => store('readwrite', (s) => s.delete('trip')).catch(() => {});

/* ---- Sync ----
 * Edits are kept as patches of only the fields that changed. If the other person
 * changed the same item first, the patch is laid over their version and re-sent. */

export class Trip {
  constructor({ room, key, server, cursor, outbox }, onChange) {
    this.room = room;
    this.key = key;
    this.server = server || new Map(); // id -> { rev, item }
    this.cursor = cursor || 0;
    this.outbox = outbox || new Map(); // id -> patch
    this.onChange = onChange;
    this.status = 'syncing';
    this.closed = false;
  }

  items() {
    const all = new Map();
    for (const [id, { item }] of this.server) all.set(id, item);
    for (const [id, patch] of this.outbox) all.set(id, { ...all.get(id), ...patch });
    return all;
  }

  save() {
    if (this.closed) return;
    const { room, key, server, cursor, outbox } = this;
    store('readwrite', (s) => s.put({ room, key, server, cursor, outbox }, 'trip')).catch(() => {});
  }

  edit(patches) {
    for (const [id, patch] of patches) this.outbox.set(id, { ...this.outbox.get(id), ...patch });
    this.save();
    this.onChange(new Set());
    this.sync();
  }

  start() {
    const wake = () => { if (!document.hidden) this.sync(); };
    document.addEventListener('visibilitychange', wake);
    addEventListener('online', wake);
    setInterval(wake, POLL_MS);
    wake();
  }

  async stop() {
    this.closed = true;
    await clearLocal();
  }

  async sync() {
    if (this.closed) return;
    if (this.running) { this.again = true; return; }
    this.running = true;
    let remote = new Set();
    try {
      do {
        this.again = false;
        for (const id of [...this.outbox.keys()]) await this.push(id);
        for (const id of await this.pull()) remote.add(id);
      } while (this.again && !this.closed);
      this.status = 'synced';
    } catch (err) {
      this.status = err.status ? 'error' : 'offline';
    }
    this.running = false;
    if (this.closed) return;
    this.onChange(remote);
  }

  async push(id) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const patch = { ...this.outbox.get(id) };
      const known = this.server.get(id);
      const item = { ...known?.item, ...patch };
      const reply = await rpc('trip_push', {
        p_room: this.room, p_id: id, p_data: await seal(this.key, id, item), p_base: known?.rev || 0,
      });
      if (!reply.ok) {
        this.server.set(id, { rev: reply.rev, item: await open(this.key, id, reply.data) });
        continue;
      }
      this.server.set(id, { rev: reply.rev, item });
      // Keep any field edited again while this request was in flight.
      const rest = Object.fromEntries(
        Object.entries(this.outbox.get(id)).filter(([k, v]) => patch[k] !== v));
      if (Object.keys(rest).length) { this.outbox.set(id, rest); this.again = true; }
      else this.outbox.delete(id);
      this.save();
      return;
    }
    throw Object.assign(new Error('Too many conflicts'), { status: 409 });
  }

  async pull() {
    const reply = await rpc('trip_pull', { p_room: this.room, p_since: this.cursor });
    if (!reply) throw Object.assign(new Error('Trip not found'), { status: 404 });
    const changed = [];
    for (const row of reply.rows) {
      if (row.rev <= (this.server.get(row.id)?.rev || 0)) continue;
      try {
        this.server.set(row.id, { rev: row.rev, item: await open(this.key, row.id, row.data) });
        changed.push(row.id);
      } catch { /* unreadable row: leave the last good version alone */ }
    }
    if (reply.rev !== this.cursor) { this.cursor = reply.rev; this.save(); }
    return changed;
  }
}
