import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSleepDay, parseReadinessItems } from '../server/zepp.js';

const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64');

test('liest Schlafphasen aus den stage-Segmenten', () => {
  const st = Date.UTC(2026, 10, 20, 22, 0) / 1000;
  const ed = Date.UTC(2026, 10, 21, 5, 30) / 1000;
  const day = {
    date_time: '2026-11-21',
    summary: b64({
      slp: {
        st, ed, dp: 90, lt: 240, ss: 82, rhr: 54,
        stage: [
          { start: 1380, stop: 1439, mode: 4 }, // 60 min leicht (bis Mitternacht)
          { start: 0, stop: 89, mode: 5 },      // 90 min tief
          { start: 90, stop: 99, mode: 7 },     // 10 min wach
          { start: 100, stop: 159, mode: 8 },   // 60 min REM
          { start: 160, stop: 339, mode: 4 },   // 180 min leicht
        ],
      },
    }),
  };
  const r = parseSleepDay(day);
  assert.equal(r.date, '2026-11-21');
  assert.equal(r.deep_min, 90);
  assert.equal(r.light_min, 240);
  assert.equal(r.rem_min, 60);
  assert.equal(r.awake_min, 10);
  assert.equal(r.total_min, 390);
  assert.equal(r.score, 82);
  assert.equal(r.resting_hr, 54);
  assert.equal(r.sleep_start, '2026-11-20T22:00:00.000Z');
});

test('fällt ohne stage-Segmente auf dp/lt zurück', () => {
  const r = parseSleepDay({ date_time: '2026-11-21', summary: b64({ slp: { st: 1000, ed: 30000, dp: 100, lt: 300 } }) });
  assert.equal(r.total_min, 400);
  assert.equal(r.rem_min, null);
});

test('liefert null bei Tagen ohne Schlaf', () => {
  assert.equal(parseSleepDay({ date_time: '2026-11-21', summary: b64({ slp: { st: 0, ed: 0, dp: 0, lt: 0 } }) }), null);
  assert.equal(parseSleepDay({ date_time: '2026-11-21', summary: b64({ stp: { ttl: 5000 } }) }), null);
  assert.equal(parseSleepDay({ date_time: '2026-11-21', summary: 'kein-base64-json' }), null);
});

test('liest nächtliche HRV und Readiness aus Readiness-Ereignissen', () => {
  // lokale Mitternacht 21.11.2026 in Berlin = 20.11. 23:00 UTC
  const dayMs = Date.UTC(2026, 10, 20, 23, 0);
  const items = [
    { timestamp: dayMs + 7 * 3600_000, value: JSON.stringify({ timestamp: dayMs, timezoneId: 'Europe/Berlin', sleepHRV: 48.6, rdnsScore: 74, sleepRHR: 53 }) },
    { timestamp: dayMs + 86400_000 + 7 * 3600_000, value: { timestamp: dayMs + 86400_000, timezoneId: '12,Europe/Berlin', sleepHRV: 255, rdnsScore: 255 } },
    { timestamp: dayMs + 2 * 86400_000, value: 'kein json' },
  ];
  const r = parseReadinessItems(items);
  assert.equal(r.length, 1);
  assert.equal(r[0].date, '2026-11-21');
  assert.equal(r[0].hrv_ms, 49);
  assert.equal(r[0].readiness_score, 74);
  assert.equal(r[0].sleep_rhr, 53);
});

test('nimmt bei mehreren Readiness-Ereignissen pro Tag das zuletzt berechnete', () => {
  const dayMs = Date.UTC(2026, 10, 20, 23, 0);
  const r = parseReadinessItems([
    { timestamp: dayMs + 8 * 3600_000, value: { timestamp: dayMs, timezoneId: 'Europe/Berlin', sleepHRV: 50 } },
    { timestamp: dayMs + 7 * 3600_000, value: { timestamp: dayMs, timezoneId: 'Europe/Berlin', sleepHRV: 40 } },
  ]);
  assert.equal(r.length, 1);
  assert.equal(r[0].hrv_ms, 50);
});
