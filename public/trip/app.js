import { deriveTrip } from './crypto.js';
import { Trip, configured, roomExists, loadLocal } from './sync.js';

const $ = (id) => document.getElementById(id);

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k.startsWith('--')) el.style.setProperty(k, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter((x) => x != null && x !== false));
  return el;
}

/* ---- Vocabulary ---- */

const KINDS = {
  food: ['Food', 'M7 3v7a2 2 0 0 0 4 0V3M9 12v9M17 21V3c-2 1-3 4-3 7s1 4 3 4'],
  drinks: ['Drinks', 'M5 8h11v6a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5zM16 10h1a2.5 2.5 0 0 1 0 5h-1M8 3v2M12 3v2'],
  museum: ['Museum', 'M3 9l9-5 9 5zM5 20h14M6 12v5M10 12v5M14 12v5M18 12v5'],
  activity: ['Activity', 'M12 3l2.6 5.6 6.1.7-4.5 4.2 1.2 6L12 16.500l-5.400 3 1.200-6L3.300 9.300l6.100-.7z'],
  sight: ['Sight', 'M12 21s-6-5.500-6-11a6 6 0 0 1 12 0c0 5.500-6 11-6 11zM12 8v4M10 10h4'],
  travel: ['Getting there', 'M6 4h12v12H6zM6 11h12M9 16l-2 4M15 16l2 4M9 13.500h.01M15 13.500h.01'],
  other: ['Something else', 'M5 12h.01M12 12h.01M19 12h.01'],
};
const CHECK = 'M4 12.500l5 5L20 6.500';
const FIELDS = { title: '', kind: 'food', day: '', start: '', mins: 60, fixed: false, place: '', link: '', note: '', status: 'planned' };

function icon(path) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', path);
  svg.append(p);
  return svg;
}

/* ---- Time. A day runs 05:00 to 05:00, so a 01:00 drink belongs to the evening before ---- */

const DAY_START = 300;
const DAY_END = DAY_START + 1440;
const toMin = (t) => {
  const [a, b] = t.split(':').map(Number);
  const m = a * 60 + b;
  return m < DAY_START ? m + 1440 : m;
};
const pad = (n) => String(n).padStart(2, '0');
const toTime = (m) => `${pad(Math.floor(m / 60) % 24)}:${pad(m % 60)}`;
const span = (m) => (m < 60 ? `${m}\u00a0min` : `${Math.floor(m / 60)}\u00a0h${m % 60 ? `\u00a0${m % 60}` : ''}`);
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const asDate = (s) => new Date(`${s}T12:00`);
const dayAfter = (s) => { const d = asDate(s); d.setDate(d.getDate() + 1); return iso(d); };
const fmt = (s, opts) => asDate(s).toLocaleDateString('en-GB', opts);

const SKY = [
  [300, [243, 166, 131]], [480, [249, 210, 122]], [720, [128, 196, 242]], [960, [106, 166, 236]],
  [1080, [238, 142, 155]], [1200, [107, 79, 179]], [1380, [40, 52, 115]], [1740, [27, 36, 82]],
];
function skyAt(m) {
  const i = Math.max(1, SKY.findIndex(([t]) => t >= m));
  const [t0, a] = SKY[m > 1740 ? SKY.length - 2 : i - 1];
  const [t1, b] = SKY[m > 1740 ? SKY.length - 1 : i];
  const f = Math.min(1, Math.max(0, (m - t0) / (t1 - t0)));
  return `rgb(${a.map((v, k) => Math.round(v + (b[k] - v) * f)).join(' ')})`;
}
const markAt = (m) => (m >= 1150 ? '#ffffff' : '#17264a');

/* ---- State ---- */

let trip;
let view = sessionStorage.getItem('view') || '';
let drawn = '';
let toastTimer;

function read() {
  const all = trip.items();
  const meta = { title: 'Two days', d1: '', d2: '', ...all.get('trip') };
  const items = [...all].filter(([id, it]) => id !== 'trip' && !it.deleted)
    .map(([id, it]) => ({ ...FIELDS, ...it, id }));
  items.sort((a, b) =>
    (a.start ? toMin(a.start) : 9999) - (b.start ? toMin(b.start) : 9999) || (a.created || 0) - (b.created || 0));
  return { meta, items };
}

