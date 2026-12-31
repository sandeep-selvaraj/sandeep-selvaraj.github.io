import { deriveTrip } from './crypto.js';
import { Trip, configured, roomExists, loadLocal } from './sync.js';
import { setUpDragging } from './drag.js';
import {
  DAYS, DAY_START, DAY_LENGTH, DAY_END, toMin, toTime, span, iso, addDays, fmt, dayOf, onDay, lanes, guessStart,
} from './time.js';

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

const KINDS = {
  food: ['Food', 'M7 3v7a2 2 0 0 0 4 0V3M9 12v9M17 21V3c-2 1-3 4-3 7s1 4 3 4'],
  drinks: ['Drinks', 'M5 8h11v6a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5zM16 10h1a2.5 2.5 0 0 1 0 5h-1M8 3v2M12 3v2'],
  museum: ['Museum', 'M3 9l9-5 9 5zM5 20h14M6 12v5M10 12v5M14 12v5M18 12v5'],
  activity: ['Activity', 'M12 3l2.7 5.700 6.300.8-4.600 4.300 1.200 6.200L12 17l-5.600 3 1.200-6.200L3 9.500l6.300-.8z'],
  sight: ['Sight', 'M12 21s-6-5.500-6-11a6 6 0 0 1 12 0c0 5.500-6 11-6 11zM12 10h.01'],
  travel: ['Travel', 'M6 4h12v12H6zM6 11h12M9 16l-2 4M15 16l2 4'],
  other: ['Other', 'M6 12h.01M12 12h.01M18 12h.01'],
};
const CHECK = 'M4 12.500l5 5L20 6.500';
const FIELDS = { title: '', kind: 'activity', day: '', start: '', mins: 60, fixed: false, place: '', link: '', note: '', status: 'planned' };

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
const kindIcon = (it) => icon(it.status === 'done' ? CHECK : KINDS[it.kind][1]);

/* ---- State ---- */

let trip;
let view = sessionStorage.getItem('trip-view') || '';
let drawn = '';
let opened = false;
let seenDates = false;
let toastTimer;
let dragging;

function read() {
  const all = trip.items();
  const saved = all.get('trip');
  const meta = { title: saved?.title || 'Our trip', d1: saved?.d1 || guessStart(new Date()) };
  const items = [...all].filter(([id, it]) => id !== 'trip' && !it.deleted)
    .map(([id, it]) => ({ ...FIELDS, ...it, kind: KINDS[it.kind] ? it.kind : 'other', id }))
    .sort((a, b) => (a.start ? toMin(a.start) : 0) - (b.start ? toMin(b.start) : 0) || (a.created || 0) - (b.created || 0));
  return { meta, items };
}
const itemById = (id) => read().items.find((it) => it.id === id);

function clock(meta) {
  const now = new Date();
  const min = toMin(`${now.getHours()}:${now.getMinutes()}`);
  return { min, day: dayOf(meta.d1, iso(now)) };
}
const dayLabel = (meta, day) => fmt(addDays(meta.d1, day - 1), { weekday: 'short', day: 'numeric' });

// Apply edits, and offer to take them back.
function change(patches, message) {
  const before = trip.items();
  const undo = patches.map(([id, patch]) => {
    const old = before.get(id) || { deleted: true };
    return [id, Object.fromEntries(Object.keys(patch).map((k) => [k, old[k] ?? (k === 'deleted' ? false : FIELDS[k] ?? '')]))];
  });
  trip.edit(patches);
  toast(message, () => trip.edit(undo));
}
const create = (values) => trip.edit([[crypto.randomUUID(), { ...FIELDS, ...values, created: Date.now() }]]);

function toast(message, undo) {
  clearTimeout(toastTimer);
  const box = $('toast');
  box.replaceChildren(message, undo ? h('button', { type: 'button', onclick: () => { box.hidden = true; undo(); } }, 'Undo') : '');
  box.hidden = false;
  toastTimer = setTimeout(() => { box.hidden = true; }, 6000);
}

/* ---- Drawing ---- */

