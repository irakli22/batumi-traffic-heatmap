import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'
import { db, initDatabase } from './db.js'

dotenv.config()

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

interface CorridorRow {
  id: string
  name: string
  lat: number
  lon: number
  geometry_json: string
}

interface OpenMeteoResponse {
  current?: {
    temperature_2m?: number
    rain?: number
    weather_code?: number
  }
}

interface GoogleComputeRoutesResponse {
  routes?: Array<{
    legs?: Array<{
      distanceMeters?: number
      duration?: string
      staticDuration?: string
    }>
  }>
  error?: {
    code?: number
    message?: string
    status?: string
  }
}

/**
 * Formats the current date/time in Asia/Tbilisi rounded down to the current hour (24/7 hourly slots):
 * YYYY-MM-DDTHH:00:00
 */
function getRoundedTbilisiHourSlot(now = new Date()): { timestamp: string; hour: number } {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tbilisi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })

  const parts = formatter.formatToParts(now)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00'

  const year = get('year')
  const month = get('month')
  const day = get('day')
  const rawHour = Number(get('hour')) % 24
  const hourStr = String(rawHour).padStart(2, '0')

  return {
    timestamp: `${year}-${month}-${day}T${hourStr}:00:00`,
    hour: rawHour,
  }
}

function ensureCorridorsLoaded(): CorridorRow[] {
  initDatabase()
  const count = (db.prepare('SELECT COUNT(*) AS count FROM corridors').get() as { count: number }).count
  if (count === 0) {
    const corridorsPath = path.resolve(__dirname, '../data/corridors.json')
    const raw = JSON.parse(fs.readFileSync(corridorsPath, 'utf-8')) as Array<{
      id: string
      name: string
      lat: number
      lon: number
      coordinates: [number, number][]
    }>
    const insert = db.prepare(`
      INSERT OR REPLACE INTO corridors (id, name, lat, lon, geometry_json)
      VALUES (?, ?, ?, ?, ?)
    `)
    for (const c of raw) {
      insert.run(c.id, c.name, c.lat, c.lon, JSON.stringify(c.coordinates))
    }
  }

  return db.prepare('SELECT id, name, lat, lon, geometry_json FROM corridors').all() as unknown as CorridorRow[]
}

export function resetToCleanLiveDatabase(): void {
  initDatabase()
  db.exec('DELETE FROM traffic_logs; DELETE FROM weather_logs; DELETE FROM corridors;')
  const corridorsPath = path.resolve(__dirname, '../data/corridors.json')
  const raw = JSON.parse(fs.readFileSync(corridorsPath, 'utf-8')) as Array<{
    id: string
    name: string
    lat: number
    lon: number
    coordinates: [number, number][]
  }>
  const insert = db.prepare(`
    INSERT OR REPLACE INTO corridors (id, name, lat, lon, geometry_json)
    VALUES (?, ?, ?, ?, ?)
  `)
  for (const c of raw) {
    insert.run(c.id, c.name, c.lat, c.lon, JSON.stringify(c.coordinates))
  }
  console.log(`[COLLECT] Initialized clean live database with ${raw.length} Batumi corridors (0 mock rows).`)
}

/**
 * Fetch current weather in Batumi from Open-Meteo (No API key needed).
 */
async function collectWeather(timestamp: string): Promise<void> {
  const url =
    'https://api.open-meteo.com/v1/forecast?latitude=41.6420&longitude=41.6350&current=temperature_2m,rain,weather_code&timezone=Asia/Tbilisi'

  const res = await fetch(url)
  if (!res.ok) {
    throw new Error(`Open-Meteo request failed with status ${res.status}`)
  }

  const data = (await res.json()) as OpenMeteoResponse
  const tempC = Number(data.current?.temperature_2m ?? 15)
  const rainMm = Number(data.current?.rain ?? 0)
  const weatherCode = Number(data.current?.weather_code ?? 0)

  db.prepare(`
    INSERT OR REPLACE INTO weather_logs (timestamp, temp_c, rain_mm, weather_code)
    VALUES (?, ?, ?, ?)
  `).run(timestamp, tempC, rainMm, weatherCode)

  console.log(
    `[COLLECT] Weather @ ${timestamp} -> ${tempC.toFixed(1)}°C | Rain: ${rainMm.toFixed(1)} mm/h | WMO code: ${weatherCode}`
  )
}

