import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseCookieInput, cookieHeader, flattenActivities, parseElapsed, firstNumber, parsePageStart, parseGpx, parseWebActivity,
  fmtPace, checkSession, fetchMonth, fetchPointData,
} from '../server/runkeeper.js';

test('Cookie-Text aus dem Browser wird erkannt (Kopfzeile und Tabelle)', () => {
  assert.deepEqual(parseCookieInput('cookie: v=abc; cc2=x=y; checker=123'), { v: 'abc', cc2: 'x=y', checker: '123' });
  assert.deepEqual(parseCookieInput('Name\tValue\tDomain\nv\tabc\t.runkeeper.com\nchecker\t123\trunkeeper.com'), { v: 'abc', checker: '123' });
  assert.equal(cookieHeader({ a: '1', b: '2' }), 'a=1; b=2');
  assert.deepEqual(parseCookieInput('   '), {});
});

test('Hilfsfunktionen: Dauer, Zahlen, Pace', () => {
  assert.equal(parseElapsed('25:00'), 1500);
  assert.equal(parseElapsed('1:02:03'), 3723);
  assert.equal(parseElapsed('kaputt'), null);
  assert.equal(firstNumber('1,234 kcal'), 1234);
  assert.equal(firstNumber('85 m'), 85);
  assert.equal(firstNumber('12,5'), 12.5);
  assert.equal(fmtPace(359.6), '6:00');
});

test('Aktivitätsliste: Jahre/Monate werden flach gemacht', () => {
  const list = flattenActivities({ activities: { 2026: { Nov: [{ activity_id: 1 }], Oct: [{ activity_id: 2 }] } } });
  assert.deepEqual(list.map((a) => [a.activity_id, a._year, a._month]), [[1, 2026, 11], [2, 2026, 10]]);
  assert.deepEqual(flattenActivities({ activities: {} }), []);
});

test('Startzeit von Aktivitätsseite und aus GPX', () => {
  assert.deepEqual(parsePageStart('<div class="micro-text activitySubTitle">Tue Nov 18 07:05:00 CET 2025 - Laufen</div>'), { date: '2025-11-18', time: '07:05' });
  const gpx = '<gpx><metadata><time>2026-11-23T10:00:00Z</time></metadata><trk><trkseg>'
    + '<trkpt lat="1" lon="2"><time>2026-11-21T06:05:00Z</time><extensions><gpxtpx:hr>120</gpxtpx:hr></extensions></trkpt>'
    + '<trkpt lat="1" lon="2"><time>2026-11-21T06:06:00Z</time><extensions><gpxtpx:hr>160</gpxtpx:hr></extensions></trkpt></trkseg></trk></gpx>';
  const g = parseGpx(gpx, 'Europe/Berlin');
  assert.deepEqual(g.start, { date: '2026-11-21', time: '07:05' });
  assert.deepEqual(g.hr, [120, 160]);
});

test('Aktivität wird zum Training (Seite > GPX > Listendatum; Meilen umgerechnet)', () => {
  const item = { activity_id: 987, type: 'RUN', distance: '6.21', distanceUnits: 'mi', elapsedTime: '1:00:00', mainText: 'Lauf am Kanal', dayOfMonth: 20, _year: 2026, _month: 11 };
  const w = parseWebActivity(item, {
    point: { statsCalories: '650', statsElevation: '42 m', statsPace: '9:39', points: [] },
    pageStart: { date: '2026-11-20', time: '18:30' },
    gpx: { start: { date: '2026-11-20', time: '18:31' }, hr: [140, 150, 170] },
  });
  assert.equal(w.external_id, 'runkeeper:987');
  assert.equal(w.date, '2026-11-20');
  assert.equal(w.time, '18:30');
  assert.equal(w.type, 'Laufen');
  assert.equal(w.distance_km, 9.99);
  assert.equal(w.duration_min, 60);
  assert.equal(w.calories, 650);
  assert.equal(w.avg_hr, 153);
  assert.equal(w.max_hr, 170);
  assert.equal(w.notes, 'Ø Pace 6:00 min/km · 42 Hm · Lauf am Kanal · Importiert aus Runkeeper');
  // ohne Seite/GPX: Datum aus der Liste, keine Uhrzeit
  const w2 = parseWebActivity({ activity_id: 5, type: 'Yoga', elapsedTime: '30:00', dayOfMonth: 3, _year: 2026, _month: 2 });
  assert.equal(w2.date, '2026-02-03');
  assert.equal(w2.time, null);
  assert.equal(w2.type, 'Yoga');
  assert.equal(parseWebActivity({ activity_id: 6 }), null);
});

// ---------- Nachgebildete runkeeper.com-Website ----------
const realFetch = globalThis.fetch;
let seen;
beforeEach(() => {
  seen = [];
  globalThis.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    seen.push({ path: u.pathname + u.search, cookie: opts.headers.cookie });
    const loggedIn = /checker=ok/.test(opts.headers.cookie || '');
    if (!loggedIn) return new Response('', { status: 302, headers: { location: '/login?redirectUrl=%2Fhome' } });
    const headers = new Headers({ 'content-type': 'text/html' });
    headers.append('set-cookie', 'v=neu; Path=/');
    if (u.pathname === '/home') return new Response('<a href="/user/MaxMuster/profile">Profil</a>', { status: 200, headers });
    if (u.pathname === '/activitiesByDateRange') {
      assert.equal(u.searchParams.get('userName'), 'MaxMuster');
      const json = u.searchParams.get('startDate') === 'Nov-01-2026'
        ? { activities: { 2026: { Nov: [{ activity_id: 11, type: 'RUN', distance: '5', distanceUnits: 'km', elapsedTime: '30:00' }] } } }
        : { activities: {} };
      return new Response(JSON.stringify(json), { status: 200, headers });
    }
    if (u.pathname === '/ajax/pointData') return new Response(JSON.stringify({ statsCalories: '300' }), { status: 200, headers });
    return new Response('nicht gefunden', { status: 404 });
  };
});
afterEach(() => { globalThis.fetch = realFetch; });

test('Sitzung prüfen, Benutzername finden, erneuerte Cookies übernehmen', async () => {
  const session = { cookies: parseCookieInput('v=alt; checker=ok') };
  assert.equal(await checkSession(session), 'MaxMuster');
  assert.equal(session.cookies.v, 'neu');
  const items = await fetchMonth(session, 'MaxMuster', 2026, 11);
  assert.equal(items.length, 1);
  assert.equal((await fetchPointData(session, 11)).statsCalories, '300');
  assert.match(seen.at(-1).cookie, /v=neu/);
});

test('Abgelaufene Sitzung (Umleitung zum Login) wird klar erkannt', async () => {
  const session = { cookies: parseCookieInput('v=alt') };
  await assert.rejects(checkSession(session), (e) => e.code === 'session' && /abgelaufen/.test(e.message));
});