function eventBox(it, { lane = 0, of = 1, ghost = false, fresh = false } = {}) {
  const from = toMin(it.start);
  const mins = Math.min(it.mins, DAY_END - from);
  const { start, mins: total } = it.whole || it;
  const times = `${start} to ${toTime(toMin(start) + total)}`;
  const short = mins < 50;
  const roomy = mins >= 75;
  return h(ghost ? 'div' : 'button', {
    type: ghost ? null : 'button',
    class: `event${short ? ' short' : ''}${it.status !== 'planned' ? ' over' : ''}${ghost ? ' ghost' : ''}${fresh ? ' fresh' : ''}`,
    'data-kind': it.kind, 'data-id': it.id, 'data-key': it.tail ? `${it.id}-tail` : it.id, 'data-tail': it.tail,
    'aria-label': [it.title, KINDS[it.kind][0], times, it.place, it.fixed && 'booked', it.status !== 'planned' && it.status].filter(Boolean).join(', '),
    '--at': (from - DAY_START) / DAY_LENGTH, '--for': mins / DAY_LENGTH, '--lane': lane / of, '--share': 1 / of,
  },
  h('span', { class: 'name' }, !short && kindIcon(it), short ? `${it.title}, ${it.tail ? `until ${toTime(it.mins)}` : it.start}` : it.title),
  !short && h('span', { class: roomy ? null : 'line' }, [times, it.fixed && 'booked', !roomy && it.place].filter(Boolean).join(', ')),
  roomy && it.place && h('span', {}, it.place),
  !ghost && !it.fixed && !it.tail && h('i', { class: 'grip' }));
}

function draw(fresh = new Set()) {
  drawSync();
  if (dragging?.active()) return; // redrawn when the drag ends
  const { meta, items } = read();
  const today = clock(meta);

  // Fix the guessed dates in the shared plan once we know nobody has set any.
  if (trip.status === 'synced' && !seenDates) {
    seenDates = true;
    if (!trip.items().get('trip')?.d1) { trip.edit([['trip', { d1: meta.d1 }]]); return; }
  }
  if (![...DAYS, 'all', 'ideas'].includes(view)) view = today.day || '1';
  const signature = JSON.stringify([meta, items, view, today]);
  if (signature === drawn) return;
  drawn = signature;
  const focused = document.activeElement?.dataset?.key;

  $('app').dataset.view = view;
  document.title = $('title').textContent = meta.title;
  const last = addDays(meta.d1, DAYS.length - 1);
  $('dates').textContent = `${fmt(meta.d1, { day: 'numeric', month: 'long' })} to ${fmt(last, { day: 'numeric', month: 'long' })}`;

  const date = (day, opts) => fmt(addDays(meta.d1, day - 1), opts);
  const ideas = items.filter((it) => !it.day);
  $('tabs').replaceChildren(...[
    ...DAYS.map((d) => [d, date(d, { weekday: 'short' }), date(d, { day: 'numeric' })]),
    ['all', 'All', String(DAYS.length)], ['ideas', 'Ideas', String(ideas.length)],
  ].map(([id, small, big]) => h('button', {
    type: 'button', 'data-key': `tab-${id}`, 'aria-pressed': String(view === id), class: today.day === id ? 'today' : null,
    onclick: () => show(id),
  }, small, h('b', {}, big))));

  $('heads').replaceChildren(...DAYS.map((d) => h('div', { class: `head${today.day === d ? ' today' : ''}`, 'data-day': d },
    date(d, { weekday: 'short' }), h('b', {}, date(d, { day: 'numeric' })))));

  const pill = (it) => h('button', { class: `pill${it.status !== 'planned' ? ' over' : ''}`, type: 'button', 'data-kind': it.kind, 'data-id': it.id, 'data-key': it.id }, kindIcon(it), h('span', { class: 'name' }, it.title));
  const loose = items.filter((it) => it.day && !it.start);
  $('anytime').hidden = !loose.some((it) => view === 'all' || view === it.day || wide.matches);
  $('anytime').replaceChildren(...DAYS.map((d) => h('div', { class: 'loose', 'data-day': d }, loose.filter((it) => it.day === d).map(pill))));

  $('cols').replaceChildren(...DAYS.map((d) => {
    const mine = onDay(items, d);
    return h('div', { class: 'col', 'data-day': d },
      lanes(mine).map(({ item, lane, of }) => eventBox(item, { lane, of, fresh: fresh.has(item.id) })),
      today.day === d && h('div', { class: 'nowline', '--at': (today.min - DAY_START) / DAY_LENGTH }));
  }));

  $('idea-list').replaceChildren(...(ideas.length ? ideas.map((it) => h('button', {
    class: `idea${fresh.has(it.id) ? ' fresh' : ''}`, type: 'button', 'data-kind': it.kind, 'data-id': it.id, 'data-key': it.id,
  }, kindIcon(it), h('span', {}, it.title, it.place && h('small', {}, it.place))))
    : [h('p', { class: 'hint' }, wide.matches ? 'Collect places here, then drag them onto a day.' : 'Collect places here, then tap one to give it a day and time.')]));

  drawNow(items, today);
  if (focused) document.querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  if (!opened) { opened = true; scrollToStart(today); }
}

