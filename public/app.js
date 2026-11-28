// Gesundheitstagebuch – Frontend (ohne Build-Schritt)

// ---------- Hilfsfunktionen ----------
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n) => String(n).padStart(2, '0');
const isoDate = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const nowTime = (d = new Date()) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const parseDate = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };

function fmtDay(s) {
  const d = parseDate(s);
  const today = isoDate();
  const yesterday = isoDate(new Date(Date.now() - 86400000));
  const tomorrow = isoDate(new Date(Date.now() + 86400000));
  const base = d.toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
  if (s === today) return `Heute · ${base}`;
  if (s === yesterday) return `Gestern · ${base}`;
  if (s === tomorrow) return `Morgen · ${base}`;
  return base;
}
const fmtShort = (s) => parseDate(s).toLocaleDateString('de-DE', { day: 'numeric', month: 'short' });
function fmtDur(min) {
  if (min == null) return '–';
  const h = Math.floor(min / 60), m = Math.round(min % 60);
  return h ? `${h} h ${pad(m)} min` : `${m} min`;
}
const fmtClock = (iso) => (iso ? new Date(iso).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) : '');
function toLocalInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `${isoDate(d)}T${nowTime(d)}`;
}

async function api(path, opts = {}) {
  const res = await fetch(`/api${path}`, {
    ...opts,
    headers: { 'content-type': 'application/json', ...(opts.headers || {}) },
    body: opts.body && typeof opts.body !== 'string' ? JSON.stringify(opts.body) : opts.body,
  });
  if (res.status === 401 && !/^\/(zepp|strong|runkeeper)\//.test(path) && path !== '/login') {
    showLogin();
    throw new Error('Nicht angemeldet');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Fehler ${res.status}`), { data });
  return data;
}

let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3500);
}

// ---------- Datenmodell der Bereiche ----------
const SPECIALTIES = [
  'Hausarzt', 'Allergologie', 'Augenarzt', 'Chirurgie', 'Dermatologie', 'Endokrinologie', 'Gastroenterologie', 'Gynäkologie',
  'HNO', 'Innere Medizin', 'Kardiologie', 'Kieferorthopädie', 'Labor', 'Nephrologie', 'Neurologie', 'Notaufnahme', 'Onkologie',
  'Orthopädie', 'Physiotherapie', 'Pneumologie', 'Psychiatrie', 'Psychotherapie', 'Radiologie', 'Rheumatologie', 'Schmerztherapie',
  'Sportmedizin', 'Unfallchirurgie', 'Urologie', 'Zahnarzt', 'Sonstige',
];
const BODY_REGIONS = [
  'Kopf', 'Augen', 'Ohren', 'Nase / Nebenhöhlen', 'Mund / Zähne', 'Hals / Nacken', 'Brust / Herz', 'Atemwege / Lunge', 'Bauch / Verdauung',
  'Rücken', 'Schulter / Arme', 'Hände', 'Hüfte', 'Beine / Knie', 'Füße', 'Gelenke allgemein', 'Haut', 'Blase / Niere',
  'Psyche / Stimmung', 'Schlaf', 'Ganzer Körper', 'Sonstige',
];
const TRAINING_TYPES = ['Laufen', 'Radfahren', 'Krafttraining', 'Schwimmen', 'Wandern', 'Spazieren', 'Yoga', 'Mobility', 'HIIT', 'Fußball', 'Tennis', 'Rudern'];
const MEAL_TYPES = ['Frühstück', 'Mittagessen', 'Abendessen', 'Snack', 'Getränk'];

function defaultMealType() {
  const h = new Date().getHours();
  if (h < 10) return 'Frühstück';
  if (h < 14) return 'Mittagessen';
  if (h >= 17 && h < 22) return 'Abendessen';
  return 'Snack';
}

const SECTIONS = {
  doctor_visits: {
    route: 'arzt', label: 'Arztbesuche', short: 'Arzt', icon: '🩺', color: 'var(--doctor)', noun: 'Arztbesuch',
    fields: [
      { name: 'date', label: 'Datum', type: 'date', required: true, default: isoDate },
      { name: 'time', label: 'Uhrzeit', type: 'time' },
      { name: 'specialty', label: 'Fachrichtung', type: 'select', options: SPECIALTIES },
      { name: 'doctor', label: 'Arzt / Praxis', type: 'text' },
      { name: 'reason', label: 'Anlass', type: 'text', full: true, placeholder: 'z. B. Kontrolle, Rückenschmerzen …' },
      { name: 'findings', label: 'Befund / Diagnose', type: 'textarea', full: true },
      { name: 'treatment', label: 'Therapie / Medikamente', type: 'textarea', full: true },
      { name: 'follow_up', label: 'Folgetermin', type: 'date' },
      { name: 'notes', label: 'Notizen', type: 'textarea', full: true },
    ],
    item: (r) => ({
      title: r.specialty || r.doctor || 'Arztbesuch',
      sub: [r.specialty && r.doctor, r.reason, r.findings].filter(Boolean).join(' · '),
      meta: [r.time, r.follow_up && `↻ ${fmtShort(r.follow_up)}`].filter(Boolean).join('<br>'),
    }),
  },
  complaints: {
    route: 'beschwerden', label: 'Beschwerden', short: 'Beschw.', icon: '🤕', color: 'var(--awake)', noun: 'Beschwerde', article: 'eine',
    fields: [
      { name: 'date', label: 'Aufgetreten am', type: 'date', required: true, default: isoDate },
      { name: 'time', label: 'Uhrzeit', type: 'time', default: () => nowTime() },
      { name: 'complaint', label: 'Beschwerde', type: 'text', required: true, full: true, placeholder: 'z. B. Kopfschmerzen, Übelkeit, Knieschmerzen …' },
      { name: 'body_region', label: 'Körperregion', type: 'select', options: BODY_REGIONS },
      { name: 'duration', label: 'Dauer', type: 'text', placeholder: 'z. B. 3 Stunden, seit 2 Tagen' },
      { name: 'severity', label: 'Stärke (1 = leicht, 10 = unerträglich)', type: 'chips', options: ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'], full: true },
      { name: 'description', label: 'Art / Verlauf', type: 'textarea', full: true, placeholder: 'z. B. stechend, pochend, zunehmend …' },
      { name: 'triggers', label: 'Mögliche Auslöser', type: 'text', full: true, placeholder: 'z. B. nach dem Essen, Stress, Training …' },
      { name: 'measures', label: 'Maßnahmen / Medikamente', type: 'textarea', full: true },
      { name: 'resolved_on', label: 'Abgeklungen am', type: 'date' },
      { name: 'resolved_time', label: 'Abgeklungen um', type: 'time' },
      { name: 'notes', label: 'Notizen', type: 'textarea', full: true },
    ],
    validate(d) {
      if (d.resolved_time && !d.resolved_on) return 'Bitte zur Uhrzeit auch angeben, an welchem Tag die Beschwerde abgeklungen ist.';
      const start = `${d.date}T${d.time || '00:00'}`;
      if (d.resolved_on && `${d.resolved_on}T${d.resolved_time || '23:59'}` < start) return '„Abgeklungen“ liegt vor dem Beginn der Beschwerde.';
      return null;
    },
    item: (r) => ({
      title: r.complaint,
      sub: [r.body_region, r.severity && `Stärke ${r.severity}/10`, r.duration, r.description, r.resolved_on ? `abgeklungen ${fmtShort(r.resolved_on)}${r.resolved_time ? `, ${r.resolved_time} Uhr` : ''}` : 'noch nicht abgeklungen']
        .filter(Boolean).join(' · '),
      meta: r.time || '',
    }),
  },
  meals: {
    route: 'essen', label: 'Ernährung', short: 'Essen', icon: '🍽️', color: 'var(--meal)', noun: 'Mahlzeit', article: 'eine',
    fields: [
      { name: 'date', label: 'Datum', type: 'date', required: true, default: isoDate },
      { name: 'time', label: 'Uhrzeit', type: 'time', default: () => nowTime() },
      { name: 'meal_type', label: 'Mahlzeit', type: 'chips', options: MEAL_TYPES, full: true, default: defaultMealType },
      { name: 'description', label: 'Was gab es?', type: 'textarea', required: true, full: true, placeholder: 'z. B. Haferflocken mit Beeren und Joghurt' },
      { name: 'calories', label: 'Kalorien (kcal)', type: 'number', min: 0, step: 1 },
      { name: 'notes', label: 'Verträglichkeit / Notizen', type: 'text' },
    ],
    item: (r) => ({
      title: r.meal_type || 'Mahlzeit',
      sub: [r.description, r.notes].filter(Boolean).join(' · '),
      meta: [r.time, r.calories != null && `${r.calories} kcal`].filter(Boolean).join('<br>'),
    }),
  },
  trainings: {
    route: 'training', label: 'Training', short: 'Training', icon: '🏃', color: 'var(--training)', noun: 'Training', article: 'ein',
    fields: [
      { name: 'date', label: 'Datum', type: 'date', required: true, default: isoDate },
      { name: 'time', label: 'Uhrzeit', type: 'time', default: () => nowTime() },
      { name: 'type', label: 'Sportart', type: 'text', required: true, list: TRAINING_TYPES, full: true },
      { name: 'duration_min', label: 'Dauer (min)', type: 'number', min: 0, step: 1 },
      { name: 'distance_km', label: 'Distanz (km)', type: 'number', min: 0, step: 0.01 },
      { name: 'intensity', label: 'Anstrengung (1 = locker, 5 = maximal)', type: 'chips', options: ['1', '2', '3', '4', '5'], full: true },
      { name: 'avg_hr', label: 'Ø Puls (bpm)', type: 'number', min: 30, max: 230 },
      { name: 'max_hr', label: 'Max. Puls (bpm)', type: 'number', min: 30, max: 240 },
      { name: 'calories', label: 'Kalorien (kcal)', type: 'number', min: 0 },
      { name: 'notes', label: 'Notizen', type: 'textarea', full: true, placeholder: 'Übungen, Gefühl, Beschwerden …' },
    ],
    item: (r) => ({
      title: r.type,
      sub: [r.duration_min != null && fmtDur(r.duration_min), r.distance_km != null && `${String(r.distance_km).replace('.', ',')} km`,
        r.intensity && `Anstrengung ${r.intensity}/5`, r.avg_hr && `Ø ${r.avg_hr} bpm`, r.max_hr && `max ${r.max_hr} bpm`,
        (r.notes || '').split('\n')[0].replace(/ · Importiert aus \w+$|^Importiert aus \w+$/, '')].filter(Boolean).join(' · '),
      meta: [r.time, r.calories != null && `${r.calories} kcal`].filter(Boolean).join('<br>'),
    }),
  },
  sleep: {
    route: 'schlaf', label: 'Schlaf', short: 'Schlaf', icon: '😴', color: 'var(--sleep)', noun: 'Schlafeintrag',
    fields: [
      { name: 'date', label: 'Aufgewacht am', type: 'date', required: true, default: isoDate },
      { name: 'score', label: 'Schlafscore', type: 'number', min: 0, max: 100 },
      { name: 'sleep_start', label: 'Eingeschlafen', type: 'datetime-local' },
      { name: 'sleep_end', label: 'Aufgewacht', type: 'datetime-local' },
      { name: 'total_min', label: 'Schlafdauer (min)', type: 'number', min: 0, hint: 'leer = aus den Phasen bzw. Ein-/Aufwachzeit berechnet' },
      { name: 'resting_hr', label: 'Ruhepuls (bpm)', type: 'number', min: 20, max: 200 },
      { name: 'hrv_ms', label: 'HRV (ms)', type: 'number', min: 1, max: 400, hint: 'Nächtliche Herzfrequenzvariabilität' },
      { name: 'readiness_score', label: 'Bereitschaft', type: 'number', min: 0, max: 100 },
      { name: 'deep_min', label: 'Tiefschlaf (min)', type: 'number', min: 0 },
      { name: 'light_min', label: 'Leichtschlaf (min)', type: 'number', min: 0 },
      { name: 'rem_min', label: 'REM (min)', type: 'number', min: 0 },
      { name: 'awake_min', label: 'Wach (min)', type: 'number', min: 0 },
      { name: 'notes', label: 'Notizen', type: 'textarea', full: true },
    ],
    beforeSave(data) {
      for (const k of ['sleep_start', 'sleep_end']) if (data[k]) data[k] = new Date(data[k]).toISOString();
      if (data.total_min == null || data.total_min === '') {
        const phases = ['deep_min', 'light_min', 'rem_min'].map((k) => Number(data[k]) || 0).reduce((a, b) => a + b, 0);
        if (phases) data.total_min = phases;
        else if (data.sleep_start && data.sleep_end) {
          data.total_min = Math.round((new Date(data.sleep_end) - new Date(data.sleep_start)) / 60000) - (Number(data.awake_min) || 0);
        }
      }
      return data;
    },
    toForm: (r) => ({ ...r, sleep_start: toLocalInput(r.sleep_start), sleep_end: toLocalInput(r.sleep_end) }),
  },
};

const ROUTES = [
  { route: '', label: 'Übersicht', short: 'Übersicht', icon: '🏠', render: renderDashboard },
  { route: 'kalender', label: 'Kalender', short: 'Kalender', icon: '📅', render: renderCalendar },
  ...Object.entries(SECTIONS).map(([key, s]) => ({ route: s.route, label: s.label, short: s.short, icon: s.icon, render: () => (key === 'sleep' ? renderSleep() : renderList(key)) })),
  { route: 'vitalwerte', label: 'Vitalwerte', short: 'Vital', icon: '❤️', render: renderVitals },
  { route: 'einstellungen', label: 'Einstellungen', short: 'Mehr', icon: '⚙️', render: renderSettings },
];

// ---------- Navigation ----------
function buildNav() {
  const links = ROUTES.map((r) => `<a href="#/${r.route}" data-route="${r.route}"><span class="ico">${r.icon}</span><span>${esc(r.label)}</span></a>`).join('');
  $('#nav').innerHTML = links;
  $('#tabbar').innerHTML = ROUTES.map((r) => `<a href="#/${r.route}" data-route="${r.route}"><span class="ico">${r.icon}</span><span>${esc(r.short)}</span></a>`).join('');
}

function currentRoute() {
  const r = location.hash.replace(/^#\/?/, '').split('?')[0];
  return ROUTES.find((x) => x.route === r) || ROUTES[0];
}

async function render() {
  const route = currentRoute();
  document.querySelectorAll('[data-route]').forEach((a) => a.classList.toggle('active', a.dataset.route === route.route));
  $('#tabbar .active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  $('#title').textContent = route.label;
  document.title = `${route.label} · Gesundheitstagebuch`;
  $('#topbar-actions').innerHTML = '';
  document.querySelectorAll('.fab').forEach((f) => f.remove());
  const view = $('#view');
  view.innerHTML = '<p class="muted">Lädt …</p>';
  try {
    await route.render(view);
  } catch (e) {
    if (e.message !== 'Nicht angemeldet') view.innerHTML = `<p class="status-err">${esc(e.message)}</p>`;
  }
}

function addButtons(key) {
  const s = SECTIONS[key];
  $('#topbar-actions').innerHTML = `<button class="btn primary desktop-only" id="add-btn">+ ${esc(s.noun)}</button>`;
  $('#add-btn').onclick = () => openForm(key);
  const fab = document.createElement('button');
  fab.className = 'fab';
  fab.setAttribute('aria-label', `${s.noun} hinzufügen`);
  fab.textContent = '+';
  fab.onclick = () => openForm(key);
  document.body.append(fab);
}

// ---------- Listenansicht ----------
function groupByDate(rows) {
  const groups = new Map();
  for (const r of rows) {
    if (!groups.has(r.date)) groups.set(r.date, []);
    groups.get(r.date).push(r);
  }
  return groups;
}

function itemHtml(key, r) {
  const s = SECTIONS[key];
  const it = s.item(r);
  return `<button class="item" data-key="${key}" data-id="${r.id}">
    <span class="dot" style="background:${s.color}"></span>
    <span class="body"><span class="title">${esc(it.title)}</span>${r.source && r.source !== 'manual' ? sourcePill(r.source) : ''}${it.sub ? `<div class="sub">${esc(it.sub)}</div>` : ''}</span>
    <span class="meta">${it.meta ? it.meta.split('<br>').map(esc).join('<br>') : ''}</span>
  </button>`;
}

const rowCache = new Map();
function bindItems(root) {
  root.querySelectorAll('.item[data-id]').forEach((el) => {
    el.onclick = () => openForm(el.dataset.key, rowCache.get(`${el.dataset.key}:${el.dataset.id}`));
  });
}

async function renderList(key, view = $('#view')) {
  const s = SECTIONS[key];
  addButtons(key);
  view.innerHTML = `<input class="search" type="search" placeholder="Suchen in ${esc(s.label)} …" id="search">
    <div id="list"></div>`;
  const load = async (q = '') => {
    const rows = await api(`/data/${key}?limit=500${q ? `&q=${encodeURIComponent(q)}` : ''}`);
    rows.forEach((r) => rowCache.set(`${key}:${r.id}`, r));
    const list = $('#list', view);
    if (!rows.length) {
      list.innerHTML = `<p class="empty">${q ? 'Keine Treffer.' : `Noch keine Einträge. Tippe auf „+“, um ${esc(`${s.article || 'einen'} ${s.noun}`)} anzulegen.`}</p>`;
      return;
    }
    list.innerHTML = [...groupByDate(rows)].map(([date, items]) => `
      <div class="day-group"><div class="day-head">${esc(fmtDay(date))}</div>
      <div class="list">${items.map((r) => itemHtml(key, r)).join('')}</div></div>`).join('');
    bindItems(list);
  };
  let t;
  $('#search', view).oninput = (e) => { clearTimeout(t); t = setTimeout(() => load(e.target.value.trim()), 250); };
  await load();
}

// ---------- Schlaf ----------
function stageBar(r) {
  const parts = [['deep_min', 'var(--deep)'], ['light_min', 'var(--light)'], ['rem_min', 'var(--rem)'], ['awake_min', 'var(--awake)']];
  const sum = parts.reduce((a, [k]) => a + (r[k] || 0), 0);
  if (!sum) return '';
  return `<div class="stagebar">${parts.map(([k, c]) => (r[k] ? `<span style="width:${(r[k] / sum) * 100}%;background:${c}" title="${k}"></span>` : '')).join('')}</div>`;
}
const LEGEND = `<div class="legend"><span><i style="background:var(--deep)"></i>Tief</span><span><i style="background:var(--light)"></i>Leicht</span><span><i style="background:var(--rem)"></i>REM</span><span><i style="background:var(--awake)"></i>Wach</span></div>`;

function sleepChart(rows, nights = 14) {
  const byDate = new Map(rows.map((r) => [r.date, r]));
  const days = [];
  for (let i = nights - 1; i >= 0; i--) days.push(isoDate(new Date(Date.now() - i * 86400000)));
  const W = 640, H = 200, padL = 28, padB = 22, padT = 8;
  const maxH = Math.max(9, ...days.map((d) => { const r = byDate.get(d); return r ? ((r.total_min || 0) + (r.awake_min || 0)) / 60 : 0; }));
  const yMax = Math.ceil(maxH);
  const bw = (W - padL) / days.length;
  const y = (h) => padT + (H - padT - padB) * (1 - h / yMax);
  let svg = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Schlafdauer der letzten ${nights} Nächte">`;
  for (let h = 0; h <= yMax; h += yMax > 10 ? 4 : 2) {
    svg += `<line class="grid-line" x1="${padL}" x2="${W}" y1="${y(h)}" y2="${y(h)}"/><text x="${padL - 6}" y="${y(h) + 4}" text-anchor="end">${h}h</text>`;
  }
  days.forEach((d, i) => {
    const r = byDate.get(d);
    const x = padL + i * bw + bw * 0.18, w = bw * 0.64;
    if (r) {
      let acc = 0;
      const stack = (r.deep_min || r.light_min || r.rem_min)
        ? [['deep_min', 'var(--deep)'], ['light_min', 'var(--light)'], ['rem_min', 'var(--rem)'], ['awake_min', 'var(--awake)']]
        : [['total_min', 'var(--sleep)'], ['awake_min', 'var(--awake)']];
      for (const [k, c] of stack) {
        const v = (r[k] || 0) / 60;
        if (!v) continue;
        svg += `<rect x="${x}" width="${w}" y="${y(acc + v)}" height="${y(acc) - y(acc + v)}" fill="${c}" rx="2"><title>${fmtShort(d)}: ${fmtDur(r.total_min)}</title></rect>`;
        acc += v;
      }
    }
    if (days.length <= 14 || i % 2 === 0) {
      svg += `<text x="${padL + i * bw + bw / 2}" y="${H - 6}" text-anchor="middle">${parseDate(d).getDate()}.</text>`;
    }
  });
  return svg + '</svg>';
}

function vitals(r) {
  const parts = [
    r.hrv_ms && `<span class="vital" title="Nächtliche Herzfrequenzvariabilität"><b>${r.hrv_ms}</b> ms HRV</span>`,
    r.resting_hr && `<span class="vital" title="Ruhepuls"><b>${r.resting_hr}</b> bpm Ruhepuls</span>`,
    r.readiness_score && `<span class="vital" title="Bereitschaft (Zepp)"><b>${r.readiness_score}</b> Bereitschaft</span>`,
  ].filter(Boolean);
  return parts.length ? `<div class="vitals">${parts.join('')}</div>` : '';
}

function sleepCard(r) {
  if (!r) return '<p class="muted">Noch keine Schlafdaten.</p>';
  return `<div class="row"><span class="big">${fmtDur(r.total_min)}</span>${r.score ? `<span class="score" title="Schlafscore">${r.score}</span>` : ''}</div>
    <div class="muted small">${esc(fmtDay(r.date))}${r.sleep_start ? ` · ${fmtClock(r.sleep_start)} – ${fmtClock(r.sleep_end)}` : ''}</div>
    ${stageBar(r)}${stageBar(r) ? LEGEND : ''}${vitals(r)}`;
}

/** Linien-Diagramm der nächtlichen HRV mit 7-Tage-Durchschnitt. */
function hrvChart(rows, nights = 30) {
  const byDate = new Map(rows.filter((r) => r.hrv_ms).map((r) => [r.date, r.hrv_ms]));
  if (!byDate.size) return '<p class="muted small" style="margin:0">Noch keine HRV-Werte. Sie kommen automatisch per Zepp-Sync oder lassen sich je Nacht manuell eintragen.</p>';
  const days = [];
  for (let i = nights - 1; i >= 0; i--) days.push(isoDate(new Date(Date.now() - i * 86400000)));
  const vals = days.map((d) => byDate.get(d) ?? null);
  const present = vals.filter((v) => v != null);
  const W = 640, H = 170, padL = 34, padB = 22, padT = 10;
  const lo = Math.max(0, Math.floor((Math.min(...present) - 5) / 10) * 10);
  const hi = Math.ceil((Math.max(...present) + 5) / 10) * 10;
  const bw = (W - padL) / days.length;
  const x = (i) => padL + i * bw + bw / 2;
  const y = (v) => padT + (H - padT - padB) * (1 - (v - lo) / (hi - lo || 1));
  // gleitender 7-Nächte-Durchschnitt (nur aus vorhandenen Werten)
  const avg = vals.map((_, i) => {
    const win = vals.slice(Math.max(0, i - 6), i + 1).filter((v) => v != null);
    return win.length >= 3 ? win.reduce((a, b) => a + b, 0) / win.length : null;
  });
  const path = (arr) => arr.map((v, i) => (v == null ? null : `${x(i)},${y(v)}`))
    .reduce((acc, p) => { if (!p) { acc.push([]); } else acc[acc.length - 1].push(p); return acc; }, [[]])
    .filter((seg) => seg.length > 1).map((seg) => `M${seg.join('L')}`).join('');
  let svg = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Nächtliche HRV der letzten ${nights} Nächte">`;
  const step = (hi - lo) > 40 ? 20 : 10;
  for (let v = lo; v <= hi; v += step) {
    svg += `<line class="grid-line" x1="${padL}" x2="${W}" y1="${y(v)}" y2="${y(v)}"/><text x="${padL - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`;
  }
  svg += `<path d="${path(avg)}" fill="none" stroke="var(--hrv)" stroke-width="2" stroke-dasharray="5 4" opacity=".55"/>`;
  svg += `<path d="${path(vals)}" fill="none" stroke="var(--hrv)" stroke-width="2"/>`;
  vals.forEach((v, i) => {
    if (v != null) svg += `<circle cx="${x(i)}" cy="${y(v)}" r="3.5" fill="var(--hrv)"><title>${fmtShort(days[i])}: ${v} ms</title></circle>`;
    if (days.length <= 14 || i % 2 === 0) svg += `<text x="${x(i)}" y="${H - 6}" text-anchor="middle">${parseDate(days[i]).getDate()}.</text>`;
  });
  return `${svg}</svg><div class="legend"><span><i style="background:var(--hrv)"></i>HRV je Nacht (ms)</span><span><i style="background:var(--hrv);opacity:.5"></i>Ø 7 Nächte</span></div>`;
}

async function renderSleep(view = $('#view')) {
  addButtons('sleep');
  const [rows, zepp] = await Promise.all([api('/data/sleep?limit=400'), api('/zepp/status')]);
  rows.forEach((r) => rowCache.set(`sleep:${r.id}`, r));
  const last = rows[0];
  const recent = rows.filter((r) => r.date >= isoDate(new Date(Date.now() - 7 * 86400000)));
  const avg = recent.length ? recent.reduce((a, r) => a + (r.total_min || 0), 0) / recent.length : null;
  const recentHrv = recent.filter((r) => r.hrv_ms);
  const avgHrv = recentHrv.length ? Math.round(recentHrv.reduce((a, r) => a + r.hrv_ms, 0) / recentHrv.length) : null;
  const zeppInfo = zepp.connected
    ? `<div class="row small muted">Amazfit/Zepp verbunden${zepp.lastSync ? ` · zuletzt ${new Date(zepp.lastSync).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })}` : ''}<span class="spacer"></span><button class="btn" id="sync-btn">↻ Synchronisieren</button></div>`
    : `<div class="row small muted">Amazfit Helio Strap noch nicht verbunden.<span class="spacer"></span><a class="btn" href="#/einstellungen">Verbinden</a></div>`;
  view.innerHTML = `
    <div class="grid">
      <div class="card"><h3>Letzte Nacht</h3>${sleepCard(last)}</div>
      <div class="card"><h3>Ø letzte 7 Nächte</h3>
        <div class="big">${avg != null ? fmtDur(avg) : '–'}</div>
        <div class="muted small">${recent.length} Nächte erfasst</div>
        ${avgHrv ? `<div class="vitals"><span class="vital"><b>${avgHrv}</b> ms HRV im Schnitt</span></div>` : ''}
        ${zepp.lastError ? `<p class="status-err small">${esc(zepp.lastError)}</p>` : ''}
      </div>
      <div class="card span-2"><h3>Schlafdauer – letzte 30 Nächte</h3>${sleepChart(rows, 30)}${LEGEND}<div style="margin-top:12px">${zeppInfo}</div></div>
      <div class="card span-2"><h3>Herzfrequenzvariabilität (HRV) – letzte 30 Nächte</h3>${hrvChart(rows, 30)}</div>
    </div>
    <h2 style="font-size:17px;margin:24px 4px 10px">Alle Nächte</h2>
    <div class="list" id="sleep-list">${rows.length ? rows.map((r) => `
      <button class="item" data-key="sleep" data-id="${r.id}">
        <span class="dot" style="background:var(--sleep)"></span>
        <span class="body"><span class="title">${esc(fmtDay(r.date))}</span>
          <div class="sub">${fmtDur(r.total_min)}${r.sleep_start ? ` · ${fmtClock(r.sleep_start)} – ${fmtClock(r.sleep_end)}` : ''}${r.hrv_ms ? ` · HRV ${r.hrv_ms} ms` : ''}${r.source === 'zepp' ? ' · <span class="pill">Zepp</span>' : ''}</div>
          ${stageBar(r)}
        </span>
        <span class="meta">${r.score ? `<span class="score">${r.score}</span>` : ''}</span>
      </button>`).join('') : '<p class="empty">Noch keine Schlafdaten.</p>'}</div>`;
  bindItems(view);
  const btn = $('#sync-btn', view);
  if (btn) btn.onclick = () => runSync(btn, 14);
}

