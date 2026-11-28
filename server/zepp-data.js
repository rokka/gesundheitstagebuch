/**
 * Weitere Zepp-Datenquellen (inoffizielle API): Tageswerte, Tagesverläufe und Workouts.
 *
 * Endpunkte, Feldnamen und Kodierungen nach DhavalBhimani44/zepp-mcp (docs/capability-matrix.md,
 * zepp_mcp/decode.py, events.py) und aryarfani/zepp-cloud-mcp (src/zepp/*.ts). Übernommen sind nur
 * Quellen, die dort gegen echte Konten geprüft wurden.
 *
 * Ergebnisformate:
 *   daily:  [{ date: 'YYYY-MM-DD', metric, value }]
 *   series: [{ date, metric, points: [[Minute des Tages, Wert], ...] }]   (lokale Zeit)
 */
import { zeppGet, decodeSummary, ZeppError } from './zepp.js';

// ---------- Zeitzonen ----------
const LEGACY_ZONES = {
  'Asia/Calcutta': 'Asia/Kolkata', 'Asia/Saigon': 'Asia/Ho_Chi_Minh', 'Asia/Katmandu': 'Asia/Kathmandu',
  'Asia/Rangoon': 'Asia/Yangon', 'Asia/Dacca': 'Asia/Dhaka', 'Asia/Ulan_Bator': 'Asia/Ulaanbaatar',
  'Europe/Kiev': 'Europe/Kyiv', 'America/Buenos_Aires': 'America/Argentina/Buenos_Aires',
  'America/Indianapolis': 'America/Indiana/Indianapolis', 'Pacific/Truk': 'Pacific/Chuuk', 'Atlantic/Faeroe': 'Atlantic/Faroe',
};
const fmtCache = new Map();
function formatter(tz) {
  if (!fmtCache.has(tz)) {
    fmtCache.set(tz, new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }));
  }
  return fmtCache.get(tz);
}
/** Zeitzonenname auflösen, inkl. "N,Zone"-Form und veralteter Aliasse; Fallback = Server-Zeitzone. */
export function resolveTz(name, fallback = process.env.TZ || 'Europe/Berlin') {
  const cand = typeof name === 'string' ? name.split(',').pop().trim() : '';
  for (const z of [cand, LEGACY_ZONES[cand], fallback, 'UTC']) {
    if (!z) continue;
    try { formatter(z); return z; } catch { /* nächste */ }
  }
  return 'UTC';
}
/** Lokales Datum und Minute des Tages für einen Zeitpunkt (ms). */
export function localParts(ms, tz) {
  const p = Object.fromEntries(formatter(tz).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minute: (Number(p.hour) % 24) * 60 + Number(p.minute) };
}
const dateOf = (ms, tz) => localParts(ms, tz).date;

// ---------- Hilfen ----------
const n = (v) => (v === null || v === undefined || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));
const round = (v, d = 0) => (v === null ? null : Math.round(v * 10 ** d) / 10 ** d);
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
function parseJson(v) {
  if (v && typeof v === 'object') return v;
  if (typeof v !== 'string') return null;
  try { return JSON.parse(v); } catch { return null; }
}
/** ≥1e11 = Millisekunden, sonst Sekunden. */
function toMs(v) {
  const x = n(v);
  if (!x || x <= 0) return null;
  return x >= 1e11 ? x : x * 1000;
}

/**
 * Zeitpunkte [{ms, v}] zu Tagesverläufen gruppieren.
 * bucket = Minuten je Punkt; agg = 'mean' | 'last' | 'sum' | 'min'.
 */
export function toSeries(samples, metric, tz, bucket = 1, agg = 'mean') {
  const days = new Map();
  for (const { ms, v } of samples) {
    if (ms === null || v === null || !Number.isFinite(v)) continue;
    const { date, minute } = localParts(ms, tz);
    const slot = Math.floor(minute / bucket) * bucket;
    if (!days.has(date)) days.set(date, new Map());
    const m = days.get(date);
    if (!m.has(slot)) m.set(slot, []);
    m.get(slot).push(v);
  }
  const out = [];
  for (const [date, slots] of days) {
    const points = [...slots].sort((a, b) => a[0] - b[0]).map(([slot, vals]) => {
      let v;
      if (agg === 'sum') v = vals.reduce((a, b) => a + b, 0);
      else if (agg === 'last') v = vals[vals.length - 1];
      else if (agg === 'min') v = Math.min(...vals);
      else v = mean(vals);
      return [slot, round(v, 1)];
    });
    out.push({ date, metric, points });
  }
  return out;
}

