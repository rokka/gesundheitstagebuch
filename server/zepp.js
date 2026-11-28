/**
 * Client für die INOFFIZIELLE Zepp/Huami-Cloud-API (Amazfit-Konto mit E-Mail + Passwort).
 *
 * Login-Ablauf nach huami-token (https://codeberg.org/argrento/huami-token, Stand 2025):
 *   1. AES-verschlüsselte Zugangsdaten an /v2/registrations/tokens -> 303-Redirect mit access/refresh-Token
 *   2. access-Token an /v2/client/login -> app_token + user_id
 * Tagesdaten (inkl. Schlaf) kommen aus /v1/data/band_data.json, Feld "summary" (Base64-JSON, Schlüssel "slp").
 * Nächtliche HRV und Readiness kommen aus /v2/users/me/events (eventType=readiness).
 * Feld-Bedeutungen nach micw/hacking-mifit-api und bentasker/zepp_to_influxdb.
 *
 * Achtung: Die API ist nicht dokumentiert und kann sich jederzeit ändern.
 */
import { createCipheriv, randomUUID } from 'node:crypto';

const ENC_KEY = Buffer.from('xeNtBVqzDc6tuNTh');
const ENC_IV = Buffer.from('MAAAYAAAAAAAAABg');

const URLS = {
  tokens: 'https://api-user.zepp.com/v2/registrations/tokens',
  login: 'https://api-mifit.zepp.com/v2/client/login',
};

// App-Kennung, unter der das Token registriert wird. NICHT 'com.huami.midong' (die Zepp-Handy-App):
// Zepp führt Sitzungen je (Konto, App-Kennung) – mit der Handy-Kennung verdrängen sich Web-App und
// Zepp-App gegenseitig, und das Token wird nach kurzer Zeit ungültig (siehe zepp-mcp, auth.py / Issue #5).
const CLIENT_APP_NAME = 'com.xiaomi.hm.health';

// Mehrere Hosts, da die Datenhaltung regional verteilt ist (de2 = Europa).
const DATA_HOSTS = [
  'https://api-mifit-de2.zepp.com',
  'https://api-mifit.zepp.com',
  'https://api-mifit-de2.huami.com',
  'https://api-mifit.huami.com',
];

// Datenabfragen senden NUR das Token (wie der live geprüfte Client zepp-mcp). Kopfzeilen der Zepp-Handy-App
// (appname com.huami.midong …) passen nicht zum Token, das unter CLIENT_APP_NAME ausgestellt wurde.
function dataHeaders(appToken) {
  return { apptoken: appToken, accept: 'application/json' };
}

/** Ablehnung (401/403/Token-Fehler) protokollieren – ohne Token, mit gekürzter Antwort zur Fehlersuche. */
function logRejection(path, status, body) {
  console.warn(`Zepp lehnt Token ab: HTTP ${status} bei ${path} – Antwort: ${String(body || '').replace(/\s+/g, ' ').slice(0, 300)}`);
}

// Kopfzeilen nur für den Login-Schritt 1 (wie zepp-mcp)
const APP_HEADERS = {
  app_name: 'com.huami.midong',
  appname: 'com.huami.midong',
  cv: '151689_9.12.5',
  v: '2.0',
  appplatform: 'android_phone',
  vb: '202509151347',
  vn: '9.12.5',
  'user-agent': 'Zepp/9.12.5 (Pixel 4; Android 12; Density/2.75)',
};

export class ZeppError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

function encrypt(buf) {
  const cipher = createCipheriv('aes-128-cbc', ENC_KEY, ENC_IV); // PKCS#7-Padding ist Standard
  return Buffer.concat([cipher.update(buf), cipher.final()]);
}

/**
 * Meldet sich mit E-Mail/Passwort an und liefert { appToken, userId, regionHost, countryCode, expiresAt }.
 * Genau ein Versuch – Zepp zählt Fehlversuche kontoweit (max. 10) und sperrt danach.
 * Das Passwort wird nicht gespeichert. deviceId sollte über Anmeldungen hinweg gleich bleiben.
 */
