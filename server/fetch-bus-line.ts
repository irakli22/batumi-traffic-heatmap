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

interface OsmWay {
  type: 'way'
  id: number
  nodes: number[]
  tags?: Record<string, string>
}

interface OsmRelationMember {
  type: 'node' | 'way' | 'relation'
  ref: number
  role: string
}

interface OsmRelation {
  type: 'relation'
  id: number
  members: OsmRelationMember[]
  tags?: Record<string, string>
}

type OsmElement = OsmNode | OsmWay | OsmRelation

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
  if (polyline.length === 0) {
    return { lat: point[0], lon: point[1], distFromStartM: 0, distToRouteM: Infinity }
  }
  if (polyline.length === 1) {
    return {
      lat: polyline[0][0],
      lon: polyline[0][1],
      distFromStartM: 0,
      distToRouteM: haversineM(point, polyline[0]),
    }
  }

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

async function fetchRelationFull(relationId: number): Promise<{ elements: OsmElement[] }> {
  const url = `https://api.openstreetmap.org/api/0.6/relation/${relationId}/full.json`
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'batumi-traffic-heatmap/1.0',
      'Accept': 'application/json',
    },
  })
  if (!res.ok) {
    throw new Error(`${url} returned HTTP ${res.status}`)
  }
  const data = (await res.json()) as { elements?: OsmElement[] }
  if (!data.elements || data.elements.length === 0) {
    throw new Error(`${url} returned 0 elements`)
  }
  return { elements: data.elements }
}

async function queryOverpass(query: string): Promise<{ elements: OsmElement[] }> {
  let lastError: unknown
  for (const url of OVERPASS_ENDPOINTS) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'User-Agent': 'batumi-traffic-heatmap/1.0',
          'Accept': 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        },
        body: `data=${encodeURIComponent(query)}`,
      })
      if (!res.ok) {
        throw new Error(`${url} returned HTTP ${res.status}`)
      }
      const data = (await res.json()) as { elements?: OsmElement[] }
      if (!data.elements || data.elements.length === 0) {
        throw new Error(`${url} returned 0 elements`)
      }
      return { elements: data.elements }
    } catch (err) {
      lastError = err
      console.warn(`[fetch-bus-line] Endpoint failed (${url}):`, err instanceof Error ? err.message : err)
    }
  }
  throw lastError instanceof Error ? lastError : new Error('All Overpass endpoints failed')
}

function stitchWayMembers(relation: OsmRelation, wayMap: Map<number, OsmWay>, nodeMap: Map<number, OsmNode>): LatLon[] {
  const wayArrays: number[][] = []
  for (const m of relation.members) {
    if (m.type === 'way') {
      const w = wayMap.get(m.ref)
      if (w && w.nodes.length > 0) {
        wayArrays.push([...w.nodes])
      }
    }
  }
  if (wayArrays.length === 0) return []

  // Determine orientation of first way using second way if available
  const stitchedIds: number[] = []
  if (wayArrays.length >= 2) {
    const first = wayArrays[0]
    const second = wayArrays[1]
    const fStart = first[0]
    const fEnd = first[first.length - 1]
    const sStart = second[0]
    const sEnd = second[second.length - 1]
    if (fStart === sStart || fStart === sEnd) {
      first.reverse()
    } else if (fEnd !== sStart && fEnd !== sEnd) {
      // Check geographic distance if node IDs don't match directly
      const nFStart = nodeMap.get(fStart)
      const nFEnd = nodeMap.get(fEnd)
      const nSStart = nodeMap.get(sStart)
      const nSEnd = nodeMap.get(sEnd)
      if (nFStart && nFEnd && nSStart && nSEnd) {
        const dEnd = Math.min(
          haversineM([nFEnd.lat, nFEnd.lon], [nSStart.lat, nSStart.lon]),
          haversineM([nFEnd.lat, nFEnd.lon], [nSEnd.lat, nSEnd.lon]),
        )
        const dStart = Math.min(
          haversineM([nFStart.lat, nFStart.lon], [nSStart.lat, nSStart.lon]),
          haversineM([nFStart.lat, nFStart.lon], [nSEnd.lat, nSEnd.lon]),
        )
        if (dStart < dEnd) first.reverse()
      }
    }
  }
  stitchedIds.push(...wayArrays[0])

  for (let i = 1; i < wayArrays.length; i++) {
    const way = wayArrays[i]
    const prevEndId = stitchedIds[stitchedIds.length - 1]
    const wStart = way[0]
    const wEnd = way[way.length - 1]

    if (wStart === prevEndId) {
      stitchedIds.push(...way.slice(1))
    } else if (wEnd === prevEndId) {
      way.reverse()
      stitchedIds.push(...way.slice(1))
    } else {
      // Fallback: orient by closer endpoint to prevEndId
      const prevNode = nodeMap.get(prevEndId)
      const nStart = nodeMap.get(wStart)
      const nEnd = nodeMap.get(wEnd)
      if (prevNode && nStart && nEnd) {
        const dStart = haversineM([prevNode.lat, prevNode.lon], [nStart.lat, nStart.lon])
        const dEnd = haversineM([prevNode.lat, prevNode.lon], [nEnd.lat, nEnd.lon])
        if (dEnd < dStart) {
          way.reverse()
        }
      }
      stitchedIds.push(...way)
    }
  }

  const coords: LatLon[] = []
  for (const nid of stitchedIds) {
    const n = nodeMap.get(nid)
    if (!n) continue
    const prev = coords[coords.length - 1]
    if (!prev || prev[0] !== n.lat || prev[1] !== n.lon) {
      coords.push([Number(n.lat.toFixed(6)), Number(n.lon.toFixed(6))])
    }
  }
  return coords
}

