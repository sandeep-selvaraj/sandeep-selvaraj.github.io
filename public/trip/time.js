// Days run midnight to midnight. A plan that ends after midnight carries over
// into the next day's column.
export const DAYS = ['1', '2', '3'];
export const DAY_START = 0;
export const DAY_LENGTH = 1440;
export const DAY_END = DAY_START + DAY_LENGTH;

const pad = (n) => String(n).padStart(2, '0');
export const toMin = (t) => {
  const [a, b] = t.split(':').map(Number);
  return a * 60 + b;
};
export const toTime = (m) => `${pad(Math.floor(m / 60) % 24)}:${pad(m % 60)}`;
export const span = (m) => (m < 60 ? `${m}\u00a0min` : `${Math.floor(m / 60)}\u00a0h${m % 60 ? `\u00a0${m % 60}` : ''}`);

export const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const asDate = (s) => new Date(`${s}T12:00`);
export const addDays = (s, n) => { const d = asDate(s); d.setDate(d.getDate() + Number(n)); return iso(d); };
export const fmt = (s, opts) => asDate(s).toLocaleDateString('en-GB', opts);
export const dayOf = (d1, date) => DAYS.find((d) => addDays(d1, d - 1) === date) || '';

// Until dates are set: the first three days of a month, this one or the next.
export function guessStart(now) {
  const late = now.getDate() > DAYS.length;
  return iso(new Date(now.getFullYear(), now.getMonth() + (late ? 1 : 0), 1));
}

// What one day's column shows: its own plans, plus the tail of last night's.
export function onDay(items, day) {
  const tails = items
    .filter((it) => it.start && Number(it.day) === day - 1 && toMin(it.start) + it.mins > DAY_END)
    .map((it) => ({ ...it, tail: true, whole: it, start: toTime(DAY_START), mins: toMin(it.start) + it.mins - DAY_END }));
  return [...tails, ...items.filter((it) => it.start && it.day === day)];
}

// Side-by-side lanes for plans that overlap. Expects items sorted by start.
export function lanes(items) {
  const out = [];
  let group = [];
  let ends = [];
  const close = () => { for (const g of group) g.of = ends.length; group = []; ends = []; };
  for (const item of items) {
    const from = toMin(item.start);
    if (ends.length && from >= Math.max(...ends)) close();
    let lane = ends.findIndex((end) => end <= from);
    if (lane < 0) lane = ends.length;
    ends[lane] = from + Math.max(item.mins, 15);
    const placed = { item, lane, of: 1 };
    group.push(placed);
    out.push(placed);
  }
  close();
  return out;
}