export async function zeppLogin(email, password, deviceId = randomUUID()) {
  const form = new URLSearchParams();
  form.append('emailOrPhone', email);
  form.append('state', 'REDIRECTION');
  form.append('client_id', 'HuaMi');
  form.append('password', password);
  form.append('redirect_uri', 'https://s3-us-west-2.amazonaws.com/hm-registration/successsignin.html');
  form.append('region', 'us-west-2');
  form.append('token', 'access');
  form.append('token', 'refresh');
  form.append('country_code', 'US');

  const res1 = await fetch(URLS.tokens, {
    method: 'POST',
    headers: { ...APP_HEADERS, 'x-hm-ekv': '1', 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8' },
    body: encrypt(Buffer.from(form.toString())),
    redirect: 'manual',
  });
  if (res1.status !== 303) {
    throw new ZeppError(`Zepp-Anmeldung fehlgeschlagen (HTTP ${res1.status}). E-Mail/Passwort prüfen.`, 'auth');
  }
  const location = res1.headers.get('location') || '';
  const params = new URL(location, 'https://x.invalid').searchParams;
  const access = params.get('access');
  if (!access) {
    const err = params.get('error');
    const attempts = params.get('attempts') && params.get('max_attempts') ? ` (Fehlversuch ${params.get('attempts')} von ${params.get('max_attempts')} – danach sperrt Zepp das Konto)` : '';
    if (err === '401' || err === '0106') throw new ZeppError(`Zepp-Anmeldung fehlgeschlagen: E-Mail oder Passwort falsch${attempts}.`, 'auth');
    throw new ZeppError(`Zepp-Anmeldung fehlgeschlagen: ${err || 'kein access-Token im Redirect'}${attempts}`, 'auth');
  }
  // Zepp meldet das tatsächliche Land des Kontos zurück (z. B. DE)
  const countryCode = params.get('country_code') || 'US';

  const loginForm = new URLSearchParams({
    code: access,
    device_id: deviceId,
    device_model: 'android_phone',
    app_version: '9.12.5',
    dn: 'api-mifit.zepp.com,api-user.zepp.com,api-watch.zepp.com,auth.zepp.com',
    third_name: 'huami',
    source: 'com.huami.watch.hmwatchmanager:9.12.5:151689',
    app_name: CLIENT_APP_NAME,
    country_code: countryCode,
    grant_type: 'access_token',
    allow_registration: 'false',
    lang: 'de',
  });
  const res2 = await fetch(URLS.login, {
    method: 'POST',
    headers: {
      app_name: 'com.huami.webapp',
      appname: 'com.huami.webapp',
      origin: 'https://user.zepp.com',
      referer: 'https://user.zepp.com/',
      'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
      accept: 'application/json, text/plain, */*',
    },
    body: loginForm.toString(),
  });
  if (!res2.ok) throw new ZeppError(`Zepp-Login-Schritt 2 fehlgeschlagen (HTTP ${res2.status})`, 'auth');
  const data = await res2.json();
  const info = data.token_info || {};
  if (!info.app_token || !info.user_id) {
    throw new ZeppError('Zepp-Login: kein app_token/user_id in der Antwort', 'auth');
  }
  // Regionaler Datenhost aus der Antwort ("domains": [{host: 'api-mifit.zepp.com', cnames: ['api-mifit-de2.zepp.com']}])
  let regionHost = null;
  for (const d of Array.isArray(data.domains) ? data.domains : []) {
    if (d?.host === 'api-mifit.zepp.com' && typeof d.cnames?.[0] === 'string') regionHost = `https://${d.cnames[0]}`;
  }
  const ttl = Number(info.app_ttl) || 30 * 86400; // Sekunden; beobachtet: 30 Tage
  return {
    appToken: info.app_token,
    userId: String(info.user_id),
    regionHost,
    countryCode: data.regist_info?.country_code || countryCode,
    expiresAt: new Date(Date.now() + ttl * 1000).toISOString(),
  };
}

// Zepp drosselt schnelle Anfragefolgen – mindestens 350 ms Abstand zwischen zwei Aufrufen.
let lastRequestAt = 0;
async function pace() {
  const wait = lastRequestAt + 350 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastRequestAt = Date.now();
}

/** Generischer GET gegen die Zepp-Datenhosts; wirft ZeppError mit code 'token' | 'rate' | 'http'. */
export async function zeppGet(host, path, params, appToken) {
  await pace();
  const clean = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, String(v)]));
  const res = await fetch(`${host}${path}?${new URLSearchParams(clean)}`, {
    headers: dataHeaders(appToken),
    signal: AbortSignal.timeout(30000),
  });
  if (res.status === 401 || res.status === 403) {
    logRejection(path, res.status, await res.text().catch(() => ''));
    throw new ZeppError('Zepp-Token abgelaufen oder ungültig – bitte neu verbinden.', 'token');
  }
  if (res.status === 429) throw new ZeppError('Zepp begrenzt gerade die Anfragen – später erneut versuchen.', 'rate');
  if (!res.ok) throw new ZeppError(`HTTP ${res.status} bei ${path}`, 'http');
  const json = await res.json();
  if (json && json.code === 0 && /token/i.test(json.message || '')) {
    logRejection(path, res.status, JSON.stringify(json));
    throw new ZeppError('Zepp-Token abgelaufen oder ungültig – bitte neu verbinden.', 'token');
  }
  return json;
}

