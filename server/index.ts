import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'
import express from 'express'
import cors from 'cors'
import { db, initDatabase } from './db.js'
import { seedDatabase } from './seed.js'
import { startScheduledCollector } from './collect.js'

dotenv.config()

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const app = express()
const PORT = Number(process.env.PORT ?? 3001)

app.use(cors())
app.use(express.json())

// Initialize SQLite tables
initDatabase()

const existingCorridors = (db.prepare('SELECT COUNT(*) AS count FROM corridors').get() as { count: number }).count
const autoSeed = (process.env.AUTO_SEED ?? 'true').toLowerCase() !== 'false'

if (existingCorridors === 0) {
  if (autoSeed) {
    console.log('[SERVER] Database is empty — running initial 7-day demo seed (set AUTO_SEED=false for clean live mode)...')
    seedDatabase()
  } else {
    const corridorsPath = path.resolve(__dirname, '../data/corridors.json')
    const raw = JSON.parse(fs.readFileSync(corridorsPath, 'utf-8')) as Array<{
      id: string
      name: string
      lat: number
      lon: number
      coordinates: [number, number][]
    }>
    const insert = db.prepare('INSERT OR REPLACE INTO corridors (id, name, lat, lon, geometry_json) VALUES (?, ?, ?, ?, ?)')
    for (const c of raw) {
      insert.run(c.id, c.name, c.lat, c.lon, JSON.stringify(c.coordinates))
    }
    console.log(`[SERVER] Loaded ${raw.length} corridors in clean live mode (AUTO_SEED=false).`)
  }
}

const corridorsConfigPath = path.resolve(__dirname, '../data/corridors.json')
const configuredMaxSpeedMap = new Map<string, number>()
try {
  const rawConfig = JSON.parse(fs.readFileSync(corridorsConfigPath, 'utf-8')) as Array<{
    id: string
    freeFlowSpeed?: number
  }>
  for (const item of rawConfig) {
    if (typeof item.freeFlowSpeed === 'number' && item.freeFlowSpeed > 0) {
      configuredMaxSpeedMap.set(item.id, item.freeFlowSpeed)
    }
  }
} catch {
  // Ignore if missing
}

function getObservedMaxMap(): Map<string, number> {
  const rows = db.prepare(`
    SELECT
      c.id,
      ROUND(MAX(t.current_speed), 1) AS observed_max
    FROM corridors c
    LEFT JOIN traffic_logs t ON t.corridor_id = c.id
    GROUP BY c.id
  `).all() as Array<{
    id: string
    observed_max: number | null
  }>

  const result = new Map<string, number>()
  for (const r of rows) {
    const fallback = configuredMaxSpeedMap.get(r.id) ?? 45
    result.set(r.id, r.observed_max ?? fallback)
  }
  return result
}

function calcDelayPct(speed: number | null, freeFlow: number | null): number | null {
  if (speed == null || freeFlow == null || freeFlow <= 0) return null
  return Math.max(0, Number(((1 - speed / freeFlow) * 100).toFixed(1)))
}

function calcDeltaPct(beforeVal: number | null, afterVal: number | null): number | null {
  if (beforeVal == null || afterVal == null || beforeVal <= 0) return null
  return Number((((afterVal - beforeVal) / beforeVal) * 100).toFixed(1))
}

// SQL time-of-day expressions (HH:MM in Asia/Tbilisi)
const DAYTIME_EXPR = `(substr(t.timestamp, 12, 5) >= '07:00' AND substr(t.timestamp, 12, 5) < '22:00')`
const PEAK_EXPR = `(substr(t.timestamp, 12, 5) BETWEEN '08:00' AND '10:00' OR substr(t.timestamp, 12, 5) BETWEEN '17:00' AND '19:30')`
const NIGHT_EXPR = `(substr(t.timestamp, 12, 5) >= '22:00' OR substr(t.timestamp, 12, 5) < '07:00')`