async function runSync(btn, days) {
  btn.disabled = true;
  const label = btn.textContent;
  btn.textContent = 'Synchronisiere …';
  try {
    const { result } = await api('/zepp/sync', { method: 'POST', body: { days } });
    toast(`Zepp: ${result.inserted} neu, ${result.updated} aktualisiert (${result.days} Tage geprüft)`);
    render();
  } catch (e) {
    toast(e.message);
    btn.disabled = false;
    btn.textContent = label;
  }
}

// ---------- Übersicht ----------
async function renderDashboard(view = $('#view')) {
  const s = await api('/summary');
  const sleepRows = s.sleep;
  const lastSleep = sleepRows[sleepRows.length - 1];
  const weekAgo = isoDate(new Date(Date.now() - 6 * 86400000));
  const weekTrainings = s.trainings.filter((t) => t.date >= weekAgo);
  const weekMin = weekTrainings.reduce((a, t) => a + (t.duration_min || 0), 0);
  const kcalToday = s.mealsToday.reduce((a, m) => a + (m.calories || 0), 0);
  [...s.trainings.map((r) => ['trainings', r]), ...s.mealsToday.map((r) => ['meals', r])].forEach(([k, r]) => rowCache.set(`${k}:${r.id}`, r));
  if (s.lastVisit) rowCache.set(`doctor_visits:${s.lastVisit.id}`, s.lastVisit);
  (s.openComplaints || []).forEach((r) => rowCache.set(`complaints:${r.id}`, r));

  $('#topbar-actions').innerHTML = `<span class="muted small desktop-only">${esc(new Date().toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' }))}</span>`;

  const quick = Object.entries(SECTIONS).map(([k, sec]) => `<button class="btn" data-quick="${k}">${sec.icon} ${esc(sec.noun)}</button>`).join('');
  const upcoming = s.upcoming.length
    ? s.upcoming.map((u) => `<div class="row" style="padding:6px 0"><span class="dot" style="width:8px;height:8px;border-radius:50%;background:var(--doctor)"></span>
        <span><b>${esc(fmtShort(u.date))}</b>${u.time ? ` ${esc(u.time)}` : ''} · ${esc(u.specialty || u.doctor || 'Termin')}${u.kind === 'follow_up' ? ' <span class="pill">Folgetermin</span>' : ''}</span></div>`).join('')
    : '<p class="muted small" style="margin:0">Keine anstehenden Termine.</p>';

  view.innerHTML = `
    <div class="row" style="margin-bottom:16px">${quick}</div>
    <div class="grid">
      <a class="card" href="#/schlaf" style="text-decoration:none;color:inherit"><h3>😴 Letzte Nacht</h3>${sleepCard(lastSleep)}</a>
      <a class="card" href="#/training" style="text-decoration:none;color:inherit"><h3>🏃 Training · 7 Tage</h3>
        <div class="big">${weekTrainings.length}<span class="muted small" style="font-weight:400"> Einheiten</span></div>
        <div class="muted small">${fmtDur(weekMin)} gesamt${weekTrainings[0] ? ` · zuletzt ${esc(weekTrainings[0].type)} (${esc(fmtShort(weekTrainings[0].date))})` : ''}</div>
      </a>
      <div class="card"><h3>🍽️ Heute gegessen</h3>
        ${s.mealsToday.length ? `<div class="list">${s.mealsToday.map((m) => itemHtml('meals', m)).join('')}</div>
          ${kcalToday ? `<p class="muted small" style="margin:8px 0 0">Summe: ${kcalToday} kcal</p>` : ''}` : '<p class="muted small" style="margin:0">Noch nichts eingetragen.</p>'}
      </div>
      <div class="card"><h3>🩺 Termine</h3>${upcoming}
        ${s.lastVisit ? `<p class="muted small" style="margin:10px 0 0">Letzter Besuch: ${esc(fmtShort(s.lastVisit.date))} · ${esc(s.lastVisit.specialty || s.lastVisit.doctor || '')}${s.lastVisit.reason ? ` – ${esc(s.lastVisit.reason)}` : ''}</p>` : ''}
      </div>
      ${s.openComplaints?.length ? `<div class="card"><h3>🤕 Offene Beschwerden</h3>
        <div class="list">${s.openComplaints.map((c) => itemHtml('complaints', c)).join('')}</div>
        <p class="muted small" style="margin:8px 0 0">Noch nicht als abgeklungen markiert (letzte 30 Tage).</p></div>` : ''}
      <div class="card span-2"><h3>Schlaf · 14 Nächte</h3>${sleepChart(sleepRows, 14)}${LEGEND}</div>
    </div>`;
  view.querySelectorAll('[data-quick]').forEach((b) => { b.onclick = () => openForm(b.dataset.quick); });
  bindItems(view);
}

