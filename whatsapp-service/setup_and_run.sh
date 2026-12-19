#!/bin/bash
#
# Standalone bootstrap & PM2 launcher for whatsapp-service.
# Safe to run independently of lab-service on the same machine or a separate host.
#
# Usage:
#   NODE_PORT=5050 WA_API_KEY=optional-secret ./setup_and_run.sh

set -eo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# Load local .env if present (without overriding explicit shell env vars)
if [ -f ".env" ]; then
    set -a
    # shellcheck disable=SC1091
    source ".env"
    set +a
fi

NODE_PORT="${NODE_PORT:-5050}"
export NODE_PORT
PM2_NAME="whatsapp-service-${NODE_PORT}"

echo "========================================"
echo " Starting Standalone WhatsApp Service"
echo " (dir: $SCRIPT_DIR, port: $NODE_PORT)"
echo "========================================"

echo "--> Cleaning up stale processes/locks belonging to this service..."
pkill -f "${SCRIPT_DIR}/server.js" 2>/dev/null || true
pkill -f "${SCRIPT_DIR}/.wwebjs_auth" 2>/dev/null || true
find "${SCRIPT_DIR}/.wwebjs_auth" -name "SingletonLock" -delete 2>/dev/null || true

if ! command -v npm &> /dev/null; then
    echo "--> Installing Node.js via NVM..."
    curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.39.7/install.sh | bash
    export NVM_DIR="$HOME/.nvm"
    [ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"
    nvm install --lts
    nvm use --lts
fi

if ! command -v pm2 &> /dev/null; then
    echo "--> Installing PM2 globally..."
    npm install -g pm2
fi

export PUPPETEER_SKIP_DOWNLOAD=true
if [ -z "${PUPPETEER_EXECUTABLE_PATH:-}" ]; then
    for candidate in /usr/bin/chromium /usr/bin/chromium-browser /snap/bin/chromium /usr/bin/google-chrome-stable /usr/bin/google-chrome; do
        if [ -x "$candidate" ]; then
            PUPPETEER_EXECUTABLE_PATH="$candidate"
            break
        fi
    done
fi

if [ -n "${PUPPETEER_EXECUTABLE_PATH:-}" ]; then
    echo "--> Using system Chromium at $PUPPETEER_EXECUTABLE_PATH"
    export PUPPETEER_EXECUTABLE_PATH
else
    echo "WARNING: No system Chromium found. Install chromium before starting."
fi

echo "--> Installing Node.js dependencies..."
npm install

echo "--> Starting $PM2_NAME with PM2..."
pm2 stop "$PM2_NAME" 2>/dev/null || true
pm2 delete "$PM2_NAME" 2>/dev/null || true
pm2 start server.js --name "$PM2_NAME" --cwd "$SCRIPT_DIR"
pm2 save

echo "========================================"
echo " WhatsApp Service Running!"
echo "========================================"
echo "Health: http://localhost:${NODE_PORT}/health"
echo "Logs:   pm2 logs ${PM2_NAME}"