// ---------- band_data.json (query_type=detail) ----------
const HR_SENTINELS = new Set([0, 254, 255]);

/**
 * Tageswerte und Verläufe aus einem band_data-Tag:
 *  summary.hr.maxHr.hr: Tagesmaximum des Pulses
 *  summary.slp: wc Aufwachen, is Einschlafdauer (min), obt/ebt im Bett (min ab Mitternacht), rhr Ruhepuls
 *  data_hr: 1 Byte je Minute (Index = Minute des Tages), 0/254/255 = kein Wert
 */
export function parseBandDetail(day) {
  const date = day?.date_time;
  const daily = [];
  const series = [];
  if (!date) return { daily, series };
  const add = (metric, value) => { if (value !== null && value !== undefined && Number.isFinite(value)) daily.push({ date, metric, value }); };
  const s = decodeSummary(day);
  if (s) {
    const maxHr = n(s.hr?.maxHr?.hr);
    if (maxHr > 30 && maxHr < 240) add('hr_max', maxHr);
    const slp = s.slp;
    if (slp && n(slp.sleepSource) !== -1 && n(slp.ed) > n(slp.st)) {
      if (n(slp.rhr) > 0) add('resting_hr', n(slp.rhr));
      if (n(slp.wc) !== null) add('sleep_wake_count', n(slp.wc));
      if (n(slp.is) !== null && n(slp.is) >= 0) add('sleep_latency_min', n(slp.is));
      const obt = n(slp.obt), ebt = n(slp.ebt);
      if (obt !== null && ebt !== null && ebt > obt) add('time_in_bed_min', ebt - obt);
    }
  }
  if (typeof day.data_hr === 'string' && day.data_hr) {
    const bytes = Buffer.from(day.data_hr, 'base64');
    const points = [];
    for (let i = 0; i < Math.min(bytes.length, 1440); i++) if (!HR_SENTINELS.has(bytes[i])) points.push([i, bytes[i]]);
    if (points.length) series.push({ date, metric: 'heart_rate', points });
  }
  return { daily, series };
}

/** Readiness-Datensätze (aus parseReadinessItems) zu Tageswerten. */
export function readinessToDaily(records) {
  const map = {
    readiness_score: 'readiness', hrv_ms: 'sleep_hrv', hrv_score: 'hrv_score', rhr_score: 'rhr_score',
    skin_temp_score: 'skin_temp_score', breathing_score: 'breathing_score', sleep_rhr: 'resting_hr',
    hrv_baseline: 'hrv_baseline', rhr_baseline: 'rhr_baseline', skin_temp_offset: 'skin_temp_offset',
  };
  const out = [];
  for (const r of records) for (const [k, metric] of Object.entries(map)) if (r[k] !== null && r[k] !== undefined) out.push({ date: r.date, metric, value: r[k] });
  return out;
}

// ---------- v2-Ereignisse ----------

/** HRVRMSSD/real_data: value = {startTime, samples:[{s (ms-Offset), hrv}]} – minütliche HRV. */
export function parseHrvSeries(items, tz) {
  const samples = [];
  for (const item of items || []) {
    const v = parseJson(item.value);
    const base = toMs(v?.startTime) ?? toMs(item.timestamp);
    if (!v || !Array.isArray(v.samples) || base === null) continue;
    const zone = resolveTz(v.timeZone, tz);
    for (const s of v.samples) {
      const val = n(s.hrv ?? s.rmssd);
      if (val > 0 && val <= 400) samples.push({ ms: base + (n(s.s) || 0), v: val, zone });
    }
  }
  return { daily: [], series: toSeries(samples, 'hrv', tz, 5, 'mean') };
}

