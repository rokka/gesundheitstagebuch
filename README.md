# Gesundheitstagebuch

Persönliche Web-App für Gesundheitsdaten – auf Laptop und Smartphone (als installierbare PWA).

- **Arztbesuche** – Fachrichtung (Auswahlliste), Praxis, Anlass, Befund, Therapie/Medikamente, Folgetermin
- **Beschwerden** – Beschwerde, Körperregion, Stärke (1–10), Dauer, Verlauf, mögliche Auslöser, Maßnahmen, abgeklungen am (Datum + Uhrzeit);
  noch nicht abgeklungene Beschwerden der letzten 30 Tage erscheinen auf der Übersicht
- **Ernährung** – Mahlzeit, Uhrzeit, Beschreibung, Kalorien, Verträglichkeit
- **Training** – Sportart, Dauer, Distanz, Anstrengung (1–5), Puls, Kalorien
- **Schlaf** – automatisch vom **Amazfit Helio Strap** über die (inoffizielle) Zepp-API, oder manuell
- **Kalender** – Monatsansicht mit Beschwerden (über mehrere Tage bis „abgeklungen am“) und Trainings, filterbar;
  Klick auf einen Tag zeigt die Einträge und legt neue Beschwerden/Trainings für diesen Tag an
- **Übersicht** – letzte Nacht, Schlaf-Diagramm, Trainingswoche, heutige Mahlzeiten, anstehende Termine
- JSON-Export als Backup

Technik: Node.js (≥ 22.13) + Express, SQLite (eingebautes `node:sqlite`, eine Datei), Frontend ohne Build-Schritt.

## Betrieb mit Docker (empfohlen)

```bash
cp .env.example .env      # APP_PASSWORD setzen!
docker compose up -d --build
```

Die App läuft dann auf `http://<server>:4000`. Alle Daten liegen in `./data/gesundheit.db` – diesen Ordner sichern.
Fehlen Ordner oder Datenbank (z. B. nach frischem Klonen), legt die App beides beim Start automatisch an; das Startskript
des Containers gibt den Ordner dem App-Benutzer `node`, auch wenn Docker ihn als root angelegt hat.

### Zugriff vom Smartphone

- Im Heim-WLAN: `http://<IP-des-Servers>:4000` öffnen → im Browser-Menü „Zum Home-Bildschirm hinzufügen“.
- Von unterwegs: am besten per VPN (z. B. WireGuard/Tailscale) oder hinter einem Reverse-Proxy mit HTTPS
  (Caddy, Nginx Proxy Manager, Traefik …). Die App nicht ohne HTTPS direkt ins Internet stellen.
- Der Service Worker (Offline-Start der App-Hülle) funktioniert nur über HTTPS oder `localhost`; die App selbst geht auch ohne.

## Lokal entwickeln

```bash
npm install
npm run dev        # http://localhost:4000 (ohne APP_PASSWORD keine Anmeldung nötig)
npm test           # Tests für den Zepp-Schlafdaten-Parser
```

Umgebungsvariablen: `APP_PASSWORD`, `PORT` (4000), `DB_PATH` (`./data/gesundheit.db`),
`ZEPP_SYNC_INTERVAL_HOURS` (6, `0` = aus), `TZ` (`Europe/Berlin`).

## Amazfit Helio Strap / Zepp

Unter **Einstellungen → Amazfit Helio Strap** mit dem Zepp-Konto (E-Mail + Passwort) verbinden.
Das Passwort wird nur für die Anmeldung an Zepp verwendet und **nicht gespeichert** – gespeichert wird nur das Zugangs-Token.
Danach werden die Schlafdaten automatisch alle `ZEPP_SYNC_INTERVAL_HOURS` Stunden (letzte 3 Tage) abgeglichen;
manuell geht „Jetzt synchronisieren“ bzw. „Letzte 90 Tage nachladen“.

