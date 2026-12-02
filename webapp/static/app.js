(() => {
'use strict';

// ------------------------------------------------------------------ settings
// URL overrides for testing: ?theme=dark|light  ?home=today|tomorrow|week|month
const CFG = {
  idleMs: 5 * 60 * 1000,      // go back to the home view after this long untouched
  refreshMs: 5 * 60 * 1000,   // re-read the calendars this often
  nightStart: 21, nightEnd: 6, // dark theme from 9 pm to 6 am
  eveningStart: 18,           // after 6 pm the home view is Tomorrow
  monthsBack: 6, monthsFwd: 6,
  homeView: null,             // null = Today (Tomorrow in the evening); or force a view name
};
const params = new URLSearchParams(location.search);

const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const DAYS = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
const $ = (s) => document.querySelector(s);
const pad = (n) => String(n).padStart(2, '0');
const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseKey = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const state = {
  view: null, byDay: new Map(), loaded: false, failing: false,
  today: keyOf(new Date()), range: null, lastActive: Date.now(), modalKey: null,
};

// -------------------------------------------------------------------- dates
function computeRange() {
  const t = startOfDay(new Date());
  let s = new Date(t.getFullYear(), t.getMonth() - CFG.monthsBack, 1);
  s = addDays(s, -s.getDay());                                   // back to a Sunday
  let e = new Date(t.getFullYear(), t.getMonth() + CFG.monthsFwd + 1, 0);
  e = addDays(e, 6 - e.getDay());                                // forward to a Saturday
  return { start: s, end: e };
}
const weekdayIndexOf = (d) => Math.round((startOfDay(d) - state.range.start) / 864e5);

// -------------------------------------------------------------- time format
const hour12 = (d) => `${d.getHours() % 12 || 12}${d.getMinutes() ? ':' + pad(d.getMinutes()) : ''}`;
const ampm = (d) => (d.getHours() < 12 ? 'am' : 'pm');
const shortTime = (d) => hour12(d) + ampm(d)[0];
const longTime = (d) => `${hour12(d)} ${ampm(d)}`;
function timeRange(s, e) {
  if (!e || e <= s) return longTime(s);
  return ampm(s) === ampm(e) ? `${hour12(s)} – ${longTime(e)}` : `${longTime(s)} – ${longTime(e)}`;
}

// ------------------------------------------------------------------- colors
const paint = (ev) => `--c:${ev.color}`;

// ------------------------------------------------------------------ ingest
function ingest(events) {
  const m = new Map();
  const put = (k, ev) => { (m.get(k) || m.set(k, []).get(k)).push(ev); };
  for (const e of events) {
    const color = /^#[0-9a-f]{6}$/i.test(e.color || '') ? e.color : '#616161';
    const base = { title: e.title, color, allDay: e.allDay };
    if (e.allDay) {
      const end = parseKey(e.end);                                // exclusive
      for (let d = parseKey(e.start), n = 0; d < end && n < 60; d = addDays(d, 1), n++) {
        put(keyOf(d), { ...base, sort: -1, range: 'All day' });
      }
    } else {
      const s = new Date(e.start), en = new Date(e.end);
      put(keyOf(s), { ...base, sort: s.getTime(), short: shortTime(s), range: timeRange(s, en) });
    }
  }
  for (const list of m.values()) {
    list.sort((a, b) => a.sort - b.sort || a.title.localeCompare(b.title));
  }
  state.byDay = m;
}
const eventsOn = (k) => state.byDay.get(k) || [];

// -------------------------------------------------------------------- fetch
async function fetchEvents(start, end) {
  const r = await fetch(`/api/events?start=${keyOf(start)}&end=${keyOf(end)}`, { cache: 'no-store' });
  if (!r.ok) throw new Error(r.status);
  return (await r.json()).events;
}
async function refresh(quickFirst) {
  state.range = computeRange();
  try {
    if (quickFirst) {  // show something fast, then fill in the rest of the year
      const t = startOfDay(new Date());
      ingest(await fetchEvents(addDays(t, -31), addDays(t, 62)));
      state.loaded = true; state.failing = false; render(true);
    }
    ingest(await fetchEvents(state.range.start, state.range.end));
    state.loaded = true; state.failing = false;
  } catch (err) {
    state.failing = true;
  }
  render(!state.loaded);
  updateClock();
}

// ------------------------------------------------------------------- render
const scroller = () => $('.scroller');
function render(reset) {
  const sc = scroller();
  const keep = !reset && sc && state.renderedView === state.view ? [sc.scrollLeft, sc.scrollTop] : null;
  const v = $('#view');
  if (!state.loaded) {
    v.innerHTML = `<div class="empty">${state.failing ? 'Waiting for the calendar…' : 'Loading calendar…'}</div>`;
    state.renderedView = null;
  } else if (state.view === 'today' || state.view === 'tomorrow') {
    renderDay(v);
  } else if (state.view === 'week') {
    renderWeek(v);
  } else {
    renderMonth(v);
  }
  state.renderedView = state.loaded ? state.view : null;
  const ns = scroller();
  if (ns) {
    if (keep) { ns.scrollLeft = keep[0]; ns.scrollTop = keep[1]; } else scrollToToday(ns, false);
    enableMouseDrag(ns);
    ns.addEventListener('scroll', updateTitle, { passive: true });
  }
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.view === state.view));
  updateTitle();
  if (state.modalKey) fillModal();
}