// ---------- Vitalwerte (Zepp) ----------

/** Allgemeines SVG-Diagramm: series = [{ points: [[x, y]], color, type: 'line'|'bar'|'dot'|'area', barWidth, maxGap }]. */
function svgChart({ series, xMin, xMax, yMin, yMax, xTicks = [], yTicks, height = 150, refLines = [], label = '', width = 340 }) {
  const W = width, H = height, padL = 36, padR = 10, padT = 8, padB = 20;
  const all = series.flatMap((s) => s.points.map((p) => p[1]));
  if (!all.length) return '';
  let lo = yMin ?? Math.min(...all), hi = yMax ?? Math.max(...all);
  if (yMin === undefined) { const span = hi - lo || Math.abs(hi) || 1; lo = Math.floor(lo - span * 0.1); hi = Math.ceil(hi + span * 0.1); }
  if (hi === lo) hi = lo + 1;
  const x = (v) => padL + ((v - xMin) / (xMax - xMin || 1)) * (W - padL - padR);
  const y = (v) => padT + (1 - (v - lo) / (hi - lo)) * (H - padT - padB);
  const ticks = yTicks || (() => {
    const raw = (hi - lo) / 4;
    const mag = 10 ** Math.floor(Math.log10(raw || 1));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || raw;
    const t = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) t.push(Math.round(v * 100) / 100);
    return t;
  })();
  let svg = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}">`;
  for (const t of ticks) svg += `<line class="grid-line" x1="${padL}" x2="${W - padR}" y1="${y(t)}" y2="${y(t)}"/><text x="${padL - 5}" y="${y(t) + 4}" text-anchor="end">${t.toLocaleString('de-DE')}</text>`;
  for (const r of refLines) svg += `<line x1="${padL}" x2="${W - padR}" y1="${y(r.y)}" y2="${y(r.y)}" stroke="${r.color}" stroke-dasharray="4 3" opacity=".7"/>`;
  for (const [v, text] of xTicks) {
    const anchor = v >= xMax ? 'end' : v <= xMin ? 'start' : 'middle';
    svg += `<text x="${x(v)}" y="${H - 5}" text-anchor="${anchor}">${esc(text)}</text>`;
  }
  for (const s of series) {
    const pts = s.points;
    if (s.type === 'bar') {
      const bw = Math.max(1, x(xMin + (s.barWidth || 1)) - x(xMin) - 1.5);
      for (const [px, py] of pts) {
        const c = typeof s.color === 'function' ? s.color(py) : s.color;
        svg += `<rect x="${x(px)}" y="${y(Math.max(py, lo))}" width="${bw}" height="${Math.max(0, y(lo) - y(Math.max(py, lo)))}" fill="${c}" rx="1.5"><title>${s.title ? s.title(px, py) : py}</title></rect>`;
      }
      continue;
    }
    if (s.type === 'dot') {
      for (const [px, py] of pts) svg += `<circle cx="${x(px)}" cy="${y(py)}" r="3" fill="${s.color}"><title>${s.title ? s.title(px, py) : py}</title></circle>`;
      continue;
    }
    // Linie, unterbrochen bei Lücken > maxGap
    const segs = [[]];
    pts.forEach((p, i) => {
      if (i && s.maxGap && p[0] - pts[i - 1][0] > s.maxGap) segs.push([]);
      segs[segs.length - 1].push(p);
    });
    for (const seg of segs) {
      if (!seg.length) continue;
      if (seg.length === 1) { svg += `<circle cx="${x(seg[0][0])}" cy="${y(seg[0][1])}" r="2.5" fill="${s.color}"/>`; continue; }
      const d = seg.map((p, i) => `${i ? 'L' : 'M'}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join('');
      if (s.type === 'area') svg += `<path d="${d}L${x(seg[seg.length - 1][0])},${y(lo)}L${x(seg[0][0])},${y(lo)}Z" fill="${s.color}" opacity=".18"/>`;
      svg += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.strokeWidth || 1.8}" stroke-linejoin="round"/>`;
    }
  }
  return `${svg}</svg>`;
}