function clock(meta) {
  const now = new Date();
  const min = toMin(`${now.getHours()}:${now.getMinutes()}`);
  if (min >= 1440) now.setDate(now.getDate() - 1);
  const today = iso(now);
  return { min, day: today === meta.d1 ? '1' : today === meta.d2 ? '2' : '' };
}

const dayName = (meta, d, long) => {
  const date = meta[`d${d}`];
  if (!date) return d === '1' ? 'First day' : 'Second day';
  return fmt(date, long ? { weekday: 'long', day: 'numeric', month: 'long' } : { weekday: 'short', day: 'numeric' });
};

// Apply edits, and offer to take them back.
function change(patches, message) {
  const before = trip.items();
  const undo = patches.map(([id, patch]) => {
    const old = before.get(id) || { deleted: true };
    return [id, Object.fromEntries(Object.keys(patch).map((k) => [k, old[k] ?? (k === 'deleted' ? false : FIELDS[k] ?? '')]))];
  });
  trip.edit(patches);
  if (message) toast(message, () => trip.edit(undo));
}

function toast(message, undo) {
  clearTimeout(toastTimer);
  const box = $('toast');
  box.replaceChildren(message, undo ? h('button', { type: 'button', onclick: () => { box.hidden = true; undo(); } }, 'Undo') : '');
  box.hidden = false;
  toastTimer = setTimeout(() => { box.hidden = true; }, 7000);
}

/* ---- Drawing ---- */

