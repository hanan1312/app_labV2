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
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
ENV_NAME="lab_app"
VENV_PYTHON="$SCRIPT_DIR/$ENV_NAME/bin/python"
LOG_DIR="/var/log/lab_service"

# Load BACKEND_PORT from .env if not explicitly provided in the environment
if [ -z "${BACKEND_PORT:-}" ]; then
    for env_file in "$SCRIPT_DIR/.env" "$REPO_ROOT/.env"; do
        if [ -f "$env_file" ]; then
            ENV_PORT="$(grep -E '^BACKEND_PORT=' "$env_file" | tail -n 1 | cut -d= -f2- | tr -d '"\r ' || true)"
            if [ -n "$ENV_PORT" ]; then
                BACKEND_PORT="$ENV_PORT"
                break
            fi
        fi
    done
fi
BACKEND_PORT="${BACKEND_PORT:-9050}"

if [ ! -x "$VENV_PYTHON" ] || ! "$VENV_PYTHON" -c "import flask, sqlalchemy" >/dev/null 2>&1; then
    echo "--> Virtualenv '$ENV_NAME' is missing or incomplete (e.g. moved directory) — rebuilding & installing requirements.txt..."
    rm -rf "$SCRIPT_DIR/$ENV_NAME"
    sudo -u "$APP_USER" python3 -m venv "$SCRIPT_DIR/$ENV_NAME"
    sudo -u "$APP_USER" "$VENV_PYTHON" -m pip install --upgrade pip --quiet
    sudo -u "$APP_USER" "$VENV_PYTHON" -m pip install -r "$SCRIPT_DIR/requirements.txt"
fi

# Stop and disable legacy V1.0.0 systemd unit if present so it doesn't conflict over the port
if systemctl list-unit-files lab_python_port.service >/dev/null 2>&1; then
    echo "--> Stopping legacy lab_python_port.service..."
    systemctl stop lab_python_port.service 2>/dev/null || true
    systemctl disable lab_python_port.service 2>/dev/null || true
fi

# Ensure database/ and reports/ exist and are writable by APP_USER (handles sudo cp of app.db)
mkdir -p "$SCRIPT_DIR/database" "$SCRIPT_DIR/src/static/reports"
if [ -f "$SCRIPT_DIR/app.db" ] && [ ! -f "$SCRIPT_DIR/database/app.db" ]; then
    echo "--> Moving $SCRIPT_DIR/app.db into $SCRIPT_DIR/database/app.db..."
    mv "$SCRIPT_DIR/app.db" "$SCRIPT_DIR/database/app.db"
elif [ -f "$REPO_ROOT/database/app.db" ] && [ ! -f "$SCRIPT_DIR/database/app.db" ]; then
    echo "--> Copying existing $REPO_ROOT/database/app.db into $SCRIPT_DIR/database/app.db..."
    cp -a "$REPO_ROOT/database/app.db" "$SCRIPT_DIR/database/app.db"
fi
chown -R "$APP_USER":"$APP_USER" "$SCRIPT_DIR/database" "$SCRIPT_DIR/src/static/reports"

# Ensure frontend React bundle exists
if [ ! -f "$SCRIPT_DIR/src/static/react/lab-islands.js" ]; then
    echo "WARNING: $SCRIPT_DIR/src/static/react/lab-islands.js not found." >&2
    echo "         Run: cd $SCRIPT_DIR/frontend-lab && npm install && npm run build" >&2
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
EnvironmentFile=-$SCRIPT_DIR/.env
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

sleep 2
if systemctl is-active --quiet lab_service.service; then
    echo "Installed and started lab_service.service on port $BACKEND_PORT."
    echo "Status: systemctl status lab_service.service"
    echo "Logs:   tail -f $LOG_DIR/out.log $LOG_DIR/err.log"
else
    echo "ERROR: lab_service.service failed to stay running! Recent error log:" >&2
    tail -n 40 "$LOG_DIR/err.log" >&2 || true
    systemctl status lab_service.service --no-pager >&2 || true
    exit 1
fi
