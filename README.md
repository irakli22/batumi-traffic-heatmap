# Batumi Traffic & Bottleneck Heatmap

Interactive dark-mode traffic, weather correlation, and historical road-reconstruction analytics app for Batumi, Georgia. Tracks 21 major Batumi corridors 24/7 via the Google Maps Routes API + Open-Meteo Weather.

## Quick Local Commands

| Command | Description |
| :--- | :--- |
| `npm run dev` | Starts both the **Express backend** (`http://localhost:3001`) and **Vite frontend** (`http://localhost:5173`) |
| `npm run seed` | Resets & seeds 7 days of demo Batumi traffic + weather data into `data/traffic.db` |
| `npm run db:init-live` | Resets `data/traffic.db` to 21 clean corridors (0 mock rows) and runs an immediate live collection |
| `npm run collect` | Fetches a single live snapshot of Batumi weather (Open-Meteo) + Google Maps corridor speeds |
| `npm run collect:watch` | Runs the live collector automatically 24/7 every hour on `:00` (`Asia/Tbilisi`) |
| `npm run build` | Builds the production frontend bundle into `dist/` |
| `npm start` | Starts the single-process production server (serves `dist/` + API + 24/7 collector when `ENABLE_COLLECTOR=true`) |

## Deploy on Hetzner VPS (`2.29.162.178`)

Publishes safely side-by-side at **`https://traffic.2-29-162-178.sslip.io`** without modifying existing Nginx sites:

```bash
ssh root@2.29.162.178
git clone https://github.com/irakli22/batumi-traffic-heatmap.git /opt/batumi-traffic-heatmap
cd /opt/batumi-traffic-heatmap
GOOGLE_MAPS_API_KEY="YOUR_GOOGLE_MAPS_API_KEY" bash deploy/setup-hetzner.sh
```

After launch, lock down your Google Maps API key in Google Cloud Console:
1. **Application restrictions:** IP addresses → `2.29.162.178`
2. **API restrictions:** Restrict key → `Routes API`
3. **Quotas:** Cap `ComputeRoutes` to `100` requests/day (our 24/7 hourly collector uses `48/day` ≈ `1,488/month`, well inside the `5,000/month` free tier).