function dayTarget() {
  return state.view === 'tomorrow' ? addDays(startOfDay(new Date()), 1) : startOfDay(new Date());
}

function agendaRows(list) {
  if (!list.length) return '<div class="empty" style="padding:4rem 0">Nothing planned</div>';
  return list.map((e) => `<div class="row" style="${paint(e)}"><div class="tm">${esc(e.range)}</div><div class="nm">${esc(e.title)}</div></div>`).join('');
}

function renderDay(v) {
  v.innerHTML = `<div class="scroller day">${agendaRows(eventsOn(keyOf(dayTarget())))}</div>`;
}

function renderWeek(v) {
  let h = '<div class="scroller week">';
  const total = weekdayIndexOf(state.range.end) + 1;
  const today = state.today;
  for (let i = 0; i < total; i++) {
    const d = addDays(state.range.start, i), k = keyOf(d);
    h += `<div class="wcol${d.getMonth() % 2 ? ' alt' : ''}" data-k="${k}"><div class="wh"><small>${DAYS[d.getDay()].slice(0, 3)}</small><i class="${k === today ? 'today' : ''}">${d.getDate()}</i><em>${d.getDate() === 1 ? MONTHS[d.getMonth()] : ''}</em></div>`;
    for (const e of eventsOn(k)) {
      h += `<div class="card" style="${paint(e)}"><small>${esc(e.allDay ? 'All day' : e.range)}</small><span>${esc(e.title)}</span></div>`;
    }
    h += '</div>';
  }
  v.innerHTML = h + '</div>';
}

function renderMonth(v) {
  let h = '<div class="dow">' + DAYS.map((d) => `<div>${d.slice(0, 3)}</div>`).join('') + '</div><div class="scroller month">';
  const weeks = (weekdayIndexOf(state.range.end) + 1) / 7;
  for (let w = 0; w < weeks; w++) {
    h += '<div class="wk">';
    for (let i = 0; i < 7; i++) {
      const d = addDays(state.range.start, w * 7 + i), k = keyOf(d);
      const list = eventsOn(k), shown = list.length > 3 ? 2 : list.length;
      const label = d.getDate() === 1 ? `${MONTHS[d.getMonth()].slice(0, 3)} 1` : d.getDate();
      h += `<div class="cell${d.getMonth() % 2 ? ' alt' : ''}" data-k="${k}"><span class="dn${k === state.today ? ' today' : ''}">${label}</span>`;
      for (let j = 0; j < shown; j++) {
        const e = list[j];
        h += `<div class="chip" style="${paint(e)}">${e.allDay ? '' : `<b>${e.short}</b>`}${esc(e.title)}</div>`;
      }
      if (list.length > shown) h += `<div class="more">+${list.length - shown} more</div>`;
      h += '</div>';
    }
    h += '</div>';
  }
  v.innerHTML = h + '</div>';
  const sc = scroller();
  sc.style.setProperty('--rowh', sc.clientHeight / 5 + 'px');
}

// ---------------------------------------------------------- scrolling / title
function scrollToToday(sc, smooth) {
  const behavior = smooth ? 'smooth' : 'auto';
  const i = weekdayIndexOf(new Date());
  if (state.view === 'month') {
    const rowH = sc.clientHeight / 5;
    sc.scrollTo({ top: Math.max(0, Math.floor(i / 7) - 1) * rowH, behavior });
  } else if (state.view === 'week') {
    sc.scrollTo({ left: i * (sc.clientWidth / 5.5), behavior });
  } else {
    sc.scrollTo({ top: 0, behavior });
  }
}