/** Holt die Tagesdaten (band_data.json, query_type=detail inkl. Minutenpuls und -schritte) für einen Zeitraum. */
export async function fetchBandData({ appToken, userId, fromDate, toDate, preferredHost }) {
  const hosts = preferredHost ? [preferredHost, ...DATA_HOSTS.filter((h) => h !== preferredHost)] : DATA_HOSTS;
  await pace();
  const query = new URLSearchParams({
    query_type: 'detail',
    device_type: 'android_phone',
    userid: userId,
    from_date: fromDate,
    to_date: toDate,
  });
  let lastError;
  for (const host of hosts) {
    try {
      const res = await fetch(`${host}/v1/data/band_data.json?${query}`, {
        headers: dataHeaders(appToken),
        signal: AbortSignal.timeout(20000),
      });
      if (res.status === 401 || res.status === 403) {
        logRejection(`${host}/v1/data/band_data.json`, res.status, await res.text().catch(() => ''));
        throw new ZeppError('Zepp-Token abgelaufen oder ungültig – bitte neu verbinden.', 'token');
      }
      if (!res.ok) {
        lastError = new ZeppError(`HTTP ${res.status} von ${host}`, 'http');
        continue;
      }
      const json = await res.json();
      if (json.code !== undefined && json.code !== 1 && !json.data) {
        if (json.code === 0 && /token/i.test(json.message || '')) {
          logRejection(`${host}/v1/data/band_data.json`, res.status, JSON.stringify(json));
          throw new ZeppError('Zepp-Token abgelaufen oder ungültig – bitte neu verbinden.', 'token');
        }
        lastError = new ZeppError(`Unerwartete Antwort von ${host}: ${json.message || JSON.stringify(json).slice(0, 200)}`, 'http');
        continue;
      }
      return { host, days: Array.isArray(json.data) ? json.data : [] };
    } catch (e) {
      if (e instanceof ZeppError && e.code === 'token') throw e;
      lastError = e;
    }
  }
  throw lastError || new ZeppError('Keine Zepp-Daten erhalten', 'http');
}

/**
 * Holt die morgendlichen Readiness-Ereignisse (nächtliche HRV, Bereitschaft und Teilwerte).
 * GET {host}/v2/users/me/events?eventType=readiness&subType=watch_score&from=<ms>&to=<ms>&limit=2000
 * Quelle: DhavalBhimani44/zepp-mcp und aryarfani/zepp-cloud-mcp (live gegen echte Konten geprüft).
 */
export async function fetchReadiness({ appToken, fromMs, toMs, preferredHost }) {
  const hosts = preferredHost ? [preferredHost, ...DATA_HOSTS.filter((h) => h !== preferredHost)] : DATA_HOSTS;
  let lastError;
  for (const host of hosts) {
    try {
      const json = await zeppGet(host, '/v2/users/me/events', {
        eventType: 'readiness', subType: 'watch_score', from: fromMs, to: toMs, limit: 2000, reverse: 0,
      }, appToken);
      if (!Array.isArray(json.items)) throw new ZeppError(`Unerwartete Readiness-Antwort von ${host}`, 'http');
      return { host, items: json.items };
    } catch (e) {
      if (e instanceof ZeppError && (e.code === 'token' || e.code === 'rate')) throw e;
      lastError = e;
    }
  }
  throw lastError || new ZeppError('Keine Readiness-Daten erhalten', 'http');
}

const NOT_COMPUTED = new Set([255, 32767]);

/**
 * Wandelt Readiness-Ereignisse in einen Datensatz je Morgen um.
 * value.timestamp = lokale Mitternacht des Tages, für den der Wert gilt (= Aufwach-Tag).
 * sleepHRV = nächtliche HRV (RMSSD, ms), rdnsScore = Bereitschaft; Teilwerte 0–100; 255 = "nicht berechnet".
 * skinTempCalibrated = Abweichung der Hauttemperatur vom persönlichen Basiswert (Einheit nicht bestätigt).
 */
