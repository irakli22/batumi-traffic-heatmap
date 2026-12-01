# Batumi Traffic & Bottleneck Heatmap

Interactive dark-mode traffic, weather correlation, and historical road-reconstruction analytics app for Batumi, Georgia. Tracks 21 major Batumi corridors 24/7 via the Google Maps Routes API + Open-Meteo Weather.

- **Live Production URL:** https://batumi-traffic.duckdns.org
- **Health & API Budget Check:** https://batumi-traffic.duckdns.org/api/health

## Quick Local Commands

| Command | Description |
| :--- | :--- |
| `npm install` | Installs project dependencies (required on a fresh clone) |
| `npm run dev` | Starts both the **Express backend** (`http://localhost:3001`) and **Vite frontend** (`http://localhost:5173`) |
| `npm run seed` | Resets & seeds 7 days of demo Batumi traffic + weather data into `data/traffic.db` |
| `npm run db:init-live` | Resets `data/traffic.db` to 21 clean corridors (0 mock rows) and runs an immediate live collection |
| `npm run db:pull` | Downloads a safe snapshot of the real production `data/traffic.db` from the VPS (`2.29.162.178`) for local development |
| `npm run collect` | Fetches a single live snapshot of Batumi weather (Open-Meteo) + Google Maps corridor speeds (skips duplicate same-hour calls unless `--force`) |
| `npm run collect:watch` | Runs the live collector automatically 24/7 every hour on `:00` (`Asia/Tbilisi`) |
| `npm run build` | Builds the production frontend bundle into `dist/` |
| `npm start` | Starts the single-process production server (serves `dist/` + API + 24/7 collector when `ENABLE_COLLECTOR=true`) |

## Production Deployment on Hetzner VPS (`2.29.162.178`)

Deployed in `/var/www/batumi-traffic-heatmap` side-by-side with existing Nginx sites (`batumi-security`, `sdm-portal`) at **`https://batumi-traffic.duckdns.org`**:

```bash
ssh root@2.29.162.178
git clone https://github.com/irakli22/batumi-traffic-heatmap.git /var/www/batumi-traffic-heatmap
cd /var/www/batumi-traffic-heatmap
GOOGLE_MAPS_API_KEY="YOUR_GOOGLE_MAPS_API_KEY" bash deploy/setup-hetzner.sh
```

### Server Operations & Updates

```bash
# View live collector & server logs
ssh root@2.29.162.178 "journalctl -u batumi-traffic -f"

# Check systemd service status
ssh root@2.29.162.178 "systemctl status batumi-traffic"

# Pull latest code, rebuild frontend, and restart safely
ssh root@2.29.162.178 "cd /var/www/batumi-traffic-heatmap && git pull && npm run build && systemctl restart batumi-traffic"
```

## Free-Tier & API Security Protections

Normal 24/7 hourly collection batches all 21 corridors into **2 calls/hour** (`48 calls/day`, ~`1,488 calls/month`) using Google Maps **Compute Routes Pro**, which includes **5,000 free calls/month**.

Two layers ensure you never accidentally incur paid API charges:

1. **Built-in App Budget Guard (`server/collect.ts` + SQLite `api_usage_logs`):**
   - `MAX_DAILY_API_CALLS=100` (stops calling Google Routes API if daily count would exceed 100)
   - `MAX_MONTHLY_API_CALLS=4500` (stops 500 calls before Google's 5,000/month free cap)
   - **Same-hour deduplication:** Restarting `batumi-traffic.service` within the same hour skips calling Google if all 21 corridors are already logged for that hour slot.
   - Live counters (`apiCallsToday`, `apiCallsThisMonth`) are visible at `/api/health`.

2. **Google Cloud Console Restrictions & Hard Quota:**
   - **Application restrictions (IP addresses):** Restrict key to both server outbound IPs:
     - IPv4: `2.29.162.178`
     - IPv6: `2a01:4f9:c015:3e21::1`
   - **API restrictions:** Restrict key → `Routes API`
   - **Hard Daily Quota (Google-side kill switch):** In Google Cloud Console → **APIs & Services → Enabled APIs & services → Routes API → Quotas & System Limits**, set **ComputeRoutes requests per day** to **`100`** (even if the app were misconfigured, Google itself blocks any calls above 100/day = max ~3,100/month).
