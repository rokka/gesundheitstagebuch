import express from 'express';
import { randomBytes, randomUUID, timingSafeEqual, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  db, COLLECTIONS, getSetting, setSetting, upsertZeppSleep, applyZeppReadiness, saveDailyMetrics, saveSeries, upsertZeppWorkout,
  upsertImportedWorkout,
} from './db.js';
import { strongLogin, strongRefresh, fetchStrongLogs, fetchExerciseNames, parseStrongLog, StrongError } from './strong.js';
import {
  parseCookieInput, checkSession, fetchMonth, fetchPointData, fetchActivityPage, fetchGpx, parsePageStart, parseGpx,
  parseWebActivity, RunkeeperError,
} from './runkeeper.js';
import { zeppLogin, fetchBandData, parseSleepDay, fetchReadiness, parseReadinessItems, ZeppError } from './zepp.js';
import { parseBandDetail, readinessToDaily, syncExtraSources, resolveTz } from './zepp-data.js';

const PORT = Number(process.env.PORT || 4000);
const APP_PASSWORD = process.env.APP_PASSWORD || '';
const SYNC_INTERVAL_H = Number(process.env.ZEPP_SYNC_INTERVAL_HOURS || 6);
const __dirname = dirname(fileURLToPath(import.meta.url));

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 'loopback, linklocal, uniquelocal');
app.use(express.json({ limit: '1mb' }));

// ---------- Anmeldung (ein gemeinsames App-Passwort) ----------
const COOKIE = 'gt_session';

function parseCookies(req) {
  return Object.fromEntries((req.headers.cookie || '').split(';').filter(Boolean).map((c) => {
    const i = c.indexOf('=');
    return [c.slice(0, i).trim(), decodeURIComponent(c.slice(i + 1).trim())];
  }));
}

function isAuthed(req) {
  if (!APP_PASSWORD) return true;
  const token = parseCookies(req)[COOKIE];
  return !!token && !!db.prepare('SELECT 1 FROM sessions WHERE token = ?').get(token);
}

