#!/bin/bash
#
# Standalone systemd installer for lab-service (Python Flask backend ONLY).
# Installs `lab_service.service` and daily logrotate for /var/log/lab_service/*.log.
#
# Usage:
#   ./setup_and_run.sh               # first time as normal user to create venv & build frontend
#   sudo ./scripts/install_systemd.sh
#   BACKEND_PORT=9050 sudo -E ./scripts/install_systemd.sh

set -eo pipefail

if [ "$(id -u)" -ne 0 ]; then
    echo "ERROR: run this with sudo." >&2
    exit 1
fi

APP_USER="${SUDO_USER:-$(logname 2>/dev/null || whoami)}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_NAME="lab_app"
VENV_PYTHON="$SCRIPT_DIR/$ENV_NAME/bin/python"
LOG_DIR="/var/log/lab_service"
BACKEND_PORT="${BACKEND_PORT:-9050}"

if [ ! -x "$VENV_PYTHON" ]; then
    echo "ERROR: $VENV_PYTHON not found. Run ./setup_and_run.sh first as $APP_USER." >&2
    exit 1
fi

# Stop any PM2 instance pointing at this lab-service directory so PM2 and systemd don't fight over the port.
PM2_BIN="$(sudo -u "$APP_USER" bash -c '
    export NVM_DIR="$HOME/.nvm"
    [ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"
    command -v pm2
' 2>/dev/null || true)"

if [ -n "$PM2_BIN" ]; then
    CONFLICTING="$(sudo -u "$APP_USER" "$PM2_BIN" jlist 2>/dev/null | "$VENV_PYTHON" -c '
import json, sys
try:
    procs = json.load(sys.stdin)
except Exception:
    procs = []
repo = sys.argv[1]
for p in procs:
    env = p.get("pm2_env") or {}
    if str(env.get("pm_exec_path", "")).startswith(repo) or str(env.get("pm_cwd", "")).startswith(repo):
        print(p.get("name", ""))
' "$SCRIPT_DIR" 2>/dev/null || true)"
    if [ -n "$CONFLICTING" ]; then
        while IFS= read -r pm2_name; do
            [ -z "$pm2_name" ] && continue
            sudo -u "$APP_USER" "$PM2_BIN" delete "$pm2_name" 2>/dev/null || true
        done <<< "$CONFLICTING"
        sudo -u "$APP_USER" "$PM2_BIN" save 2>/dev/null || true
    fi
fi

mkdir -p "$LOG_DIR"
chown "$APP_USER":"$APP_USER" "$LOG_DIR"

cat > /etc/systemd/system/lab_service.service <<EOF
[Unit]
Description=Helix Lab - Standalone Python Backend Service
After=network.target

[Service]
User=$APP_USER
WorkingDirectory=$SCRIPT_DIR
Environment=BACKEND_PORT=$BACKEND_PORT
ExecStart=$VENV_PYTHON -m src.main
Restart=always
RestartSec=5

StandardOutput=append:$LOG_DIR/out.log
StandardError=append:$LOG_DIR/err.log

[Install]
WantedBy=multi-user.target
EOF

cat > /etc/logrotate.d/lab_service <<EOF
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
systemctl enable lab_service.service
systemctl restart lab_service.service

echo "Installed and started lab_service.service on port $BACKEND_PORT."
echo "Logs: tail -f $LOG_DIR/out.log"