function scrollToStart({ day, min }) {
  const at = day ? min - 90 : 8 * 60;
  $('scroller').scrollTop = ((at - DAY_START) / DAY_LENGTH) * $('grid').offsetHeight;
}

function show(id) {
  const fromIdeas = view === 'ideas';
  view = id;
  sessionStorage.setItem('trip-view', id);
  draw();
  if (fromIdeas && id !== 'ideas' && !$('scroller').scrollTop) scrollToStart(clock(read().meta));
}

function drawSync() {
  const n = trip.outbox.size;
  const waiting = n === 1 ? '1 change waiting' : `${n} changes waiting`;
  const text = trip.status === 'offline' ? (n ? `Offline, ${waiting}` : 'Offline')
    : trip.status === 'error' ? (n ? `Can't save, ${waiting}` : "Can't reach the plan")
      : n ? 'Saving' : trip.status === 'synced' ? 'Saved' : 'Loading';
  const el = $('sync');
  if (el.textContent !== text) el.textContent = text;
  el.classList.toggle('warn', trip.status === 'offline' || trip.status === 'error');
}

/* ---- On the day ---- */

function todaysPlan(items, { min, day }) {
  const plan = items.filter((it) => day && it.day === day && it.start && it.status === 'planned');
  const later = plan.filter((it) => toMin(it.start) > min);
  // Before anything has started today, last night may still be going.
  const tail = day && onDay(items, day).filter((it) => it.tail && it.status === 'planned' && it.mins > min).pop();
  const started = plan.filter((it) => toMin(it.start) <= min).pop();
  const current = started || tail?.whole;
  const end = started ? toMin(started.start) + started.mins : tail?.mins;
  return { current, end, later, next: later[0] };
}

function drawNow(items, today) {
  const { current, end, next } = todaysPlan(items, today);
  const box = $('now');
  box.hidden = !current && !next;
  if (box.hidden) return;
  // Times come first so a long name can't push them out of view.
  const upcoming = next && `Next ${next.start}: ${next.title}, in ${span(toMin(next.start) - today.min)}`;
  box.replaceChildren(
    h('div', {},
      h('p', {}, current ? `${end >= today.min ? 'Until' : 'Ended'} ${toTime(end)}: ${current.title}` : upcoming),
      current && next && h('p', {}, upcoming)),
    current && h('button', { type: 'button', 'data-key': 'now-done', onclick: () => change([[current.id, { status: 'done' }]], 'Marked as done') }, 'Done') || '',
    h('button', { type: 'button', 'data-key': 'now-late', title: 'Push the rest of today back 15 minutes', onclick: () => runLate(15) }, '15 min late'));
}

// Stretch what's happening now and push the rest of today back, except bookings.
function runLate(by) {
  const { meta, items } = read();
  const { current, later } = todaysPlan(items, clock(meta));
  const move = later.filter((it) => !it.fixed && toMin(it.start) + by < DAY_END);
  const patches = move.map((it) => [it.id, { start: toTime(toMin(it.start) + by) }]);
  if (current) patches.push([current.id, { mins: current.mins + by }]);
  if (!patches.length) { toast('Everything left today is booked, so nothing moved'); return; }
  const kept = later.length - move.length;
  change(patches, `Pushed back ${by} min${kept ? `, ${kept} booked kept` : ''}`);
}

/* ---- Editor ---- */

let editing;
let length = 60;

function radios(box, name, options, selected) {
  box.replaceChildren(...options.map(([value, label, mark]) =>
    h('label', { 'data-kind': name === 'kind' ? value : null },
      h('input', { type: 'radio', name, value, checked: value === selected }), h('span', {}, mark && icon(mark), label))));
}