function pickInteriorEndpoints(coords: [number, number][]): {
  start: { latitude: number; longitude: number }
  end: { latitude: number; longitude: number }
} {
  if (coords.length < 2) {
    const pt = coords[0] ?? [41.642, 41.635]
    return {
      start: { latitude: pt[0], longitude: pt[1] },
      end: { latitude: pt[0] + 0.002, longitude: pt[1] + 0.002 },
    }
  }
  // Pick ~10% and ~90% interior points along the street polyline to avoid corner/roundabout snapping ambiguity
  const startIdx = Math.min(coords.length - 2, Math.max(0, Math.floor(coords.length * 0.08)))
  const endIdx = Math.max(startIdx + 1, Math.min(coords.length - 1, Math.ceil(coords.length * 0.92)))
  const s = coords[startIdx]!
  const e = coords[endIdx]!
  return {
    start: { latitude: s[0], longitude: s[1] },
    end: { latitude: e[0], longitude: e[1] },
  }
}

function parseSeconds(durationStr?: string): number {
  if (!durationStr) return 0
  return Number.parseFloat(durationStr.replace('s', '')) || 0
}

/**
 * Fetch real-time Batumi traffic speeds via Google Maps Routes API (Compute Routes Pro).
 * Batches up to 11 corridors per request (2 requests total for all 21 corridors = ~1,488 calls/month at 24/7 hourly,
 * staying well below Google's 5,000 free calls/month cap).
 */
async function collectGoogleTraffic(
  corridors: CorridorRow[],
  timestamp: string,
  apiKey: string,
  force = false
): Promise<void> {
  const day = timestamp.slice(0, 10)
  const month = timestamp.slice(0, 7)

  // Skip if this hour slot is already fully populated (prevents duplicate API calls on service restarts)
  if (!force) {
    const existingForSlot = (
      db.prepare('SELECT COUNT(DISTINCT corridor_id) AS count FROM traffic_logs WHERE timestamp = ?').get(timestamp) as {
        count: number
      }
    ).count
    if (existingForSlot >= corridors.length) {
      console.log(
        `[COLLECT] Google Traffic @ ${timestamp} -> Already logged (${existingForSlot}/${corridors.length} corridors), skipping duplicate API call.`
      )
      return
    }
  }

  // Split corridors into batches of max 11 (22 points = 1 origin + 20 intermediates + 1 destination <= 25 max intermediates)
  const BATCH_SIZE = 11
  const plannedCalls = Math.ceil(corridors.length / BATCH_SIZE)

  const maxDailyCalls = Number(process.env.MAX_DAILY_API_CALLS ?? 100)
  const maxMonthlyCalls = Number(process.env.MAX_MONTHLY_API_CALLS ?? 4500)

  const dailyUsed = (
    db.prepare('SELECT COALESCE(SUM(calls_count), 0) AS total FROM api_usage_logs WHERE day = ?').get(day) as {
      total: number
    }
  ).total
  const monthlyUsed = (
    db.prepare('SELECT COALESCE(SUM(calls_count), 0) AS total FROM api_usage_logs WHERE month = ?').get(month) as {
      total: number
    }
  ).total

  if (dailyUsed + plannedCalls > maxDailyCalls) {
    console.warn(
      `[COLLECT] SAFETY CAP REACHED (daily): ${dailyUsed}/${maxDailyCalls} calls used on ${day}. Skipping Google Routes API to prevent unexpected usage.`
    )
    return
  }

  if (monthlyUsed + plannedCalls > maxMonthlyCalls) {
    console.warn(
      `[COLLECT] SAFETY CAP REACHED (monthly): ${monthlyUsed}/${maxMonthlyCalls} calls used in ${month}. Skipping Google Routes API to protect free tier (5,000/month).`
    )
    return
  }

  const deleteExistingSlotStmt = db.prepare('DELETE FROM traffic_logs WHERE corridor_id = ? AND timestamp = ?')
  const insertTrafficStmt = db.prepare(`
    INSERT INTO traffic_logs (corridor_id, timestamp, current_speed, free_flow_speed, confidence)
    VALUES (?, ?, ?, ?, ?)
  `)
  const insertUsageStmt = db.prepare(`
    INSERT INTO api_usage_logs (timestamp, month, day, calls_count)
    VALUES (?, ?, ?, ?)
  `)

  let successCount = 0
  let callsMade = 0

  for (let offset = 0; offset < corridors.length; offset += BATCH_SIZE) {
    const batch = corridors.slice(offset, offset + BATCH_SIZE)
    const endpoints = batch.map((c) => pickInteriorEndpoints(JSON.parse(c.geometry_json) as [number, number][]))

    const allPoints: Array<{ latitude: number; longitude: number }> = []
    for (const ep of endpoints) {
      allPoints.push(ep.start, ep.end)
    }

    const origin = allPoints[0]!
    const destination = allPoints[allPoints.length - 1]!
    const intermediates = allPoints.slice(1, -1).map((pt) => ({
      location: { latLng: pt },
    }))

    const body = {
      origin: { location: { latLng: origin } },
      destination: { location: { latLng: destination } },
      intermediates,
      travelMode: 'DRIVE',
      routingPreference: 'TRAFFIC_AWARE',
      units: 'METRIC',
    }

    try {
      insertUsageStmt.run(new Date().toISOString(), month, day, 1)
      callsMade++

      const res = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': apiKey,
          'X-Goog-FieldMask': 'routes.legs.distanceMeters,routes.legs.duration,routes.legs.staticDuration',
        },
        body: JSON.stringify(body),
      })

      const data = (await res.json()) as GoogleComputeRoutesResponse
      if (!res.ok || data.error) {
        console.error(
          `[COLLECT] Google Routes API HTTP ${res.status}:`,
          data.error?.message ?? JSON.stringify(data).slice(0, 200)
        )
        continue
      }

      const legs = data.routes?.[0]?.legs ?? []

      for (let i = 0; i < batch.length; i++) {
        const corridor = batch[i]!
        // Even-indexed legs (0, 2, 4, ...) correspond to each corridor's start -> end!
        // Odd-indexed legs (1, 3, 5, ...) are transitions between corridors and are ignored.
        const leg = legs[i * 2]
        if (!leg) continue

        const distMeters = Number(leg.distanceMeters ?? 0)
        const durationSec = parseSeconds(leg.duration)
        const staticSec = parseSeconds(leg.staticDuration)

        if (distMeters <= 0 || durationSec <= 0) continue

        const rawCurrentSpeed = (distMeters / durationSec) * 3.6
        const rawFreeFlowSpeed = staticSec > 0 ? (distMeters / staticSec) * 3.6 : rawCurrentSpeed

        // Keep Google's true staticDuration speed without an artificial 10 km/h floor so congestion ratio equals exact staticDuration / duration
        const freeFlowSpeed = Number(Math.max(3, rawFreeFlowSpeed, rawCurrentSpeed).toFixed(1))
        const currentSpeed = Number(Math.max(2, Math.min(freeFlowSpeed, rawCurrentSpeed)).toFixed(1))

        deleteExistingSlotStmt.run(corridor.id, timestamp)
        insertTrafficStmt.run(corridor.id, timestamp, currentSpeed, freeFlowSpeed, 0.96)
        successCount++
      }
    } catch (err) {
      console.error('[COLLECT] Google Routes fetch failed:', err instanceof Error ? err.message : err)
    }
  }

  console.log(
    `[COLLECT] Google Traffic @ ${timestamp} -> Logged ${successCount}/${corridors.length} Batumi corridors (used ${callsMade} API calls; month=${monthlyUsed + callsMade}/${maxMonthlyCalls}, day=${dailyUsed + callsMade}/${maxDailyCalls}).`
  )
}

