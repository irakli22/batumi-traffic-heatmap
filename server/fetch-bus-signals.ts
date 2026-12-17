import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

type LatLon = [number, number]

interface OsmNode {
  type: 'node'
  id: number
  lat: number
  lon: number
  tags?: Record<string, string>
}

interface BusLineJson {
  id: string
  ref: string
  name: string
  totalLengthM: number
  coordinates: LatLon[]
  stops: Array<{ id: string; name: string; lat: number; lon: number; distFromStartM: number }>
  signalizedIntersections: number
  trafficLights?: Array<{ id: string; name: string; lat: number; lon: number; distFromStartM: number }>
}

const OVERPASS_ENDPOINTS = [
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass-api.de/api/interpreter',
]

function haversineM(a: LatLon, b: LatLon): number {
  const R = 6371000
  const toRad = (deg: number) => (deg * Math.PI) / 180
  const dLat = toRad(b[0] - a[0])
  const dLon = toRad(b[1] - a[1])
  const lat1 = toRad(a[0])
  const lat2 = toRad(b[0])
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(h))
}

function projectPointOntoPolyline(
  point: LatLon,
  polyline: LatLon[],
): { lat: number; lon: number; distFromStartM: number; distToRouteM: number } {
  const cosLat = Math.cos((point[0] * Math.PI) / 180)
  let bestDist = Infinity
  let bestLat = polyline[0][0]
  let bestLon = polyline[0][1]
  let bestDistFromStart = 0
  let cumDist = 0

  for (let i = 0; i < polyline.length - 1; i++) {
    const a = polyline[i]
    const b = polyline[i + 1]
    const segLen = haversineM(a, b)

    const ax = a[1] * cosLat
    const ay = a[0]
    const bx = b[1] * cosLat
    const by = b[0]
    const px = point[1] * cosLat
    const py = point[0]

    const dx = bx - ax
    const dy = by - ay
    const lenSq = dx * dx + dy * dy
    let t = lenSq > 0 ? ((px - ax) * dx + (py - ay) * dy) / lenSq : 0
    t = Math.max(0, Math.min(1, t))

    const projLat = a[0] + t * (b[0] - a[0])
    const projLon = a[1] + t * (b[1] - a[1])
    const d = haversineM(point, [projLat, projLon])

    if (d < bestDist) {
      bestDist = d
      bestLat = projLat
      bestLon = projLon
      bestDistFromStart = cumDist + segLen * t
    }
    cumDist += segLen
  }

  return {
    lat: Number(bestLat.toFixed(6)),
    lon: Number(bestLon.toFixed(6)),
    distFromStartM: Math.round(bestDistFromStart),
    distToRouteM: bestDist,
  }
}

function pointAtDistance(polyline: LatLon[], targetM: number): LatLon {
  let cumDist = 0
  for (let i = 0; i < polyline.length - 1; i++) {
    const a = polyline[i]
    const b = polyline[i + 1]
    const segLen = haversineM(a, b)
    if (cumDist + segLen >= targetM && segLen > 0) {
      const t = (targetM - cumDist) / segLen
      return [
        Number((a[0] + t * (b[0] - a[0])).toFixed(6)),
        Number((a[1] + t * (b[1] - a[1])).toFixed(6)),
      ]
    }
    cumDist += segLen
  }
  return polyline[polyline.length - 1]
}

async function fetchOsmSignals(): Promise<OsmNode[]> {
  const query = `[out:json][timeout:25];node["highway"="traffic_signals"](41.615,41.595,41.655,41.665);out body;`
  for (const url of OVERPASS_ENDPOINTS) {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 25000)
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'User-Agent': 'batumi-traffic-heatmap/1.0',
          'Accept': 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        },
        body: `data=${encodeURIComponent(query)}`,
        signal: controller.signal,
      })
      clearTimeout(timer)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = (await res.json()) as { elements?: OsmNode[] }
      if (data.elements && data.elements.length > 0) {
        return data.elements
      }
    } catch (err) {
      console.warn(`[fetch-bus-signals] ${url} failed:`, err instanceof Error ? err.message : err)
    }
  }
  return []
}

async function main() {
  const jsonPath = path.resolve(__dirname, '../data/bus-line-3.json')
  const busLine = JSON.parse(fs.readFileSync(jsonPath, 'utf-8')) as BusLineJson

  const osmSignals = await fetchOsmSignals()
  let trafficLights: Array<{ id: string; name: string; lat: number; lon: number; distFromStartM: number }> = []

  if (osmSignals.length > 0) {
    const projected = osmSignals
      .map((n, idx) => {
        const proj = projectPointOntoPolyline([n.lat, n.lon], busLine.coordinates)
        return {
          name: n.tags?.name || `Traffic Light ${idx + 1}`,
          lat: proj.lat,
          lon: proj.lon,
          distFromStartM: proj.distFromStartM,
          distToRouteM: proj.distToRouteM,
        }
      })
      .filter((s) => s.distToRouteM <= 45)
      .sort((a, b) => a.distFromStartM - b.distFromStartM)

    for (const s of projected) {
      const prev = trafficLights[trafficLights.length - 1]
      if (prev && Math.abs(s.distFromStartM - prev.distFromStartM) < 100) continue
      trafficLights.push({
        id: `signal-${trafficLights.length + 1}`,
        name: `Signal #${trafficLights.length + 1}`,
        lat: s.lat,
        lon: s.lon,
        distFromStartM: s.distFromStartM,
      })
    }
  }

  // Fallback to 10 evenly spaced signalized intersections if Overpass timed out or returned < 3
  if (trafficLights.length < 3) {
    console.warn('[fetch-bus-signals] Using 10 evenly spaced intersections fallback.')
    trafficLights = []
    const count = 10
    for (let i = 1; i <= count; i++) {
      const distM = Math.round((busLine.totalLengthM * i) / (count + 1))
      const [lat, lon] = pointAtDistance(busLine.coordinates, distM)
      trafficLights.push({
        id: `signal-${i}`,
        name: `Intersection #${i}`,
        lat,
        lon,
        distFromStartM: distM,
      })
    }
  }

  busLine.trafficLights = trafficLights
  busLine.signalizedIntersections = trafficLights.length
  fs.writeFileSync(jsonPath, JSON.stringify(busLine, null, 2), 'utf-8')
  console.log(`[fetch-bus-signals] Saved ${trafficLights.length} traffic lights to data/bus-line-3.json`)
}

main().catch((err) => {
  console.error('[fetch-bus-signals] Error:', err)
  process.exit(1)
})
