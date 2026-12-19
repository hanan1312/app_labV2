# Standalone Dockerfile for whatsapp-service (Node + system Chromium + whatsapp-web.js)
# Build & run independently:
#   cd whatsapp-service && docker compose up --build -d

FROM node:20-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
        chromium \
        fonts-liberation \
        fonts-noto-color-emoji \
    && rm -rf /var/lib/apt/lists/*

ENV PUPPETEER_SKIP_DOWNLOAD=true \
    PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY server.js whatsapp.js ./

RUN mkdir -p /app/.wwebjs_auth /app/.wwebjs_cache \
    && chown -R node:node /app

USER node

ENV NODE_PORT=5050
EXPOSE 5050

CMD ["node", "server.js"]
