#!/usr/bin/env bash
# Safe side-by-side installer for Hetzner VPS (2.29.162.178)
# Keeps existing sites (batumi-security, sdm-portal) 100% untouched!
# Publishes Batumi Traffic Heatmap at: https://batumi-traffic.duckdns.org
#
# Usage on server (inside /var/www/batumi-traffic-heatmap):
#   GOOGLE_MAPS_API_KEY="AIza..." bash deploy/setup-hetzner.sh

set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DOMAIN="${TRAFFIC_DOMAIN:-batumi-traffic.duckdns.org}"
cd "$APP_DIR"

echo "==> [1/5] Checking Node.js 22+ (required for native node:sqlite)..."
if ! command -v node >/dev/null 2>&1 || [ "$(node -v | cut -d. -f1 | tr -d 'v')" -lt 22 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi

echo "==> [2/5] Installing npm dependencies & building frontend..."
npm ci || npm install
npm run build

echo "==> [3/5] Configuring production .env..."
if [ ! -f .env ]; then
  cat > .env <<EOF
GOOGLE_MAPS_API_KEY=${GOOGLE_MAPS_API_KEY:-your_google_maps_api_key_here}
PORT=3001
AUTO_SEED=false
ENABLE_COLLECTOR=true
MAX_DAILY_API_CALLS=100
MAX_MONTHLY_API_CALLS=4500
EOF
  chmod 600 .env
  echo "Created .env."
elif [ -n "${GOOGLE_MAPS_API_KEY:-}" ]; then
  sed -i "s|^GOOGLE_MAPS_API_KEY=.*|GOOGLE_MAPS_API_KEY=${GOOGLE_MAPS_API_KEY}|" .env
  chmod 600 .env
fi

# Initialize clean database with 21 corridors if traffic.db doesn't exist yet
if [ ! -f data/traffic.db ]; then
  echo "==> Initializing clean live SQLite database (0 mock rows)..."
  npm run db:init-live
fi

echo "==> [4/5] Creating systemd service (batumi-traffic.service) for 24/7 auto-restart..."
sudo tee /etc/systemd/system/batumi-traffic.service >/dev/null <<EOF
[Unit]
Description=Batumi Traffic Heatmap Web + 24/7 Collector
After=network.target

[Service]
Type=simple
User=$USER
WorkingDirectory=$APP_DIR
EnvironmentFile=$APP_DIR/.env
ExecStart=$(command -v npm) start
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now batumi-traffic.service

echo "==> [5/5] Adding Nginx site for ${DOMAIN} (existing sites remain untouched)..."
sudo tee /etc/nginx/sites-available/batumi-traffic >/dev/null <<EOF
server {
    listen 80;
    listen [::]:80;
    server_name ${DOMAIN};

    location / {
        proxy_pass http://127.0.0.1:3001;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
    }
}
EOF

sudo ln -sf /etc/nginx/sites-available/batumi-traffic /etc/nginx/sites-enabled/batumi-traffic
sudo nginx -t
sudo systemctl reload nginx

if command -v certbot >/dev/null 2>&1; then
  echo "==> Requesting free Let's Encrypt HTTPS certificate for ${DOMAIN}..."
  sudo certbot --nginx -d "${DOMAIN}" --non-interactive --agree-tos --register-unsafely-without-email --redirect || true
fi

echo ""
echo "✅ Batumi Traffic Heatmap & 24/7 Collector are LIVE!"
echo "   🌐 Live URL: https://${DOMAIN}"
echo "   📋 Logs:     sudo journalctl -u batumi-traffic -f"
