import fs from 'node:fs'
import path from 'node:path'
import { db, initDatabase } from './db.js'

interface CorridorConfig {
  id: string
  name: string
  lat: number
  lon: number
  freeFlowSpeed: number
  coordinates: [number, number][]
}

// Deterministic pseudo-random helper so seeded data looks natural and reproducible
function seededRandom(seed: number): number {
  const x = Math.sin(seed) * 10000
  return x - Math.floor(x)
}

export function seedDatabase() {
  initDatabase()

  const corridorsPath = path.resolve(process.cwd(), 'data', 'corridors.json')
  const corridors: CorridorConfig[] = JSON.parse(fs.readFileSync(corridorsPath, 'utf-8'))

  // Clear existing data for a fresh seed
  db.exec('DELETE FROM traffic_logs; DELETE FROM weather_logs; DELETE FROM corridors;')

  const insertCorridor = db.prepare(`
    INSERT INTO corridors (id, name, lat, lon, geometry_json)
    VALUES (?, ?, ?, ?, ?)
  `)

  for (const c of corridors) {
    insertCorridor.run(c.id, c.name, c.lat, c.lon, JSON.stringify(c.coordinates))
  }

  // Generate 7 days ending today (2026-11-24 through 2026-11-30)
  // Let's make 2 days rainy (day index 2 and day index 5) and 1 day light drizzle
  const baseDate = new Date('2026-11-24T00:00:00Z')
  const rainyDayIndices = new Set([2, 5]) // 2026-11-26 and 2026-11-29 are heavy rainy days

  // Corridor congestion sensitivity profiles
  const rainSensitiveCorridors = new Set([
    'bagrationi',
    'chavchavadze',
    'tamar_mepe',
    'pushkin',
    'gogebashvili',
    'baku',
    'tsereteli',
    'severiane_achareli',
    'eristavi',
    'melikishvili',
    'shartava',
  ])
  const primaryArterials = new Set([
    'chavchavadze',
    'bagrationi',
    'tamar_mepe',
    'tbel_abuseridze',
    'gorgiladze',
    'baku',
    'dimitriadis',
    'baratashvili',
    'tsereteli',
    'severiane_achareli',
    'eristavi',
    'tsabadze_tabidze',
    'melikishvili',
    'shartava',
  ])

  const insertWeather = db.prepare(`
    INSERT INTO weather_logs (timestamp, temp_c, rain_mm, weather_code)
    VALUES (?, ?, ?, ?)
  `)

  const insertTraffic = db.prepare(`
    INSERT INTO traffic_logs (corridor_id, timestamp, current_speed, free_flow_speed, confidence)
    VALUES (?, ?, ?, ?, ?)
  `)

  db.exec('BEGIN TRANSACTION;')

  try {
    let seedCounter = 42

    for (let dayOffset = 0; dayOffset < 7; dayOffset++) {
      const currentDay = new Date(baseDate.getTime() + dayOffset * 86400000)
      const dateStr = currentDay.toISOString().slice(0, 10)
      const isRainyDay = rainyDayIndices.has(dayOffset)

      // 48 half-hour slots per day (00:00 to 23:30)
      for (let slot = 0; slot < 48; slot++) {
        const hour = Math.floor(slot / 2)
        const minute = slot % 2 === 0 ? '00' : '30'
        const timestamp = `${dateStr}T${String(hour).padStart(2, '0')}:${minute}:00`
        const fractionalHour = hour + (slot % 2) * 0.5

        // Weather simulation for Batumi (coastal subtropical climate)
        const dailyTempCurve = Math.sin(((fractionalHour - 6) / 24) * Math.PI * 2) * 3.5
        const baseTemp = isRainyDay ? 11.5 : 15.0
        const tempC = Number((baseTemp + dailyTempCurve + (seededRandom(seedCounter++) - 0.5) * 0.8).toFixed(1))

        let rainMm = 0
        let weatherCode = 0 // 0 = Clear, 2 = Partly Cloudy, 61 = Light Rain, 63 = Moderate Rain, 65 = Heavy Rain

        if (isRainyDay) {
          // Heavier rain between 07:00 and 20:00
          if (fractionalHour >= 6.5 && fractionalHour <= 21) {
            const rainPeak = Math.sin(((fractionalHour - 6.5) / 14.5) * Math.PI)
            rainMm = Number((1.4 + rainPeak * 4.2 + seededRandom(seedCounter++) * 1.1).toFixed(1))
            weatherCode = rainMm > 4.0 ? 65 : 63
          } else {
            rainMm = Number((0.4 + seededRandom(seedCounter++) * 0.8).toFixed(1))
            weatherCode = 61
          }
        } else {
          weatherCode = fractionalHour >= 11 && fractionalHour <= 17 ? 1 : 2
        }

        insertWeather.run(timestamp, tempC, rainMm, weatherCode)

        // Traffic simulation per corridor
        for (const c of corridors) {
          const freeFlow = c.freeFlowSpeed

          // Rush hour waves: morning peak around 09:00, evening peak around 18:00
          const morningPeak = Math.exp(-Math.pow(fractionalHour - 9.0, 2) / 2.2)
          const middayActivity = Math.exp(-Math.pow(fractionalHour - 13.5, 2) / 8.0) * 0.35
          const eveningPeak = Math.exp(-Math.pow(fractionalHour - 18.0, 2) / 2.8)

          let congestionFactor = Math.max(morningPeak * 0.52, middayActivity, eveningPeak * 0.62)

          // Primary corridors experience higher baseline rush-hour load
          if (primaryArterials.has(c.id)) {
            congestionFactor *= 1.18
          }

          // Rain effect: heavy slowdown on Bagrationi, Chavchavadze, Tamar Mepe, etc.
          if (rainMm >= 1.0) {
            const rainPenalty = rainSensitiveCorridors.has(c.id) ? 0.28 : 0.16
            const intensityBoost = Math.min(rainMm / 5.0, 1.0) * 0.12
            congestionFactor += rainPenalty + intensityBoost
          } else if (rainMm > 0) {
            congestionFactor += 0.08
          }

          // Add slight random jitter per segment
          const jitter = (seededRandom(seedCounter++) - 0.5) * 0.08
          const speedRatio = Math.max(0.16, Math.min(0.98, 1.0 - congestionFactor + jitter))
          const currentSpeed = Number(Math.max(6, freeFlow * speedRatio).toFixed(1))
          const confidence = Number((0.91 + seededRandom(seedCounter++) * 0.08).toFixed(2))

          insertTraffic.run(c.id, timestamp, currentSpeed, freeFlow, confidence)
        }
      }
    }

    db.exec('COMMIT;')
  } catch (err) {
    db.exec('ROLLBACK;')
    throw err
  }
}

// Allow running directly via `npm run seed`
const isDirectRun = process.argv[1]?.includes('seed')
if (isDirectRun) {
  seedDatabase()
  const cCount = (db.prepare('SELECT COUNT(*) as count FROM corridors').get() as { count: number }).count
  const tCount = (db.prepare('SELECT COUNT(*) as count FROM traffic_logs').get() as { count: number }).count
  const wCount = (db.prepare('SELECT COUNT(*) as count FROM weather_logs').get() as { count: number }).count
  console.log(`[SEED] Seeded ${cCount} corridors, ${tCount} traffic logs, and ${wCount} weather logs.`)
}