// 1. Health & summary endpoint
app.get('/api/health', (_req, res) => {
  const row = db.prepare('SELECT sqlite_version() AS version').get() as { version: string }
  const corridorCount = (db.prepare('SELECT COUNT(*) AS count FROM corridors').get() as { count: number }).count
  const trafficCount = (db.prepare('SELECT COUNT(*) AS count FROM traffic_logs').get() as { count: number }).count
  const weatherCount = (db.prepare('SELECT COUNT(*) AS count FROM weather_logs').get() as { count: number }).count

  const tbilisiParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tbilisi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date())
  const getPart = (type: string) => tbilisiParts.find((p) => p.type === type)?.value ?? '00'
  const currentDay = `${getPart('year')}-${getPart('month')}-${getPart('day')}`
  const currentMonth = currentDay.slice(0, 7)

  const apiCallsToday = (
    db.prepare('SELECT COALESCE(SUM(calls_count), 0) AS total FROM api_usage_logs WHERE day = ?').get(currentDay) as {
      total: number
    }
  ).total
  const apiCallsThisMonth = (
    db.prepare('SELECT COALESCE(SUM(calls_count), 0) AS total FROM api_usage_logs WHERE month = ?').get(currentMonth) as {
      total: number
    }
  ).total

  res.json({
    status: 'ok',
    message: 'Batumi Traffic API is running',
    sqliteVersion: row.version,
    corridorsLoaded: corridorCount,
    trafficLogsCount: trafficCount,
    weatherLogsCount: weatherCount,
    collectorEnabled: (process.env.ENABLE_COLLECTOR ?? 'false').toLowerCase() === 'true',
    apiCallsToday,
    apiCallsThisMonth,
    maxDailyApiCalls: Number(process.env.MAX_DAILY_API_CALLS ?? 100),
    maxMonthlyApiCalls: Number(process.env.MAX_MONTHLY_API_CALLS ?? 4500),
    timestamp: new Date().toISOString(),
  })
})

// 2. Get all Batumi corridors with parsed coordinates and historical observed max speed
app.get('/api/corridors', (_req, res) => {
  const rows = db.prepare('SELECT id, name, lat, lon, geometry_json FROM corridors ORDER BY name ASC').all() as Array<{
    id: string
    name: string
    lat: number
    lon: number
    geometry_json: string
  }>

  const observedMaxMap = getObservedMaxMap()

  const corridors = rows.map((r) => ({
    id: r.id,
    name: r.name,
    lat: r.lat,
    lon: r.lon,
    coordinates: JSON.parse(r.geometry_json) as [number, number][],
    observedMaxSpeed: observedMaxMap.get(r.id) ?? configuredMaxSpeedMap.get(r.id) ?? 45,
  }))

  res.json(corridors)
})

// 3. Get available logged dates (along with whether each date had rain)
app.get('/api/dates', (_req, res) => {
  const rows = db.prepare(`
    SELECT
      substr(timestamp, 1, 10) AS date,
      ROUND(MAX(rain_mm), 1) AS max_rain_mm,
      ROUND(AVG(temp_c), 1) AS avg_temp_c
    FROM weather_logs
    GROUP BY substr(timestamp, 1, 10)
    ORDER BY date DESC
  `).all()

  res.json(rows)
})

// 4. Get full 24-hour data for a selected date
app.get('/api/day', (req, res) => {
  const requestedDate = typeof req.query.date === 'string' ? req.query.date : null

  const targetDateRow = requestedDate
    ? { date: requestedDate }
    : (db.prepare('SELECT substr(MAX(timestamp), 1, 10) AS date FROM weather_logs').get() as { date: string | null })

  const date = targetDateRow?.date
  if (!date) {
    res.json({ date: new Date().toISOString().slice(0, 10), weather: [], traffic: [] })
    return
  }

  const weatherRows = db.prepare(`
    SELECT timestamp, temp_c, rain_mm, weather_code
    FROM weather_logs
    WHERE timestamp LIKE ?
    ORDER BY timestamp ASC
  `).all(`${date}%`) as Array<{
    timestamp: string
    temp_c: number
    rain_mm: number
    weather_code: number
  }>

  const trafficRows = db.prepare(`
    SELECT corridor_id, timestamp, current_speed, free_flow_speed, confidence
    FROM traffic_logs
    WHERE timestamp LIKE ?
    ORDER BY timestamp ASC
  `).all(`${date}%`) as Array<{
    corridor_id: string
    timestamp: string
    current_speed: number
    free_flow_speed: number
    confidence: number
  }>

  res.json({
    date,
    weather: weatherRows,
    traffic: trafficRows,
  })
})