const fmtNum = (v, d = 0) => (v == null ? '–' : Number(v).toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d }));
const fmtPace = (s) => `${Math.floor(s / 60)}:${pad(Math.round(s % 60))}`;

/** Kennzahlen der Trend-Kacheln, gruppiert. */
const VITAL_GROUPS = [
  ['Herz & Erholung', [
    { key: 'resting_hr', label: 'Ruhepuls', unit: 'bpm', type: 'line', color: 'var(--doctor)' },
    { key: 'sleep_hrv', label: 'HRV (Nacht)', unit: 'ms', type: 'line', color: 'var(--hrv)', baseline: 'hrv_baseline' },
    { key: 'readiness', label: 'Bereitschaft', unit: '/ 100', type: 'line', color: 'var(--primary)' },
    { key: 'body_charge_max', label: 'Body Charge (max.)', unit: '/ 100', type: 'line', color: 'var(--light)' },
    { key: 'hr_max', label: 'Puls max.', unit: 'bpm', type: 'line', color: 'var(--doctor)' },
  ]],
  ['Atmung & Sauerstoff', [
    { key: 'resp_rate', label: 'Atemfrequenz (Nacht)', unit: '/ min', type: 'line', color: 'var(--sleep)', digits: 1 },
    { key: 'spo2_avg', label: 'SpO₂ Ø', unit: '%', type: 'line', color: 'var(--deep)', digits: 1 },
    { key: 'odi', label: 'Atemaussetzer (ODI)', unit: '/ h', type: 'bar', color: 'var(--awake)', digits: 1, hint: 'Sauerstoff-Entsättigungen je Stunde Schlaf' },
    { key: 'spo2_breathing_score', label: 'Schlafatmung', unit: '/ 100', type: 'line', color: 'var(--sleep)' },
  ]],
  ['Schlaf (Zusatz)', [
    { key: 'time_in_bed_min', label: 'Zeit im Bett', unit: 'h', type: 'bar', color: 'var(--sleep)', scale: 1 / 60, digits: 1 },
    { key: 'sleep_latency_min', label: 'Einschlafdauer', unit: 'min', type: 'bar', color: 'var(--rem)' },
    { key: 'sleep_wake_count', label: 'Aufwachen', unit: '×', type: 'bar', color: 'var(--awake)' },
  ]],
  ['Körper', [
    { key: 'weight_kg', label: 'Gewicht', unit: 'kg', type: 'line', color: 'var(--primary)', digits: 1 },
    { key: 'bmi', label: 'BMI', type: 'line', color: 'var(--primary)', digits: 1 },
    { key: 'body_fat_pct', label: 'Körperfett', unit: '%', type: 'line', color: 'var(--meal)', digits: 1 },
    { key: 'skin_temp_offset', label: 'Hauttemperatur-Abweichung', unit: 'Rohwert', type: 'bar', color: (v) => (v >= 0 ? 'var(--awake)' : 'var(--light)'), hint: 'Abweichung vom persönlichen Basiswert; Einheit von Zepp nicht dokumentiert' },
    { key: 'lt_hr', label: 'Laktatschwelle Puls', unit: 'bpm', type: 'line', color: 'var(--doctor)' },
    { key: 'lt_pace', label: 'Laktatschwelle Pace', unit: 'min/km', type: 'line', color: 'var(--training)', format: fmtPace },
  ]],
];

