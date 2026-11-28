/**
 * Client für die INOFFIZIELLE Backend-API der Strong-App (https://back.strong.app).
 *
 * Endpunkte, Header und Datenformat nach tolik518/strong-api-workout-sync (strong-api-lib, Rust; mit
 * echten Antworten als Test-Fixtures):
 *   POST auth/login            {usernameOrEmail, password} -> {accessToken, refreshToken, expiresIn (s), userId}
 *   POST auth/login/refresh    {accessToken, refreshToken} + Bearer accessToken -> neue Tokens
 *   GET  api/users/{id}?limit=&continuation=&include=log&include=measurement   (Bearer; Folgeseite über _links.next)
 *   GET  api/measurements?page=N   globaler Übungskatalog (ohne Anmeldung)
 * Ein Workout ("log", logType WORKOUT) enthält cellSetGroup[] (= Übungen) mit cellSets[] (= Sätze) aus cells[]
 * {cellType: REPS | BARBELL_WEIGHT | DUMBBELL_WEIGHT | OTHER_WEIGHT | WEIGHTED_BODYWEIGHT | RPE | NOTE | REST_TIMER …, value}.
 *
 * Achtung: nicht dokumentiert, kann sich jederzeit ändern. Funktioniert nur mit Strong-Konten mit E-Mail + Passwort.
 */
import { localParts, resolveTz } from './zepp-data.js';

const BASE = 'https://back.strong.app/';
const HEADERS = {
  'user-agent': 'Strong Android',
  'content-type': 'application/json',
  accept: 'application/json',
  'x-client-build': '600013',
  'x-client-platform': 'android',
};

export class StrongError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code; // 'auth' | 'token' | 'http'
  }
}