// 5. Dry vs. Rainy Day Rush-Hour Comparison (08:00-10:00 and 17:00-19:30)
app.get('/api/comparison', (_req, res) => {
  const observedMaxMap = getObservedMaxMap()

  const rows = db.prepare(`
    SELECT
      c.id AS corridor_id,
      c.name AS corridor_name,
      ROUND(AVG(t.free_flow_speed), 1) AS free_flow_speed,
      ROUND(AVG(CASE WHEN w.rain_mm = 0 THEN t.current_speed END), 1) AS dry_avg_speed,
      ROUND(AVG(CASE WHEN w.rain_mm >= 1.0 THEN t.current_speed END), 1) AS rainy_avg_speed
    FROM traffic_logs t
    JOIN corridors c ON c.id = t.corridor_id
    JOIN weather_logs w ON w.timestamp = t.timestamp
    WHERE ${PEAK_EXPR}
    GROUP BY c.id, c.name
    ORDER BY ((
      AVG(CASE WHEN w.rain_mm = 0 THEN t.current_speed END) -
      AVG(CASE WHEN w.rain_mm >= 1.0 THEN t.current_speed END)
    ) / AVG(CASE WHEN w.rain_mm = 0 THEN t.current_speed END)) DESC
  `).all() as Array<{
    corridor_id: string
    corridor_name: string
    free_flow_speed: number
    dry_avg_speed: number
    rainy_avg_speed: number
  }>

  const formatted = rows.map((r) => {
    const observedMax = observedMaxMap.get(r.corridor_id) ?? r.free_flow_speed
    const dropPercent =
      r.dry_avg_speed && r.rainy_avg_speed
        ? Number((((r.dry_avg_speed - r.rainy_avg_speed) / r.dry_avg_speed) * 100).toFixed(1))
        : 0
    return {
      ...r,
      free_flow_speed: observedMax,
      rain_drop_percent: dropPercent,
    }
  })

  res.json(formatted)
})

