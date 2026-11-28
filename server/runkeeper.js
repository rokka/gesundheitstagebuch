/**
 * Runkeeper-Anbindung über eine eingeloggte runkeeper.com-WEBSITZUNG (inoffiziell).
 *
 * Hintergrund: Neue API-Apps lassen sich bei Runkeeper nicht mehr registrieren, und die Anmeldung läuft über
 * id.asics.com, das automatisierte Logins per Bot-Schutz (Akamai Bot Manager) blockiert. Deshalb meldet sich die
 * Nutzerin/der Nutzer selbst im Browser an und überträgt einmal das Sitzungs-Cookie; die App ruft damit dieselben
 * Seiten ab wie die Website. Endpunkte nach wefner/runkeeper und phpfunk/Unofficial-Runkeeper-API:
 *   GET /home                                            -> Link /user/<name>/… (Benutzername)
 *   GET /activitiesByDateRange?userName=&startDate=Nov-01-2026
 *                                                        -> { activities: { "2026": { "Nov": [ { activity_id, type, distance,
 *                                                             distanceUnits, elapsedTime, mainText, … } ] } } }
 *   GET /ajax/pointData?activityId=                      -> { statsCalories, statsElevation, statsPace, statsSpeed, … }
 *   GET /user/<name>/activity/<id>                       -> HTML mit Startzeit (div.activitySubTitle)
 *   GET /download/activity?activityId=&downloadType=gpx  -> GPX (Startzeit UTC, ggf. Puls)
 * Antworten ohne gültige Sitzung leiten nach /login um.
 */
const SITE = 'https://runkeeper.com';

export class RunkeeperError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code; // 'session' | 'http' | 'input'
  }
}

// ---------- Cookies ----------

/**
 * Eingefügten Text in Cookie-Paare zerlegen. Akzeptiert den Wert der Kopfzeile "Cookie: a=1; b=2"
 * (auch mit führendem "cookie:") sowie Zeilen "name<TAB>wert" aus der Cookie-Tabelle der Entwicklertools.
 */