const mapUrl = (place) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}`;
function safeLink(s) {
  try { const u = new URL(s); return /^https?:$/.test(u.protocol) ? u : null; } catch { return null; }
}
const out = (href, text) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text);

function stop(it, { meta, clash, fresh, minutes }) {
  const timed = it.day && it.start;
  const over = it.status !== 'planned';
  const link = safeLink(it.link);
  const details = [KINDS[it.kind]?.[0], it.place, it.fixed && timed && 'Booked', it.status === 'skipped' && 'Skipped']
    .filter(Boolean).join(', ');
  const toggle = h('button', {
    class: 'tick', type: 'button', 'data-key': `tick-${it.id}`,
    'aria-label': over ? `Mark ${it.title} as planned` : `Mark ${it.title} as done`,
    title: over ? 'Mark as planned' : 'Mark as done',
    onclick: () => change([[it.id, { status: over ? 'planned' : 'done' }]], over ? 'Back on the plan' : 'Done'),
  }, icon(it.status === 'done' ? CHECK : (KINDS[it.kind] || KINDS.other)[1]));

  return h('article', {
    class: `stop${timed ? '' : ' loose'}${over ? ' over' : ''}${fresh ? ' fresh' : ''}`,
    '--h': timed ? `${Math.min(11, 4.5 + it.mins / 45)}rem` : null,
    '--from': timed ? skyAt(minutes) : null,
    '--to': timed ? skyAt(minutes + it.mins) : null,
    '--mark': timed ? markAt(minutes) : null,
  },
  timed && h('div', { class: 'time' }, it.start, h('small', {}, toTime(minutes + it.mins))),
  h('div', { class: 'sky' }, toggle),
  h('div', { class: 'body' },
    h('button', { class: 'name', type: 'button', 'data-key': `name-${it.id}`, onclick: () => editItem(it) }, it.title),
    h('p', { class: 'meta' }, details),
    clash && h('p', { class: 'clash' }, clash),
    it.note && h('p', { class: 'note' }, it.note),
    h('div', { class: 'links' },
      it.place && out(mapUrl(it.place), 'Map'),
      link && out(link.href, link.hostname.replace(/^www\./, '')),
      !it.day && ['1', '2'].map((d) => h('button', {
        type: 'button', 'data-key': `move${d}-${it.id}`,
        onclick: () => change([[it.id, { day: d }]], `Moved to ${dayName(meta, d)}`),
      }, `Add to ${dayName(meta, d)}`)))));
}

function dayColumn(day, { meta, items }, fresh) {
  const mine = items.filter((it) => it.day === day);
  const timed = mine.filter((it) => it.start);
  const loose = mine.filter((it) => !it.start);
  const rows = [];
  let end = null;
  let last = null;
  for (const it of timed) {
    const minutes = toMin(it.start);
    const counts = it.status !== 'skipped';
    let clash = '';
    if (counts && end !== null) {
      const free = minutes - end;
      if (free >= 15) {
        const from = end;
        rows.push(h('div', { class: 'stop gap', '--h': `${Math.min(6, 2.75 + free / 90)}rem`, '--from': skyAt(from), '--to': skyAt(minutes) },
          h('span'), h('div', { class: 'sky' }),
          h('button', {
            type: 'button', 'data-key': `gap-${day}-${from}`,
            onclick: () => editItem({ day, start: toTime(from), mins: Math.min(60, free) }),
          }, `${span(free)} free`)));
      } else if (free < 0 && it.status === 'planned') clash = `Starts ${span(-free)} before ${last} ends`;
    }
    rows.push(stop(it, { meta, clash, minutes, fresh: fresh.has(it.id) }));
    if (counts && (end === null || minutes + it.mins > end)) { end = minutes + it.mins; last = it.title; }
  }
  return [
    !mine.length && h('p', { class: 'hint' }, 'Nothing here yet. Add a plan, or pull one over from Ideas.'),
    rows.length > 0 && h('div', {}, rows),
    loose.length > 0 && h('h3', {}, 'Any time'),
    loose.map((it) => stop(it, { meta, fresh: fresh.has(it.id) })),
  ];
}

function ideasColumn({ meta, items }, fresh) {
  const ideas = items.filter((it) => !it.day);
  if (!ideas.length) return [h('p', { class: 'hint' }, 'Places you might go, without a day yet. Both of you can add to this list.')];
  return Object.entries(KINDS).flatMap(([kind, [label]]) => {
    const some = ideas.filter((it) => it.kind === kind);
    return some.length ? [h('h3', {}, label), ...some.map((it) => stop(it, { meta, fresh: fresh.has(it.id) }))] : [];
  });
}

function drawNow({ meta, items }) {
  const { min, day } = clock(meta);
  const box = $('now');
  const plan = day ? items.filter((it) => it.day === day && it.start && it.status === 'planned') : [];
  const current = plan.filter((it) => toMin(it.start) <= min).pop();
  const next = plan.find((it) => toMin(it.start) > min);
  box.hidden = !current && !next;
  if (box.hidden) return;

  const kids = [];
  if (current) {
    const end = toMin(current.start) + current.mins;
    kids.push(h('h2', {}, current.title),
      h('p', {}, end >= min ? `Until ${toTime(end)}, ${span(end - min)} left` : `Planned to end ${span(min - end)} ago`));
  }
  if (next) {
    const wait = span(toMin(next.start) - min);
    if (current) kids.push(h('p', { class: 'next' }, `Next: ${next.title} at ${next.start}, in ${wait}`));
    else kids.push(h('h2', {}, next.title), h('p', {}, `Starts at ${next.start}, in ${wait}`));
  }
  const setStatus = (status, message) => () => change([[current.id, { status }]], message);
  const place = next?.place ? next : current?.place ? current : null;
  kids.push(h('div', { class: 'row' },
    current && h('button', { class: 'main', type: 'button', 'data-key': 'now-done', onclick: setStatus('done', 'Done') }, 'Done'),
    current && h('button', { type: 'button', 'data-key': 'now-skip', onclick: setStatus('skipped', 'Skipped') }, 'Skip'),
    h('button', { type: 'button', 'data-key': 'now-late', onclick: () => runLate(15) }, '15 min late'),
    place && out(mapUrl(place.place), place === next ? 'Map to next' : 'Map')));
  box.replaceChildren(...kids);
}

// Stretch what's happening now and push the rest of today back, except bookings.
function runLate(by) {
  const { meta, items } = read();
  const { min, day } = clock(meta);
  const plan = items.filter((it) => it.day === day && it.start && it.status === 'planned');
  const current = plan.filter((it) => toMin(it.start) <= min).pop();
  const later = plan.filter((it) => toMin(it.start) > min);
  const move = later.filter((it) => !it.fixed && toMin(it.start) + by < DAY_END);
  const patches = move.map((it) => [it.id, { start: toTime(toMin(it.start) + by) }]);
  if (current) patches.push([current.id, { mins: current.mins + by }]);
  if (!patches.length) { toast('Everything left today is booked, so nothing moved'); return; }
  const kept = later.length - move.length;
  change(patches, `Pushed back ${by} min${kept ? `, ${kept} booked kept` : ''}`);
}

function drawSync() {
  const n = trip.outbox.size;
  const el = $('sync');
  const waiting = n === 1 ? '1 change waiting' : `${n} changes waiting`;
  const text = trip.status === 'offline' ? (n ? `Offline, ${waiting}` : 'Offline')
    : trip.status === 'error' ? (n ? `Can't save, ${waiting}` : "Can't reach the plan")
      : n ? 'Saving' : trip.status === 'synced' ? 'Up to date' : 'Loading';
  if (el.textContent !== text) el.textContent = text;
  el.classList.toggle('warn', trip.status === 'offline' || trip.status === 'error');
}