// 6. Historical Traffic Explorer (Daily / Monthly / Yearly + Daytime, Peak, Nighttime breakdown)
app.get('/api/analytics/history', (req, res) => {
  const granularityRaw = typeof req.query.granularity === 'string' ? req.query.granularity : 'day'
  const granularity: 'day' | 'month' | 'year' =
    granularityRaw === 'month' || granularityRaw === 'year' ? granularityRaw : 'day'
  const corridorId = typeof req.query.corridorId === 'string' && req.query.corridorId !== 'all' ? req.query.corridorId : null
  const fromDate = typeof req.query.from === 'string' && req.query.from ? req.query.from : null
  const toDate = typeof req.query.to === 'string' && req.query.to ? req.query.to : null
  const observedMaxMap = getObservedMaxMap()

  // Compute observed max baseline for the selected corridor or citywide average
  const cityOrCorridorBaseline = (() => {
    if (corridorId) {
      return observedMaxMap.get(corridorId) ?? null
    }
    const vals = Array.from(observedMaxMap.values()).filter((v) => v > 0)
    if (vals.length === 0) return null
    return Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1))
  })()

  const metaRow = db.prepare(`
    SELECT
      substr(MIN(timestamp), 1, 10) AS min_date,
      substr(MAX(timestamp), 1, 10) AS max_date,
      COUNT(*) AS total_logs,
      COUNT(DISTINCT substr(timestamp, 1, 10)) AS total_days
    FROM traffic_logs
  `).get() as {
    min_date: string | null
    max_date: string | null
    total_logs: number
    total_days: number
  }

  const periodLen = granularity === 'year' ? 4 : granularity === 'month' ? 7 : 10
  const conditions: string[] = []
  const params: Array<string | number> = []

  if (corridorId) {
    conditions.push('t.corridor_id = ?')
    params.push(corridorId)
  }
  if (fromDate) {
    conditions.push('substr(t.timestamp, 1, 10) >= ?')
    params.push(fromDate)
  }
  if (toDate) {
    conditions.push('substr(t.timestamp, 1, 10) <= ?')
    params.push(toDate)
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''

  interface RawBucketRow {
    period: string
    free_flow_speed: number | null
    daytime_avg_speed: number | null
    peak_avg_speed: number | null
    peak_min_speed: number | null
    night_avg_speed: number | null
    overall_avg_speed: number | null
    avg_temp_c: number | null
    max_rain_mm: number | null
    avg_rain_mm: number | null
    sample_count: number
  }

  const seriesRows = db.prepare(`
    SELECT
      substr(t.timestamp, 1, ${periodLen}) AS period,
      ROUND(AVG(t.free_flow_speed), 1) AS free_flow_speed,
      ROUND(AVG(CASE WHEN ${DAYTIME_EXPR} THEN t.current_speed END), 1) AS daytime_avg_speed,
      ROUND(AVG(CASE WHEN ${PEAK_EXPR} THEN t.current_speed END), 1) AS peak_avg_speed,
      ROUND(MIN(CASE WHEN ${PEAK_EXPR} THEN t.current_speed END), 1) AS peak_min_speed,
      ROUND(AVG(CASE WHEN ${NIGHT_EXPR} THEN t.current_speed END), 1) AS night_avg_speed,
      ROUND(AVG(t.current_speed), 1) AS overall_avg_speed,
      ROUND(AVG(w.temp_c), 1) AS avg_temp_c,
      ROUND(MAX(COALESCE(w.rain_mm, 0)), 1) AS max_rain_mm,
      ROUND(AVG(COALESCE(w.rain_mm, 0)), 2) AS avg_rain_mm,
      COUNT(*) AS sample_count
    FROM traffic_logs t
    LEFT JOIN weather_logs w ON w.timestamp = t.timestamp
    ${whereClause}
    GROUP BY substr(t.timestamp, 1, ${periodLen})
    ORDER BY period ASC
  `).all(...params) as unknown as RawBucketRow[]

  const series = seriesRows.map((r) => {
    const ff = cityOrCorridorBaseline ?? r.free_flow_speed
    return {
      ...r,
      free_flow_speed: ff,
      daytime_delay_pct: calcDelayPct(r.daytime_avg_speed, ff),
      peak_delay_pct: calcDelayPct(r.peak_avg_speed, ff),
      night_delay_pct: calcDelayPct(r.night_avg_speed, ff),
    }
  })

  // Per-corridor breakdown for the selected date range
  const dateConditions: string[] = []
  const dateParams: string[] = []
  if (fromDate) {
    dateConditions.push('substr(t.timestamp, 1, 10) >= ?')
    dateParams.push(fromDate)
  }
  if (toDate) {
    dateConditions.push('substr(t.timestamp, 1, 10) <= ?')
    dateParams.push(toDate)
  }
  const corridorWhere = dateConditions.length > 0 ? `WHERE ${dateConditions.join(' AND ')}` : ''

  interface RawCorridorStats {
    corridor_id: string
    corridor_name: string
    free_flow_speed: number | null
    daytime_avg_speed: number | null
    peak_avg_speed: number | null
    peak_min_speed: number | null
    night_avg_speed: number | null
    overall_avg_speed: number | null
    sample_count: number
  }

  const corridorRows = db.prepare(`
    SELECT
      c.id AS corridor_id,
      c.name AS corridor_name,
      ROUND(AVG(t.free_flow_speed), 1) AS free_flow_speed,
      ROUND(AVG(CASE WHEN ${DAYTIME_EXPR} THEN t.current_speed END), 1) AS daytime_avg_speed,
      ROUND(AVG(CASE WHEN ${PEAK_EXPR} THEN t.current_speed END), 1) AS peak_avg_speed,
      ROUND(MIN(CASE WHEN ${PEAK_EXPR} THEN t.current_speed END), 1) AS peak_min_speed,
      ROUND(AVG(CASE WHEN ${NIGHT_EXPR} THEN t.current_speed END), 1) AS night_avg_speed,
      ROUND(AVG(t.current_speed), 1) AS overall_avg_speed,
      COUNT(t.id) AS sample_count
    FROM corridors c
    LEFT JOIN traffic_logs t ON t.corridor_id = c.id ${corridorWhere ? 'AND ' + dateConditions.join(' AND ') : ''}
    GROUP BY c.id, c.name
    ORDER BY (AVG(CASE WHEN ${DAYTIME_EXPR} THEN t.current_speed END) / NULLIF(AVG(t.free_flow_speed), 0)) ASC
  `).all(...dateParams) as unknown as RawCorridorStats[]

  const byCorridor = corridorRows.map((r) => {
    const ff = observedMaxMap.get(r.corridor_id) ?? r.free_flow_speed
    return {
      ...r,
      free_flow_speed: ff,
      daytime_delay_pct: calcDelayPct(r.daytime_avg_speed, ff),
      peak_delay_pct: calcDelayPct(r.peak_avg_speed, ff),
      night_delay_pct: calcDelayPct(r.night_avg_speed, ff),
    }
  })
  byCorridor.sort((a, b) => {
    const ratioA = a.daytime_avg_speed != null && a.free_flow_speed ? a.daytime_avg_speed / a.free_flow_speed : 999
    const ratioB = b.daytime_avg_speed != null && b.free_flow_speed ? b.daytime_avg_speed / b.free_flow_speed : 999
    return ratioA - ratioB
  })

  res.json({
    granularity,
    corridorId: corridorId ?? 'all',
    meta: metaRow,
    series,
    byCorridor,
  })
})