async function call(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(new URL(path, BASE), {
    method,
    headers: { ...HEADERS, ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* kein JSON */ }
  return { status: res.status, ok: res.ok, json };
}

/** Anmeldung mit E-Mail/Benutzername + Passwort. Das Passwort wird nicht gespeichert. */
export async function strongLogin(usernameOrEmail, password) {
  const r = await call('auth/login', { method: 'POST', body: { usernameOrEmail, password } });
  if (!r.ok || !r.json?.accessToken) {
    // Antwort des Servers (ohne Zugangsdaten) für die Fehlersuche protokollieren
    const detail = r.json?.message || r.json?.error || r.json?.title || r.json?.detail || '';
    console.warn(`Strong-Anmeldung abgelehnt: HTTP ${r.status}${r.json ? ` – ${JSON.stringify(r.json).slice(0, 300)}` : ''}`);
    if (r.status === 400 || r.status === 401 || r.status === 403 || r.status === 404) {
      throw new StrongError(`Strong-Anmeldung fehlgeschlagen (HTTP ${r.status}${detail ? `: ${detail}` : ''}). E-Mail/Benutzername oder Passwort prüfen – Konten mit Apple-/Google-Anmeldung haben kein Passwort.`, 'auth');
    }
    throw new StrongError(`Strong-Anmeldung fehlgeschlagen (HTTP ${r.status}${detail ? `: ${detail}` : ''}).`, 'auth');
  }
  return { accessToken: r.json.accessToken, refreshToken: r.json.refreshToken, userId: r.json.userId };
}

/** Zugriffstoken erneuern (gilt nur ~20 Minuten). Liefert neue Tokens; wirft 'token', wenn die Sitzung abgelaufen ist. */
export async function strongRefresh({ accessToken, refreshToken }) {
  const r = await call('auth/login/refresh', { method: 'POST', token: accessToken, body: { accessToken, refreshToken } });
  if (!r.ok || !r.json?.accessToken) {
    throw new StrongError('Strong-Sitzung abgelaufen – bitte neu verbinden.', 'token');
  }
  return { accessToken: r.json.accessToken, refreshToken: r.json.refreshToken || refreshToken };
}

/** Übungsnamen des globalen Katalogs (id -> Name), 24 h zwischengespeichert. */
let catalog = { at: 0, names: new Map() };
export async function fetchExerciseNames() {
  if (Date.now() - catalog.at < 24 * 3600_000 && catalog.names.size) return catalog.names;
  const names = new Map();
  for (let page = 1; page <= 20; page++) {
    const r = await call(`api/measurements?page=${page}`);
    const list = r.json?._embedded?.measurement || [];
    if (!r.ok || !list.length) break;
    for (const m of list) names.set(m.id, exerciseName(m.name));
    if (names.size >= (r.json.total || 0)) break;
  }
  catalog = { at: Date.now(), names };
  return names;
}

function exerciseName(name) {
  if (!name) return 'Übung';
  if (typeof name === 'string') return name;
  return name.custom || name.de || name.en || Object.values(name).find((v) => typeof v === 'string') || 'Übung';
}

/**
 * Alle Workouts (und eigenen Übungen) des Nutzers laden; Folgeseiten über _links.next.
 * Liefert { logs, customNames: Map(id -> Name) }.
 */
export async function fetchStrongLogs({ accessToken, userId }) {
  const logs = [];
  const customNames = new Map();
  let path = `api/users/${encodeURIComponent(userId)}?limit=200&continuation=&include=log&include=measurement`;
  for (let page = 0; page < 50 && path; page++) {
    const r = await call(path, { token: accessToken });
    if (r.status === 401 || r.status === 403) throw new StrongError('Strong-Sitzung abgelaufen – bitte neu verbinden.', 'token');
    if (!r.ok) throw new StrongError(`Strong: HTTP ${r.status} beim Laden der Workouts`, 'http');
    const emb = r.json?._embedded || {};
    for (const m of emb.measurement || []) customNames.set(m.id, exerciseName(m.name));
    const pageLogs = emb.log || [];
    logs.push(...pageLogs);
    const next = r.json?._links?.next?.href;
    path = next && pageLogs.length ? next.replace(/^\//, '') : null;
  }
  return { logs, customNames };
}

const MAX_PLAUSIBLE_MIN = 6 * 60;
const WEIGHT_CELLS = ['BARBELL_WEIGHT', 'DUMBBELL_WEIGHT', 'OTHER_WEIGHT', 'WEIGHTED_BODYWEIGHT', 'ASSISTED_BODYWEIGHT'];
const num = (v) => { const n = Number(String(v ?? '').replace(',', '.')); return v !== null && v !== undefined && v !== '' && Number.isFinite(n) ? n : null; };
const fmtKg = (v) => (Number.isInteger(v) ? String(v) : v.toFixed(1)).replace('.', ',');

/**
 * Ein Strong-Workout in einen Trainingseintrag umwandeln (oder null bei Nicht-Workouts / leeren Workouts).
 * names = Map(Übungs-ID -> Name); nicht abgeschlossene Sätze (isCompleted === false) werden ignoriert.
 */
export function parseStrongLog(log, names, fallbackTz) {
  if (!log?.id || (log.logType && log.logType !== 'WORKOUT') || !log.startDate) return null;
  const start = Date.parse(log.startDate);
  if (!Number.isFinite(start)) return null;
  const end = Date.parse(log.endDate || '');
  const tz = resolveTz(log.timezoneId, fallbackTz);
  const { date, minute } = localParts(start, tz);

  const exercises = [];
  for (const group of log._embedded?.cellSetGroup || []) {
    const href = group._links?.measurement?.href || '';
    const exId = href.split('/').pop();
    const sets = [];
    for (const cs of group.cellSets || []) {
      if (cs.isCompleted === false) continue;
      const cells = cs.cells || [];
      if (cells.some((c) => c.cellType === 'REST_TIMER' || c.cellType === 'NOTE')) continue;
      const get = (types) => num(cells.find((c) => types.includes(c.cellType))?.value);
      const weight = get(WEIGHT_CELLS);
      const reps = get(['REPS']);
      const rpe = get(['RPE']);
      const other = cells.filter((c) => !WEIGHT_CELLS.includes(c.cellType) && !['REPS', 'RPE'].includes(c.cellType) && c.value)
        .map((c) => ({ type: c.cellType, value: c.value }));
      if (weight === null && reps === null && !other.length) continue;
      sets.push({ weight, reps, rpe, other });
    }
    if (sets.length) exercises.push({ id: exId, name: names.get(exId) || 'Übung', sets });
  }
  if (!exercises.length) return null;

  const setCount = exercises.reduce((a, e) => a + e.sets.length, 0);
  const volume = exercises.reduce((a, e) => a + e.sets.reduce((b, s) => b + (s.weight || 0) * (s.reps || 0), 0), 0);
  const workoutName = exerciseName(log.name);
  const lines = exercises.map((e) => `${e.name}: ${e.sets.map((s) => {
    const parts = [];
    if (s.weight !== null && s.reps !== null) parts.push(`${fmtKg(s.weight)} kg × ${s.reps}`);
    else if (s.reps !== null) parts.push(`${s.reps} Wdh.`);
    else if (s.weight !== null) parts.push(`${fmtKg(s.weight)} kg`);
    for (const o of s.other) parts.push(`${o.type.toLowerCase()} ${o.value}`);
    if (s.rpe !== null) parts.push(`RPE ${String(s.rpe).replace('.', ',')}`);
    return parts.join(' ');
  }).join(', ')}`);
  // Nicht beendete Workouts laufen in Strong tagelang weiter – Dauer über 6 h gilt als unplausibel
  const rawMin = Number.isFinite(end) && end > start ? Math.round((end - start) / 60000) : null;
  const implausible = rawMin !== null && rawMin > MAX_PLAUSIBLE_MIN;
  const summary = [`${exercises.length} Übungen`, `${setCount} Sätze`, volume > 0 ? `${Math.round(volume).toLocaleString('de-DE')} kg bewegt` : null,
    implausible ? `Dauer laut Strong ${Math.round(rawMin / 60)} h – vermutlich nicht beendet, daher nicht übernommen` : null, 'Importiert aus Strong']
    .filter(Boolean).join(' · ');

  return {
    external_id: `strong:${log.id}`,
    date,
    time: `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`,
    type: workoutName && workoutName !== 'Übung' ? `Krafttraining – ${workoutName}` : 'Krafttraining',
    duration_min: implausible ? null : rawMin,
    distance_km: null,
    avg_hr: null,
    max_hr: null,
    calories: null,
    notes: `${summary}\n${lines.join('\n')}`,
    raw: JSON.stringify({ name: workoutName, start: log.startDate, end: log.endDate, exercises, volume_kg: Math.round(volume) }),
  };
}
