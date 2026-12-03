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
  monthRows: 4,               // weeks visible at once in Month view (fewer = taller days)
  maxChips: 4,                // events shown per day before "+N more"
  homeView: null,             // null = Today (Tomorrow in the evening); or force a view name
  slideshowIdleMs: 2 * 60 * 1000,  // untouched this long -> photo slideshow
  slideMs: 15 * 1000,         // time per photo
  photoListMs: 30 * 60 * 1000, // re-read the photo list this often
  slideEvents: 12,            // most event lines shown over a photo before "+N more"
};
const MONTH_ROWS = CFG.monthRows, MAX_CHIPS = CFG.maxChips;
const params = new URLSearchParams(location.search);
// ?slideshow=1 starts the slideshow right away; ?idle=10 makes it start after 10 s (for testing)
if (params.get('idle')) CFG.slideshowIdleMs = Number(params.get('idle')) * 1000;
if (params.get('slide')) CFG.slideMs = Number(params.get('slide')) * 1000;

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
  view: null, byDay: new Map(), weather: new Map(), loaded: false, failing: false,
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

// ------------------------------------------------------------------ weather
// Icons are inline SVG (48x48 box). Forecast codes are WMO weather codes.
const SUN = '<circle cx="24" cy="24" r="9" fill="#ffc933"/><g stroke="#ffc933" stroke-width="3.5" stroke-linecap="round">' +
  [0, 45, 90, 135, 180, 225, 270, 315].map((a) => `<line x1="24" y1="6" x2="24" y2="10" transform="rotate(${a} 24 24)"/>`).join('') + '</g>';
const CLOUD = '<path d="M14 35h20a7 7 0 0 0 .8-13.95A10 10 0 0 0 15.4 20.2 7.5 7.5 0 0 0 14 35z" fill="#dfe6f5" stroke="#9aa7c7" stroke-width="2" stroke-linejoin="round"/>';
const cloud = (dy = 0) => `<g transform="translate(0 ${dy})">${CLOUD}</g>`;
const drops = '<g stroke="#4da3f0" stroke-width="3.5" stroke-linecap="round"><line x1="19" y1="38" x2="17" y2="44"/><line x1="27" y1="38" x2="25" y2="44"/><line x1="35" y1="38" x2="33" y2="44"/></g>';
const ICONS = {
  sun: SUN,
  partly: `<g transform="translate(-6 -7) scale(.7) translate(10 10)">${SUN}</g>${cloud(2)}`,
  cloud: cloud(0),
  rain: cloud(-4) + drops,
  snow: cloud(-4) + '<g fill="#8fb8ee"><circle cx="19" cy="40" r="2.6"/><circle cx="27" cy="43" r="2.6"/><circle cx="35" cy="40" r="2.6"/></g>',
  storm: cloud(-5) + '<polygon points="26,33 19,43 25,43 22,49 33,38 27,38 30,33" fill="#ffc933" stroke="#e0a800" stroke-width="1" stroke-linejoin="round"/>',
};
function weatherKind(code) {
  if (code === 0) return 'sun';
  if (code <= 2) return 'partly';
  if (code === 3 || code === 45 || code === 48) return 'cloud';
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return 'rain';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow';
  if (code >= 95) return 'storm';
  return 'cloud';
}
const weatherIcon = (w) => `<svg viewBox="0 0 48 48" aria-hidden="true">${ICONS[weatherKind(w.code)]}</svg>`;
async function loadWeather() {
  try {
    const r = await fetch('/api/weather', { cache: 'no-store' });
    if (!r.ok) return;
    const j = await r.json();
    state.weather = new Map(Object.entries(j.days || {}));
    if (state.loaded) render(false);
  } catch (err) { /* keep whatever we had */ }
}

// -------------------------------------------------------------------- fetch
async function fetchEvents(start, end) {
  const r = await fetch(`/api/events?start=${keyOf(start)}&end=${keyOf(end)}`, { cache: 'no-store' });
  if (!r.ok) throw new Error(r.status);
  return (await r.json()).events;
}
async function refresh(quickFirst) {
  state.range = computeRange();
  loadWeather();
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
  if (slide.active) showEventOverlay();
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
    const wx = state.weather.get(k);
    h += `<div class="wcol${d.getMonth() % 2 ? ' alt' : ''}" data-k="${k}"><div class="wh">${wx ? `<span class="wx">${weatherIcon(wx)}</span>` : ''}<small>${DAYS[d.getDay()].slice(0, 3)}</small><i class="${k === today ? 'today' : ''}">${d.getDate()}</i><em>${d.getDate() === 1 ? MONTHS[d.getMonth()] : ''}</em></div>`;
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
      const list = eventsOn(k), shown = list.length > MAX_CHIPS ? MAX_CHIPS - 1 : list.length;
      const label = d.getDate() === 1 ? `${MONTHS[d.getMonth()].slice(0, 3)} 1` : d.getDate();
      const wx = state.weather.get(k);
      h += `<div class="cell${d.getMonth() % 2 ? ' alt' : ''}" data-k="${k}"><div class="ch-head"><span class="dn${k === state.today ? ' today' : ''}">${label}</span>${wx ? `<span class="wx">${weatherIcon(wx)}</span>` : ''}</div>`;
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
  sc.style.setProperty('--rowh', sc.clientHeight / MONTH_ROWS + 'px');
}

