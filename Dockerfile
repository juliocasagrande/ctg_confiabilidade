FROM node:24-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY server.js ./
COPY backend ./backend
COPY public ./public
COPY data ./data
RUN mkdir -p /app/data/ons && chown -R node:node /app/data
USER node

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV ENG_PORT=3000
ENV ONS_DATA_DIR=/app/data/ons
ENV ONS_AUTO_UPDATE_HOURS=24
ENV ONS_SYNC_WRITE_SQL=false

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${ENG_PORT:-3000}/api/health >/dev/null || exit 1

CMD ["node", "server.js"]
