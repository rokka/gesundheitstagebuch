import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, existsSync, accessSync, constants } from 'node:fs';
import { dirname, resolve } from 'node:path';

export const DB_PATH = resolve(process.env.DB_PATH || './data/gesundheit.db');

/**
 * Datenbank öffnen – fehlen Ordner oder Datei, werden sie angelegt (Tabellen entstehen weiter unten per
 * CREATE TABLE IF NOT EXISTS). Ist der Ordner nicht beschreibbar, bricht der Start mit einer klaren Meldung ab.
 */
function openDatabase(path) {
  const dir = dirname(path);
  const isNew = !existsSync(path);
  try {
    mkdirSync(dir, { recursive: true });
    accessSync(dir, constants.W_OK);
  } catch (e) {
    console.error(`FEHLER: Der Datenordner ${dir} lässt sich nicht anlegen oder ist nicht beschreibbar (${e.code || e.message}).`
      + '\nBitte Schreibrechte prüfen oder mit DB_PATH einen anderen Speicherort wählen.');
    process.exit(1);
  }
  try {
    const database = new DatabaseSync(path);
    if (isNew) console.log(`Keine Datenbank gefunden – neue Datenbank angelegt: ${path}`);
    return database;
  } catch (e) {
    console.error(`FEHLER: Die Datenbank ${path} lässt sich nicht öffnen (${e.message}).`);
    process.exit(1);
  }
}

