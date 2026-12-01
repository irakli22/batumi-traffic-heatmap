# Batumi Traffic & Bottleneck Heatmap

## Goal
Build a clean, presentation-ready web app that tracks traffic congestion across Batumi's main corridors, correlates it with hourly weather (especially rain), and lets the user scrub through a 24-hour timelapse slider to visualize where bottlenecks form.

## Tech Stack
- **Frontend:** Vue 3 (Composition API) + TypeScript + Vite + Tailwind CSS
- **Map:** Leaflet with CartoDB Dark Matter tiles (`https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png`)
- **Backend / Collector:** Node.js (Express + TypeScript) + `better-sqlite3`
- **Database:** Local SQLite file (`data/traffic.db`)

## Core Features

### 1. Interactive Dark-Mode Map (Centered on Batumi: `41.6420, 41.6350`, zoom `13`)
- Render 12 key Batumi road segments as colored polylines.
- Color scale based on Congestion Ratio (`current_speed / free_flow_speed`):
  - `>= 0.75`: Green (`#22c55e`) — Free flow
  - `0.50 - 0.74`: Yellow (`#eab308`) — Moderate
  - `0.30 - 0.49`: Orange (`#f97316`) — Heavy
  - `< 0.30`: Red (`#ef4444`) — Gridlock
- Clicking a road segment shows a popup with street name, current speed vs. free-flow speed (km/h), and delay percentage.

### 2. 24-Hour Timelapse Slider & Weather Bar
- Bottom floating control bar with:
  - Date picker (defaults to latest logged date)
  - Smooth time slider (`00:00` to `23:30` in 30-min steps)
  - **Play / Pause** button (cycles through the day at ~4 steps/second)
  - **Weather Pill** next to the clock showing temperature (°C), rain (mm/h), and weather icon for that exact hour.

### 3. Pitch / Presentation Controls
- **Top 5 Bottlenecks Sidebar:** Ranks the slowest corridors at the currently selected timestamp, showing speed drop %.
- **"Dry vs. Rainy Day" Comparison Modal/Tab:** Aggregates historical SQLite rows to compare average rush-hour speed on dry days (`rain_mm = 0`) vs. rainy days (`rain_mm >= 1.0`).
- **Presentation Mode Toggle:** Hides developer/admin buttons for clean screen-sharing on a projector.

## Tracked Batumi Corridors (12 Points)
Store these in `data/corridors.json`:
1. `chavchavadze` — Chavchavadze St (`41.6456, 41.6410`)
2. `bagrationi` — Bagrationi St (`41.6345, 41.6285`)
3. `gorgiladze` — Gorgiladze St (`41.6462, 41.6280`)
4. `tbel_abuseridze` — Tbel Abuseridze St (`41.6366, 41.6175`)
5. `pushkin` — Pushkin St (`41.6420, 41.6395`)
6. `rustaveli` — Rustaveli Ave (`41.6495, 41.6320`)
7. `tamar_mepe` — Tamar Mepe Hwy / Makhinjauri Entry (`41.6530, 41.6780`)
8. `airport_hwy` — Airport Highway / Angisa (`41.6165, 41.6085`)
9. `gogebashvili` — Gogebashvili St / Port (`41.6505, 41.6490`)
10. `leonidze` — Leonidze St (`41.6285, 41.6365`)
11. `khimshiashvili` — Sherif Khimshiashvili St (`41.6360, 41.6050`)
12. `javakhishvili` — Javakhishvili St (`41.6375, 41.6335`)

## SQLite Schema
- `corridors` (`id TEXT PRIMARY KEY, name TEXT, lat REAL, lon REAL, geometry_json TEXT`)
- `traffic_logs` (`id INTEGER PRIMARY KEY AUTOINCREMENT, corridor_id TEXT, timestamp TEXT, current_speed REAL, free_flow_speed REAL, confidence REAL`)
- `weather_logs` (`timestamp TEXT PRIMARY KEY, temp_c REAL, rain_mm REAL, weather_code INTEGER`)

## External APIs (Phase 2)
- **TomTom Traffic Flow Segment Data API:**
  `GET https://api.tomtom.com/traffic/services/4/flowSegmentData/absolute/10/json?point={lat},{lon}&unit=KMPH&key={TOMTOM_API_KEY}`
  - Save `flowSegmentData.currentSpeed`, `freeFlowSpeed`, and `confidence`.
  - On first run, cache `flowSegmentData.coordinates.coordinate` into `corridors.geometry_json` so the map draws exact real road shapes.
- **Open-Meteo Weather API (No API key needed):**
  `GET https://api.open-meteo.com/v1/forecast?latitude=41.6420&longitude=41.6350&current=temperature_2m,rain,weather_code&timezone=Asia/Tbilisi`

## Build Plan (Do One Phase at a Time)
- **Phase 1:** Scaffold the project, SQLite database, and seed 7 days of realistic mock data (including 2 rainy days with heavier congestion on Bagrationi, Chavchavadze, and Tamar Mepe). Build the complete interactive frontend (map, 24h slider, Play button, weather pill, Top 5 Bottlenecks sidebar, Dry vs. Rainy comparison view, and Presentation Mode).
- **Phase 2:** Add the `.env`-configured collector script (`npm run collect`) that fetches real TomTom + Open-Meteo data, caches real road polylines, and can run on a 30-minute schedule (07:00–23:00).