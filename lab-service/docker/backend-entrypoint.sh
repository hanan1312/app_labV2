#!/bin/sh
# Container entrypoint for standalone lab-service.
# Generates src/static/js/config.js, initializes SQLite tables/admins, then starts Flask.

set -e

: "${BACKEND_PORT:=9050}"

cat > /app/src/static/js/config.js <<EOF
// Auto-generated at container start from BACKEND_PORT — do not edit directly.
window.APP_PORTS = { backend: ${BACKEND_PORT} };
EOF

python create_default_users.py

exec "$@"
