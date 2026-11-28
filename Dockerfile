FROM node:24-alpine

ENV NODE_ENV=production \
    TZ=Europe/Berlin \
    DB_PATH=/data/gesundheit.db \
    PORT=4000

RUN apk add --no-cache tzdata

WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev || npm install --omit=dev
COPY server ./server
COPY public ./public

RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 4000

HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO- http://127.0.0.1:4000/api/me >/dev/null || exit 1

CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.js"]
