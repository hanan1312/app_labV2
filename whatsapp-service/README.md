# Standalone WhatsApp & SMS Service

Self-contained Node.js / Express microservice powered by `whatsapp-web.js` and headless Chromium.
Can run on the same host as `lab-service` or on a completely separate server — configure its URL and optional API key in the Lab GUI (**Settings & Admin → WhatsApp**).

## Quick Start

### Bare-metal (PM2)
```bash
cp .env.example .env
./setup_and_run.sh
```

### Direct Node
```bash
npm install
node server.js
```

### Docker Compose
```bash
cp .env.example .env
docker compose up --build -d
docker compose logs -f whatsapp-service
```

### Systemd (Linux production)
```bash
sudo ./install_systemd.sh
```

## HTTP API

When `WA_API_KEY` is set in `.env`, all `/api/*` endpoints require `X-API-Key: <key>` or `Authorization: Bearer <key>`.

| Method & Path | Description |
|---|---|
| `GET /health` | Unauthenticated liveness check (`ok`, `uptime_seconds`, `default_center_id`, `api_key_protected`). |
| `GET /api/whatsapp/status?centerId=lab` | Returns `{ status: 'initializing' \| 'qr' \| 'connected' \| 'offline' \| 'error', message, qrCode? }`. |
| `POST /api/whatsapp/send` | Body: `{ centerId?, phone, message, pdfUrl? }`. Sends text or PDF media via WhatsApp. |
| `POST /api/whatsapp/logout` | Body: `{ centerId? }`. Unlinks device, wipes `.wwebjs_auth`, and starts fresh QR pairing. |
| `POST /api/whatsapp/restart` | Body: `{ centerId? }`. Reinitializes browser session while preserving auth data. |
| `POST /api/sms/send` | Body: `{ centerId?, phone, message }`. SMS provider integration hook. |