export function parseReadinessItems(items, fallbackTz = process.env.TZ || 'Europe/Berlin') {
  const byDate = new Map();
  for (const item of items || []) {
    let value = item?.value;
    if (typeof value === 'string') {
      try { value = JSON.parse(value); } catch { continue; }
    }
    if (!value || typeof value !== 'object') continue;
    const dayMs = Number(value.timestamp) || Number(item.timestamp);
    if (!dayMs) continue;
    const date = localDate(dayMs + 12 * 3600_000, String(value.timezoneId || '').split(',').pop().trim(), fallbackTz);
    const pct = (v) => { const s = score(v); return s !== null && s <= 100 ? s : null; };
    const rec = {
      date,
      hrv_ms: score(value.sleepHRV),
      readiness_score: pct(value.rdnsScore),
      hrv_score: pct(value.hrvScore),
      rhr_score: pct(value.rhrScore),
      skin_temp_score: pct(value.skinTempScore),
      breathing_score: pct(value.ahiScore),
      sleep_rhr: score(value.sleepRHR),
      hrv_baseline: score(value.hrvBaseline),
      rhr_baseline: score(value.rhrBaseline),
      skin_temp_offset: Number.isFinite(Number(value.skinTempCalibrated)) && value.skinTempCalibrated !== null
        && !NOT_COMPUTED.has(Number(value.skinTempCalibrated)) ? Number(value.skinTempCalibrated) : null,
    };
    if (Object.entries(rec).every(([k, v]) => k === 'date' || v === null)) continue;
    // Bei mehreren Ereignissen pro Tag gewinnt das zuletzt berechnete
    const computedAt = Number(value.timestampUpdate) || Number(item.timestamp) || 0;
    const prev = byDate.get(date);
    if (prev && prev.computedAt > computedAt) continue;
    byDate.set(date, { ...rec, computedAt });
  }
  return [...byDate.values()].map(({ computedAt, ...r }) => r).sort((a, b) => a.date.localeCompare(b.date));
}

function score(v) {
  const n = Number(v);
  if (v === null || v === undefined || !Number.isFinite(n) || n <= 0 || NOT_COMPUTED.has(n)) return null;
  return Math.round(n);
}

function localDate(ms, tz, fallbackTz) {
  for (const zone of [tz, fallbackTz, 'UTC']) {
    if (!zone) continue;
    try {
      return new Date(ms).toLocaleDateString('sv-SE', { timeZone: zone });
    } catch { /* unbekannte Zeitzone -> nächste probieren */ }
  }
  return new Date(ms).toISOString().slice(0, 10);
}

const STAGE_MODES = { 4: 'light', 5: 'deep', 7: 'awake', 8: 'rem', 11: 'rem' };

/** Base64-JSON der band_data-Zusammenfassung dekodieren (oder null). */
export function decodeSummary(day) {
  if (!day?.summary) return null;
  try {
    return JSON.parse(Buffer.from(day.summary, 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

/**
 * Wandelt einen Tag aus band_data.json in einen Schlaf-Eintrag um (oder null, wenn kein Schlaf erfasst).
 * slp-Felder: st/ed = Start/Ende (Unix-Sekunden), dp/lt/dt/wk = Tief-/Leicht-/REM-/Wachminuten,
 * stage = [{start, stop, mode}] in Minuten ab Mitternacht; mode 4=leicht, 5=tief, 7=wach, 8/11=REM.
 * sleepSource = -1 bedeutet: keine Hauptschlafphase erfasst.
 */
export function parseSleepDay(day) {
  if (!day?.date_time) return null;
  const summary = decodeSummary(day);
  const slp = summary?.slp;
  if (!slp || !slp.st || !slp.ed || slp.ed <= slp.st || Number(slp.sleepSource) === -1) return null;

  const mins = { light: 0, deep: 0, awake: 0, rem: 0 };
  let hasStages = false;
  for (const s of Array.isArray(slp.stage) ? slp.stage : []) {
    const kind = STAGE_MODES[s.mode];
    const stop = s.stop ?? s.end;
    if (!kind || typeof s.start !== 'number' || typeof stop !== 'number') continue;
    let len = stop - s.start;
    if (len < 0) len += 1440; // über Mitternacht
    mins[kind] += len + 1; // start/stop sind inklusive Minuten-Indizes
    hasStages = true;
  }

  const deep = hasStages ? mins.deep : num(slp.dp);
  const light = hasStages ? mins.light : num(slp.lt);
  const rem = hasStages ? mins.rem : num(slp.dt);
  const awake = hasStages ? mins.awake : num(slp.wk);
  const total = (deep || 0) + (light || 0) + (rem || 0);
  if (!total) return null;

  const score = num(slp.ss);
  return {
    date: day.date_time,
    sleep_start: new Date(slp.st * 1000).toISOString(),
    sleep_end: new Date(slp.ed * 1000).toISOString(),
    total_min: total,
    deep_min: deep,
    light_min: light,
    rem_min: rem,
    awake_min: awake,
    score: score !== null && score > 0 && score <= 100 ? score : null,
    resting_hr: num(slp.rhr) || null,
    raw: JSON.stringify(slp),
  };
}

function num(v) {
  const n = Number(v);
  return v !== null && v !== undefined && v !== '' && Number.isFinite(n) ? Math.round(n) : null;
}
