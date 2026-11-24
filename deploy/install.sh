#!/usr/bin/env bash
# Session Hub installer for an existing nginx + Let's Encrypt server.
# Safe for VPN: uses a separate port, never touches xray/3x-ui configs.
set -euo pipefail

PORT="${PORT:-9443}"
DOMAIN="${DOMAIN:-bywaygo.duckdns.org}"
REPO="${REPO:-https://github.com/Maybekeva/session-hub.git}"
DIR="/var/www/session-hub"
CERT_DIR="/etc/letsencrypt/live/${DOMAIN}"
CONF="/etc/nginx/conf.d/session-hub.conf"

echo "==> Checking prerequisites"
[ -f "${CERT_DIR}/fullchain.pem" ] || { echo "ERROR: certificate not found in ${CERT_DIR}"; exit 1; }
if ss -tln | grep -qE "[:.]${PORT}\s" && [ ! -f "$CONF" ]; then
  echo "ERROR: port ${PORT} is already in use. Run again with PORT=<other> ..."; exit 1
fi
command -v git >/dev/null || { apt-get update -qq && apt-get install -y -qq git; }

echo "==> Fetching site files"
if [ -d "${DIR}/.git" ]; then
  git -C "$DIR" pull -q --ff-only
else
  rm -rf "$DIR"
  git clone -q --depth 1 "$REPO" "$DIR"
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

    location ~ /\.(git|nojekyll) { deny all; return 404; }
    location ~ ^/(deploy|scripts)/ { deny all; return 404; }
    location ~* \.json\$ { add_header Cache-Control "no-cache"; try_files \$uri =404; }
    location / { try_files \$uri \$uri/ /index.html; }
}
EOF

echo "==> Testing and reloading nginx"
nginx -t
systemctl reload nginx

echo "==> Auto-update every 5 minutes (cron)"
( crontab -l 2>/dev/null | grep -v 'session-hub' ; echo "*/5 * * * * git -C ${DIR} pull -q --ff-only >/dev/null 2>&1" ) | crontab -

echo "==> Reload nginx after certificate renewal"
mkdir -p /etc/letsencrypt/renewal-hooks/deploy
printf '#!/bin/sh\nsystemctl reload nginx\n' > /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh
chmod +x /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh

echo
echo "DONE! Site: https://${DOMAIN}:${PORT}/"