/** RespiratoryRate/real_data: value.measurements = Base64, 1 Byte je Minute ab item.timestamp (UTC-Mitternacht). */
export function parseRespiratory(items, tz) {
  const samples = [];
  for (const item of items || []) {
    const v = parseJson(item.value);
    const base = toMs(item.timestamp);
    if (!v || typeof v.measurements !== 'string' || base === null) continue;
    const bytes = Buffer.from(v.measurements, 'base64');
    for (let i = 0; i < bytes.length && i < 1440; i++) {
      if (bytes[i] >= 4 && bytes[i] <= 60) samples.push({ ms: base + i * 60000, v: bytes[i] });
    }
  }
  // Tageswert der Nacht = Aufwach-Tag (Messwerte ab 18 Uhr zählen zum Folgetag)
  const byNight = new Map();
  for (const s of samples) {
    const d = dateOf(s.ms + 6 * 3600_000, tz);
    if (!byNight.has(d)) byNight.set(d, []);
    byNight.get(d).push(s.v);
  }
  const daily = [...byNight].map(([date, vals]) => ({ date, metric: 'resp_rate', value: round(mean(vals), 1) }));
  return { daily, series: toSeries(samples, 'resp_rate', tz, 5, 'mean') };
}

/** Charge/real_data (Body Charge): value = {startTime, samples:[{s (ms), total, mental, physical}]}; 255 = kein Wert. */
export function parseCharge(items, tz) {
  const samples = [];
  for (const item of items || []) {
    if (item.deviceId === 'app') continue; // app-generierte Kurve vor dem Koppeln
    const v = parseJson(item.value);
    const base = toMs(v?.startTime) ?? toMs(item.timestamp);
    if (!v || !Array.isArray(v.samples) || base === null) continue;
    for (const s of v.samples) {
      const total = n(s.total);
      if (total !== null && total >= 0 && total <= 100) samples.push({ ms: base + (n(s.s) || 0), v: total });
    }
  }
  const series = toSeries(samples, 'body_charge', tz, 5, 'last');
  const daily = [];
  for (const s of series) {
    const vals = s.points.map((p) => p[1]);
    daily.push({ date: s.date, metric: 'body_charge_max', value: Math.max(...vals) });
    daily.push({ date: s.date, metric: 'body_charge_min', value: Math.min(...vals) });
  }
  return { daily, series };
}

/** LactateThreshold/summary: value.samples[] mit dateString, lactateThresholdHr (bpm), lactateThresholdPace (s/km). */
export function parseLactate(items) {
  const daily = [];
  for (const item of items || []) {
    const v = parseJson(item.value);
    for (const s of Array.isArray(v?.samples) ? v.samples : []) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s.dateString || '')) continue;
      const hr = n(s.lactateThresholdHr), pace = n(s.lactateThresholdPace);
      if (hr >= 60 && hr <= 230) daily.push({ date: s.dateString, metric: 'lt_hr', value: hr });
      if (pace >= 100 && pace <= 1800) daily.push({ date: s.dateString, metric: 'lt_pace', value: pace });
    }
  }
  return { daily, series: [] };
}

// ---------- v1-Ereignisse (/users/{uid}/events) ----------

/** blood_oxygen/click: extra = JSON-String {spo2, timestamp?}; gültig 50–100. */
export function parseSpo2(items, tz) {
  const samples = [];
  for (const item of items || []) {
    const extra = parseJson(item.extra) || {};
    const v = n(extra.spo2 ?? item.spo2);
    const ms = toMs(extra.timestamp) ?? toMs(item.timestamp);
    if (v >= 50 && v <= 100 && ms !== null) samples.push({ ms, v });
  }
  const byDate = new Map();
  for (const s of samples) {
    const d = dateOf(s.ms, tz);
    if (!byDate.has(d)) byDate.set(d, []);
    byDate.get(d).push(s.v);
  }
  const daily = [];
  for (const [date, vals] of byDate) {
    daily.push({ date, metric: 'spo2_avg', value: round(mean(vals), 1) });
    daily.push({ date, metric: 'spo2_min', value: Math.min(...vals) });
  }
  return { daily, series: toSeries(samples, 'spo2', tz, 1, 'mean') };
}