/** Anzeigenamen der Datenquellen (Spalte "source" in metrics_daily / metrics_series). */
const SOURCE_LABELS = { zepp: 'Zepp', strong: 'Strong', runkeeper: 'Runkeeper' };
const sourcePill = (src) => `<span class="src-pill" title="Datenquelle">${esc(SOURCE_LABELS[src] || src)}</span>`;

const READINESS_PARTS = [
  ['readiness', 'Bereitschaft'], ['hrv_score', 'HRV'], ['rhr_score', 'Ruhepuls'], ['skin_temp_score', 'Hauttemperatur'], ['breathing_score', 'Schlafatmung'],
];

function trendCard(def, data, dates, metrics, source) {
  const rows = (data || []).map(([d, v]) => [d, v * (def.scale || 1)]);
  if (!rows.length) return '';
  const idx = new Map(dates.map((d, i) => [d, i]));
  const pts = rows.filter(([d]) => idx.has(d)).map(([d, v]) => [idx.get(d), v]);
  const vals = rows.map((r) => r[1]);
  const latest = rows[rows.length - 1];
  const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
  const show = (v) => (def.format ? def.format(v) : fmtNum(v, def.digits || 0));
  const refLines = [];
  if (def.ref) refLines.push({ y: def.ref, color: 'var(--muted)' });
  const base = metrics[def.baseline]?.[source];
  if (def.baseline && base?.length) refLines.push({ y: base[base.length - 1][1], color: def.color });
  const n = dates.length;
  const step = n > 40 ? 30 : n > 10 ? 10 : 2;
  const xTicks = dates.map((d, i) => [i, d]).filter(([i]) => (n - 1 - i) % step === 0).map(([i, d]) => [i + (def.type === 'bar' ? 0.5 : 0), fmtShort(d)]);
  const chart = svgChart({
    series: [{ points: pts, color: def.color, type: def.type === 'bar' ? 'bar' : 'line', barWidth: 1, maxGap: 3, title: (i, v) => `${fmtShort(dates[i])}: ${show(v)}` },
      ...(def.type === 'bar' ? [] : [{ points: pts, color: def.color, type: 'dot', title: (i, v) => `${fmtShort(dates[i])}: ${show(v)}` }])],
    xMin: 0, xMax: def.type === 'bar' ? n : n - 1, yMin: def.type === 'bar' ? Math.min(0, ...vals) : undefined,
    xTicks, height: 130, refLines, label: def.label,
  });
  return `<div class="card vital-card">
    <h3>${esc(def.label)} ${sourcePill(source)}</h3>
    <div class="row" style="align-items:baseline;gap:6px"><span class="big" style="font-size:24px">${show(latest[1])}</span><span class="muted small">${esc(def.unit || '')}</span>
      <span class="spacer"></span><span class="muted small">${esc(fmtShort(latest[0]))}</span></div>
    <div class="muted small">Ø ${show(avg)} ${esc(def.unit || '')} · ${vals.length} Tage${def.hint ? ` · ${esc(def.hint)}` : ''}</div>
    ${chart}
  </div>`;
}

/** Tagesverläufe (Minute des Tages auf der x-Achse). */
const DAY_SERIES = [
  { key: 'heart_rate', label: 'Herzfrequenz', unit: 'bpm', type: 'line', color: 'var(--doctor)', maxGap: 10 },
  { key: 'body_charge', label: 'Body Charge', unit: '/ 100', type: 'area', color: 'var(--light)', maxGap: 30, yMin: 0, yMax: 100 },
  { key: 'hrv', label: 'HRV (5-min-Mittel)', unit: 'ms', type: 'line', color: 'var(--hrv)', maxGap: 30 },
  { key: 'resp_rate', label: 'Atemfrequenz', unit: '/ min', type: 'line', color: 'var(--sleep)', maxGap: 30 },
  { key: 'spo2', label: 'SpO₂-Messungen', unit: '%', type: 'dot', color: 'var(--deep)' },
];
const DAY_TICKS = [0, 360, 720, 1080, 1440].map((m) => [m, `${pad(m / 60)}:00`]);
const fmtMin = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;

let vitalsRange = 30;
let vitalsDay = null;

async function renderVitals(view = $('#view')) {
  try { vitalsRange = Number(localStorage.getItem('vitalsRange')) || 30; } catch { /* egal */ }
  const from = isoDate(new Date(Date.now() - (vitalsRange - 1) * 86400000));
  const [{ metrics }, zepp] = await Promise.all([api(`/metrics/daily?from=${from}&to=${isoDate()}`), api('/zepp/status')]);
  const dates = [];
  for (let i = vitalsRange - 1; i >= 0; i--) dates.push(isoDate(new Date(Date.now() - i * 86400000)));

  $('#topbar-actions').innerHTML = `<div class="chips" id="range">${[7, 30, 90].map((r) => `<button type="button" class="${r === vitalsRange ? 'on' : ''}" data-r="${r}">${r} Tage</button>`).join('')}</div>`;
  $('#range').querySelectorAll('button').forEach((b) => {
    b.onclick = () => { vitalsRange = Number(b.dataset.r); try { localStorage.setItem('vitalsRange', vitalsRange); } catch { /* egal */ } render(); };
  });

  const hasAny = Object.keys(metrics).length > 0;
  const groups = VITAL_GROUPS.map(([title, defs]) => {
    const cards = defs.flatMap((d) => Object.entries(metrics[d.key] || {}).map(([src, data]) => trendCard(d, data, dates, metrics, src))).join('');
    return cards ? `<h2 class="section-title">${esc(title)}</h2><div class="grid vitals-grid">${cards}</div>` : '';
  }).join('');

  const partsSrc = Object.keys(metrics.readiness || {})[0] || 'zepp';
  const parts = READINESS_PARTS.map(([k, label]) => [label, metrics[k]?.[partsSrc]?.at(-1)]).filter(([, v]) => v);
  const partsCard = parts.length ? `<div class="card"><h3>Bereitschaft – Teilwerte (${esc(fmtShort(parts[0][1][0]))}) ${sourcePill(partsSrc)}</h3>
    ${parts.map(([label, [, v]]) => `<div class="meter"><span>${esc(label)}</span><div class="meter-bar"><i style="width:${v}%"></i></div><b>${v}</b></div>`).join('')}</div>` : '';

  view.innerHTML = `
    ${!zepp.connected ? `<div class="card" style="margin-bottom:14px"><div class="row small"><span>Amazfit/Zepp ist nicht verbunden – neue Werte kommen erst nach dem Verbinden.</span><span class="spacer"></span><a class="btn" href="#/einstellungen">Verbinden</a></div></div>` : ''}
    ${hasAny ? '' : '<p class="empty">Noch keine Vitalwerte. Sie werden beim Zepp-Abgleich automatisch geladen (Einstellungen → „Letzte 90 Tage nachladen“ für die Vergangenheit).</p>'}
    <h2 class="section-title">Tagesverlauf</h2>
    <div id="day-detail"></div>
    ${partsCard ? `<div class="grid" style="margin-top:14px">${partsCard}</div>` : ''}
    ${groups}`;
  await renderDayDetail();
}