function editItem(item = {}) {
  const { meta } = read();
  editing = { ...FIELDS, ...item };
  const f = $('item-form').elements;
  radios($('kinds'), 'kind', Object.entries(KINDS).map(([k, [label, mark]]) => [k, label, mark]), editing.kind);
  radios($('days'), 'day', [...DAYS.map((d) => [d, dayLabel(meta, d)]), ['', 'Idea']], editing.day);
  radios($('statuses'), 'status', [['planned', 'Planned'], ['done', 'Done'], ['skipped', 'Skipped']], editing.status);
  for (const k of ['title', 'start', 'place', 'link', 'note']) f[k].value = editing[k];
  f.fixed.checked = editing.fixed;
  length = editing.mins;
  f.end.value = editing.start ? toTime(toMin(editing.start) + length) : '';
  $('delete').hidden = !editing.id;
  $('status-field').hidden = !editing.id || !editing.day;
  $('time-error').textContent = '';
  refreshForm();
  $('item-dialog').showModal();
  $('item-dialog').scrollTop = 0;
  if (!editing.id) f.title.focus();
  else $('item-dialog').querySelector('[type=submit]').focus({ preventScroll: true });
}

function safeLink(s) {
  try { const u = new URL(s); return /^https?:$/.test(u.protocol) ? u.href : ''; } catch { return ''; }
}

function refreshForm(ev) {
  const f = $('item-form').elements;
  if (ev?.target === f.start && f.start.value) f.end.value = toTime(toMin(f.start.value) + length); // keep the length
  if (ev?.target === f.end && f.start.value && f.end.value) length = lengthBetween(f.start.value, f.end.value);
  const overnight = f.start.value && f.end.value && toMin(f.end.value) < toMin(f.start.value) && toMin(f.end.value) > 0;
  $('time-error').textContent = '';
  $('overnight').hidden = !overnight;
  $('times').hidden = !f.day.value;
  f.fixed.closest('label').hidden = !f.day.value || !f.start.value;
  const place = f.place.value.trim();
  $('open-map').hidden = !place;
  $('open-map').href = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}`;
  const link = safeLink(f.link.value.trim());
  $('open-link').hidden = !link;
  $('open-link').href = link;
}

// An end earlier than the start means the next day.
const lengthBetween = (start, end) => (toMin(end) - toMin(start) + DAY_LENGTH) % DAY_LENGTH;

function saveItem(ev) {
  const f = ev.target.elements;
  const start = f.day.value ? f.start.value : '';
  let mins = editing.mins;
  if (start && f.end.value) {
    mins = lengthBetween(start, f.end.value);
    if (!mins) {
      ev.preventDefault();
      $('time-error').textContent = 'Start and end are the same. Choose a later end.';
      f.end.focus();
      return;
    }
  }
  const link = f.link.value.trim();
  const values = {
    title: f.title.value.trim() || KINDS[f.kind.value][0], kind: f.kind.value, day: f.day.value, start, mins,
    fixed: Boolean(start) && f.fixed.checked, place: f.place.value.trim(),
    link: link && !/^[a-z]+:/i.test(link) ? `https://${link}` : link,
    note: f.note.value.trim(), status: f.day.value ? f.status.value : 'planned',
  };
  if (!editing.id) { create(values); return; }
  // Send only what was changed here, so the other person's edits to the rest survive.
  const patch = Object.fromEntries(Object.entries(values).filter(([k, v]) => v !== editing[k]));
  if (Object.keys(patch).length) change([[editing.id, patch]], 'Saved');
}

/* ---- Wiring ---- */

const wide = matchMedia('(min-width: 56rem)');

function place(id, { day, start, mins }) {
  const { meta } = read();
  change([[id, { day, start: toTime(start), mins }]], `${dayLabel(meta, day)}, ${toTime(start)} to ${toTime(start + mins)}`);
}

