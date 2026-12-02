import { db, initDatabase } from './db.js'

const PROD_API_URL = (process.env.PROD_API_URL ?? 'https://batumi-traffic.duckdns.org').replace(/\/+$/, '')

interface RemoteCorridor {
  id: string
  name: string
  lat: number
  lon: number
  coordinates: [number, number][]
}

interface RemoteDateRow {
  date: string
  max_rain_mm: number
  avg_temp_c: number
}

interface RemoteDayResponse {
  date: string
  weather: Array<{
    timestamp: string
    temp_c: number
    rain_mm: number
    weather_code: number
  }>
  traffic: Array<{
    corridor_id: string
    timestamp: string
    current_speed: number
    free_flow_speed: number
    confidence: number
  }>
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url)
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${url}`)
  }
  return (await res.json()) as T
}

async function syncFromServer() {
  console.log(`[DB:SYNC] Fetching live data from ${PROD_API_URL}...`)

  const [corridors, dateRows] = await Promise.all([
    fetchJson<RemoteCorridor[]>(`${PROD_API_URL}/api/corridors`),
    fetchJson<RemoteDateRow[]>(`${PROD_API_URL}/api/dates`),
  ])

  const dates = [...dateRows.map((d) => d.date)].sort()
  const dayPayloads: RemoteDayResponse[] = []

  for (const date of dates) {
    const dayData = await fetchJson<RemoteDayResponse>(`${PROD_API_URL}/api/day?date=${encodeURIComponent(date)}`)
    dayPayloads.push(dayData)
  }

  initDatabase()

  db.exec('BEGIN TRANSACTION;')
  try {
    // Wipe all local mock/stale rows cleanly
    db.exec('DELETE FROM traffic_logs; DELETE FROM weather_logs; DELETE FROM corridors; DELETE FROM api_usage_logs;')

    const insertCorridor = db.prepare(`
      INSERT INTO corridors (id, name, lat, lon, geometry_json)
      VALUES (?, ?, ?, ?, ?)
    `)
    for (const c of corridors) {
      insertCorridor.run(c.id, c.name, c.lat, c.lon, JSON.stringify(c.coordinates))
    }

    const insertWeather = db.prepare(`
      INSERT OR REPLACE INTO weather_logs (timestamp, temp_c, rain_mm, weather_code)
      VALUES (?, ?, ?, ?)
    `)
    const insertTraffic = db.prepare(`
      INSERT INTO traffic_logs (corridor_id, timestamp, current_speed, free_flow_speed, confidence)
      VALUES (?, ?, ?, ?, ?)
    `)

    let weatherCount = 0
    let trafficCount = 0

    for (const day of dayPayloads) {
      for (const w of day.weather) {
        insertWeather.run(w.timestamp, w.temp_c, w.rain_mm, w.weather_code)
        weatherCount++
      }
      for (const t of day.traffic) {
        insertTraffic.run(t.corridor_id, t.timestamp, t.current_speed, t.free_flow_speed, t.confidence)
        trafficCount++
      }
    }

    db.exec('COMMIT;')
    console.log(
      `[DB:SYNC] Cleaned mock data & synced ${corridors.length} corridors, ${trafficCount} live traffic logs, and ${weatherCount} weather logs across ${dates.length} day(s) (${dates.join(', ') || 'none'}).`
    )
  } catch (err) {
    db.exec('ROLLBACK;')
    throw err
  }
}

syncFromServer().catch((err) => {
  console.error('[DB:SYNC] Failed to sync from server:', err)
  process.exit(1)
})