function updateTitle() {
  const t1 = $('#t1'), t2 = $('#t2'), sc = scroller();
  if (state.view === 'today' || state.view === 'tomorrow') {
    const d = dayTarget();
    t1.textContent = `${DAYS[d.getDay()]}`;
    t2.textContent = `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
  } else if (state.view === 'week' && sc && state.loaded) {
    const colW = sc.clientWidth / 5.5;
    const a = addDays(state.range.start, Math.round(sc.scrollLeft / colW)), b = addDays(a, 4);
    const mo = (d) => MONTHS[d.getMonth()].slice(0, 3);
    t1.textContent = a.getMonth() === b.getMonth() ? `${mo(a)} ${a.getDate()} – ${b.getDate()}` : `${mo(a)} ${a.getDate()} – ${mo(b)} ${b.getDate()}`;
    t2.textContent = `${a.getFullYear()}`;
  } else if (state.view === 'month' && sc && state.loaded) {
    const rowH = sc.clientHeight / 5;
    const row = Math.max(0, Math.floor((sc.scrollTop + sc.clientHeight / 2) / rowH));
    const d = addDays(state.range.start, row * 7 + 3);
    t1.textContent = MONTHS[d.getMonth()];
    t2.textContent = `${d.getFullYear()}`;
  } else {
    t1.textContent = ''; t2.textContent = '';
  }
}

// Mouse drag-to-scroll (for testing on a desktop; touch scrolls natively)
function enableMouseDrag(el) {
  let down = false, moved = false, sx = 0, sy = 0, sl = 0, st = 0;
  el.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'mouse') return;
    down = true; moved = false; sx = e.clientX; sy = e.clientY; sl = el.scrollLeft; st = el.scrollTop;
  });
  el.addEventListener('pointermove', (e) => {
    if (!down) return;
    const dx = e.clientX - sx, dy = e.clientY - sy;
    if (Math.abs(dx) + Math.abs(dy) > 8) moved = true;
    if (moved) { el.scrollLeft = sl - dx; el.scrollTop = st - dy; }
  });
  const up = () => { down = false; };
  el.addEventListener('pointerup', up); el.addEventListener('pointerleave', up);
  el.addEventListener('click', (e) => { if (moved) { e.stopPropagation(); e.preventDefault(); moved = false; } }, true);
}

// -------------------------------------------------------------------- modal
function openModal(k) { state.modalKey = k; $('#modal').hidden = false; fillModal(); }
function closeModal() { state.modalKey = null; $('#modal').hidden = true; }
function fillModal() {
  const d = parseKey(state.modalKey);
  $('#mtitle').textContent = `${DAYS[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}`;
  $('#mbody').innerHTML = agendaRows(eventsOn(state.modalKey));
}

// ------------------------------------------------------------ views / input
function homeView() {
  if (CFG.homeView) return CFG.homeView;
  return new Date().getHours() >= CFG.eveningStart ? 'tomorrow' : 'today';
}
function setView(v) { state.view = v; closeModal(); render(true); }

$('#tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.view === state.view) { const sc = scroller(); if (sc && state.loaded) scrollToToday(sc, true); }
  else setView(b.dataset.view);
});
$('#view').addEventListener('click', (e) => {
  const c = e.target.closest('.cell, .wcol'); if (c) openModal(c.dataset.k);
});
$('#mclose').addEventListener('click', closeModal);
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });
document.addEventListener('contextmenu', (e) => e.preventDefault());
['pointerdown', 'touchstart', 'wheel', 'keydown'].forEach((n) =>
  document.addEventListener(n, () => { state.lastActive = Date.now(); }, { passive: true, capture: true }));
window.addEventListener('resize', () => render(false));

// --------------------------------------------------------- clock / theme / idle
function applyTheme() {
  let night = new Date().getHours() >= CFG.nightStart || new Date().getHours() < CFG.nightEnd;
  const forced = params.get('theme');
  if (forced) night = forced === 'dark';
  document.documentElement.dataset.theme = night ? 'dark' : 'light';
}
function updateClock() {
  const n = new Date();
  $('#c1').textContent = `${n.getHours() % 12 || 12}:${pad(n.getMinutes())} ${ampm(n)}`;
  const c2 = $('#c2');
  c2.className = state.failing ? 'err' : '';
  c2.textContent = state.failing ? 'Offline – showing saved events' : `${DAYS[n.getDay()].slice(0, 3)}, ${MONTHS[n.getMonth()].slice(0, 3)} ${n.getDate()}`;
}
function tick() {
  applyTheme(); updateClock();
  const k = keyOf(new Date());
  if (k !== state.today) { state.today = k; refresh(false); }   // midnight rollover
  const away = state.view !== homeView() || state.modalKey || (scroller() && (scroller().scrollTop > 0 || scroller().scrollLeft > 0));
  if (Date.now() - state.lastActive > CFG.idleMs && away && !state.idleHandled) {
    state.idleHandled = true; setView(homeView());
  }
  if (Date.now() - state.lastActive <= CFG.idleMs) state.idleHandled = false;
}

// -------------------------------------------------------------------- start
state.view = params.get('home') || homeView();
state.range = computeRange();
applyTheme(); updateClock(); render(true);
refresh(true);
// Retry quickly until the first load works (the server may start after the browser), then every 5 min
let retry = setInterval(() => { if (state.loaded) clearInterval(retry); else refresh(true); }, 5000);
setInterval(() => refresh(false), CFG.refreshMs);
setInterval(tick, 10000);
})();