export function parseCookieInput(text) {
  const jar = {};
  const s = String(text || '').trim().replace(/^cookie:\s*/i, '');
  if (!s) return jar;
  const lines = s.split(/\r?\n/).filter((l) => l.trim());
  const tabular = lines.length > 1 && lines.every((l) => l.includes('\t'));
  if (tabular) {
    for (const l of lines) {
      const [name, value] = l.split('\t');
      if (name && value !== undefined && !/^name$/i.test(name.trim())) jar[name.trim()] = value.trim();
    }
    return jar;
  }
  for (const part of s.replace(/\r?\n/g, ';').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) jar[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return jar;
}

export const cookieHeader = (jar) => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');

/** Set-Cookie-Antworten in die Sammlung übernehmen (gelöschte/abgelaufene Cookies entfernen). */
function mergeSetCookies(jar, setCookies) {
  for (const c of setCookies || []) {
    const [pair, ...attrs] = c.split(';');
    const i = pair.indexOf('=');
    if (i <= 0) continue;
    const name = pair.slice(0, i).trim();
    const value = pair.slice(i + 1).trim();
    const expired = attrs.some((a) => /^\s*max-age=0\s*$/i.test(a) || (/^\s*expires=/i.test(a) && Date.parse(a.split('=')[1]) < Date.now()));
    if (expired || value === '' || value === 'deleted') delete jar[name];
    else jar[name] = value;
  }
}

// ---------- Anfragen ----------

let lastCall = 0;
async function pace() {
  const wait = lastCall + 300 - Date.now(); // schonend: ~3 Anfragen/s
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCall = Date.now();
}

/** GET auf runkeeper.com mit Sitzungs-Cookies; erkennt abgelaufene Sitzungen an der Umleitung zum Login. */
async function web(session, path, { accept = 'text/html,application/json' } = {}) {
  await pace();
  const res = await fetch(`${SITE}${path}`, {
    headers: {
      cookie: cookieHeader(session.cookies),
      accept,
      'user-agent': session.userAgent || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Gesundheitstagebuch',
      ...(accept.includes('json') ? { 'x-requested-with': 'XMLHttpRequest' } : {}),
    },
    redirect: 'manual',
    signal: AbortSignal.timeout(30000),
  });
  mergeSetCookies(session.cookies, res.headers.getSetCookie?.() || []);
  const loc = res.headers.get('location') || '';
  if (res.status >= 300 && res.status < 400 && /\/login|id\.asics\.com/.test(loc)) {
    throw new RunkeeperError('Runkeeper-Sitzung abgelaufen – bitte im Browser neu anmelden und das Cookie erneut übernehmen.', 'session');
  }
  if (res.status === 401 || res.status === 403) throw new RunkeeperError('Runkeeper-Sitzung ungültig – bitte neu übernehmen.', 'session');
  if (!res.ok) throw new RunkeeperError(`Runkeeper: HTTP ${res.status} bei ${path.split('?')[0]}`, 'http');
  return res.text();
}

/** Sitzung prüfen und Benutzernamen ermitteln (Profil-Link auf der Startseite). */
export async function checkSession(session) {
  const html = await web(session, '/home');
  const m = html.match(/href="\/user\/([^/"?#]+)\/(?:profile|activitylist|activity)/) || html.match(/\/user\/([^/"?#]+)\//);
  if (!m) throw new RunkeeperError('Runkeeper: eingeloggt, aber kein Benutzername gefunden – bitte Cookie erneut übernehmen.', 'session');
  return decodeURIComponent(m[1]);
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Aktivitäten eines Monats (Liste). Liefert [{ ...item, _year, _month }] (Monat 1–12). */
export async function fetchMonth(session, userName, year, month) {
  const startDate = `${MON[month - 1]}-01-${year}`;
  const text = await web(session, `/activitiesByDateRange?userName=${encodeURIComponent(userName)}&startDate=${startDate}`, { accept: 'application/json' });
  let json;
  try { json = JSON.parse(text); } catch { throw new RunkeeperError('Runkeeper: unerwartete Antwort der Aktivitätsliste', 'http'); }
  return flattenActivities(json);
}

/** { activities: { "2026": { "Nov": [..] } } } -> flache Liste mit Jahr/Monat. */
export function flattenActivities(json) {
  const out = [];
  const acts = json?.activities;
  if (!acts || typeof acts !== 'object') return out;
  for (const [year, months] of Object.entries(acts)) {
    for (const [mon, list] of Object.entries(months || {})) {
      const month = MON.indexOf(mon) + 1;
      for (const a of Array.isArray(list) ? list : []) out.push({ ...a, _year: Number(year), _month: month || null });
    }
  }
  return out;
}

export async function fetchPointData(session, activityId) {
  const text = await web(session, `/ajax/pointData?activityId=${encodeURIComponent(activityId)}`, { accept: 'application/json' });
  try { return JSON.parse(text); } catch { return null; }
}

export async function fetchActivityPage(session, userName, activityId) {
  return web(session, `/user/${encodeURIComponent(userName)}/activity/${encodeURIComponent(activityId)}`);
}

export async function fetchGpx(session, activityId) {
  return web(session, `/download/activity?activityId=${encodeURIComponent(activityId)}&downloadType=gpx`, { accept: 'application/gpx+xml,text/xml,*/*' });
}

// ---------- Auswerten ----------

const TYPES = {
  RUN: 'Laufen', RUNNING: 'Laufen', BIKE: 'Radfahren', CYCLING: 'Radfahren', MOUNTAINBIKE: 'Mountainbike', MOUNTAIN_BIKING: 'Mountainbike',
  WALK: 'Gehen', WALKING: 'Gehen', HIKE: 'Wandern', HIKING: 'Wandern', SWIM: 'Schwimmen', SWIMMING: 'Schwimmen',
  ELLIPTICAL: 'Crosstrainer', ROWING: 'Rudern', NORDIC_WALK: 'Nordic Walking', NORDIC_WALKING: 'Nordic Walking', YOGA: 'Yoga',
  PILATES: 'Pilates', OTHER: 'Sonstiges', STRENGTH_TRAINING: 'Krafttraining', CIRCUIT_TRAINING: 'Zirkeltraining',
  CORE_STRENGTHENING: 'Core-Training', SKATE: 'Inlineskaten', SKATING: 'Inlineskaten', DOWNHILL_SKI: 'Ski alpin',
  CROSS_COUNTRY_SKI: 'Skilanglauf', SNOWBOARD: 'Snowboarden', SPINNING: 'Spinning', DANCE: 'Tanzen', BOOTCAMP: 'Bootcamp',
  CROSSFIT: 'CrossFit', ZUMBA: 'Zumba', BARRE: 'Barre', MEDITATION: 'Meditation', SPORTS: 'Sport', WHEELCHAIR: 'Rollstuhl',
  ARC_TRAINER: 'Arc Trainer', STAIRMASTER_STEPWELL: 'Stepper', GROUP_WORKOUT: 'Gruppentraining', BOXING_MMA: 'Boxen / MMA',
};
const pad2 = (n) => String(n).padStart(2, '0');

/** Sekunden je km -> "m:ss" (erst runden, dann aufteilen – sonst entsteht "5:60"). */
export function fmtPace(secPerKm) {
  const s = Math.round(secPerKm);
  return `${Math.floor(s / 60)}:${pad2(s % 60)}`;
}

/** Erste Zahl aus Werten wie "350", "1,234 kcal", "85 m", 12.5 ziehen. */
export function firstNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const m = String(v ?? '').replace(/(\d),(\d{3})\b/g, '$1$2').match(/-?\d+(?:[.,]\d+)?/);
  return m ? Number(m[0].replace(',', '.')) : null;
}

/** "25:00", "1:02:03", "45" (min) -> Sekunden. */
export function parseElapsed(v) {
  if (typeof v === 'number') return v > 0 ? v : null;
  const parts = String(v ?? '').trim().split(':').map(Number);
  if (!parts.length || parts.some((p) => !Number.isFinite(p))) return null;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] > 0 ? parts[0] * 60 : null;
}

/** Startzeit von der Aktivitätsseite, z. B. "Tue Nov 18 07:05:00 CET 2025" (bereits lokale Zeit). */
export function parsePageStart(html) {
  const m = String(html || '').match(/\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2}) (\d{2}):(\d{2}):\d{2} [A-Z]{2,5} (\d{4})\b/);
  if (!m) return null;
  return { date: `${m[5]}-${pad2(MON.indexOf(m[1]) + 1)}-${pad2(m[2])}`, time: `${m[3]}:${m[4]}` };
}