function setUp() {
  $('hours').replaceChildren(...Array.from({ length: 24 }, (_, i) =>
    h('span', { 'data-hour': i }, toTime(i * 60))));
  for (const s of $('hours').children) s.style.top = `${(s.dataset.hour / 24) * 100}%`;

  dragging = setUpDragging({
    root: $('app'), cols: $('cols'), scroller: $('scroller'), eventBox, itemById, toast,
    onCreate: (slot, done) => { editItem({ day: slot.day, start: toTime(slot.start), mins: slot.mins }); $('item-dialog').addEventListener('close', done, { once: true }); },
    onPlace: place,
    onEnd: () => { drawn = ''; draw(); },
    onSwipe: (step) => {
      const next = DAYS[DAYS.indexOf(view) + step];
      if (!wide.matches && DAYS.includes(view) && next) show(next);
    },
  });

  $('app').addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-id]');
    if (el && !dragging.justEnded()) { const it = itemById(el.dataset.id); if (it) editItem(it); }
  });

  // Keyboard version of dragging: Alt with arrows moves, adding Shift changes the length.
  $('cols').addEventListener('keydown', (ev) => {
    const el = ev.target.closest('.event');
    const step = { ArrowUp: [0, -15], ArrowDown: [0, 15], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[ev.key];
    if (!el || !ev.altKey || !step) return;
    ev.preventDefault();
    const it = itemById(el.dataset.id);
    if (it.fixed) { toast('This is booked. Open it to change the time.'); return; }
    const start = toMin(it.start) + (ev.shiftKey ? 0 : step[1]);
    const mins = it.mins + (ev.shiftKey ? step[1] : 0);
    const day = String(Number(it.day) + (ev.shiftKey ? 0 : step[0]));
    if (DAYS.includes(day) && start >= DAY_START && start < DAY_END && mins >= 15 && (start + mins <= DAY_END || start <= toMin(it.start))) place(it.id, { day, start, mins });
  });

  $('add').onclick = () => {
    const { meta } = read();
    const today = clock(meta);
    const day = DAYS.includes(view) && !wide.matches ? view : today.day || '1';
    if (view === 'ideas' && !wide.matches) { editItem(); return; }
    const start = day === today.day ? Math.min(Math.ceil(today.min / 30) * 30, DAY_END - 60) : 10 * 60;
    editItem({ day, start: toTime(start) });
  };
  $('idea-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const input = ev.target.elements.title;
    if (input.value.trim()) create({ title: input.value.trim(), kind: 'sight' });
    input.value = '';
  });
  $('item-form').addEventListener('input', refreshForm);
  $('item-form').addEventListener('submit', saveItem);
  $('delete').onclick = () => {
    $('item-dialog').close();
    change([[editing.id, { deleted: true }]], `Deleted ${editing.title}`);
  };

  const tf = $('trip-form');
  $('edit-trip').onclick = () => {
    const { meta } = read();
    tf.elements.title.value = meta.title;
    tf.elements.d1.value = meta.d1;
    $('trip-dialog').showModal();
  };
  tf.addEventListener('submit', () => {
    trip.edit([['trip', { title: tf.elements.title.value.trim() || 'Our trip', d1: tf.elements.d1.value }]]);
  });

  for (const b of document.querySelectorAll('[data-close]')) b.onclick = () => b.closest('dialog').close();
  for (const d of document.querySelectorAll('dialog')) {
    // Clicking outside closes, unless that would throw away something typed.
    let touched = false;
    d.addEventListener('input', () => { touched = true; });
    d.addEventListener('close', () => { touched = false; });
    d.addEventListener('click', (ev) => { if (ev.target === d && !touched) d.close(); });
  }
  wide.addEventListener('change', () => { drawn = ''; draw(); });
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
  setUp();
  draw();
  trip.save();
  trip.start();
  setInterval(() => draw(), 15000);
}

// One per wrong password. The last one stays, and says what to actually do.
const WRONG = [
  'Wrong password. The alarm just went off. Act natural.',
  'Wrong again. The guard has put down their sandwich.',
  'Still wrong. The getaway driver is pretending not to know you.',
  'Wrong. The heist is now a group project. Ask your partner in crime for the password.',
];

function showGate() {
  let misses = 0;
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
    button.textContent = 'Cracking the safe';
    error.textContent = '';
    try {
      const derived = await deriveTrip($('password').value);
      if (await roomExists(derived.room)) {
        $('password').value = '';
        openTrip(derived);
        return;
      }
      error.textContent = WRONG[Math.min(misses++, WRONG.length - 1)];
      $('password').select();
    } catch (err) {
      error.textContent = err.status
        ? 'The shared storage returned an error. Try again in a minute.'
        : "Can't reach the plan. Check your connection and try again.";
    }
    button.disabled = false;
    button.textContent = "I'm in";
  });
}

history.scrollRestoration = 'manual'; // open at a useful hour, not wherever it was
const saved = await loadLocal();
if (saved && configured) openTrip(saved);
else showGate();