export const db = openDatabase(DB_PATH);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS doctor_visits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  time TEXT,
  doctor TEXT,
  specialty TEXT,
  reason TEXT,
  findings TEXT,
  treatment TEXT,
  follow_up TEXT,
  notes TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS complaints (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,                 -- aufgetreten am
  time TEXT,
  complaint TEXT NOT NULL,            -- Beschwerde, z. B. "Kopfschmerzen"
  body_region TEXT,
  severity INTEGER,                   -- Stärke 1–10
  duration TEXT,                      -- Dauer als Freitext, z. B. "3 Stunden"
  description TEXT,                   -- Art / Verlauf
  triggers TEXT,                      -- mögliche Auslöser
  measures TEXT,                      -- Maßnahmen / Medikamente
  resolved_on TEXT,                   -- abgeklungen am
  notes TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS meals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  time TEXT,
  meal_type TEXT,
  description TEXT NOT NULL,
  calories INTEGER,
  notes TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS trainings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  time TEXT,
  type TEXT NOT NULL,
  duration_min INTEGER,
  distance_km REAL,
  intensity INTEGER,
  avg_hr INTEGER,
  calories INTEGER,
  notes TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sleep (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL UNIQUE,          -- Datum des Aufwachens (wie in Zepp)
  sleep_start TEXT,                   -- ISO-Zeitstempel
  sleep_end TEXT,
  total_min INTEGER,
  deep_min INTEGER,
  light_min INTEGER,
  rem_min INTEGER,
  awake_min INTEGER,
  score INTEGER,
  resting_hr INTEGER,
  source TEXT NOT NULL DEFAULT 'manual',  -- 'manual' | 'zepp'
  raw TEXT,                           -- Original-JSON von Zepp (für spätere Auswertungen)
  notes TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  created_at TEXT DEFAULT (datetime('now'))
);
`);

// Migrationen: neue Spalten in bestehenden Datenbanken ergänzen
function addColumn(table, column, type) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
}
addColumn('sleep', 'hrv_ms', 'INTEGER');          // nächtliche HRV (RMSSD, ms)
addColumn('sleep', 'readiness_score', 'INTEGER'); // Zepp-Bereitschaft 0–100
addColumn('complaints', 'resolved_time', 'TEXT');                  // abgeklungen um (HH:MM)
addColumn('trainings', 'source', "TEXT NOT NULL DEFAULT 'manual'"); // 'manual' | 'zepp'
addColumn('trainings', 'external_id', 'TEXT');                    // Zepp-Track-ID
addColumn('trainings', 'max_hr', 'INTEGER');
addColumn('trainings', 'raw', 'TEXT');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS trainings_external ON trainings(external_id) WHERE external_id IS NOT NULL');

// Tageswerte (eine Zahl je Tag, Kennzahl und Quelle) und Tagesverläufe (Zeitreihe je Tag, Kennzahl und Quelle).
// source kennzeichnet die Herkunft (z. B. 'zepp'), damit Werte verschiedener Geräte/Dienste getrennt bleiben.
const METRIC_TABLES = {
  metrics_daily: `(
  date TEXT NOT NULL,
  metric TEXT NOT NULL,
  source TEXT NOT NULL,
  value REAL NOT NULL,
  updated_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (date, metric, source)
)`,
  metrics_series: `(
  date TEXT NOT NULL,
  metric TEXT NOT NULL,
  source TEXT NOT NULL,
  points TEXT NOT NULL,   -- JSON [[Minute des Tages, Wert], ...] in lokaler Zeit
  updated_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (date, metric, source)
)`,
};
for (const [table, def] of Object.entries(METRIC_TABLES)) {
  db.exec(`CREATE TABLE IF NOT EXISTS ${table} ${def}`);
  // Migration: ältere Tabellen ohne Quelle umbauen; alle bisherigen Werte stammen aus Zepp
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes('source')) {
    const valueCol = table === 'metrics_daily' ? 'value' : 'points';
    db.exec(`BEGIN;
      ALTER TABLE ${table} RENAME TO ${table}_alt;
      CREATE TABLE ${table} ${def};
      INSERT INTO ${table} (date, metric, source, ${valueCol}, updated_at)
        SELECT date, metric, 'zepp', ${valueCol}, updated_at FROM ${table}_alt;
      DROP TABLE ${table}_alt;
      COMMIT;`);
  }
}

// Nicht mehr erfasste Zepp-Kennzahlen entfernen (Schritte, Distanz, aktive Kalorien, Aktivminuten, PAI, Stress, Tages-Ø-Puls)
const REMOVED_DAILY = ['steps', 'step_goal', 'distance_m', 'active_kcal', 'active_min', 'pai_total', 'pai_daily',
  'stress_avg', 'stress_min', 'stress_max', 'stress_relax_pct', 'stress_normal_pct', 'stress_medium_pct', 'stress_high_pct',
  'hr_avg', 'hr_min'];
const REMOVED_SERIES = ['steps', 'stress'];
db.prepare(`DELETE FROM metrics_daily WHERE source = 'zepp' AND metric IN (${REMOVED_DAILY.map(() => '?').join(',')})`).run(...REMOVED_DAILY);
db.prepare(`DELETE FROM metrics_series WHERE source = 'zepp' AND metric IN (${REMOVED_SERIES.map(() => '?').join(',')})`).run(...REMOVED_SERIES);

const upsertDailyStmt = db.prepare(`INSERT INTO metrics_daily (date, metric, source, value) VALUES (?, ?, ?, ?)
  ON CONFLICT(date, metric, source) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`);
const upsertSeriesStmt = db.prepare(`INSERT INTO metrics_series (date, metric, source, points) VALUES (?, ?, ?, ?)
  ON CONFLICT(date, metric, source) DO UPDATE SET points = excluded.points, updated_at = datetime('now')`);

const SOURCE_RE = /^[a-z0-9_-]{1,32}$/;
function checkSource(source) {
  if (!SOURCE_RE.test(source || '')) throw new Error(`Ungültige Datenquelle: ${source}`);
}

/** Speichert Tageswerte einer Quelle: rows = [{ date, metric, value }]. Liefert die Anzahl geschriebener Werte. */
export function saveDailyMetrics(rows, source) {
  checkSource(source);
  let n = 0;
  for (const r of rows) {
    if (!r?.date || !r.metric || r.value === null || r.value === undefined || !Number.isFinite(Number(r.value))) continue;
    upsertDailyStmt.run(r.date, r.metric, source, Number(r.value));
    n++;
  }
  return n;
}

/** Speichert Tagesverläufe einer Quelle: rows = [{ date, metric, points: [[minute, value], ...] }]. */
export function saveSeries(rows, source) {
  checkSource(source);
  let n = 0;
  for (const r of rows) {
    if (!r?.date || !r.metric || !Array.isArray(r.points) || !r.points.length) continue;
    upsertSeriesStmt.run(r.date, r.metric, source, JSON.stringify(r.points));
    n++;
  }
  return n;
}

/** Zepp-Workout als Training übernehmen; manuell bearbeitete Einträge (source='manual') bleiben unangetastet. */
export function upsertZeppWorkout(w) {
  return upsertImportedWorkout(w, 'zepp');
}

/**
 * Importiertes Workout (Zepp, Strong …) als Training übernehmen. external_id muss je Quelle eindeutig sein.
 * Manuell bearbeitete Einträge (source='manual') bleiben unangetastet.
 */
export function upsertImportedWorkout(w, source) {
  checkSource(source);
  const existing = db.prepare('SELECT id, source FROM trainings WHERE external_id = ?').get(w.external_id);
  if (existing && existing.source === 'manual') return 'skipped';
  const cols = ['date', 'time', 'type', 'duration_min', 'distance_km', 'avg_hr', 'max_hr', 'calories', 'notes', 'raw'];
  const values = cols.map((c) => w[c] ?? null);
  if (existing) {
    db.prepare(`UPDATE trainings SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`).run(...values, existing.id);
    return 'updated';
  }
  db.prepare(`INSERT INTO trainings (${cols.join(', ')}, source, external_id) VALUES (${cols.map(() => '?').join(', ')}, ?, ?)`)
    .run(...values, source, w.external_id);
  return 'inserted';
}

/** Feld-Whitelist je Sammlung – nur diese Felder dürfen über die API geschrieben werden. */
export const COLLECTIONS = {
  doctor_visits: {
    fields: ['date', 'time', 'doctor', 'specialty', 'reason', 'findings', 'treatment', 'follow_up', 'notes'],
    required: ['date'],
    numeric: [],
  },
  complaints: {
    fields: ['date', 'time', 'complaint', 'body_region', 'severity', 'duration', 'description', 'triggers', 'measures', 'resolved_on', 'resolved_time', 'notes'],
    required: ['date', 'complaint'],
    numeric: ['severity'],
  },
  meals: {
    fields: ['date', 'time', 'meal_type', 'description', 'calories', 'notes'],
    required: ['date', 'description'],
    numeric: ['calories'],
  },
  trainings: {
    fields: ['date', 'time', 'type', 'duration_min', 'distance_km', 'intensity', 'avg_hr', 'max_hr', 'calories', 'notes'],
    required: ['date', 'type'],
    numeric: ['duration_min', 'distance_km', 'intensity', 'avg_hr', 'max_hr', 'calories'],
  },
  sleep: {
    fields: ['date', 'sleep_start', 'sleep_end', 'total_min', 'deep_min', 'light_min', 'rem_min', 'awake_min', 'score', 'resting_hr', 'hrv_ms', 'readiness_score', 'notes'],
    required: ['date'],
    numeric: ['total_min', 'deep_min', 'light_min', 'rem_min', 'awake_min', 'score', 'resting_hr', 'hrv_ms', 'readiness_score'],
  },
};

export function getSetting(key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? JSON.parse(row.value) : null;
}

export function setSetting(key, value) {
  if (value === null || value === undefined) {
    db.prepare('DELETE FROM settings WHERE key = ?').run(key);
    return;
  }
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, JSON.stringify(value));
}

/** Schlaf-Eintrag aus Zepp einfügen/aktualisieren. Manuelle Einträge werden nicht überschrieben. */
export function upsertZeppSleep(entry) {
  const existing = db.prepare('SELECT id, source FROM sleep WHERE date = ?').get(entry.date);
  if (existing && existing.source === 'manual') return 'skipped';
  const cols = ['date', 'sleep_start', 'sleep_end', 'total_min', 'deep_min', 'light_min', 'rem_min', 'awake_min', 'score', 'resting_hr', 'raw'];
  const values = cols.map((c) => entry[c] ?? null);
  if (existing) {
    db.prepare(`UPDATE sleep SET ${cols.map((c) => `${c} = ?`).join(', ')}, source = 'zepp', updated_at = datetime('now') WHERE id = ?`)
      .run(...values, existing.id);
    return 'updated';
  }
  db.prepare(`INSERT INTO sleep (${cols.join(', ')}, source) VALUES (${cols.map(() => '?').join(', ')}, 'zepp')`).run(...values);
  return 'inserted';
}

/**
 * HRV/Readiness aus Zepp an die Schlafnacht desselben Datums hängen.
 * Zepp-Einträge werden aktualisiert; manuelle Einträge nur, wenn das Feld noch leer ist.
 */
export function applyZeppReadiness({ date, hrv_ms, readiness_score }) {
  const row = db.prepare('SELECT id, source FROM sleep WHERE date = ?').get(date);
  if (!row) return false;
  const r = row.source === 'zepp'
    ? db.prepare(`UPDATE sleep SET hrv_ms = COALESCE(?, hrv_ms), readiness_score = COALESCE(?, readiness_score), updated_at = datetime('now') WHERE id = ?`)
      .run(hrv_ms, readiness_score, row.id)
    : db.prepare('UPDATE sleep SET hrv_ms = COALESCE(hrv_ms, ?), readiness_score = COALESCE(readiness_score, ?) WHERE id = ?')
      .run(hrv_ms, readiness_score, row.id);
  return r.changes > 0;
}