async function main() {
  const isReturn = process.argv.includes('--return')
  const relationId = isReturn ? 14554635 : 7779686

  let elements: OsmElement[]
  if (isReturn) {
    console.log(`[fetch-bus-line] Fetching OSM relation ${relationId} (return direction) via OSM API...`)
    ;({ elements } = await fetchRelationFull(relationId))
  } else {
    const query = `
[out:json][timeout:30];
(
  relation(7779686);
  node["highway"="bus_stop"](41.60,41.58,41.68,41.70);
);
out body;
>;
out skel qt;
`
    console.log('[fetch-bus-line] Querying Overpass for Batumi Bus Line 3 (relation 7779686)...')
    ;({ elements } = await queryOverpass(query))
  }

  const nodeMap = new Map<number, OsmNode>()
  const wayMap = new Map<number, OsmWay>()
  let relation: OsmRelation | undefined

  for (const el of elements) {
    if (el.type === 'node') {
      nodeMap.set(el.id, el)
    } else if (el.type === 'way') {
      wayMap.set(el.id, el)
    } else if (el.type === 'relation' && el.id === relationId) {
      relation = el
    }
  }

  if (!relation) {
    throw new Error(`Relation ${relationId} not found in response`)
  }

  const coordinates = stitchWayMembers(relation, wayMap, nodeMap)
  if (coordinates.length < 10) {
    throw new Error(`Stitched polyline too short (${coordinates.length} points)`)
  }

  let totalLengthM = 0
  for (let i = 0; i < coordinates.length - 1; i++) {
    totalLengthM += haversineM(coordinates[i], coordinates[i + 1])
  }
  totalLengthM = Math.round(totalLengthM)

  // Collect stops from relation members first
  const candidateNodes: OsmNode[] = []
  const seenNodeIds = new Set<number>()

  for (const m of relation.members) {
    if (m.type === 'node' && (m.role.includes('stop') || m.role.includes('platform') || m.role === '')) {
      const n = nodeMap.get(m.ref)
      if (n && !seenNodeIds.has(n.id)) {
        seenNodeIds.add(n.id)
        candidateNodes.push(n)
      }
    }
  }

  // If relation has few stop members, supplement with nearby highway=bus_stop nodes within 45m
  if (candidateNodes.length < 5) {
    for (const n of nodeMap.values()) {
      if (seenNodeIds.has(n.id)) continue
      if (n.tags?.highway === 'bus_stop' || n.tags?.public_transport === 'platform') {
        const proj = projectPointOntoPolyline([n.lat, n.lon], coordinates)
        if (proj.distToRouteM <= 45) {
          seenNodeIds.add(n.id)
          candidateNodes.push(n)
        }
      }
    }
  }

  const projectedStops = candidateNodes
    .map((n, idx) => {
      const proj = projectPointOntoPolyline([n.lat, n.lon], coordinates)
      const name =
        n.tags?.name ||
        n.tags?.['name:en'] ||
        n.tags?.['name:ka'] ||
        `Stop ${idx + 1}`
      return {
        name,
        lat: proj.lat,
        lon: proj.lon,
        distFromStartM: proj.distFromStartM,
        distToRouteM: proj.distToRouteM,
      }
    })
    .filter((s) => s.distToRouteM <= 60)
    .sort((a, b) => a.distFromStartM - b.distFromStartM)

  // Deduplicate stops closer than 80m along the route
  const dedupedStops: Array<{
    id: string
    name: string
    lat: number
    lon: number
    distFromStartM: number
  }> = []

  for (const s of projectedStops) {
    const prev = dedupedStops[dedupedStops.length - 1]
    if (prev && Math.abs(s.distFromStartM - prev.distFromStartM) < 80) {
      continue
    }
    dedupedStops.push({
      id: `stop-${dedupedStops.length + 1}`,
      name: s.name,
      lat: s.lat,
      lon: s.lon,
      distFromStartM: s.distFromStartM,
    })
  }

  let projectedTrafficLights: Array<{
    id: string
    name: string
    lat: number
    lon: number
    distFromStartM: number
    delaySec?: number
  }> | undefined

  if (isReturn) {
    const outboundPath = path.resolve(__dirname, '../data/bus-line-3.json')
    if (fs.existsSync(outboundPath)) {
      const outboundData = JSON.parse(fs.readFileSync(outboundPath, 'utf-8')) as {
        trafficLights?: Array<{
          id: string
          name: string
          lat: number
          lon: number
          distFromStartM: number
          delaySec?: number
        }>
      }
      const rawLights = outboundData.trafficLights ?? []
      const matched = rawLights
        .map((l) => {
          const proj = projectPointOntoPolyline([l.lat, l.lon], coordinates)
          return {
            light: l,
            distFromStartM: proj.distFromStartM,
            distToRouteM: proj.distToRouteM,
          }
        })
        .filter((m) => m.distToRouteM <= 45)
        .sort((a, b) => a.distFromStartM - b.distFromStartM)

      const dedupedLights: typeof rawLights = []
      for (const m of matched) {
        const prev = dedupedLights[dedupedLights.length - 1]
        if (prev && Math.abs(m.distFromStartM - prev.distFromStartM) < 60) {
          continue
        }
        dedupedLights.push({
          ...m.light,
          id: `signal-${dedupedLights.length + 1}`,
          distFromStartM: m.distFromStartM,
        })
      }
      projectedTrafficLights = dedupedLights
    }
  }

  const output = {
    id: isReturn ? 'line-3-return' : 'line-3',
    ref: '3',
    name: isReturn
      ? '№3: Kaczynski St – Apkhazeti St (Center)'
      : '№3: Apkhazeti St – Kaczynski St (Center)',
    totalLengthM,
    coordinates,
    stops: dedupedStops,
    signalizedIntersections: 10,
    ...(projectedTrafficLights ? { trafficLights: projectedTrafficLights } : {}),
  }

  const outPath = path.resolve(
    __dirname,
    isReturn ? '../data/bus-line-3-return.json' : '../data/bus-line-3.json',
  )
  fs.writeFileSync(outPath, JSON.stringify(output, null, 2), 'utf-8')
  console.log(
    `[fetch-bus-line] Saved ${outPath}: ${coordinates.length} coords, ${(totalLengthM / 1000).toFixed(2)} km, ${dedupedStops.length} stops${projectedTrafficLights ? `, ${projectedTrafficLights.length} lights` : ''}.`,
  )
}

main().catch((err) => {
  console.error('[fetch-bus-line] Error:', err)
  process.exit(1)
})
