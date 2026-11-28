import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DB_MODULE = pathToFileURL(fileURLToPath(new URL('../server/db.js', import.meta.url))).href;
const EXPECTED_TABLES = ['complaints', 'doctor_visits', 'meals', 'metrics_daily', 'metrics_series', 'sessions', 'settings', 'sleep', 'trainings'];

/** db.js in einem eigenen Prozess laden (so wie beim App-Start) und Tabellen/Ausgaben zurückgeben. */
function startWith(dbPath) {
  const code = `const { db } = await import(${JSON.stringify(DB_MODULE)});
    const t = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
    console.log('TABLES=' + t.join(','));`;
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', code], {
    env: { ...process.env, DB_PATH: dbPath }, encoding: 'utf8',
  });
  const tables = (r.stdout.match(/TABLES=(.*)/) || [])[1]?.split(',').filter(Boolean) || [];
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, tables };
}

test('Fehlende Datenbank (samt Ordner) wird beim Start angelegt – mit allen Tabellen', () => {
  const base = mkdtempSync(join(tmpdir(), 'gt-db-'));
  try {
    const dbPath = join(base, 'gibt', 'es', 'noch', 'nicht', 'gesundheit.db');
    const r = startWith(dbPath);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(existsSync(dbPath), 'Datenbankdatei wurde nicht angelegt');
    assert.match(r.stdout, /neue Datenbank angelegt/);
    assert.deepEqual(r.tables, EXPECTED_TABLES);

    // Zweiter Start: vorhandene Datenbank wird weiterverwendet, Migrationen laufen fehlerfrei erneut
    const r2 = startWith(dbPath);
    assert.equal(r2.status, 0, r2.stderr);
    assert.doesNotMatch(r2.stdout, /neue Datenbank angelegt/);
    assert.deepEqual(r2.tables, EXPECTED_TABLES);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('Nicht anlegbarer Datenordner führt zu klarer Fehlermeldung statt Absturz', () => {
  const base = mkdtempSync(join(tmpdir(), 'gt-db-'));
  try {
    const blocker = join(base, 'ich-bin-eine-datei');
    writeFileSync(blocker, 'kein Ordner');
    const r = startWith(join(blocker, 'unterordner', 'gesundheit.db'));
    assert.equal(r.status, 1);
    assert.match(r.stderr, /FEHLER: Der Datenordner .* lässt sich nicht anlegen oder ist nicht beschreibbar/);
    assert.doesNotMatch(r.stderr, /\n\s+at /, 'kein Stacktrace erwartet');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
