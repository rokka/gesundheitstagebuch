import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseBandDetail, parseSpo2, parseOdi, parseCharge, parseRespiratory,
  parseHrvSeries, parseWeight, parseWorkout, readinessToDaily, localParts,
} from '../server/zepp-data.js';

const TZ = 'Europe/Berlin';
const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64');
const get = (daily, metric, date) => daily.find((d) => d.metric === metric && (!date || d.date === date))?.value;
// lokale Mitternacht 21.11.2026 in Berlin
const MID = Date.UTC(2026, 10, 20, 23, 0);

test('localParts rechnet in lokale Zeit um', () => {
  assert.deepEqual(localParts(MID + 90 * 60000, TZ), { date: '2026-11-21', minute: 90 });
});

test('band_data detail: Minutenpuls, Tagesmaximum, Schlaf-Extras – keine Aktivitätswerte', () => {
  const hr = Buffer.alloc(1440, 0);
  hr[600] = 70; hr[601] = 80; hr[602] = 255; hr[603] = 90;
  const data = Buffer.alloc(1440 * 3, 0);
  data[600 * 3 + 2] = 30; data[610 * 3 + 2] = 20; data[615 * 3 + 2] = 5;
  const day = {
    date_time: '2026-11-21',
    summary: b64({
      goal: 8000, stp: { ttl: 9123, dis: '6800.0', cal: 320 }, hr: { maxHr: { hr: 150 } },
      slp: { st: 1, ed: 30000, sleepSource: 0, rhr: 52, wc: 3, is: 12, obt: -90, ebt: 400 },
    }),
    data_hr: hr.toString('base64'),
    data: data.toString('base64'),
  };
  const { daily, series } = parseBandDetail(day);
  for (const removed of ['steps', 'step_goal', 'distance_m', 'active_kcal', 'hr_avg', 'hr_min']) assert.equal(get(daily, removed), undefined, removed);
  assert.equal(get(daily, 'hr_max'), 150);
  assert.equal(get(daily, 'resting_hr'), 52);
  assert.equal(get(daily, 'time_in_bed_min'), 490);
  assert.deepEqual(series.find((s) => s.metric === 'heart_rate').points, [[600, 70], [601, 80], [603, 90]]);
  assert.deepEqual(series.map((s) => s.metric), ['heart_rate']);
});

test('band_data: kein Hauptschlaf (sleepSource -1) liefert keine Schlaf-Extras', () => {
  const { daily } = parseBandDetail({ date_time: '2026-11-21', summary: b64({ stp: { ttl: 10 }, slp: { st: 1, ed: 2, sleepSource: -1, rhr: 50 } }) });
  assert.equal(get(daily, 'resting_hr'), undefined);
  assert.equal(daily.length, 0);
});

test('SpO₂-Einzelmessungen und ODI', () => {
  const sp = parseSpo2([
    { timestamp: MID + 3600000, extra: JSON.stringify({ spo2: 97 }) },
    { timestamp: MID + 7200000, extra: JSON.stringify({ spo2: 93, timestamp: Math.floor((MID + 7200000) / 1000) }) },
    { timestamp: MID + 9000000, extra: JSON.stringify({ spo2: 0 }) },
  ], TZ);
  assert.equal(get(sp.daily, 'spo2_avg'), 95);
  assert.equal(get(sp.daily, 'spo2_min'), 93);
  const odi = parseOdi([{ timestamp: MID - 2 * 3600000, odi: 3.456, score: 88 }, { timestamp: MID, odi: 250 }], TZ);
  assert.equal(get(odi.daily, 'odi', '2026-11-21'), 3.46);
  assert.equal(get(odi.daily, 'spo2_breathing_score'), 88);
});

test('Body Charge: Offsets in ms, App-Kurven und 255 ignoriert', () => {
  const items = [
    { deviceId: 'abc', value: JSON.stringify({ startTime: MID, samples: [{ s: 0, total: 80 }, { s: 60000, total: 79 }, { s: 3600000, total: 255 }, { s: 7200000, total: 40 }] }) },
    { deviceId: 'app', value: { startTime: MID, samples: [{ s: 0, total: 10 }] } },
  ];
  const { daily, series } = parseCharge(items, TZ);
  assert.deepEqual(series[0].points, [[0, 79], [120, 40]]);
  assert.equal(get(daily, 'body_charge_max'), 79);
  assert.equal(get(daily, 'body_charge_min'), 40);
});

test('Atemfrequenz: 1 Byte je Minute ab UTC-Mitternacht, Nacht zählt zum Aufwach-Tag', () => {
  const bytes = Buffer.alloc(1440, 0);
  bytes[60] = 14; bytes[61] = 16; bytes[200] = 255;
  const utcMid = Date.UTC(2026, 10, 21);
  const { daily, series } = parseRespiratory([{ timestamp: utcMid, value: { measurements: bytes.toString('base64') } }], TZ);
  assert.equal(get(daily, 'resp_rate', '2026-11-21'), 15);
  assert.equal(series[0].date, '2026-11-21');
  assert.deepEqual(series[0].points, [[120, 15]]);
});

test('HRV-Verlauf aus HRVRMSSD-Samples', () => {
  const { series } = parseHrvSeries([{ value: { startTime: MID, samples: [{ s: 0, hrv: 40 }, { s: 60000, hrv: 50 }, { s: 120000, hrv: 0 }] } }], TZ);
  assert.deepEqual(series[0].points, [[0, 45]]);
});

test('Gewicht mit berechnetem BMI', () => {
  const { daily } = parseWeight([{ generatedTime: Math.floor((MID + 8 * 3600000) / 1000), summary: { weight: 80, height: 180, fatRate: 0 } }], TZ);
  assert.equal(get(daily, 'weight_kg'), 80);
  assert.equal(get(daily, 'bmi'), 24.7);
  assert.equal(get(daily, 'body_fat_pct'), undefined);
});

test('Readiness-Teilwerte werden zu Tageswerten', () => {
  const d = readinessToDaily([{ date: '2026-11-21', hrv_ms: 48, readiness_score: 70, hrv_score: 60, sleep_rhr: 51, skin_temp_offset: -12, rhr_score: null }]);
  assert.equal(get(d, 'sleep_hrv'), 48);
  assert.equal(get(d, 'skin_temp_offset'), -12);
  assert.equal(get(d, 'rhr_score'), undefined);
});

test('Workout-Zeile wird zum Training', () => {
  const start = Math.floor((MID + 18 * 3600000) / 1000);
  const w = parseWorkout({
    trackid: String(start), type: 1, end_time: String(start + 2700), exerciseTimeWithMillis: 2520000,
    highPrecisionDistance: 7312.4, calorie: 512, avg_heart_rate: 148, max_heart_rate: 171, te: 32, anaerobic_te: 11,
    avg_pace: 0.345, avg_frequency: 168, elevationGain: 4200, syncedTimezone: 'Europe/Berlin',
  }, TZ);
  assert.equal(w.date, '2026-11-21');
  assert.equal(w.time, '18:00');
  assert.equal(w.type, 'Laufen');
  assert.equal(w.duration_min, 42);
  assert.equal(w.distance_km, 7.31);
  assert.equal(w.max_hr, 171);
  assert.match(w.notes, /aerob 3\.2 · anaerob 1\.1/);
  assert.match(w.notes, /Ø Pace 5:45 min\/km/);
  assert.match(w.notes, /42 Hm/);
  assert.equal(parseWorkout({ trackid: String(start), type: 999 }, TZ).type, 'Zepp-Sport 999');
});