/** blood_oxygen/odi (Datums-Endpunkt): odi = Entsättigungen/h, score = Schlafatmung 0–100; Datum = Aufwach-Tag. */
export function parseOdi(items, tz) {
  const best = new Map();
  for (const item of items || []) {
    const ms = toMs(item.timestamp);
    const odi = n(item.odi);
    if (ms === null || odi === null || odi < 0 || odi > 100) continue;
    const date = dateOf(ms + 6 * 3600_000, tz);
    if (best.has(date) && best.get(date).ms > ms) continue;
    best.set(date, { ms, item });
  }
  const daily = [];
  for (const [date, { item }] of best) {
    daily.push({ date, metric: 'odi', value: round(n(item.odi), 2) });
    const sc = n(item.score);
    if (sc !== null && sc >= 0 && sc <= 100) daily.push({ date, metric: 'spo2_breathing_score', value: sc });
  }
  return { daily, series: [] };
}

// ---------- Gewicht ----------

/** weightRecords: generatedTime (s), summary.weight (kg), height (cm), fatRate %, bodyWaterRate %, boneMass kg, metabolism kcal. */
export function parseWeight(items, tz) {
  const last = new Map();
  for (const item of items || []) {
    const ms = toMs(item.generatedTime);
    const s = parseJson(item.summary) || {};
    if (ms === null || !(n(s.weight) > 0)) continue;
    const date = dateOf(ms, tz);
    if (last.has(date) && last.get(date).ms > ms) continue;
    last.set(date, { ms, s });
  }
  const daily = [];
  for (const [date, { s }] of last) {
    const w = n(s.weight);
    daily.push({ date, metric: 'weight_kg', value: round(w, 1) });
    const h = n(s.height);
    if (h > 100 && h < 250) daily.push({ date, metric: 'bmi', value: round(w / (h / 100) ** 2, 1) });
    const pos = (k, metric, d = 1) => { if (n(s[k]) > 0) daily.push({ date, metric, value: round(n(s[k]), d) }); };
    pos('fatRate', 'body_fat_pct');
    pos('bodyWaterRate', 'body_water_pct');
    pos('boneMass', 'bone_mass_kg');
    pos('metabolism', 'bmr_kcal', 0);
    pos('visceralFat', 'visceral_fat', 0);
  }
  return { daily, series: [] };
}

// ---------- Workouts ----------

/** Sportarten (Feld "type" der Workout-Historie); umstrittene Codes neutral benannt. */
export const SPORT_NAMES = {
  1: 'Laufen', 6: 'Gehen', 7: 'Trailrunning', 8: 'Gehen', 9: 'Radfahren', 10: 'Indoor-Radfahren', 11: 'Laufband',
  12: 'Crosstrainer', 14: 'Schwimmen (Becken)', 16: 'Freies Training', 18: 'Fußball', 21: 'Seilspringen', 22: 'Wandern',
  23: 'Rudergerät', 24: 'Indoor-Fitness', 40: 'Gehen (drinnen)', 44: 'Eislaufen', 46: 'Skilanglauf', 47: 'Mountainbike',
  49: 'HIIT', 50: 'Core-Training', 51: 'Aerobic', 52: 'Krafttraining', 53: 'Dehnen', 54: 'Treppensteiger', 55: 'Beweglichkeit',
  57: 'Stepper', 59: 'Turnen', 60: 'Yoga', 61: 'Pilates', 66: 'Rudern', 69: 'Inlineskaten', 70: 'Klettern', 76: 'Tanzen',
  77: 'Zumba', 81: 'Squash', 85: 'Basketball', 88: 'Volleyball', 89: 'Tischtennis', 91: 'Handball', 92: 'Badminton',
  97: 'Boxen', 100: 'Tai-Chi', 103: 'Kampfsport', 104: 'Kickboxen', 109: 'Aerobic', 122: 'Beachvolleyball', 130: 'Cross-Training',
  131: 'Walking', 140: 'Kajak', 141: 'Rudern', 143: 'Spinning', 158: 'Eishockey', 164: 'Futsal', 167: 'Battle Rope',
  184: 'Bouldern', 191: 'Fußball', 192: 'Laufen', 206: 'E-Bike', 211: 'Rennrad', 223: 'Automatisch erkannte Aktivität',
  224: 'Wandern', 225: 'Rucking',
};

