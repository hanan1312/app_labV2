# Multi-stage standalone Dockerfile for lab-service (React islands build + Python Flask backend).
# Completely independent of whatsapp-service — configure any standalone WhatsApp URL in the GUI
# (Settings & Admin -> WhatsApp) or via WA_SERVICE_URL.
#
# syntax=docker/dockerfile:1.7

########################################
# Stage 1: frontend-builder
########################################
FROM node:20-slim AS frontend-builder
WORKDIR /build/frontend-lab

COPY frontend-lab/package.json frontend-lab/package-lock.json ./
RUN npm ci

COPY frontend-lab/ ./
RUN npm run build

########################################
# Stage 2: lab-backend
########################################
FROM python:3.11-slim AS backend
WORKDIR /app

RUN pip install --no-cache-dir --upgrade pip

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY config.py create_default_users.py check_db.py admins.json ./
COPY src/ ./src/
COPY --from=frontend-builder /build/src/static/react ./src/static/react

COPY docker/backend-entrypoint.sh /usr/local/bin/backend-entrypoint.sh
RUN chmod +x /usr/local/bin/backend-entrypoint.sh \
    && useradd --create-home --uid 1000 appuser \
    && mkdir -p database src/static/reports \
    && chown -R appuser:appuser /app
USER appuser

ENV BACKEND_PORT=9050
EXPOSE 9050

ENTRYPOINT ["backend-entrypoint.sh"]
CMD ["python", "-m", "src.main"]