async function renderDayDetail() {
  const box = $('#day-detail');
  if (!box) return;
  const date = vitalsDay || isoDate();
  const { series, days } = await api(`/metrics/series?date=${date}`);
  if (!vitalsDay && !Object.keys(series).length && days.length) { vitalsDay = days[0]; return renderDayDetail(); }
  const shift = (n) => { vitalsDay = isoDate(new Date(parseDate(date).getTime() + n * 86400000 + 3600000)); renderDayDetail(); };
  const charts = DAY_SERIES.flatMap((s) => Object.entries(series[s.key] || {}).filter(([, pts]) => pts.length).map(([src, pts]) => {
    const vals = pts.map((p) => p[1]);
    const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
    const summary = `Ø ${fmtNum(avg)} · min ${fmtNum(Math.min(...vals))} · max ${fmtNum(Math.max(...vals))}`;
    return `<div class="card"><h3>${esc(s.label)} ${sourcePill(src)}</h3><div class="muted small">${summary} ${esc(s.unit)}</div>
      ${svgChart({ series: [{ points: pts, color: s.color, type: s.type, barWidth: s.barWidth, maxGap: s.maxGap, title: (m, v) => `${fmtMin(m)}: ${fmtNum(v, 1)} ${s.unit}` }],
        xMin: 0, xMax: 1440, yMin: s.yMin, yMax: s.yMax, xTicks: DAY_TICKS, height: 160, label: s.label })}</div>`;
  }));
  box.innerHTML = `
    <div class="row day-nav">
      <button class="btn" id="d-prev" aria-label="Vorheriger Tag">‹</button>
      <input type="date" id="d-pick" value="${date}" max="${isoDate()}" class="search" style="margin:0;width:auto">
      <button class="btn" id="d-next" aria-label="Nächster Tag" ${date >= isoDate() ? 'disabled' : ''}>›</button>
      <span class="muted small">${esc(fmtDay(date))}</span>
    </div>
    ${charts.length ? `<div class="grid vitals-grid">${charts.join('')}</div>` : '<p class="muted small">Für diesen Tag gibt es keine Verlaufsdaten.</p>'}`;
  $('#d-prev').onclick = () => shift(-1);
  $('#d-next').onclick = () => shift(1);
  $('#d-pick').onchange = (e) => { if (e.target.value) { vitalsDay = e.target.value; renderDayDetail(); } };
}

// ---------- Kalender (Beschwerden + Trainings) ----------
const CAL_KINDS = {
  complaints: { label: 'Beschwerden', color: 'var(--awake)' },
  trainings: { label: 'Trainings', color: 'var(--training)' },
};
let calMonth = null;      // 'YYYY-MM'
let calSelected = null;   // 'YYYY-MM-DD'
let calShow = { complaints: true, trainings: true };

const addDays = (iso, n) => isoDate(new Date(parseDate(iso).getTime() + n * 86400000 + 3600000));

async function renderCalendar(view = $('#view')) {
  try { calShow = { ...calShow, ...JSON.parse(localStorage.getItem('calShow') || '{}') }; } catch { /* egal */ }
  const today = isoDate();
  calMonth ||= today.slice(0, 7);
  const [y, m] = calMonth.split('-').map(Number);
  const first = new Date(y, m - 1, 1);
  const gridStart = isoDate(new Date(y, m - 1, 1 - ((first.getDay() + 6) % 7))); // Montag vor dem 1.
  const gridEnd = addDays(gridStart, 41);

  // Beschwerden können über mehrere Tage gehen (Beginn bis "abgeklungen am") – daher früher beginnend laden
  const [complaints, trainings] = await Promise.all([
    api(`/data/complaints?from=${addDays(gridStart, -120)}&to=${gridEnd}&limit=1000`),
    api(`/data/trainings?from=${gridStart}&to=${gridEnd}&limit=1000`),
  ]);
  complaints.forEach((r) => rowCache.set(`complaints:${r.id}`, r));
  trainings.forEach((r) => rowCache.set(`trainings:${r.id}`, r));

  const byDay = new Map();
  const put = (d, kind, r) => { if (!byDay.has(d)) byDay.set(d, { complaints: [], trainings: [] }); byDay.get(d)[kind].push(r); };
  for (const c of complaints) {
    const end = c.resolved_on && c.resolved_on > c.date ? c.resolved_on : c.date;
    for (let d = c.date < gridStart ? gridStart : c.date; d <= end && d <= gridEnd; d = addDays(d, 1)) put(d, 'complaints', c);
  }
  for (const t of trainings) put(t.date, 'trainings', t);

  $('#topbar-actions').innerHTML = `<div class="chips" id="cal-filter">${Object.entries(CAL_KINDS).map(([k, v]) =>
    `<button type="button" class="${calShow[k] ? 'on' : ''}" data-k="${k}"><i class="cal-dot" style="background:${v.color}"></i>${esc(v.label)}</button>`).join('')}</div>`;
  $('#cal-filter').querySelectorAll('button').forEach((b) => {
    b.onclick = () => {
      calShow[b.dataset.k] = !calShow[b.dataset.k];
      try { localStorage.setItem('calShow', JSON.stringify(calShow)); } catch { /* egal */ }
      render();
    };
  });

  const weekdays = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
  let cells = '';
  for (let i = 0; i < 42; i++) {
    const d = addDays(gridStart, i);
    const e = byDay.get(d) || { complaints: [], trainings: [] };
    const items = [
      ...(calShow.complaints ? e.complaints.map((c) => ({ kind: 'complaints', text: c.complaint, cont: c.date !== d })) : []),
      ...(calShow.trainings ? e.trainings.map((t) => ({ kind: 'trainings', text: t.type })) : []),
    ];
    const cls = ['cal-day', d.slice(0, 7) !== calMonth ? 'other' : '', d === today ? 'today' : '', d === calSelected ? 'sel' : ''].filter(Boolean).join(' ');
    cells += `<button type="button" class="${cls}" data-d="${d}" aria-label="${esc(fmtDay(d))}: ${items.length} Einträge">
      <span class="cal-num">${parseDate(d).getDate()}</span>
      <span class="cal-items">${items.slice(0, 3).map((it) => `<span class="cal-chip" style="--c:${CAL_KINDS[it.kind].color}">${it.cont ? '↳ ' : ''}${esc(it.text)}</span>`).join('')}${items.length > 3 ? `<span class="cal-more">+${items.length - 3}</span>` : ''}</span>
      <span class="cal-dots">${items.slice(0, 4).map((it) => `<i class="cal-dot" style="background:${CAL_KINDS[it.kind].color}"></i>`).join('')}</span>
    </button>`;
  }

  const monthLabel = first.toLocaleDateString('de-DE', { month: 'long', year: 'numeric' });
  view.innerHTML = `
    <div class="row cal-nav">
      <button class="btn" id="cal-prev" aria-label="Vorheriger Monat">‹</button>
      <h2 class="cal-title">${esc(monthLabel)}</h2>
      <button class="btn" id="cal-next" aria-label="Nächster Monat">›</button>
      <span class="spacer"></span>
      <button class="btn" id="cal-today">Heute</button>
    </div>
    <div class="cal-grid card">
      ${weekdays.map((w) => `<div class="cal-wd">${w}</div>`).join('')}
      ${cells}
    </div>
    <div id="cal-detail"></div>`;

  const shiftMonth = (n) => { calMonth = isoDate(new Date(y, m - 1 + n, 1)).slice(0, 7); calSelected = null; render(); };
  $('#cal-prev').onclick = () => shiftMonth(-1);
  $('#cal-next').onclick = () => shiftMonth(1);
  $('#cal-today').onclick = () => { calMonth = today.slice(0, 7); calSelected = today; render(); };
  view.querySelectorAll('.cal-day').forEach((b) => {
    b.onclick = () => {
      calSelected = b.dataset.d;
      if (calSelected.slice(0, 7) !== calMonth) { calMonth = calSelected.slice(0, 7); render(); return; }
      view.querySelectorAll('.cal-day.sel').forEach((x) => x.classList.remove('sel'));
      b.classList.add('sel');
      renderCalDetail(byDay, true);
    };
  });
  if (calSelected) renderCalDetail(byDay, false);
}