/** Eine Zeile der Workout-Historie in einen Trainingseintrag umwandeln (oder null). */
export function parseWorkout(row, tz) {
  const startSec = n(row?.trackid);
  if (!startSec) return null;
  const zone = resolveTz(row.syncedTimezone, tz);
  const { date, minute } = localParts(startSec * 1000, zone);
  const code = n(row.type);
  const movingMs = n(row.exerciseTimeWithMillis);
  const endSec = n(row.end_time);
  const durMin = movingMs > 0 ? movingMs / 60000 : n(row.run_time) > 0 ? n(row.run_time) / 60 : endSec > startSec ? (endSec - startSec) / 60 : null;
  const distM = n(row.highPrecisionDistance) > 0 ? n(row.highPrecisionDistance) : n(row.dis);
  const pos = (v) => (n(v) > 0 ? n(v) : null);
  const notes = [];
  if (pos(row.te)) notes.push(`Trainingseffekt aerob ${(n(row.te) / 10).toFixed(1)}${pos(row.anaerobic_te) ? ` · anaerob ${(n(row.anaerobic_te) / 10).toFixed(1)}` : ''}`);
  if (pos(row.exercise_load)) notes.push(`Trainingslast ${n(row.exercise_load)}`);
  const pace = n(row.avg_pace); // Sekunden je Meter
  if (pace > 0 && distM > 500 && [1, 6, 7, 8, 11, 22, 192, 224, 131].includes(code)) {
    const sPerKm = pace * 1000;
    const s = Math.round(sPerKm); // erst runden, dann aufteilen (sonst "5:60")
    notes.push(`Ø Pace ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} min/km`);
  }
  if (pos(row.avg_frequency)) notes.push(`Ø Kadenz ${n(row.avg_frequency)} spm`);
  if (pos(row.elevationGain)) notes.push(`${Math.round(n(row.elevationGain) / 100)} Hm`);
  if (pos(row.total_step)) notes.push(`${n(row.total_step)} Schritte`);
  if (pos(row.VO2_max)) notes.push(`VO₂max ${n(row.VO2_max)}`);
  notes.push('Importiert aus Zepp');
  return {
    external_id: String(row.trackid),
    date,
    time: `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`,
    type: SPORT_NAMES[code] || `Zepp-Sport ${code ?? '?'}`,
    duration_min: durMin ? Math.round(durMin) : null,
    distance_km: distM > 0 ? round(distM / 1000, 2) : null,
    avg_hr: pos(row.avg_heart_rate),
    max_hr: pos(row.max_heart_rate),
    calories: pos(row.calorie) ? Math.round(n(row.calorie)) : null,
    notes: notes.join(' · '),
    raw: JSON.stringify(row),
  };
}

// ---------- Abruf ----------

const DAY = 86400_000;
function windows(fromMs, toMs, days = 31) {
  const out = [];
  for (let a = fromMs; a < toMs; a += days * DAY) out.push([a, Math.min(a + days * DAY, toMs)]);
  return out;
}

async function v2Events(ctx, eventType, subType, fromMs, toMs) {
  const items = [];
  for (const [a, b] of windows(fromMs - DAY, toMs + DAY)) {
    const json = await zeppGet(ctx.host, '/v2/users/me/events', { eventType, subType, from: a, to: b, limit: 2000, reverse: 0 }, ctx.appToken);
    if (!Array.isArray(json.items)) throw new ZeppError(`Unerwartete Antwort für ${eventType}`, 'http');
    items.push(...json.items);
  }
  return items;
}

async function v1Events(ctx, eventType, subType, fromMs, toMs) {
  const items = [];
  for (const [a, b] of windows(fromMs - DAY, toMs + DAY)) {
    const json = await zeppGet(ctx.host, `/users/${ctx.userId}/events`, {
      eventType, subType, from: a, to: b, limit: 2000, reverse: 0, userId: ctx.userId,
    }, ctx.appToken);
    if (!Array.isArray(json.items)) throw new ZeppError(`Unerwartete Antwort für ${eventType}`, 'http');
    items.push(...json.items);
  }
  return items;
}