// 7. Period A vs. Period B Comparison (e.g., Before vs. After Road Reconstruction)
app.get('/api/analytics/compare-periods', (req, res) => {
  const periodAFrom = typeof req.query.periodAFrom === 'string' ? req.query.periodAFrom : ''
  const periodATo = typeof req.query.periodATo === 'string' ? req.query.periodATo : ''
  const periodBFrom = typeof req.query.periodBFrom === 'string' ? req.query.periodBFrom : ''
  const periodBTo = typeof req.query.periodBTo === 'string' ? req.query.periodBTo : ''
  const corridorId = typeof req.query.corridorId === 'string' && req.query.corridorId !== 'all' ? req.query.corridorId : null
  const excludeRain = req.query.excludeRain === 'true'
  const observedMaxMap = getObservedMaxMap()

  if (!periodAFrom || !periodATo || !periodBFrom || !periodBTo) {
    res.status(400).json({ error: 'periodAFrom, periodATo, periodBFrom, and periodBTo are required' })
    return
  }

  interface PeriodAggRow {
    corridor_id: string
    corridor_name: string
    free_flow_speed: number | null
    daytime_avg_speed: number | null
    peak_avg_speed: number | null
    peak_min_speed: number | null
    night_avg_speed: number | null
    overall_avg_speed: number | null
    sample_count: number
  }

  function queryPeriodByCorridor(from: string, to: string): Map<string, PeriodAggRow> {
    const filters = ['substr(t.timestamp, 1, 10) >= ?', 'substr(t.timestamp, 1, 10) <= ?']
    const params: string[] = [from, to]

    if (corridorId) {
      filters.push('c.id = ?')
      params.push(corridorId)
    }
    if (excludeRain) {
      filters.push('COALESCE(w.rain_mm, 0) < 0.5')
    }

    const rows = db.prepare(`
      SELECT
        c.id AS corridor_id,
        c.name AS corridor_name,
        ROUND(AVG(t.free_flow_speed), 1) AS free_flow_speed,
        ROUND(AVG(CASE WHEN ${DAYTIME_EXPR} THEN t.current_speed END), 1) AS daytime_avg_speed,
        ROUND(AVG(CASE WHEN ${PEAK_EXPR} THEN t.current_speed END), 1) AS peak_avg_speed,
        ROUND(MIN(CASE WHEN ${PEAK_EXPR} THEN t.current_speed END), 1) AS peak_min_speed,
        ROUND(AVG(CASE WHEN ${NIGHT_EXPR} THEN t.current_speed END), 1) AS night_avg_speed,
        ROUND(AVG(t.current_speed), 1) AS overall_avg_speed,
        COUNT(t.id) AS sample_count
      FROM corridors c
      LEFT JOIN traffic_logs t ON t.corridor_id = c.id
      LEFT JOIN weather_logs w ON w.timestamp = t.timestamp
      WHERE ${filters.join(' AND ')}
      GROUP BY c.id, c.name
    `).all(...params) as unknown as PeriodAggRow[]

    return new Map(rows.map((r) => [r.corridor_id, r]))
  }

  const allCorridors = (corridorId
    ? db.prepare('SELECT id, name FROM corridors WHERE id = ? ORDER BY name ASC').all(corridorId)
    : db.prepare('SELECT id, name FROM corridors ORDER BY name ASC').all()) as Array<{ id: string; name: string }>

  const mapA = queryPeriodByCorridor(periodAFrom, periodATo)
  const mapB = queryPeriodByCorridor(periodBFrom, periodBTo)

  const corridorsComparison = allCorridors.map((c) => {
    const a = mapA.get(c.id)
    const b = mapB.get(c.id)
    const rawFreeFlow = b?.free_flow_speed ?? a?.free_flow_speed ?? null
    const freeFlow = observedMaxMap.get(c.id) ?? rawFreeFlow

    const daytimeA = a?.daytime_avg_speed ?? null
    const daytimeB = b?.daytime_avg_speed ?? null
    const peakA = a?.peak_avg_speed ?? null
    const peakB = b?.peak_avg_speed ?? null
    const nightA = a?.night_avg_speed ?? null
    const nightB = b?.night_avg_speed ?? null

    return {
      corridor_id: c.id,
      corridor_name: c.name,
      free_flow_speed: freeFlow,
      periodA: {
        daytime_avg: daytimeA,
        peak_avg: peakA,
        peak_min: a?.peak_min_speed ?? null,
        night_avg: nightA,
        samples: a?.sample_count ?? 0,
      },
      periodB: {
        daytime_avg: daytimeB,
        peak_avg: peakB,
        peak_min: b?.peak_min_speed ?? null,
        night_avg: nightB,
        samples: b?.sample_count ?? 0,
      },
      delta: {
        daytime_kmh: daytimeA != null && daytimeB != null ? Number((daytimeB - daytimeA).toFixed(1)) : null,
        daytime_pct: calcDeltaPct(daytimeA, daytimeB),
        peak_kmh: peakA != null && peakB != null ? Number((peakB - peakA).toFixed(1)) : null,
        peak_pct: calcDeltaPct(peakA, peakB),
        night_kmh: nightA != null && nightB != null ? Number((nightB - nightA).toFixed(1)) : null,
        night_pct: calcDeltaPct(nightA, nightB),
      },
    }
  })

  // Sort by biggest absolute daytime change first
  corridorsComparison.sort((x, y) => Math.abs(y.delta.daytime_pct ?? 0) - Math.abs(x.delta.daytime_pct ?? 0))

  // Compute aggregate summary across selected corridors
  function avgNonNull(vals: Array<number | null>): number | null {
    const valid = vals.filter((v): v is number => v != null)
    if (valid.length === 0) return null
    return Number((valid.reduce((s, v) => s + v, 0) / valid.length).toFixed(1))
  }

  const sumDayA = avgNonNull(corridorsComparison.map((r) => r.periodA.daytime_avg))
  const sumDayB = avgNonNull(corridorsComparison.map((r) => r.periodB.daytime_avg))
  const sumPeakA = avgNonNull(corridorsComparison.map((r) => r.periodA.peak_avg))
  const sumPeakB = avgNonNull(corridorsComparison.map((r) => r.periodB.peak_avg))
  const sumNightA = avgNonNull(corridorsComparison.map((r) => r.periodA.night_avg))
  const sumNightB = avgNonNull(corridorsComparison.map((r) => r.periodB.night_avg))

  res.json({
    periodA: { from: periodAFrom, to: periodATo },
    periodB: { from: periodBFrom, to: periodBTo },
    excludeRain,
    corridorId: corridorId ?? 'all',
    summary: {
      daytime_a: sumDayA,
      daytime_b: sumDayB,
      daytime_delta_kmh: sumDayA != null && sumDayB != null ? Number((sumDayB - sumDayA).toFixed(1)) : null,
      daytime_delta_pct: calcDeltaPct(sumDayA, sumDayB),
      peak_a: sumPeakA,
      peak_b: sumPeakB,
      peak_delta_kmh: sumPeakA != null && sumPeakB != null ? Number((sumPeakB - sumPeakA).toFixed(1)) : null,
      peak_delta_pct: calcDeltaPct(sumPeakA, sumPeakB),
      night_a: sumNightA,
      night_b: sumNightB,
      night_delta_kmh: sumNightA != null && sumNightB != null ? Number((sumNightB - sumNightA).toFixed(1)) : null,
      night_delta_pct: calcDeltaPct(sumNightA, sumNightB),
    },
    corridors: corridorsComparison,
  })
})