/** GPX: Startzeit (erster <time>, UTC) und Pulswerte (<gpxtpx:hr> bzw. <hr>). */
export function parseGpx(gpx, tz) {
  const s = String(gpx || '');
  const times = s.match(/<time>([^<]+)<\/time>/g) || [];
  // Erste Zeit eines Trackpunkts bevorzugen (metadata-Zeit kann der Exportzeitpunkt sein)
  const trkTime = s.match(/<trkpt[^>]*>[\s\S]*?<time>([^<]+)<\/time>/);
  const startIso = trkTime?.[1] || (times[0] ? times[0].replace(/<\/?time>/g, '') : null);
  let start = null;
  if (startIso && Number.isFinite(Date.parse(startIso))) {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(startIso)).map((x) => [x.type, x.value]));
    start = { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
  }
  const hr = [...s.matchAll(/<(?:\w+:)?hr>(\d{2,3})<\/(?:\w+:)?hr>/g)].map((m) => Number(m[1])).filter((v) => v >= 30 && v <= 240);
  return { start, hr };
}

/**
 * Listeneintrag + Details zu einem Trainingseintrag zusammenführen (oder null).
 * extra = { point: pointData-JSON | null, pageStart: {date,time} | null, gpx: { start, hr } | null }
 */
export function parseWebActivity(item, { point = null, pageStart = null, gpx = null } = {}) {
  const id = item?.activity_id ?? item?.activityId ?? item?.id;
  if (!id) return null;
  // Datum/Uhrzeit: Aktivitätsseite (lokal) > GPX > Listenfelder (nur Datum)
  let start = pageStart || gpx?.start || null;
  if (!start) {
    const day = Number(item.dayOfMonth ?? item.day);
    if (item._year && item._month && day >= 1 && day <= 31) start = { date: `${item._year}-${pad2(item._month)}-${pad2(day)}`, time: null };
  }
  if (!start) return null;

  const units = String(item.distanceUnits || item.distance_units || 'km').toLowerCase();
  let distKm = firstNumber(item.distance);
  if (distKm !== null && /^mi/.test(units)) distKm *= 1.609344;
  const durS = parseElapsed(item.elapsedTime ?? item.duration);
  const rawType = String(item.type || item.activityType || '').trim();
  const type = TYPES[rawType.toUpperCase().replace(/[\s/-]+/g, '_').replace(/_+/g, '_')] || rawType || 'Runkeeper-Aktivität';
  const calories = firstNumber(point?.statsCalories);
  const climb = firstNumber(point?.statsElevation);
  const hr = gpx?.hr || [];

  const notes = [];
  if (distKm > 0 && durS > 0 && ['Laufen', 'Gehen', 'Wandern', 'Nordic Walking'].includes(type)) notes.push(`Ø Pace ${fmtPace(durS / distKm)} min/km`);
  if (climb > 0) notes.push(`${Math.round(climb)} Hm`);
  const caption = String(item.mainText || '').trim();
  if (caption && !/^\d/.test(caption)) notes.push(caption);
  notes.push('Importiert aus Runkeeper');

  return {
    external_id: `runkeeper:${id}`,
    date: start.date,
    time: start.time,
    type,
    duration_min: durS ? Math.round(durS / 60) : null,
    distance_km: distKm > 0 ? Math.round(distKm * 100) / 100 : null,
    avg_hr: hr.length ? Math.round(hr.reduce((a, b) => a + b, 0) / hr.length) : null,
    max_hr: hr.length ? Math.max(...hr) : null,
    calories: calories > 0 && calories < 10000 ? Math.round(calories) : null,
    notes: notes.join(' · '),
    raw: JSON.stringify({ item, stats: point ? Object.fromEntries(Object.entries(point).filter(([k]) => k.startsWith('stats'))) : null, hrPoints: hr.length }),
  };
}
