FROM node:24-alpine

ENV NODE_ENV=production \
    TZ=Europe/Berlin \
    DB_PATH=/data/gesundheit.db \
    PORT=4000

# su-exec: Rechte nach dem Vorbereiten des Datenordners an den Benutzer "node" abgeben
RUN apk add --no-cache tzdata su-exec

WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev || npm install --omit=dev
COPY server ./server
COPY public ./public
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN sed -i 's/\r$//' /usr/local/bin/docker-entrypoint.sh && chmod +x /usr/local/bin/docker-entrypoint.sh

RUN mkdir -p /data && chown node:node /data
VOLUME ["/data"]
EXPOSE 4000

HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO- http://127.0.0.1:4000/api/me >/dev/null || exit 1

# Startet als root nur, um /data vorzubereiten; die App selbst läuft als Benutzer "node"
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.js"]