app.get('/api/bus/line-3', (req, res) => {
  const isReturn = req.query.dir === 'return'
  const busLinePath = path.resolve(
    __dirname,
    isReturn ? '../data/bus-line-3-return.json' : '../data/bus-line-3.json',
  )
  if (!fs.existsSync(busLinePath)) {
    res.status(404).json({ error: 'Bus line 3 data not found' })
    return
  }
  try {
    const data = JSON.parse(fs.readFileSync(busLinePath, 'utf-8'))
    res.json(data)
  } catch {
    res.status(500).json({ error: 'Failed to parse bus line 3 data' })
  }
})

app.post('/api/bus/line-3/signals', (req, res) => {
  const isReturn = req.query.dir === 'return' || req.body?.dir === 'return'
  const busLinePath = path.resolve(
    __dirname,
    isReturn ? '../data/bus-line-3-return.json' : '../data/bus-line-3.json',
  )
  if (!fs.existsSync(busLinePath)) {
    res.status(404).json({ error: 'Bus line 3 data not found' })
    return
  }
  const incoming = req.body?.trafficLights
  if (!Array.isArray(incoming)) {
    res.status(400).json({ error: 'trafficLights array is required' })
    return
  }
  try {
    const data = JSON.parse(fs.readFileSync(busLinePath, 'utf-8')) as Record<string, unknown>
    const sanitized = incoming
      .filter(
        (l): l is { id: string; name: string; lat: number; lon: number; distFromStartM: number; delaySec?: number } =>
          Boolean(l) &&
          typeof l.lat === 'number' &&
          typeof l.lon === 'number' &&
          typeof l.distFromStartM === 'number',
      )
      .sort((a, b) => a.distFromStartM - b.distFromStartM)
      .map((l, idx) => ({
        id: l.id || `signal-${idx + 1}`,
        name: l.name || `Signal #${idx + 1}`,
        lat: Number(l.lat.toFixed(6)),
        lon: Number(l.lon.toFixed(6)),
        distFromStartM: Math.round(l.distFromStartM),
        ...(typeof l.delaySec === 'number' && l.delaySec >= 0 ? { delaySec: Math.round(l.delaySec) } : {}),
      }))

    data.trafficLights = sanitized
    data.signalizedIntersections = sanitized.length
    fs.writeFileSync(busLinePath, JSON.stringify(data, null, 2), 'utf-8')
    res.json({ ok: true, count: sanitized.length })
  } catch {
    res.status(500).json({ error: 'Failed to save default traffic lights' })
  }
})

// Serve built Vite frontend in production (for single-service Hetzner deployment)
const distPath = path.resolve(__dirname, '../dist')
if (fs.existsSync(path.join(distPath, 'index.html'))) {
  app.use(express.static(distPath))
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) {
      next()
      return
    }
    res.sendFile(path.join(distPath, 'index.html'))
  })
}

app.listen(PORT, () => {
  console.log(`[SERVER] Batumi Traffic backend running at http://localhost:${PORT}`)
  if ((process.env.ENABLE_COLLECTOR ?? 'false').toLowerCase() === 'true') {
    startScheduledCollector()
  }
})