export async function runCollectionCycle(force = false): Promise<void> {
  const { timestamp } = getRoundedTbilisiHourSlot()
  const corridors = ensureCorridorsLoaded()

  // 1. Collect live Batumi weather from Open-Meteo (always works, no API key needed)
  try {
    await collectWeather(timestamp)
  } catch (err) {
    console.error('[COLLECT] Open-Meteo error:', err instanceof Error ? err.message : err)
  }

  // 2. Collect live Batumi corridor traffic from Google Maps Routes API
  const googleKey = (process.env.GOOGLE_MAPS_API_KEY ?? '').trim()
  if (!googleKey || googleKey === 'your_google_maps_api_key_here') {
    console.log(
      '[COLLECT] GOOGLE_MAPS_API_KEY is not set in .env — skipped live traffic call (Open-Meteo weather was logged).'
    )
    return
  }

  await collectGoogleTraffic(corridors, timestamp, googleKey, force)
}

export function startScheduledCollector(): void {
  console.log('[COLLECT] Scheduled 24/7 collector enabled (every 1 hour on :00 Asia/Tbilisi)...')

  // Run immediately on startup for the current hour slot
  runCollectionCycle().catch((err) => console.error('[COLLECT] Cycle error:', err))

  // Align subsequent runs to exact top-of-hour (:00:15) boundaries 24/7
  const scheduleNextHour = () => {
    const now = new Date()
    const msIntoHour = now.getMinutes() * 60_000 + now.getSeconds() * 1000 + now.getMilliseconds()
    const delayMs = 60 * 60_000 - msIntoHour + 15_000
    setTimeout(async () => {
      try {
        await runCollectionCycle()
      } catch (err) {
        console.error('[COLLECT] Cycle error:', err)
      }
      scheduleNextHour()
    }, delayMs)
  }

  scheduleNextHour()
}

// CLI entrypoint
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  const isWatchMode = process.argv.includes('--watch')
  const isInitLive = process.argv.includes('--init-live')
  const isForce = process.argv.includes('--force')

  if (isInitLive) {
    resetToCleanLiveDatabase()
    runCollectionCycle(true)
  } else if (isWatchMode) {
    startScheduledCollector()
  } else {
    runCollectionCycle(isForce)
  }
}
