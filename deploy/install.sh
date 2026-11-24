#!/usr/bin/env bash
# Session Hub installer & updater for nginx + Let's Encrypt server.
# Safe for VPN: uses a separate port, never touches xray/3x-ui configs.
set -euo pipefail

PORT="${PORT:-9443}"
DOMAIN="${DOMAIN:-bywaygo.duckdns.org}"
REPO="${REPO:-https://github.com/maybekeva/session-hub.git}"
DIR="/var/www/session-hub"
CERT_DIR="/etc/letsencrypt/live/${DOMAIN}"
CONF="/etc/nginx/conf.d/session-hub.conf"

echo "==> Checking prerequisites"
[ -f "${CERT_DIR}/fullchain.pem" ] || { echo "ERROR: certificate not found in ${CERT_DIR}"; exit 1; }
if ss -tln | grep -qE "[:.]${PORT}\s" && [ ! -f "$CONF" ]; then
  echo "ERROR: port ${PORT} is already in use. Run again with PORT=<other> ..."; exit 1
fi
command -v git >/dev/null || { apt-get update -qq && apt-get install -y -qq git; }

echo "==> Fetching latest site files from GitHub"
git config --global --add safe.directory "$DIR" || true
if [ -d "${DIR}/.git" ]; then
  git -C "$DIR" remote set-url origin "$REPO"
  git -C "$DIR" config core.filemode false
  git -C "$DIR" fetch -q origin main
  git -C "$DIR" reset -q --hard origin/main
else
  rm -rf "$DIR"
  git clone -q --depth 1 "$REPO" "$DIR"
  git -C "$DIR" config core.filemode false
fi
chmod -R a+rX "$DIR"

echo "==> Writing nginx config (${CONF})"
cat > "$CONF" <<EOF
server {
    listen ${PORT} ssl;
    listen [::]:${PORT} ssl;
    server_name ${DOMAIN};

    ssl_certificate     ${CERT_DIR}/fullchain.pem;
    ssl_certificate_key ${CERT_DIR}/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;

    root ${DIR};
    index index.html;

    location ~ /\.(git|gitattributes|gitignore|nojekyll) { deny all; return 404; }
    location ~ ^/(deploy|scripts|server)/ { deny all; return 404; }
    location /api/ {
        proxy_pass http://127.0.0.1:8787;
        proxy_set_header Host \$host;
        client_max_body_size 4m;
    }
    location ~* \.(html|js|css|json)\$ {
        add_header Cache-Control "no-cache, must-revalidate";
        try_files \$uri =404;
    }
    location / {
        add_header Cache-Control "no-cache, must-revalidate";
        try_files \$uri \$uri/ /index.html;
    }
}
EOF

echo "==> Installing sync service (127.0.0.1:8787)"
command -v python3 >/dev/null || { apt-get update -qq && apt-get install -y -qq python3; }
mkdir -p /var/lib/session-hub
chmod 700 /var/lib/session-hub
cat > /etc/systemd/system/session-hub-sync.service <<EOF
[Unit]
Description=Session Hub progress sync API
After=network.target

[Service]
ExecStart=/usr/bin/python3 ${DIR}/server/sync_server.py
Environment=SYNC_DATA_DIR=/var/lib/session-hub
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable -q session-hub-sync
systemctl restart session-hub-sync
sleep 1
curl -fsS http://127.0.0.1:8787/api/health >/dev/null && echo "    sync API is running"

echo "==> Testing and reloading nginx"
nginx -t
systemctl reload nginx

echo "==> Setting up reliable auto-update every 2 minutes (/etc/cron.d/session-hub)"
( crontab -l 2>/dev/null | grep -v 'session-hub' || true ) | crontab - 2>/dev/null || true
cat > /etc/cron.d/session-hub <<EOF
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
HOME=/root
*/2 * * * * root git -C ${DIR} fetch -q origin main && git -C ${DIR} reset -q --hard origin/main && chmod -R a+rX ${DIR} >/dev/null 2>&1
EOF
chmod 644 /etc/cron.d/session-hub

echo "==> Reload nginx after certificate renewal"
mkdir -p /etc/letsencrypt/renewal-hooks/deploy
printf '#!/bin/sh\nsystemctl reload nginx\n' > /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh
chmod +x /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh

echo
echo "DONE! Commit deployed: $(git -C "$DIR" rev-parse --short HEAD)"
echo "Site: https://${DOMAIN}:${PORT}/"
