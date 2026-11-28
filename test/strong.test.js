import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseStrongLog } from '../server/strong.js';

// Aufbau wie in den echten Antworten der Strong-API (tolik518/strong-api-workout-sync, Test-Fixtures)
const cells = (...pairs) => pairs.map(([cellType, value], i) => ({ id: `c${i}`, cellType, value }));
const group = (exId, sets) => ({
  _links: { measurement: { href: `/api/users/u1/measurements/${exId}` } },
  _embedded: {},
  id: `g-${exId}`,
  cellSets: sets.map((c, i) => ({ id: `s${i}`, cells: c.cells, isCompleted: c.done ?? true })),
});
const LOG = {
  id: 'log-1',
  logType: 'WORKOUT',
  name: { en: 'Brust/Trizeps' },
  timezoneId: 'Europe/Berlin',
  startDate: '2026-11-20T16:07:54.566Z',
  endDate: '2026-11-20T17:01:58.254Z',
  _embedded: {
    cellSetGroup: [
      group('bench', [
        { cells: cells(['BARBELL_WEIGHT', '60'], ['REPS', '12']) },
        { cells: cells(['BARBELL_WEIGHT', '62.5'], ['REPS', '10'], ['RPE', '8.5']) },
        { cells: cells(['BARBELL_WEIGHT', '70'], ['REPS', '5']), done: false },
      ]),
      group('dips', [{ cells: cells(['REPS', '15']) }, { cells: cells(['NOTE', 'Schulter zwickt']) }]),
      group('leer', [{ cells: cells(['REST_TIMER', '120']) }]),
    ],
  },
};
const NAMES = new Map([['bench', 'Bench Press (Barbell)'], ['dips', 'Triceps Dip']]);

test('Strong-Workout wird zum Training mit Übungen, Sätzen und Volumen', () => {
  const w = parseStrongLog(LOG, NAMES, 'Europe/Berlin');
  assert.equal(w.external_id, 'strong:log-1');
  assert.equal(w.date, '2026-11-20');
  assert.equal(w.time, '17:07');
  assert.equal(w.type, 'Krafttraining – Brust/Trizeps');
  assert.equal(w.duration_min, 54);
  const [summary, ...lines] = w.notes.split('\n');
  assert.equal(summary, '2 Übungen · 3 Sätze · 1.345 kg bewegt · Importiert aus Strong');
  assert.deepEqual(lines, [
    'Bench Press (Barbell): 60 kg × 12, 62,5 kg × 10 RPE 8,5',
    'Triceps Dip: 15 Wdh.',
  ]);
  const raw = JSON.parse(w.raw);
  assert.equal(raw.exercises.length, 2);
  assert.equal(raw.volume_kg, 1345);
});

test('Nicht abgeschlossene Sätze, Notizen und Pausen-Timer zählen nicht', () => {
  const raw = JSON.parse(parseStrongLog(LOG, NAMES, 'Europe/Berlin').raw);
  assert.equal(raw.exercises[0].sets.length, 2);
  assert.equal(raw.exercises.find((e) => e.id === 'leer'), undefined);
});

test('Andere Log-Typen und leere Workouts werden übersprungen', () => {
  assert.equal(parseStrongLog({ ...LOG, logType: 'TEMPLATE' }, NAMES, 'Europe/Berlin'), null);
  assert.equal(parseStrongLog({ ...LOG, _embedded: { cellSetGroup: [] } }, NAMES, 'Europe/Berlin'), null);
  assert.equal(parseStrongLog({ ...LOG, startDate: null }, NAMES, 'Europe/Berlin'), null);
});

test('Nicht beendete Workouts (Dauer über 6 h) bekommen keine Dauer, aber einen Hinweis', () => {
  const w = parseStrongLog({ ...LOG, endDate: '2026-11-24T10:00:00.000Z' }, NAMES, 'Europe/Berlin');
  assert.equal(w.duration_min, null);
  assert.match(w.notes.split('\n')[0], /Dauer laut Strong 90 h – vermutlich nicht beendet/);
  assert.equal(parseStrongLog({ ...LOG, endDate: '2026-11-20T19:07:54.566Z' }, NAMES, 'Europe/Berlin').duration_min, 180);
});

test('Unbekannte Übungen und Workouts ohne Namen bekommen Platzhalter', () => {
  const w = parseStrongLog({ ...LOG, name: null }, new Map(), 'Europe/Berlin');
  assert.equal(w.type, 'Krafttraining');
  assert.match(w.notes, /\nÜbung: 60 kg × 12/);
});
