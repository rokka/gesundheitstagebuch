#!/bin/sh
# Startskript des Containers: legt den Datenordner an, gibt ihn dem Benutzer "node" und startet die App ohne Root-Rechte.
# Hintergrund: Docker bzw. Coolify legen eingebundene Ordner/Volumes (z. B. ./data) oft als root an – dann könnte die
# App (Benutzer node) dort keine Datenbank anlegen ("EACCES").
set -e

DATA_DIR=$(dirname "${DB_PATH:-/data/gesundheit.db}")

if [ "$(id -u)" != "0" ]; then
  # Container wurde mit festem Benutzer gestartet – nichts umzustellen
  mkdir -p "$DATA_DIR" 2>/dev/null || true
  exec "$@"
fi

mkdir -p "$DATA_DIR"

if [ "$(stat -c %u "$DATA_DIR")" != "$(id -u node)" ]; then
  echo "Datenordner $DATA_DIR gehört $(stat -c %U "$DATA_DIR") – übergebe ihn an Benutzer node."
  chown -R node:node "$DATA_DIR" 2>/dev/null || echo "Hinweis: Besitzer von $DATA_DIR konnte nicht geändert werden."
fi

# Nur ohne Root-Rechte starten, wenn node dort wirklich schreiben darf – sonst lieber als root weiterlaufen
if su-exec node sh -c "test -w '$DATA_DIR'"; then
  exec su-exec node "$@"
fi

echo "WARNUNG: $DATA_DIR ist für Benutzer node nicht beschreibbar (z. B. Netzlaufwerk ohne chown) – App läuft als root."
exec "$@"
