#!/bin/bash
#
# Standalone systemd installer for whatsapp-service (Node WhatsApp/SMS bot).
# Installs `whatsapp_service.service` and daily logrotate for /var/log/whatsapp_service/*.log.
#
# Usage:
#   sudo ./install_systemd.sh
#   NODE_PORT=5050 WA_API_KEY=secret sudo -E ./install_systemd.sh

set -eo pipefail

if [ "$(id -u)" -ne 0 ]; then
    echo "ERROR: run this script with sudo." >&2
    exit 1
fi

APP_USER="${SUDO_USER:-$(logname 2>/dev/null || whoami)}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LOG_DIR="/var/log/whatsapp_service"
NODE_PORT="${NODE_PORT:-5050}"

NODE_BIN="$(sudo -u "$APP_USER" bash -c '
    export NVM_DIR="$HOME/.nvm"
    [ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"
    command -v node
' 2>/dev/null || true)"

if [ -z "$NODE_BIN" ]; then
    echo "ERROR: could not resolve 'node' for user $APP_USER." >&2
    exit 1
fi

if [ -z "${PUPPETEER_EXECUTABLE_PATH:-}" ]; then
    for candidate in /usr/bin/chromium /usr/bin/chromium-browser /snap/bin/chromium /usr/bin/google-chrome-stable /usr/bin/google-chrome; do
        if [ -x "$candidate" ]; then
            PUPPETEER_EXECUTABLE_PATH="$candidate"
            break
        fi
    done
fi

# Stop any PM2 instance pointing at this directory to avoid port conflicts.
PM2_BIN="$(sudo -u "$APP_USER" bash -c '
    export NVM_DIR="$HOME/.nvm"
    [ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"
    command -v pm2
' 2>/dev/null || true)"

if [ -n "$PM2_BIN" ]; then
    CONFLICTING="$(sudo -u "$APP_USER" "$PM2_BIN" jlist 2>/dev/null | "$NODE_BIN" -e '
        const fs = require("fs");
        const repo = process.argv[1];
        try {
            const procs = JSON.parse(fs.readFileSync(0, "utf8"));
            for (const p of procs) {
                const env = p.pm2_env || {};
                if (String(env.pm_exec_path || "").startsWith(repo) || String(env.pm_cwd || "").startsWith(repo)) {
                    console.log(p.name || "");
                }
            }
        } catch (_) {}
    ' "$SCRIPT_DIR" 2>/dev/null || true)"
    if [ -n "$CONFLICTING" ]; then
        while IFS= read -r name; do
            [ -z "$name" ] && continue
            sudo -u "$APP_USER" "$PM2_BIN" delete "$name" 2>/dev/null || true
        done <<< "$CONFLICTING"
        sudo -u "$APP_USER" "$PM2_BIN" save 2>/dev/null || true
    fi
fi

# Stop and disable legacy V1.0.0 systemd unit if present
if systemctl list-unit-files lab_node_port.service >/dev/null 2>&1; then
    echo "--> Stopping legacy lab_node_port.service..."
    systemctl stop lab_node_port.service 2>/dev/null || true
    systemctl disable lab_node_port.service 2>/dev/null || true
fi

mkdir -p "$LOG_DIR"
chown "$APP_USER":"$APP_USER" "$LOG_DIR"

cat > /etc/systemd/system/whatsapp_service.service <<EOF
[Unit]
Description=Standalone WhatsApp & SMS Messaging Service
After=network.target

[Service]
User=$APP_USER
WorkingDirectory=$SCRIPT_DIR
EnvironmentFile=-$SCRIPT_DIR/.env
Environment=NODE_PORT=$NODE_PORT
Environment=PUPPETEER_EXECUTABLE_PATH=${PUPPETEER_EXECUTABLE_PATH:-/usr/bin/chromium}
Environment=WA_API_KEY=${WA_API_KEY:-}
ExecStart=$NODE_BIN $SCRIPT_DIR/server.js
Restart=always
RestartSec=5

StandardOutput=append:$LOG_DIR/out.log
StandardError=append:$LOG_DIR/err.log

[Install]
WantedBy=multi-user.target
EOF

cat > /etc/logrotate.d/whatsapp_service <<EOF
$LOG_DIR/*.log {
    daily
    rotate 14
    compress
    delaycompress
    missingok
    notifempty
    copytruncate
}
EOF

systemctl daemon-reload
systemctl enable whatsapp_service.service
systemctl restart whatsapp_service.service

echo "Installed and started whatsapp_service.service on port $NODE_PORT."
echo "Logs: tail -f $LOG_DIR/out.log"
