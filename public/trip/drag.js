// Blocking out, moving and resizing time on the grid.
// Mouse: press and drag. Touch: hold first, so a normal swipe still scrolls.
import { DAY_START, DAY_END, DAY_LENGTH, toMin, toTime } from './time.js';

const SNAP = 15;
const HOLD_MS = 350;
const snap = (m) => Math.round(m / SNAP) * SNAP;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function setUpDragging({ root, cols, scroller, eventBox, itemById, toast, onCreate, onPlace, onEnd, onSwipe }) {
  let press = null; // finger or button down, not yet a drag
  let drag = null;
  let endedAt = 0;

  const minuteAt = (y) => {
    const box = cols.getBoundingClientRect();
    return DAY_START + ((y - box.top) / box.height) * DAY_LENGTH;
  };
  const columnAt = (x) => {
    const shown = [...cols.children].filter((c) => c.offsetWidth);
    return shown.find((c) => x < c.getBoundingClientRect().right) || shown.at(-1);
  };

  function begin() {
    clearTimeout(press.timer);
    const { mode, item, x, y, touch } = press;
    if (item?.fixed && mode !== 'create') {
      toast('This is booked. Open it to change the time.');
      press = null;
      endedAt = performance.now();
      return;
    }
    drag = { mode, item, touch, x, y, grab: item?.start ? minuteAt(y) - toMin(item.start) : 0 };
    if (mode === 'create') drag.anchor = clamp(Math.floor(minuteAt(y) / (touch ? 30 : SNAP)) * (touch ? 30 : SNAP), DAY_START, DAY_END - 60);
    drag.day = columnAt(x)?.dataset.day;
    drag.source = item && root.querySelector(`.event[data-id="${CSS.escape(item.id)}"]`);
    drag.source?.classList.add('lifted');
    document.documentElement.classList.add('dragging');
    document.documentElement.classList.toggle('resizing', mode === 'resize');
    if (touch) navigator.vibrate?.(10);
    drag.frame = requestAnimationFrame(follow);
    update();
  }

  // Works out the slot under the pointer and shows it.
  function update() {
    const { mode, item, anchor, x, y } = drag;
    const at = minuteAt(y);
    let slot;
    if (mode === 'create') {
      const other = clamp(snap(at), DAY_START, DAY_END);
      const from = Math.min(anchor, other);
      const to = Math.max(anchor + SNAP, other);
      slot = { day: drag.day, start: from, mins: drag.moved ? to - from : 60 };
    } else if (mode === 'resize') {
      const start = toMin(item.start);
      slot = { day: item.day, start, mins: clamp(snap(at) - start, SNAP, DAY_END - start) };
    } else {
      const overnight = item.start && toMin(item.start) + item.mins > DAY_END;
      const latest = DAY_END - (overnight ? SNAP : item.mins);
      const over = scroller.getBoundingClientRect();
      if (mode === 'idea' && (x > over.right || x < over.left || y < over.top)) slot = null;
      else slot = { day: columnAt(x)?.dataset.day, start: clamp(snap(at - drag.grab), DAY_START, latest), mins: item.mins };
    }
    const key = JSON.stringify(slot);
    if (key === drag.key) return;
    drag.key = key;
    drag.slot = slot;
    drag.ghost?.remove();
    if (!slot) return;
    drag.ghost = eventBox({
      kind: 'activity', title: 'New plan', status: 'planned', ...item, id: 'ghost', start: toTime(slot.start), mins: slot.mins,
    }, { ghost: true });
    cols.querySelector(`[data-day="${slot.day}"]`).append(drag.ghost);
  }

  // Scroll when held near the top or bottom edge.
  function follow() {
    if (!drag) return;
    const box = scroller.getBoundingClientRect();
    const inside = drag.x >= box.left && drag.x <= box.right;
    const pull = drag.y < box.top + 70 ? drag.y - box.top - 70 : drag.y > box.bottom - 50 ? drag.y - box.bottom + 50 : 0;
    if (drag.moved && inside && pull) { scroller.scrollTop += clamp(pull / 6, -12, 12); update(); }
    drag.frame = requestAnimationFrame(follow);
  }

  function finish(keep) {
    clearTimeout(press?.timer);
    press = null;
    if (!drag) return;
    const { slot, mode, item, ghost, moved, source, frame } = drag;
    cancelAnimationFrame(frame);
    drag = null;
    endedAt = performance.now();
    document.documentElement.classList.remove('dragging', 'resizing');
    source?.classList.remove('lifted');
    const clean = () => { ghost?.remove(); onEnd(); };
    if (keep && slot && mode === 'create') { onCreate(slot, clean); return; }
    const same = slot && item?.start && slot.day === item.day && slot.start === toMin(item.start) && slot.mins === item.mins;
    if (keep && moved && slot && item && !same) onPlace(item.id, slot);
    clean();
  }

  root.addEventListener('pointerdown', (ev) => {
    if (ev.button || !ev.isPrimary || drag) return;
    const touch = ev.pointerType !== 'mouse';
    const event = ev.target.closest('.event');
    const idea = ev.target.closest('.idea');
    const col = ev.target.closest('.col');
    if (!event && !col && !(idea && !touch)) return;
    if (event?.dataset.tail) return; // moved from the evening it starts on
    const el = event || idea;
    const mode = !el ? 'create' : idea ? 'idea' : ev.target.closest('.grip') ? 'resize' : 'move';
    press = { mode, item: el && itemById(el.dataset.id), x: ev.clientX, y: ev.clientY, touch, time: performance.now() };
    if (touch) press.timer = setTimeout(begin, HOLD_MS);
  });

  addEventListener('pointermove', (ev) => {
    if (!ev.isPrimary) return;
    if (press && !drag) {
      const far = Math.hypot(ev.clientX - press.x, ev.clientY - press.y);
      if (press.touch) { if (far > 8) { clearTimeout(press.timer); press.swipe = true; } return; }
      if (far < 4) return;
      begin();
    }
    if (!drag) return;
    if (Math.hypot(ev.clientX - drag.x, ev.clientY - drag.y) > (drag.moved ? 0 : 3) || !drag.touch) drag.moved = true;
    if (drag.moved) { drag.x = ev.clientX; drag.y = ev.clientY; update(); }
  });

  addEventListener('pointerup', (ev) => {
    if (!ev.isPrimary) return;
    if (press?.swipe && !drag) {
      const dx = ev.clientX - press.x;
      if (Math.abs(dx) > 60 && Math.abs(dx) > 2 * Math.abs(ev.clientY - press.y) && performance.now() - press.time < 700) onSwipe(dx < 0 ? 1 : -1);
    }
    finish(true);
  });
  addEventListener('pointercancel', () => finish(false));
  addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && drag) finish(false); });
  addEventListener('blur', () => finish(false));
  // Once something is picked up, the finger moves it instead of scrolling.
  addEventListener('touchmove', (ev) => { if (drag) ev.preventDefault(); }, { passive: false });
  root.addEventListener('contextmenu', (ev) => { if (drag || press?.touch) ev.preventDefault(); });

  // A plain click or tap on empty time blocks out an hour.
  cols.addEventListener('click', (ev) => {
    const col = ev.target.closest('.col');
    if (!col || ev.target.closest('.event') || justEnded()) return;
    const slot = { day: col.dataset.day, start: clamp(Math.floor(minuteAt(ev.clientY) / 30) * 30, DAY_START, DAY_END - 60), mins: 60 };
    onCreate(slot, () => {});
  });

  const justEnded = () => performance.now() - endedAt < 80;
  return { active: () => Boolean(drag), justEnded };
}