// ---------------------------------------------------------- scrolling / title
function scrollToToday(sc, smooth) {
  const behavior = smooth ? 'smooth' : 'auto';
  const i = weekdayIndexOf(new Date());
  if (state.view === 'month') {
    const rowH = sc.clientHeight / MONTH_ROWS;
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
    const rowH = sc.clientHeight / MONTH_ROWS;
    const row =Math.max(0, Math.floor((sc.scrollTop + sc.clientHeight / 2) / rowH));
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
  const wx = state.weather.get(state.modalKey);
  $('#mwx').innerHTML = wx ? `${weatherIcon(wx)}<span>${wx.hi}° / ${wx.lo}°</span>` : '';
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

// ---------------------------------------------------------------- slideshow
// Idle photo frame: photos from the server's raw_images folder on black, with the
// day's events (tomorrow's after 6 pm) overlaid at the top left. A tap closes it.
const slide = { active: false, photos: [], deck: [], last: null, front: 0, timer: null, token: 0 };
const ssEl = $('#slideshow'), ssLayers = ssEl.querySelectorAll('.slide'), ssEvents = $('#ss-events');

async function loadPhotos() {
  try {
    const r = await fetch('/api/photos', { cache: 'no-store' });
    if (!r.ok) return;
    const names = (await r.json()).photos || [];
    const have = new Set(names);
    slide.photos = names;
    slide.deck = slide.deck.filter((n) => have.has(n));   // drop photos that are gone
  } catch (err) { /* keep the list we had */ }
}

// Random order without repeats until every photo has been shown once
function nextPhoto() {
  if (!slide.deck.length) {
    slide.deck = slide.photos.slice();
    for (let i = slide.deck.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [slide.deck[i], slide.deck[j]] = [slide.deck[j], slide.deck[i]];
    }
    if (slide.deck.length > 1 && slide.deck[slide.deck.length - 1] === slide.last) slide.deck.unshift(slide.deck.pop());
  }
  return slide.deck.pop();
}

const cleanTitle = (t) => {
  t = t.replace('SCHOOLS CLOSED', 'Schools Closed').replace('HOLIDAY RECESS', 'Holiday Recess');
  return t.length > 40 ? t.slice(0, 40) + '...' : t;
};
function showEventOverlay() {
  const tomorrow = new Date().getHours() >= CFG.eveningStart;
  const list = eventsOn(keyOf(addDays(startOfDay(new Date()), tomorrow ? 1 : 0)));
  if (!state.loaded || !list.length) { ssEvents.hidden = true; return; }   // no events, no caption
  const lines = list.map((e) => (e.allDay ? '' : `(${longTime(new Date(e.sort))}) `) + cleanTitle(e.title));
  if (lines.length > CFG.slideEvents) {
    const extra = lines.length - (CFG.slideEvents - 1);
    lines.length = CFG.slideEvents - 1; lines.push(`+${extra} more`);
  }
  ssEvents.innerHTML = [tomorrow ? 'Tomorrow:' : 'Today:', ...lines].map((l) => `<div>${esc(l)}</div>`).join('');
  ssEvents.hidden = false;
}

function advanceSlide() {
  clearTimeout(slide.timer);
  if (!slide.active) return;
  const again = (ms) => { slide.timer = setTimeout(advanceSlide, ms); };
  if (!slide.photos.length) { loadPhotos().then(() => again(CFG.slideMs)); return; }
  const name = nextPhoto(), token = ++slide.token;
  const img = new Image();
  img.onload = () => {
    if (!slide.active || token !== slide.token) return;
    slide.last = name;
    const back = ssLayers[1 - slide.front];
    back.src = img.src;
    back.classList.add('on'); ssLayers[slide.front].classList.remove('on');
    slide.front = 1 - slide.front;
    showEventOverlay();
    again(CFG.slideMs);
  };
  img.onerror = () => { if (slide.active && token === slide.token) again(1000); };  // skip a bad file quickly
  img.src = `/photos/${encodeURIComponent(name)}`;
}

async function startSlideshow(manual) {
  if (slide.active) return;
  if (!slide.photos.length) await loadPhotos();
  if (slide.active) return;
  if (!slide.photos.length) {          // nothing to show: no black screen
    slide.retryAt = Date.now() + 60000;  // idle trigger: look again in a minute
    if (manual === true) {
      const b = $('#slideshow-btn'); b.textContent = 'No photos';
      setTimeout(() => { b.textContent = 'Slideshow'; }, 2500);
    }
    return;
  }
  slide.active = true; slide.last = null;
  ssLayers.forEach((l) => l.classList.remove('on'));
  showEventOverlay();
  ssEl.hidden = false;
  advanceSlide();
}
function stopSlideshow() {
  if (!slide.active) return;
  slide.active = false; slide.token++; clearTimeout(slide.timer);
  ssEl.hidden = true;
  ssLayers.forEach((l) => { l.classList.remove('on'); l.removeAttribute('src'); });
}

// click (not pointerdown) so the tap that closes it can't also land on the calendar underneath
ssEl.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); stopSlideshow(); });
document.addEventListener('keydown', () => stopSlideshow());
$('#slideshow-btn').addEventListener('click', () => startSlideshow(true));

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
loadPhotos();
setInterval(loadPhotos, CFG.photoListMs);
setInterval(() => {   // checked every second so the slideshow starts close to the idle limit
  if (!slide.active && Date.now() - state.lastActive > CFG.slideshowIdleMs && Date.now() >= (slide.retryAt || 0)) startSlideshow();
}, 1000);
})();