async function dateStringEvents(ctx, eventType, subType, fromMs, toMs) {
  const items = [];
  for (const [a, b] of windows(fromMs, toMs + DAY)) {
    const json = await zeppGet(ctx.host, `/users/${ctx.userId}/events/dateString`, {
      eventType, subType, from: dateOf(a, ctx.tz), to: dateOf(b, ctx.tz), timeZone: ctx.tz, limit: 2000, reverse: 0, userId: ctx.userId,
    }, ctx.appToken);
    if (!Array.isArray(json.items)) throw new ZeppError(`Unerwartete Antwort für ${eventType}/${subType}`, 'http');
    items.push(...json.items);
  }
  return items;
}

async function weightRecords(ctx, fromMs, toMs) {
  const json = await zeppGet(ctx.host, `/users/${ctx.userId}/members/-1/weightRecords`, {
    fromTime: Math.floor(fromMs / 1000), toTime: Math.ceil(toMs / 1000), limit: 300, isForward: 0,
  }, ctx.appToken);
  return Array.isArray(json.items) ? json.items : [];
}

async function workoutHistory(ctx, fromMs, toMs) {
  const rows = [];
  const fromSec = Math.floor(fromMs / 1000);
  let stop = Math.ceil(toMs / 1000);
  for (let page = 0; page < 20; page++) {
    const json = await zeppGet(ctx.host, '/v1/sport/run/history.json', {
      userid: ctx.userId, startTrackId: fromSec, stopTrackId: stop, need_sub_data: 1, type: 0,
    }, ctx.appToken);
    const data = json?.data || {};
    const summary = typeof data.summary === 'string' ? parseJson(data.summary) : data.summary;
    if (Array.isArray(summary)) rows.push(...summary);
    const next = n(data.next);
    if (!next || next <= 0 || next === stop || next < fromSec) break;
    stop = next;
  }
  return rows.filter((r) => n(r.trackid) >= fromSec);
}

/**
 * Alle Quellen nacheinander abrufen. Jede Quelle ist unabhängig: ein Fehler (außer abgelaufenem Token)
 * wird in sources[name] vermerkt und der Rest läuft weiter.
 * save = { daily(rows), series(rows), workout(w) -> 'inserted'|'updated'|'skipped' }
 */
export async function syncExtraSources(ctx, fromMs, toMs, save) {
  const sources = {};
  const totals = { metrics: 0, series: 0, workouts: { inserted: 0, updated: 0, skipped: 0 } };
  const tz = ctx.tz;
  const jobs = [
    ['SpO₂', async () => parseSpo2(await v1Events(ctx, 'blood_oxygen', 'click', fromMs, toMs), tz)],
    ['Atemaussetzer (ODI)', async () => parseOdi(await dateStringEvents(ctx, 'blood_oxygen', 'odi', fromMs, toMs), tz)],
    ['Body Charge', async () => parseCharge(await v2Events(ctx, 'Charge', 'real_data', fromMs, toMs), tz)],
    ['HRV-Verlauf', async () => parseHrvSeries(await v2Events(ctx, 'HRVRMSSD', 'real_data', fromMs, toMs), tz)],
    ['Atemfrequenz', async () => parseRespiratory(await v2Events(ctx, 'RespiratoryRate', 'real_data', fromMs, toMs), tz)],
    ['Laktatschwelle', async () => parseLactate(await v2Events(ctx, 'LactateThreshold', 'summary', fromMs, toMs))],
    ['Gewicht', async () => parseWeight(await weightRecords(ctx, fromMs, toMs), tz)],
  ];
  for (const [name, job] of jobs) {
    try {
      const { daily, series } = await job();
      const m = save.daily(daily);
      const s = save.series(series);
      totals.metrics += m;
      totals.series += s;
      sources[name] = { ok: true, values: m + s };
    } catch (e) {
      if (e.code === 'token' || e.code === 'rate') throw e;
      sources[name] = { ok: false, error: e.message };
    }
  }
  try {
    const rows = await workoutHistory(ctx, fromMs, toMs);
    for (const row of rows) {
      const w = parseWorkout(row, tz);
      if (w) totals.workouts[save.workout(w)]++;
    }
    sources.Workouts = { ok: true, values: rows.length };
  } catch (e) {
    if (e.code === 'token' || e.code === 'rate') throw e;
    sources.Workouts = { ok: false, error: e.message };
  }
  return { sources, ...totals };
}