Übernommen werden je Nacht: Ein-/Aufwachzeit, Gesamtdauer, Tief-/Leicht-/REM-Schlaf, Wachphasen, Schlafscore und Ruhepuls
(sofern Zepp sie liefert), außerdem die **nächtliche Herzfrequenzvariabilität (HRV, RMSSD in ms)** und der
**Bereitschafts-Score** aus dem Zepp-Readiness-Ereignis (`/v2/users/me/events?eventType=readiness`, Felder `sleepHRV`/`rdnsScore`,
nach [zepp-mcp](https://github.com/DhavalBhimani44/zepp-mcp) und [zepp-cloud-mcp](https://github.com/aryarfani/zepp-cloud-mcp)). Die Originaldaten werden zusätzlich in der Spalte `raw` gespeichert.
Nächte, die du in der App bearbeitest, werden beim nächsten Sync nicht überschrieben.

Zusätzlich lädt der Abgleich alles, was die Zepp-Cloud laut den Referenzprojekten verlässlich liefert, und zeigt es unter **Vitalwerte**
(Trend-Kacheln über 7/30/90 Tage und Tagesverläufe):

| Bereich | Tageswerte | Tagesverlauf |
|---|---|---|
| Herz & Erholung | Ruhepuls, max. Puls, nächtliche HRV (+ Basiswert), Bereitschaft mit Teilwerten, Body Charge | Puls je Minute, HRV, Body Charge |
| Atmung | Atemfrequenz, SpO₂ Ø/min, Atemaussetzer (ODI), Schlafatmung | Atemfrequenz, SpO₂-Messungen |
| Schlaf (Zusatz) | Zeit im Bett, Einschlafdauer, Aufwachen | – |
| Körper | Gewicht, BMI, Körperfett usw. (falls eine Waage verbunden ist), Hauttemperatur-Abweichung, Laktatschwelle | – |

**Workouts** aus Zepp werden automatisch als Trainings angelegt (Sportart, Dauer, Distanz, Puls, Kalorien, Trainingseffekt, Pace, Höhenmeter).
Bearbeitest du ein importiertes Training, bleibt deine Version erhalten. Tageswerte landen in der Tabelle `metrics_daily`, Verläufe in `metrics_series`.
Jede Zeile trägt in der Spalte `source` ihre Datenquelle (Zepp-Werte: `zepp`); der Schlüssel ist (Datum, Kennzahl, Quelle), sodass
weitere Quellen später daneben gespeichert werden können. In der App zeigt jede Kachel ihre Quelle als Kennzeichen an;
die API lässt sich mit `?source=zepp` filtern.
Welche Quellen beim letzten Abgleich geklappt haben, steht unter *Einstellungen → Datenquellen beim letzten Abgleich*.
Die Hauttemperatur wird als Rohwert gezeigt, weil Zepp die Einheit nicht dokumentiert.

**Wichtig:**
- Das ist eine **inoffizielle, nicht dokumentierte API**. Zepp kann sie jederzeit ändern; dann muss `server/zepp.js` angepasst werden.
  Login-Ablauf nach [huami-token](https://codeberg.org/argrento/huami-token), Datenformat nach
  [hacking-mifit-api](https://github.com/micw/hacking-mifit-api) und [zepp_to_influxdb](https://github.com/bentasker/zepp_to_influxdb).
- Funktioniert nur mit Zepp-Konten mit **E-Mail + Passwort**. Bei Login über Google/Apple/Xiaomi in der Zepp-App
  zuerst dort ein Passwort für das Konto vergeben.
- Der Login-Endpunkt ist rate-limitiert – nicht zu oft hintereinander neu verbinden.
- Läuft das Token ab, zeigt die App das an; dann einfach neu verbinden.

## Strong (Fitnessstudio-Workouts)

Unter **Einstellungen → Strong** mit dem Strong-Konto (E-Mail bzw. Benutzername + Passwort) verbinden. Gespeichert werden nur
Zugriffs- und Refresh-Token (das Zugriffstoken gilt ~20 Minuten und wird vor jedem Abgleich erneuert), nicht das Passwort.
Danach werden alle Strong-Workouts automatisch (zusammen mit Zepp, alle `ZEPP_SYNC_INTERVAL_HOURS` Stunden) als Trainings übernommen:

- Sportart „Krafttraining – <Workout-Name>“, Datum/Uhrzeit, Dauer
- Notizen: Zusammenfassung (Übungen, Sätze, bewegtes Gewicht) und je Übung alle abgeschlossenen Sätze (Gewicht × Wiederholungen, RPE)
- Spalte `raw`: strukturierte Übungen/Sätze als JSON; `source = 'strong'`, `external_id = 'strong:<id>'`

Übungsnamen kommen aus dem englischsprachigen Strong-Katalog (eigene Übungen mit deinem Namen).
Bearbeitete Trainings werden nicht mehr überschrieben. Zeichnet die Uhr dasselbe Training zusätzlich auf, steht es zweimal in der Liste
(einmal „Zepp“, einmal „Strong“).

**Wichtig:** inoffizielle, nicht dokumentierte API (nach [tolik518/strong-api-workout-sync](https://github.com/tolik518/strong-api-workout-sync));
Strong kann sie jederzeit ändern. Konten mit Apple-/Google-Anmeldung haben kein Passwort und funktionieren nicht.

## Runkeeper

Runkeeper bietet keine nutzbare API mehr (keine neuen App-Registrierungen), und die Anmeldung über `id.asics.com` blockiert
automatisierte Logins per Bot-Schutz (Akamai Bot Manager). Die App nutzt deshalb eine **im Browser selbst angemeldete
runkeeper.com-Sitzung** (inoffiziell, Endpunkte nach wefner/runkeeper):

1. Im Browser auf runkeeper.com anmelden, **F12 → Netzwerk → F5**, Eintrag **„home“ → Header → Anforderungsheader → cookie** kopieren.
2. In der App unter **Einstellungen → Runkeeper** einfügen und übernehmen.

Der erste Abgleich geht Monat für Monat zurück (bis 36 leere Monate in Folge) und lädt je Aktivität Liste
(`/activitiesByDateRange`), Kennzahlen (`/ajax/pointData`: Kalorien, Höhenmeter), Startzeit (Aktivitätsseite) und GPX (Puls).
Danach alle `ZEPP_SYNC_INTERVAL_HOURS` Stunden die letzten 2 Monate; von runkeeper.com erneuerte Cookies werden mitgespeichert.
Läuft die Sitzung ab, zeigt die App das an – dann Schritt 1–2 wiederholen. Der Cookie-Text wirkt wie ein Passwort und liegt in der
Datenbank (`settings`). Kennzeichen `runkeeper`, `external_id = 'runkeeper:<activity_id>'`.

## Struktur

```
server/index.js   API, Anmeldung, Zepp-Sync-Zeitplan, statische Dateien
server/db.js      SQLite-Schema und Hilfsfunktionen
server/zepp.js    Zepp-Login, band_data-Abruf, Schlaf-Parser
server/zepp-data.js  weitere Zepp-Quellen (Vitalwerte, Verläufe, Workouts)
server/strong.js  Strong-Login/-Token, Workout-Abruf und -Parser
server/runkeeper.js  Runkeeper über Browser-Sitzung: Abruf und Parser
public/           Frontend (index.html, app.js, style.css, PWA-Manifest, Service Worker)
test/             Tests (node --test)
tools/            Icon-Generator
```