function safeEqual(a, b) {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

const loginAttempts = new Map();
app.post('/api/login', (req, res) => {
  if (!APP_PASSWORD) return res.json({ ok: true });
  const ip = req.ip;
  const now = Date.now();
  const a = loginAttempts.get(ip) || { n: 0, t: now };
  if (now - a.t > 15 * 60_000) { a.n = 0; a.t = now; }
  if (a.n >= 10) return res.status(429).json({ error: 'Zu viele Versuche. Bitte später erneut.' });
  if (!safeEqual(String(req.body?.password || ''), APP_PASSWORD)) {
    a.n++; loginAttempts.set(ip, a);
    return res.status(401).json({ error: 'Falsches Passwort' });
  }
  loginAttempts.delete(ip);
  const token = randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions (token) VALUES (?)').run(token);
  const secure = req.secure ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${60 * 60 * 24 * 180}${secure}`);
  res.json({ ok: true });
});

app.post('/api/logout', (req, res) => {
  const token = parseCookies(req)[COOKIE];
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
  res.json({ ok: true });
});

app.get('/api/me', (req, res) => res.json({ authed: isAuthed(req), passwordRequired: !!APP_PASSWORD }));

app.use('/api', (req, res, next) => (isAuthed(req) ? next() : res.status(401).json({ error: 'Nicht angemeldet' })));

// ---------- Zepp / Amazfit ----------
function zeppStatus() {
  const z = getSetting('zepp') || {};
  return {
    connected: !!z.appToken && !z.tokenRejectedAt,
    tokenRejectedAt: z.tokenRejectedAt || null,
    email: z.email || null,
    lastSync: z.lastSync || null,
    lastResult: z.lastResult || null,
    lastError: z.lastError || null,
    autoSyncHours: SYNC_INTERVAL_H,
  };
}

const ZEPP = 'zepp'; // Quellen-Kennzeichen aller über Zepp/Amazfit importierten Vitalwerte

let syncRunning = null;
async function syncZepp(days = 14) {
  if (syncRunning) return syncRunning;
  syncRunning = (async () => {
    const z = getSetting('zepp');
    if (!z?.appToken) throw new ZeppError('Zepp ist nicht verbunden.', 'token');
    const tz = resolveTz(process.env.TZ);
    const to = new Date();
    const from = new Date(Date.now() - days * 86400_000);
    const fmt = (d) => d.toLocaleDateString('sv-SE', { timeZone: tz });
    try {
      // 1. Tagesdaten (Schlaf, Minutenpuls) – höchstens 31 Tage je Abruf
      let host = z.host;
      const list = [];
      for (let a = from.getTime(); a <= to.getTime(); a += 31 * 86400_000) {
        const b = Math.min(a + 30 * 86400_000, to.getTime());
        const r = await fetchBandData({ appToken: z.appToken, userId: z.userId, fromDate: fmt(new Date(a)), toDate: fmt(new Date(b)), preferredHost: host });
        host = r.host;
        list.push(...r.days);
      }
      const result = { days: list.length, inserted: 0, updated: 0, skipped: 0, hrv: 0, metrics: 0, series: 0, sources: {} };
      for (const day of list) {
        const entry = parseSleepDay(day);
        if (entry) result[upsertZeppSleep(entry)]++;
        const { daily, series } = parseBandDetail(day);
        result.metrics += saveDailyMetrics(daily, ZEPP);
        result.series += saveSeries(series, ZEPP);
      }
      result.sources['Schlaf & Puls'] = { ok: true, values: list.length };

      // 2. Bereitschaft + nächtliche HRV
      try {
        const { items } = await fetchReadiness({ appToken: z.appToken, fromMs: from.getTime() - 86400_000, toMs: to.getTime(), preferredHost: host });
        const records = parseReadinessItems(items, tz);
        for (const r of records) if (applyZeppReadiness(r)) result.hrv++;
        const m = saveDailyMetrics(readinessToDaily(records), ZEPP);
        result.metrics += m;
        result.sources.Bereitschaft = { ok: true, values: m };
      } catch (e) {
        if (e.code === 'token' || e.code === 'rate') throw e;
        result.sources.Bereitschaft = { ok: false, error: e.message };
      }

      // 3. Alle weiteren Quellen (SpO₂, Body Charge, HRV-Verlauf, Atemfrequenz, Gewicht, Workouts …)
      const extra = await syncExtraSources(
        { host, appToken: z.appToken, userId: z.userId, tz },
        from.getTime(), to.getTime(),
        { daily: (rows) => saveDailyMetrics(rows, ZEPP), series: (rows) => saveSeries(rows, ZEPP), workout: upsertZeppWorkout },
      );
      result.metrics += extra.metrics;
      result.series += extra.series;
      result.workouts = extra.workouts;
      Object.assign(result.sources, extra.sources);

      const failed = Object.entries(result.sources).filter(([, s]) => !s.ok);
      const warn = failed.length ? `Nicht geladen: ${failed.map(([k, s]) => `${k} (${s.error})`).join('; ')}` : null;
      if (warn) console.warn(warn);
      setSetting('zepp', { ...z, host, tokenRejectedAt: null, lastSync: new Date().toISOString(), lastResult: result, lastError: warn });
      return result;
    } catch (e) {
      const cur = getSetting('zepp') || z;
      if (e.code === 'token' && /abgelaufen|ungültig/.test(e.message)) {
        // Token behalten (zur Fehlersuche / falls die Ablehnung vorübergehend war), aber als abgelehnt markieren
        setSetting('zepp', { ...cur, tokenRejectedAt: cur.tokenRejectedAt || new Date().toISOString(), lastError: e.message });
      } else {
        setSetting('zepp', { ...cur, lastError: e.message });
      }
      throw e;
    }
  })().finally(() => { syncRunning = null; });
  return syncRunning;
}

app.get('/api/zepp/status', (req, res) => res.json(zeppStatus()));

app.post('/api/zepp/connect', async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ error: 'E-Mail und Passwort angeben' });
  try {
    const prev = getSetting('zepp') || {};
    const deviceId = prev.deviceId || randomUUID();
    const { appToken, userId, regionHost, countryCode, expiresAt } = await zeppLogin(email, password, deviceId);
    setSetting('zepp', {
      email, appToken, userId, deviceId, countryCode, expiresAt, host: regionHost || prev.host || null, lastError: null,
    });
    let sync = null;
    try { sync = await syncZepp(30); } catch (e) { sync = { error: e.message }; }
    res.json({ ok: true, status: zeppStatus(), sync });
  } catch (e) {
    res.status(e instanceof ZeppError ? 400 : 502).json({ error: e.message });
  }
});

app.post('/api/zepp/disconnect', (req, res) => {
  setSetting('zepp', null);
  res.json({ ok: true, status: zeppStatus() });
});

app.post('/api/zepp/sync', async (req, res) => {
  const days = Math.min(Math.max(Number(req.body?.days) || 14, 1), 365);
  try {
    res.json({ ok: true, result: await syncZepp(days), status: zeppStatus() });
  } catch (e) {
    res.status(e.code === 'token' ? 401 : 502).json({ error: e.message, status: zeppStatus() });
  }
});

// ---------- Strong (Fitnessstudio-Workouts) ----------
const STRONG = 'strong';

function strongStatus() {
  const s = getSetting('strong') || {};
  return {
    connected: !!s.refreshToken,
    email: s.email || null,
    lastSync: s.lastSync || null,
    lastResult: s.lastResult || null,
    lastError: s.lastError || null,
    autoSyncHours: SYNC_INTERVAL_H,
  };
}

let strongRunning = null;
/** Alle Strong-Workouts holen und als Trainings speichern (Strong liefert immer die komplette Historie). */
async function syncStrong() {
  if (strongRunning) return strongRunning;
  strongRunning = (async () => {
    const s = getSetting('strong');
    if (!s?.refreshToken) throw new StrongError('Strong ist nicht verbunden.', 'token');
    try {
      // Zugriffstoken gilt nur ~20 min – vor jedem Abgleich erneuern und neue Tokens sofort speichern
      const tokens = await strongRefresh(s);
      setSetting('strong', { ...s, ...tokens });
      const [{ logs, customNames }, catalog] = await Promise.all([
        fetchStrongLogs({ accessToken: tokens.accessToken, userId: s.userId }),
        fetchExerciseNames().catch(() => new Map()),
      ]);
      const names = new Map([...catalog, ...customNames]);
      const result = { workouts: logs.length, inserted: 0, updated: 0, skipped: 0 };
      const tz = resolveTz(process.env.TZ);
      for (const log of logs) {
        const w = parseStrongLog(log, names, tz);
        if (w) result[upsertImportedWorkout(w, STRONG)]++;
      }
      setSetting('strong', { ...getSetting('strong'), lastSync: new Date().toISOString(), lastResult: result, lastError: null });
      return result;
    } catch (e) {
      const cur = getSetting('strong') || s;
      setSetting('strong', { ...cur, ...(e.code === 'token' ? { accessToken: null, refreshToken: null } : {}), lastError: e.message });
      throw e;
    }
  })().finally(() => { strongRunning = null; });
  return strongRunning;
}

app.get('/api/strong/status', (req, res) => res.json(strongStatus()));

app.post('/api/strong/connect', async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ error: 'E-Mail und Passwort angeben' });
  try {
    const tokens = await strongLogin(email, password);
    setSetting('strong', { email, ...tokens, lastError: null });
    let sync = null;
    try { sync = await syncStrong(); } catch (e) { sync = { error: e.message }; }
    res.json({ ok: true, status: strongStatus(), sync });
  } catch (e) {
    // Fehlversuch merken, damit er in den Einstellungen sichtbar bleibt (bestehende Tokens bleiben erhalten)
    console.warn('Strong-Verbindung fehlgeschlagen:', e.message);
    setSetting('strong', { ...(getSetting('strong') || {}), email, lastError: e.message, lastAttempt: new Date().toISOString() });
    res.status(e instanceof StrongError ? 400 : 502).json({ error: e.message });
  }
});

app.post('/api/strong/disconnect', (req, res) => {
  setSetting('strong', null);
  res.json({ ok: true, status: strongStatus() });
});

// ---------- Runkeeper (eingeloggte runkeeper.com-Websitzung, inoffiziell) ----------
const RUNKEEPER = 'runkeeper';

function runkeeperStatus() {
  const r = getSetting('runkeeper') || {};
  return {
    connected: !!(r.cookies && Object.keys(r.cookies).length) && !r.sessionExpired,
    userName: r.userName || null,
    lastSync: r.lastSync || null,
    lastResult: r.lastResult || null,
    lastError: r.lastError || null,
    running: !!runkeeperRunning,
    progress: runkeeperProgress,
    autoSyncHours: SYNC_INTERVAL_H,
  };
}

let runkeeperRunning = null;
let runkeeperProgress = null;

// Reste früherer Runkeeper-Anbindungen (E-Mail/Passwort, OAuth) ohne Sitzungs-Cookies entfernen
{
  const old = getSetting('runkeeper');
  if (old && !old.cookies) setSetting('runkeeper', null);
  setSetting('runkeeper_oauth', null);
}

/**
 * Aktivitäten abgleichen. Erstes Mal / full: Monat für Monat rückwärts, bis 36 Monate in Folge leer sind
 * (frühestens 2008). Danach nur die letzten 2 Monate. Cookies, die runkeeper.com unterwegs erneuert, werden mitgespeichert.
 */
async function syncRunkeeper({ full = false } = {}) {
  if (runkeeperRunning) return runkeeperRunning;
  runkeeperRunning = (async () => {
    const r = getSetting('runkeeper');
    if (!r?.cookies || r.sessionExpired) throw new RunkeeperError('Runkeeper ist nicht verbunden.', 'session');
    const session = { cookies: { ...r.cookies }, userAgent: r.userAgent };
    const saveCookies = () => setSetting('runkeeper', { ...getSetting('runkeeper'), cookies: session.cookies });
    const tz = resolveTz(process.env.TZ);
    try {
      // Immer zuerst die Sitzung prüfen: die Aktivitätsliste antwortet auch ohne Anmeldung (dann leer)
      const userName = await checkSession(session);
      const result = { months: 0, activities: 0, inserted: 0, updated: 0, skipped: 0, unparsed: 0, detailErrors: 0 };
      const firstRun = full || !r.lastSync;
      const now = new Date();
      let y = now.getFullYear(), m = now.getMonth() + 1;
      let emptyInRow = 0;
      const seen = new Set();
      while (y >= 2008) {
        runkeeperProgress = `${String(m).padStart(2, '0')}/${y}`;
        const items = await fetchMonth(session, userName, y, m);
        result.months++;
        const fresh = items.filter((a) => a.activity_id && !seen.has(String(a.activity_id)));
        fresh.forEach((a) => seen.add(String(a.activity_id)));
        emptyInRow = fresh.length ? 0 : emptyInRow + 1;
        if (fresh.length && !result.fieldNames) result.fieldNames = Object.keys(fresh[0]).filter((k) => !k.startsWith('_')).sort();
        for (const item of fresh) {
          result.activities++;
          const existing = db.prepare('SELECT source FROM trainings WHERE external_id = ?').get(`runkeeper:${item.activity_id}`);
          if (existing?.source === 'manual') { result.skipped++; continue; }
          let point = null, pageStart = null, gpx = null;
          try { point = await fetchPointData(session, item.activity_id); } catch (e) { if (e.code === 'session') throw e; result.detailErrors++; }
          try { pageStart = parsePageStart(await fetchActivityPage(session, userName, item.activity_id)); } catch (e) { if (e.code === 'session') throw e; result.detailErrors++; }
          try { gpx = parseGpx(await fetchGpx(session, item.activity_id), tz); } catch (e) { if (e.code === 'session') throw e; /* manuelle Aktivitäten haben kein GPX */ }
          if (point && !result.pointFields) result.pointFields = Object.keys(point).slice(0, 40).sort();
          const w = parseWebActivity(item, { point, pageStart, gpx });
          if (w) result[upsertImportedWorkout(w, RUNKEEPER)]++; else result.unparsed++;
        }
        saveCookies();
        if (!firstRun && result.months >= 2) break;
        if (firstRun && emptyInRow >= 36) break;
        m -= 1; if (m === 0) { m = 12; y -= 1; }
      }
      setSetting('runkeeper', { ...getSetting('runkeeper'), cookies: session.cookies, userName, lastSync: new Date().toISOString(), lastResult: result, lastError: null });
      return result;
    } catch (e) {
      const cur = getSetting('runkeeper') || r;
      setSetting('runkeeper', { ...cur, cookies: session.cookies, ...(e.code === 'session' ? { sessionExpired: true } : {}), lastError: e.message });
      throw e;
    }
  })().finally(() => { runkeeperRunning = null; runkeeperProgress = null; });
  return runkeeperRunning;
}

app.get('/api/runkeeper/status', (req, res) => res.json(runkeeperStatus()));

// Sitzungs-Cookie aus dem Browser übernehmen, prüfen und ersten Abgleich im Hintergrund starten
app.post('/api/runkeeper/connect', async (req, res) => {
  const cookies = parseCookieInput(req.body?.cookie);
  if (!Object.keys(cookies).length) return res.status(400).json({ error: 'Bitte den Cookie-Text aus dem Browser einfügen.' });
  const session = { cookies, userAgent: String(req.headers['user-agent'] || '').slice(0, 300) || undefined };
  try {
    const userName = await checkSession(session);
    setSetting('runkeeper', { cookies: session.cookies, userAgent: session.userAgent, userName, connectedAt: new Date().toISOString(), lastError: null });
    syncRunkeeper({ full: true })
      .then((r) => console.log('Runkeeper-Sync:', JSON.stringify(r)))
      .catch((e) => console.warn('Runkeeper-Sync fehlgeschlagen:', e.message));
    res.json({ ok: true, status: runkeeperStatus() });
  } catch (e) {
    console.warn('Runkeeper-Verbindung fehlgeschlagen:', e.message);
    res.status(400).json({ error: e.code === 'session' ? 'Mit diesem Cookie ist man bei runkeeper.com nicht angemeldet. Bitte im Browser auf runkeeper.com einloggen und den Cookie-Text erneut kopieren.' : e.message });
  }
});

app.post('/api/runkeeper/sync', async (req, res) => {
  try {
    res.json({ ok: true, result: await syncRunkeeper({ full: !!req.body?.full }), status: runkeeperStatus() });
  } catch (e) {
    res.status(e.code === 'session' ? 401 : 502).json({ error: e.message, status: runkeeperStatus() });
  }
});

app.post('/api/runkeeper/disconnect', (req, res) => {
  setSetting('runkeeper', null);
  res.json({ ok: true, status: runkeeperStatus() });
});

app.post('/api/strong/sync', async (req, res) => {
  try {
    res.json({ ok: true, result: await syncStrong(), status: strongStatus() });
  } catch (e) {
    res.status(e.code === 'token' ? 401 : 502).json({ error: e.message, status: strongStatus() });
  }
});

// ---------- Übersicht ----------
app.get('/api/summary', (req, res) => {
  const today = new Date().toLocaleDateString('sv-SE');
  const since = new Date(Date.now() - 30 * 86400_000).toLocaleDateString('sv-SE');
  res.json({
    sleep: db.prepare('SELECT * FROM sleep WHERE date >= ? ORDER BY date ASC').all(since).map(stripRaw),
    trainings: db.prepare('SELECT * FROM trainings WHERE date >= ? ORDER BY date DESC, time DESC').all(since),
    mealsToday: db.prepare('SELECT * FROM meals WHERE date = ? ORDER BY time ASC').all(today),
    lastVisit: db.prepare('SELECT * FROM doctor_visits WHERE date <= ? ORDER BY date DESC, time DESC LIMIT 1').get(today) || null,
    upcoming: db.prepare(`
      SELECT id, date, time, doctor, specialty, reason, 'visit' AS kind FROM doctor_visits WHERE date > ?
      UNION ALL
      SELECT id, follow_up AS date, NULL AS time, doctor, specialty, reason, 'follow_up' AS kind FROM doctor_visits WHERE follow_up >= ?
      ORDER BY date ASC LIMIT 5`).all(today, today),
    openComplaints: db.prepare(`SELECT * FROM complaints WHERE resolved_on IS NULL AND date >= ? ORDER BY date DESC, time DESC LIMIT 5`).all(since),
    zepp: zeppStatus(),
  });
});

function stripRaw(row) {
  if (!row) return row;
  const { raw, ...rest } = row;
  return rest;
}

// ---------- Generisches CRUD ----------
function cleanBody(spec, body, partial = false) {
  const out = {};
  for (const f of spec.fields) {
    if (!(f in (body || {}))) continue;
    let v = body[f];
    if (v === '' || v === undefined) v = null;
    if (v !== null && spec.numeric.includes(f)) {
      v = Number(String(v).replace(',', '.'));
      if (!Number.isFinite(v)) throw new Error(`Feld "${f}" muss eine Zahl sein`);
    }
    if (v !== null && typeof v !== 'number') v = String(v).slice(0, 10000);
    out[f] = v;
  }
  if (!partial) {
    for (const r of spec.required) if (out[r] === null || out[r] === undefined) throw new Error(`Feld "${r}" ist erforderlich`);
  }
  if (out.date && !/^\d{4}-\d{2}-\d{2}$/.test(out.date)) throw new Error('Datum im Format JJJJ-MM-TT angeben');
  return out;
}

app.param('collection', (req, res, next, name) => {
  if (!Object.hasOwn(COLLECTIONS, name)) return res.status(404).json({ error: 'Unbekannte Sammlung' });
  req.spec = COLLECTIONS[name];
  next();
});

app.get('/api/data/:collection', (req, res) => {
  const { from, to, q } = req.query;
  const limit = Math.min(Number(req.query.limit) || 200, 1000);
  const where = [];
  const args = [];
  if (from) { where.push('date >= ?'); args.push(String(from)); }
  if (to) { where.push('date <= ?'); args.push(String(to)); }
  if (q) {
    const textFields = req.spec.fields.filter((f) => !req.spec.numeric.includes(f) && f !== 'date');
    where.push(`(${textFields.map((f) => `${f} LIKE ?`).join(' OR ')})`);
    args.push(...textFields.map(() => `%${q}%`));
  }
  const order = req.spec.fields.includes('time') ? 'date DESC, time DESC, id DESC' : 'date DESC, id DESC';
  const sql = `SELECT * FROM ${req.params.collection} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${order} LIMIT ?`;
  res.json(db.prepare(sql).all(...args, limit).map(stripRaw));
});

app.post('/api/data/:collection', (req, res) => {
  try {
    const data = cleanBody(req.spec, req.body);
    const cols = Object.keys(data);
    if (req.params.collection === 'sleep') { cols.push('source'); data.source = 'manual'; }
    const sql = `INSERT INTO ${req.params.collection} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`;
    const r = db.prepare(sql).run(...cols.map((c) => data[c]));
    res.status(201).json(stripRaw(db.prepare(`SELECT * FROM ${req.params.collection} WHERE id = ?`).get(r.lastInsertRowid)));
  } catch (e) {
    const msg = /UNIQUE/.test(e.message) ? 'Für dieses Datum gibt es bereits einen Eintrag' : e.message;
    res.status(400).json({ error: msg });
  }
});

app.put('/api/data/:collection/:id', (req, res) => {
  try {
    const data = cleanBody(req.spec, req.body, true);
    const cols = Object.keys(data);
    if (!cols.length) return res.status(400).json({ error: 'Keine Änderungen' });
    // Manuell bearbeitete Schlafdaten werden bei späteren Syncs nicht mehr überschrieben
    const extra = ['sleep', 'trainings'].includes(req.params.collection) ? ", source = 'manual'" : '';
    const sql = `UPDATE ${req.params.collection} SET ${cols.map((c) => `${c} = ?`).join(', ')}${extra}, updated_at = datetime('now') WHERE id = ?`;
    const r = db.prepare(sql).run(...cols.map((c) => data[c]), Number(req.params.id));
    if (!r.changes) return res.status(404).json({ error: 'Nicht gefunden' });
    res.json(stripRaw(db.prepare(`SELECT * FROM ${req.params.collection} WHERE id = ?`).get(Number(req.params.id))));
  } catch (e) {
    const msg = /UNIQUE/.test(e.message) ? 'Für dieses Datum gibt es bereits einen Eintrag' : e.message;
    res.status(400).json({ error: msg });
  }
});

app.delete('/api/data/:collection/:id', (req, res) => {
  const r = db.prepare(`DELETE FROM ${req.params.collection} WHERE id = ?`).run(Number(req.params.id));
  if (!r.changes) return res.status(404).json({ error: 'Nicht gefunden' });
  res.json({ ok: true });
});

// ---------- Vitalwerte (Tageswerte und -Verläufe je Datenquelle) ----------
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const sourceFilter = (q) => (typeof q === 'string' && /^[a-z0-9_-]{1,32}$/.test(q) ? q : null);

// Antwort: metrics = { <Kennzahl>: { <Quelle>: [[Datum, Wert], ...] } }
app.get('/api/metrics/daily', (req, res) => {
  const to = DATE_RE.test(req.query.to) ? req.query.to : new Date().toLocaleDateString('sv-SE');
  const from = DATE_RE.test(req.query.from) ? req.query.from : new Date(Date.now() - 30 * 86400_000).toLocaleDateString('sv-SE');
  const source = sourceFilter(req.query.source);
  const rows = db.prepare(`SELECT date, metric, source, value FROM metrics_daily WHERE date BETWEEN ? AND ?${source ? ' AND source = ?' : ''} ORDER BY date`)
    .all(from, to, ...(source ? [source] : []));
  const out = {};
  for (const r of rows) ((out[r.metric] ||= {})[r.source] ||= []).push([r.date, r.value]);
  const sources = db.prepare('SELECT DISTINCT source FROM metrics_daily ORDER BY source').all().map((r) => r.source);
  res.json({ from, to, sources, metrics: out });
});

// Antwort: series = { <Kennzahl>: { <Quelle>: [[Minute, Wert], ...] } }
app.get('/api/metrics/series', (req, res) => {
  const date = DATE_RE.test(req.query.date) ? req.query.date : new Date().toLocaleDateString('sv-SE');
  const source = sourceFilter(req.query.source);
  const rows = db.prepare(`SELECT metric, source, points FROM metrics_series WHERE date = ?${source ? ' AND source = ?' : ''}`)
    .all(date, ...(source ? [source] : []));
  const days = db.prepare('SELECT DISTINCT date FROM metrics_series ORDER BY date DESC LIMIT 400').all().map((r) => r.date);
  const series = {};
  for (const r of rows) (series[r.metric] ||= {})[r.source] = JSON.parse(r.points);
  res.json({ date, days, series });
});

// ---------- Export (Backup) ----------
app.get('/api/export', (req, res) => {
  const out = { exportedAt: new Date().toISOString() };
  for (const name of Object.keys(COLLECTIONS)) out[name] = db.prepare(`SELECT * FROM ${name} ORDER BY date`).all();
  out.metrics_daily = db.prepare('SELECT date, metric, source, value FROM metrics_daily ORDER BY date, metric, source').all();
  res.setHeader('Content-Disposition', `attachment; filename="gesundheitstagebuch-${new Date().toISOString().slice(0, 10)}.json"`);
  res.json(out);
});

app.use('/api', (req, res) => res.status(404).json({ error: 'Nicht gefunden' }));

// ---------- Frontend ----------
app.use(express.static(join(__dirname, '..', 'public'), { index: 'index.html', maxAge: 0 }));

const server = app.listen(PORT, () => {
  console.log(`Gesundheitstagebuch läuft auf http://localhost:${PORT}`);
  if (!APP_PASSWORD) console.warn('WARNUNG: APP_PASSWORD ist nicht gesetzt – die App ist ohne Anmeldung erreichbar.');
});

// Sauber beenden (docker stop, Strg+C): keine neuen Anfragen mehr, Datenbank schließen (schreibt das WAL zurück)
let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} empfangen – beende …`);
  const done = () => {
    try { db.close(); } catch { /* bereits geschlossen */ }
    process.exit(0);
  };
  server.close(done);
  server.closeAllConnections?.();
  setTimeout(done, 5000).unref(); // spätestens nach 5 s
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// ---------- Automatischer Abgleich (Zepp + Strong) ----------
if (SYNC_INTERVAL_H > 0) {
  const run = async () => {
    const z = getSetting('zepp');
    if (z?.appToken && !z.tokenRejectedAt) {
      await syncZepp(3)
        .then((r) => console.log('Zepp-Sync:', JSON.stringify({ days: r.days, metrics: r.metrics, series: r.series })))
        .catch((e) => console.warn('Zepp-Sync fehlgeschlagen:', e.message));
    }
    if (getSetting('strong')?.refreshToken) {
      await syncStrong()
        .then((r) => console.log('Strong-Sync:', JSON.stringify(r)))
        .catch((e) => console.warn('Strong-Sync fehlgeschlagen:', e.message));
    }
    if (getSetting('runkeeper')?.cookies && !getSetting('runkeeper')?.sessionExpired) {
      await syncRunkeeper()
        .then((r) => console.log('Runkeeper-Sync:', JSON.stringify(r)))
        .catch((e) => console.warn('Runkeeper-Sync fehlgeschlagen:', e.message));
    }
  };
  setTimeout(run, 30_000);
  setInterval(run, SYNC_INTERVAL_H * 3600_000);
}