function draw(fresh = new Set()) {
  drawSync();
  const data = read();
  const { meta } = data;
  const today = clock(meta);
  if (!['1', '2', 'ideas'].includes(view)) view = today.day || '1';
  const signature = JSON.stringify([data, view, today]);
  if (signature === drawn) return;
  drawn = signature;

  const focused = document.activeElement?.dataset?.key;
  document.title = meta.title;
  $('title').textContent = meta.title;
  $('dates').textContent = meta.d1
    ? `${fmt(meta.d1, { weekday: 'short', day: 'numeric', month: 'short' })} and ${fmt(meta.d2, { weekday: 'short', day: 'numeric', month: 'short' })}`
    : 'Set the dates';

  const ideas = data.items.filter((it) => !it.day).length;
  const tabs = [['1', dayName(meta, '1')], ['2', dayName(meta, '2')], ['ideas', ideas ? `Ideas (${ideas})` : 'Ideas']];
  $('tabs').replaceChildren(...tabs.map(([id, label]) => h('button', {
    type: 'button', 'data-key': `tab-${id}`, 'aria-pressed': String(view === id),
    onclick: () => { view = id; sessionStorage.setItem('view', id); draw(); },
  }, label)));

  const column = (id, title, kids) =>
    h('section', { class: `column${view === id ? ' open' : ''}`, 'aria-label': title }, h('h2', {}, title), ...kids);
  $('board').replaceChildren(
    column('1', dayName(meta, '1', true), dayColumn('1', data, fresh)),
    column('2', dayName(meta, '2', true), dayColumn('2', data, fresh)),
    column('ideas', 'Ideas', ideasColumn(data, fresh)));
  drawNow(data);
  if (focused) document.querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

/* ---- Forms ---- */

let editing;

function chips(box, name, options, selected) {
  box.replaceChildren(...options.map(([value, label]) =>
    h('label', {}, h('input', { type: 'radio', name, value, checked: value === selected }), h('span', {}, label))));
}

function editItem(item = {}) {
  const { meta } = read();
  editing = { ...FIELDS, ...item };
  const f = $('item-form');
  chips($('kinds'), 'kind', Object.entries(KINDS).map(([k, [label]]) => [k, label]), editing.kind);
  chips($('days'), 'day', [['1', dayName(meta, '1')], ['2', dayName(meta, '2')], ['', 'Just an idea']], editing.day);
  $('item-heading').textContent = editing.id ? 'Edit plan' : 'Add a plan';
  $('delete').hidden = $('status-field').hidden = !editing.id;
  // "Running late" can produce lengths that aren't in the list.
  f.elements.mins.querySelector('[data-extra]')?.remove();
  if (![...f.elements.mins.options].some((o) => Number(o.value) === editing.mins)) {
    f.elements.mins.append(h('option', { value: editing.mins, 'data-extra': true }, span(editing.mins)));
  }
  for (const k of Object.keys(FIELDS)) {
    if (k === 'kind' || k === 'day') continue; // set by chips()
    if (k === 'fixed') f.elements.fixed.checked = editing.fixed;
    else f.elements[k].value = editing[k];
  }
  showTimes();
  $('item-dialog').showModal();
  if (!editing.id) f.elements.title.focus();
}

function showTimes() {
  const f = $('item-form');
  const hasDay = Boolean(f.elements.day.value);
  $('times').hidden = !hasDay;
  f.elements.fixed.parentElement.hidden = !hasDay || !f.elements.start.value;
}

function setUpForms() {
  $('add').onclick = () => editItem({ day: view === 'ideas' ? '' : view });
  $('item-form').addEventListener('input', showTimes);
  $('item-form').addEventListener('submit', (ev) => {
    const f = ev.target.elements;
    const title = f.title.value.trim();
    if (!title) { ev.preventDefault(); f.title.value = ''; f.title.reportValidity(); return; }
    const values = {
      title, kind: f.kind.value, day: f.day.value, start: f.start.value, mins: Number(f.mins.value),
      fixed: f.fixed.checked && Boolean(f.start.value), place: f.place.value.trim(), link: f.link.value.trim(),
      note: f.note.value.trim(), status: f.status.value,
    };
    if (!editing.id) {
      trip.edit([[crypto.randomUUID(), { ...values, created: Date.now() }]]);
      return;
    }
    // Send only what was changed here, so the other person's edits to the rest survive.
    const patch = Object.fromEntries(Object.entries(values).filter(([k, v]) => v !== editing[k]));
    if (Object.keys(patch).length) change([[editing.id, patch]], 'Saved');
  });
  $('delete').onclick = () => {
    $('item-dialog').close();
    change([[editing.id, { deleted: true }]], `Deleted ${editing.title}`);
  };

  const tf = $('trip-form');
  $('edit-trip').onclick = () => {
    const { meta } = read();
    for (const k of ['title', 'd1', 'd2']) tf.elements[k].value = meta[k];
    tf.elements.d2.min = meta.d1;
    $('trip-dialog').showModal();
  };
  tf.elements.d1.onchange = () => {
    const { d1, d2 } = tf.elements;
    if (!d1.value) return;
    d2.min = dayAfter(d1.value);
    if (!d2.value || d2.value <= d1.value) d2.value = dayAfter(d1.value);
  };
  tf.addEventListener('submit', () => {
    const { title, d1, d2 } = tf.elements;
    trip.edit([['trip', { title: title.value.trim() || 'Two days', d1: d1.value, d2: d2.value }]]);
  });

  for (const b of document.querySelectorAll('[data-close]')) b.onclick = () => b.closest('dialog').close();
  $('lock').onclick = async () => {
    if (trip.outbox.size && !confirm("Some changes haven't been saved to the shared plan yet. Lock and lose them?")) return;
    await trip.stop();
    location.reload();
  };
}

/* ---- Start ---- */

function openTrip(saved) {
  trip = new Trip(saved, draw);
  $('gate').hidden = true;
  $('app').hidden = false;
  setUpForms();
  draw();
  trip.save();
  trip.start();
  setInterval(() => draw(), 15000);
}

function showGate() {
  $('gate').hidden = false;
  const error = $('gate-error');
  const button = $('unlock').querySelector('button');
  if (!configured) {
    button.disabled = true;
    error.textContent = "The shared storage isn't connected yet.";
    return;
  }
  $('password').focus();
  $('unlock').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    button.disabled = true;
    button.textContent = 'Opening';
    error.textContent = '';
    try {
      const derived = await deriveTrip($('password').value);
      if (await roomExists(derived.room)) {
        $('password').value = '';
        openTrip(derived);
        return;
      }
      error.textContent = 'No plan opens with that password. Check it and try again.';
    } catch (err) {
      error.textContent = err.status
        ? 'The shared storage returned an error. Try again in a minute.'
        : "Can't reach the plan. Check your connection and try again.";
    }
    button.disabled = false;
    button.textContent = 'Open the plan';
  });
}

const saved = await loadLocal();
if (saved && configured) openTrip(saved);
else showGate();