function renderCalDetail(byDay, scroll) {
  const box = $('#cal-detail');
  const d = calSelected;
  const e = byDay.get(d) || { complaints: [], trainings: [] };
  const list = [
    ...(calShow.complaints ? e.complaints.map((r) => ['complaints', r]) : []),
    ...(calShow.trainings ? e.trainings.map((r) => ['trainings', r]) : []),
  ];
  box.innerHTML = `<div class="day-group cal-detail">
    <div class="row" style="margin:0 4px 8px"><span class="day-head" style="margin:0">${esc(fmtDay(d))}</span><span class="spacer"></span>
      <button class="btn" data-add="complaints">🤕 + Beschwerde</button><button class="btn" data-add="trainings">🏃 + Training</button></div>
    ${list.length ? `<div class="list">${list.map(([k, r]) => itemHtml(k, r)).join('')}</div>` : '<p class="muted small" style="margin:0 4px">Keine Einträge an diesem Tag.</p>'}
  </div>`;
  bindItems(box);
  box.querySelectorAll('[data-add]').forEach((b) => { b.onclick = () => openForm(b.dataset.add, null, { date: d }); });
  if (scroll) box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// ---------- Einstellungen ----------
async function renderSettings(view = $('#view')) {
  const [zepp, me, strong, rk] = await Promise.all([api('/zepp/status'), api('/me'), api('/strong/status'), api('/runkeeper/status')]);
  const rkTs = (t) => new Date(t).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' });
  const rkHtml = rk.connected
    ? `<p><span class="status-ok">● Verbunden</span> als ${esc(rk.userName || '')}${rk.running ? ` · Abgleich läuft${rk.progress ? ` (bei ${esc(rk.progress)})` : ''} …` : ''}</p>
       <p class="small muted">${rk.lastSync ? `Letzte Synchronisierung: ${rkTs(rk.lastSync)}${rk.lastResult ? ` – ${rk.lastResult.activities} Aktivitäten geprüft, ${rk.lastResult.inserted} neu, ${rk.lastResult.updated} aktualisiert` : ''}` : 'Erster Abgleich läuft im Hintergrund – das kann bei langer Historie einige Minuten dauern.'}
       ${rk.autoSyncHours > 0 ? `<br>Automatischer Abgleich alle ${rk.autoSyncHours} Stunden (solange die Sitzung gültig ist).` : ''}</p>
       ${rk.lastError ? `<p class="status-err small">${esc(rk.lastError)}</p>` : ''}
       <div class="row"><button class="btn primary" id="r-sync">↻ Jetzt synchronisieren</button>
       <button class="btn" id="r-full">Alles neu laden</button>
       <button class="btn danger ghost" id="r-off">Trennen</button></div>`
    : `${rk.lastError ? `<p class="status-err small">${esc(rk.lastError)}</p>` : ''}
       <p class="small muted">Runkeeper lässt keine automatische Anmeldung zu. Melde dich deshalb einmal im Browser an und übernimm die Sitzung – am einfachsten am Laptop mit Chrome oder Edge:</p>
       <ol class="small muted steps">
         <li>Auf <a href="https://runkeeper.com/home" target="_blank" rel="noopener">runkeeper.com</a> anmelden (wie gewohnt mit deinem ASICS-Konto).</li>
         <li><b>F12</b> drücken → Reiter <b>„Netzwerk“</b> (Network) → Seite mit <b>F5</b> neu laden.</li>
         <li>Oben in der Liste den Eintrag <b>„home“</b> anklicken → <b>„Header“</b> → unter <b>„Anforderungsheader“</b> den Wert von <b>cookie</b> vollständig markieren und kopieren.</li>
         <li>Hier einfügen und auf „Übernehmen“ klicken.</li>
       </ol>
       <p class="small muted">Der Cookie-Text wirkt wie ein Passwort für dein Runkeeper-Konto – nur hier einfügen. Gespeichert wird er in der Datenbank dieser App; läuft die Sitzung ab, zeigt die App das an und du wiederholst die Schritte.</p>
       <form id="r-form" class="grid" style="grid-template-columns:1fr;max-width:560px;gap:10px">
         <label class="field"><span>Cookie-Text von runkeeper.com</span><textarea name="cookie" rows="4" required placeholder="z. B. v=…; cc2=…; …" autocomplete="off" spellcheck="false"></textarea></label>
         <button class="btn primary" type="submit">Übernehmen &amp; importieren</button>
       </form>`;
  const strongHtml = strong.connected
    ? `<p><span class="status-ok">● Verbunden</span> als ${esc(strong.email)}</p>
       <p class="small muted">${strong.lastSync ? `Letzte Synchronisierung: ${new Date(strong.lastSync).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' })}${strong.lastResult ? ` – ${strong.lastResult.workouts} Workouts gefunden, ${strong.lastResult.inserted} neu, ${strong.lastResult.updated} aktualisiert` : ''}` : 'Noch nicht synchronisiert.'}
       ${strong.autoSyncHours > 0 ? `<br>Automatischer Abgleich alle ${strong.autoSyncHours} Stunden.` : ''}</p>
       ${strong.lastError ? `<p class="status-err small">${esc(strong.lastError)}</p>` : ''}
       <div class="row"><button class="btn primary" id="s-sync">↻ Jetzt synchronisieren</button>
       <button class="btn danger ghost" id="s-off">Trennen</button></div>`
    : `${strong.lastError ? `<p class="status-err small">${esc(strong.lastError)}</p>` : ''}
       <p class="small muted">Melde dich mit deinem <b>Strong-Konto</b> (E-Mail bzw. Benutzername + Passwort) an. Das Passwort wird nicht gespeichert – nur das Zugangs-Token. Alle Workouts aus Strong erscheinen dann unter <a href="#/training">Training</a> mit dem Kennzeichen „Strong“. Hinweis: inoffizielle Schnittstelle; Konten mit Apple-/Google-Anmeldung funktionieren nicht.</p>
       <form id="s-form" class="grid" style="grid-template-columns:1fr;max-width:420px;gap:10px">
         <label class="field"><span>E-Mail oder Benutzername</span><input name="email" autocomplete="username" required value="${esc(strong.email || '')}"></label>
         <label class="field"><span>Passwort</span><input name="password" type="password" autocomplete="current-password" required></label>
         <button class="btn primary" type="submit">Verbinden &amp; synchronisieren</button>
       </form>`;
  const fmtTs = (t) => new Date(t).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' });
  const zeppHtml = zepp.connected
    ? `<p><span class="status-ok">● Verbunden</span> als ${esc(zepp.email)}</p>
       <p class="small muted">${zepp.lastSync ? `Letzte Synchronisierung: ${fmtTs(zepp.lastSync)}${zepp.lastResult ? ` – ${zepp.lastResult.inserted} neu, ${zepp.lastResult.updated} aktualisiert` : ''}` : 'Noch nicht synchronisiert.'}
       ${zepp.autoSyncHours > 0 ? `<br>Automatischer Abgleich alle ${zepp.autoSyncHours} Stunden.` : ''}</p>
       ${zepp.lastResult?.sources ? `<details class="small" style="margin-bottom:10px"><summary>Datenquellen beim letzten Abgleich</summary><ul class="source-list">
         ${Object.entries(zepp.lastResult.sources).map(([k, s]) => `<li>${s.ok ? '✅' : '⚠️'} ${esc(k)}${s.ok ? ` <span class="muted">(${s.values} Werte)</span>` : ` <span class="status-err">${esc(s.error)}</span>`}</li>`).join('')}
         ${zepp.lastResult.workouts ? `<li class="muted">Workouts: ${zepp.lastResult.workouts.inserted} neu, ${zepp.lastResult.workouts.updated} aktualisiert</li>` : ''}
       </ul></details>` : ''}
       ${zepp.lastError ? `<p class="status-err small">${esc(zepp.lastError)}</p>` : ''}
       <div class="row"><button class="btn primary" id="z-sync">↻ Jetzt synchronisieren</button>
       <button class="btn" id="z-sync90">Letzte 90 Tage nachladen</button>
       <button class="btn danger ghost" id="z-off">Trennen</button></div>`
    : `${zepp.lastError ? `<p class="status-err small">${esc(zepp.lastError)}</p>` : ''}
       <p class="small muted">Melde dich mit deinem <b>Zepp-/Amazfit-Konto</b> (E-Mail + Passwort) an. Das Passwort wird nur zur Anmeldung an Zepp gesendet und nicht gespeichert – gespeichert wird nur das Zugangs-Token. Hinweis: Das ist die inoffizielle Zepp-API; Konten mit Google-/Apple-/Xiaomi-Login funktionieren damit nicht.</p>
       <form id="z-form" class="grid" style="grid-template-columns:1fr;max-width:420px;gap:10px">
         <label class="field"><span>E-Mail</span><input name="email" type="email" autocomplete="username" required value="${esc(zepp.email || '')}"></label>
         <label class="field"><span>Passwort</span><input name="password" type="password" autocomplete="current-password" required></label>
         <button class="btn primary" type="submit">Verbinden &amp; synchronisieren</button>
       </form>`;

  view.innerHTML = `
    <div class="card settings-section"><h3>⌚ Amazfit Helio Strap (Zepp)</h3>${zeppHtml}</div>
    <div class="card settings-section"><h3>🏋️ Strong (Fitnessstudio)</h3>${strongHtml}</div>
    <div class="card settings-section"><h3>🏃 Runkeeper</h3>${rkHtml}</div>
    <div class="card settings-section"><h3>💾 Daten</h3>
      <p class="small muted">Alle Einträge als JSON-Datei herunterladen (Backup).</p>
      <a class="btn" href="/api/export">Export herunterladen</a>
    </div>
    <div class="card settings-section"><h3>📱 Auf dem Smartphone</h3>
      <p class="small muted">Öffne diese Seite im Handy-Browser und wähle „Zum Home-Bildschirm hinzufügen“ – dann startet das Tagebuch wie eine App.</p>
    </div>
    ${me.passwordRequired ? '<button class="btn danger ghost" id="logout">Abmelden</button>' : ''}`;

  const form = $('#z-form', view);
  if (form) {
    form.onsubmit = async (e) => {
      e.preventDefault();
      const btn = form.querySelector('button');
      btn.disabled = true; btn.textContent = 'Verbinde …';
      try {
        const r = await api('/zepp/connect', { method: 'POST', body: Object.fromEntries(new FormData(form)) });
        toast(r.sync?.error ? `Verbunden, aber Sync fehlgeschlagen: ${r.sync.error}` : `Verbunden – ${r.sync?.inserted ?? 0} Nächte importiert`);
        render();
      } catch (err) {
        toast(err.message);
        btn.disabled = false; btn.textContent = 'Verbinden & synchronisieren';
      }
    };
  }
  const on = (id, fn) => { const el = $(id, view); if (el) el.onclick = () => fn(el); };
  const sForm = $('#s-form', view);
  if (sForm) {
    sForm.onsubmit = async (e) => {
      e.preventDefault();
      const btn = sForm.querySelector('button');
      btn.disabled = true; btn.textContent = 'Verbinde …';
      try {
        const r = await api('/strong/connect', { method: 'POST', body: Object.fromEntries(new FormData(sForm)) });
        toast(r.sync?.error ? `Verbunden, aber Abgleich fehlgeschlagen: ${r.sync.error}` : `Strong verbunden – ${r.sync?.inserted ?? 0} Workouts importiert`);
        render();
      } catch (err) {
        toast(err.message);
        btn.disabled = false; btn.textContent = 'Verbinden & synchronisieren';
      }
    };
  }
  on('#s-sync', async (b) => {
    b.disabled = true; b.textContent = 'Synchronisiere …';
    try {
      const { result } = await api('/strong/sync', { method: 'POST' });
      toast(`Strong: ${result.inserted} neu, ${result.updated} aktualisiert (${result.workouts} Workouts)`);
    } catch (err) { toast(err.message); }
    render();
  });
  const rkSync = async (b, full) => {
    b.disabled = true; b.textContent = 'Synchronisiere …';
    try {
      const { result } = await api('/runkeeper/sync', { method: 'POST', body: { full } });
      toast(`Runkeeper: ${result.inserted} neu, ${result.updated} aktualisiert (${result.activities} Aktivitäten)`);
    } catch (err) { toast(err.message); }
    render();
  };
  const rForm = $('#r-form', view);
  if (rForm) {
    rForm.onsubmit = async (e) => {
      e.preventDefault();
      const btn = rForm.querySelector('button');
      btn.disabled = true; btn.textContent = 'Prüfe Sitzung …';
      try {
        const r = await api('/runkeeper/connect', { method: 'POST', body: Object.fromEntries(new FormData(rForm)) });
        toast(`Runkeeper verbunden als ${r.status.userName} – Aktivitäten werden im Hintergrund importiert.`);
        render();
      } catch (err) {
        toast(err.message);
        btn.disabled = false; btn.textContent = 'Übernehmen & importieren';
      }
    };
  }
  on('#r-sync', (b) => rkSync(b, false));
  on('#r-full', (b) => rkSync(b, true));
  on('#r-off', async () => {
    if (!confirm('Verbindung zu Runkeeper trennen? Bereits importierte Aktivitäten bleiben erhalten.')) return;
    await api('/runkeeper/disconnect', { method: 'POST' });
    render();
  });
  on('#s-off', async () => {
    if (!confirm('Verbindung zu Strong trennen? Bereits importierte Workouts bleiben erhalten.')) return;
    await api('/strong/disconnect', { method: 'POST' });
    render();
  });
  on('#z-sync', (b) => runSync(b, 14));
  on('#z-sync90', (b) => runSync(b, 90));
  on('#z-off', async () => {
    if (!confirm('Verbindung zu Zepp trennen? Bereits importierte Schlafdaten bleiben erhalten.')) return;
    await api('/zepp/disconnect', { method: 'POST' });
    render();
  });
  on('#logout', async () => { await api('/logout', { method: 'POST' }); showLogin(); });
}

// ---------- Formular-Dialog ----------
const dialog = $('#dialog');
let formState = null;

function fieldHtml(f, value) {
  const id = `f-${f.name}`;
  const req = f.required ? ' required' : '';
  const v = value ?? '';
  let input;
  if (f.type === 'textarea') {
    input = `<textarea id="${id}" name="${f.name}"${req} placeholder="${esc(f.placeholder || '')}">${esc(v)}</textarea>`;
  } else if (f.type === 'select') {
    // Bereits gespeicherte Werte, die nicht (mehr) in der Liste stehen, bleiben auswählbar
    const opts = v && !f.options.includes(String(v)) ? [String(v), ...f.options] : f.options;
    input = `<select id="${id}" name="${f.name}"${req}><option value="">– bitte wählen –</option>${opts.map((o) => `<option value="${esc(o)}"${String(v) === o ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
  } else if (f.type === 'chips') {
    input = `<input type="hidden" name="${f.name}" value="${esc(v)}"><div class="chips" data-chips="${f.name}">${f.options.map((o) => `<button type="button" class="${String(v) === o ? 'on' : ''}" data-val="${esc(o)}">${esc(o)}</button>`).join('')}</div>`;
  } else {
    const attrs = ['min', 'max', 'step'].filter((a) => f[a] != null).map((a) => ` ${a}="${f[a]}"`).join('');
    const list = f.list ? ` list="${id}-list"` : '';
    const mode = f.type === 'number' ? ` inputmode="${f.step && f.step < 1 ? 'decimal' : 'numeric'}"` : '';
    input = `<input id="${id}" name="${f.name}" type="${f.type}" value="${esc(v)}"${req}${attrs}${list}${mode} placeholder="${esc(f.placeholder || '')}" autocomplete="off">`;
    if (f.list) input += `<datalist id="${id}-list">${f.list.map((o) => `<option value="${esc(o)}">`).join('')}</datalist>`;
  }
  return `<label class="field${f.full ? ' full' : ''}"><span>${esc(f.label)}${f.required ? ' *' : ''}</span>${input}${f.hint ? `<small class="muted">${esc(f.hint)}</small>` : ''}</label>`;
}

function openForm(key, row = null, preset = {}) {
  const s = SECTIONS[key];
  const values = row ? (s.toForm ? s.toForm(row) : row) : {};
  if (!row) {
    for (const f of s.fields) if (f.default) values[f.name] = f.default();
    Object.assign(values, preset); // z. B. Datum aus dem Kalender
  }
  formState = { key, row };
  $('#dialog-title').textContent = row ? `${s.noun} bearbeiten` : `${s.noun} hinzufügen`;
  $('#dialog-body').innerHTML = s.fields.map((f) => fieldHtml(f, values[f.name])).join('')
    + (row?.source && row.source !== 'manual' ? `<p class="small muted field full" style="margin:0">Importiert aus ${esc(SOURCE_LABELS[row.source] || row.source)}. Nach dem Bearbeiten wird dieser Eintrag beim Abgleich nicht mehr überschrieben.</p>` : '');
  $('#dialog-error').textContent = '';
  $('#dialog-delete').hidden = !row;
  $('#dialog-body').querySelectorAll('[data-chips]').forEach((box) => {
    const hidden = box.previousElementSibling;
    box.querySelectorAll('button').forEach((b) => {
      b.onclick = () => {
        const on = !b.classList.contains('on');
        box.querySelectorAll('button').forEach((x) => x.classList.remove('on'));
        if (on) b.classList.add('on');
        hidden.value = on ? b.dataset.val : '';
      };
    });
  });
  dialog.showModal();
  if (!matchMedia('(max-width: 760px)').matches) {
    const first = $('#dialog-body').querySelector('textarea, input:not([type=hidden]):not([type=date]):not([type=time])');
    first?.focus();
  }
}

$('#dialog-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const { key, row } = formState;
  const s = SECTIONS[key];
  const form = e.target;
  for (const f of s.fields) {
    if (f.required && !String(form.elements[f.name].value).trim()) {
      $('#dialog-error').textContent = `Bitte „${f.label}“ ausfüllen.`;
      return;
    }
  }
  let data = {};
  for (const f of s.fields) data[f.name] = form.elements[f.name].value.trim();
  const invalid = s.validate?.(data);
  if (invalid) {
    $('#dialog-error').textContent = invalid;
    return;
  }
  if (s.beforeSave) data = s.beforeSave(data);
  const btn = $('#dialog-save');
  btn.disabled = true;
  try {
    await api(row ? `/data/${key}/${row.id}` : `/data/${key}`, { method: row ? 'PUT' : 'POST', body: data });
    dialog.close();
    toast(row ? 'Gespeichert' : `${s.noun} hinzugefügt`);
    render();
  } catch (err) {
    $('#dialog-error').textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

$('#dialog-delete').onclick = async () => {
  const { key, row } = formState;
  if (!row || !confirm('Diesen Eintrag wirklich löschen?')) return;
  try {
    await api(`/data/${key}/${row.id}`, { method: 'DELETE' });
    dialog.close();
    toast('Gelöscht');
    render();
  } catch (err) {
    $('#dialog-error').textContent = err.message;
  }
};
dialog.querySelectorAll('[data-close]').forEach((b) => { b.onclick = () => dialog.close(); });
dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });

// ---------- Login ----------
function showLogin() {
  $('#login').hidden = false;
  $('#login-form').password.focus();
}
$('#login-form').onsubmit = async (e) => {
  e.preventDefault();
  try {
    await api('/login', { method: 'POST', body: { password: e.target.password.value } });
    $('#login').hidden = true;
    e.target.reset();
    render();
  } catch (err) {
    $('#login-error').textContent = err.message;
  }
};

// ---------- Start ----------
buildNav();
window.addEventListener('hashchange', render);
api('/me').then((me) => (me.authed ? render() : showLogin())).catch(() => render());
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
