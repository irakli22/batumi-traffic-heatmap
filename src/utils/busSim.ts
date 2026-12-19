import type {
  BusLaneSection,
  BusLaneType,
  BusSimulationResult,
  BusSpeedMode,
  BusStop,
  CorridorSnapshot,
  DoorToDoorTripResult,
  PassengerTripResult,
  TrafficLight,
} from '../types'

export type LatLon = [number, number]

export const BUS_LANE_BENCHMARKS: Record<
  BusLaneType,
  { label: string; shortLabel: string; cities: string; gainNote: string }
> = {
  painted: {
    label: 'Painted Only (Unenforced)',
    shortLabel: 'Painted',
    cities: 'Basic paint',
    gainNote: '+15% speed (cars encroach)',
  },
  enforced: {
    label: 'Camera-Enforced Bus Lane',
    shortLabel: 'Tbilisi / London',
    cities: 'Tbilisi, London, Paris',
    gainNote: '~85% free-flow speed',
  },
  brt: {
    label: 'Curb-Protected BRT Lane',
    shortLabel: 'BRT',
    cities: 'Istanbul, Bogotá',
    gainNote: '~95% free-flow speed',
  },
}

/**
 * Great-circle distance in meters between two [lat, lon] points.
 */
export function haversineM(a: LatLon, b: LatLon): number {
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

/**
 * Projects a [lat, lon] point onto the nearest segment of a polyline,
 * returning the snapped coordinate, distance from start (m), and perpendicular distance (m).
 */
export function projectPointOntoPolyline(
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

/**
 * Slices a polyline between startDistM and endDistM for rendering marked bus lane sections.
 */
export function slicePolylineByDistance(
  polyline: LatLon[],
  startDistM: number,
  endDistM: number,
): LatLon[] {
  const lo = Math.min(startDistM, endDistM)
  const hi = Math.max(startDistM, endDistM)
  if (polyline.length < 2 || hi <= lo) return []

  const result: LatLon[] = []
  let cumDist = 0

  for (let i = 0; i < polyline.length - 1; i++) {
    const a = polyline[i]
    const b = polyline[i + 1]
    const segLen = haversineM(a, b)
    const segStart = cumDist
    const segEnd = cumDist + segLen

    if (segEnd >= lo && segStart <= hi && segLen > 0) {
      const t0 = Math.max(0, (lo - segStart) / segLen)
      const t1 = Math.min(1, (hi - segStart) / segLen)
      if (result.length === 0) {
        result.push([a[0] + t0 * (b[0] - a[0]), a[1] + t0 * (b[1] - a[1])])
      }
      result.push([a[0] + t1 * (b[0] - a[0]), a[1] + t1 * (b[1] - a[1])])
    }
    cumDist = segEnd
  }

  return result
}

/**
 * Returns the [lat, lon] coordinate at a given distance (m) along a polyline.
 */
export function pointAtDistance(polyline: LatLon[], targetM: number): LatLon {
  if (polyline.length === 0) return [0, 0]
  if (targetM <= 0 || polyline.length === 1) return polyline[0]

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

/**
 * Computes total length (m) of a polyline.
 */
export function polylineLengthM(polyline: LatLon[]): number {
  let total = 0
  for (let i = 0; i < polyline.length - 1; i++) {
    total += haversineM(polyline[i], polyline[i + 1])
  }
  return total
}

/**
 * Replaces the section between startDistM and endDistM of `original` with `replacement`.
 */
export function spliceRouteSection(
  original: LatLon[],
  startDistM: number,
  endDistM: number,
  replacement: LatLon[],
): LatLon[] {
  const lo = Math.min(startDistM, endDistM)
  const hi = Math.max(startDistM, endDistM)
  const total = polylineLengthM(original)

  const prefix = lo > 1 ? slicePolylineByDistance(original, 0, lo) : []
  const suffix = hi < total - 1 ? slicePolylineByDistance(original, hi, total) : []
  const combined = [...prefix, ...replacement, ...suffix]

  const cleaned: LatLon[] = []
  for (const pt of combined) {
    const prev = cleaned[cleaned.length - 1]
    if (!prev || haversineM(prev, pt) >= 0.5) {
      cleaned.push(pt)
    }
  }
  return cleaned
}

/**
 * Samples evenly spaced points and clockwise CSS rotation angles (deg, 0° = East)
 * along a polyline for rendering directional route arrows.
 */
export function samplePolylineArrows(
  polyline: LatLon[],
  intervalM = 450,
): Array<{ lat: number; lon: number; angleDeg: number }> {
  if (polyline.length < 2 || intervalM <= 0) return []

  let totalLength = 0
  for (let i = 0; i < polyline.length - 1; i++) {
    totalLength += haversineM(polyline[i], polyline[i + 1])
  }
  const maxDist = totalLength - intervalM / 4
  if (maxDist <= intervalM / 2) return []

  const arrows: Array<{ lat: number; lon: number; angleDeg: number }> = []
  let nextSample = intervalM / 2
  let cumDist = 0

  for (let i = 0; i < polyline.length - 1; i++) {
    const a = polyline[i]
    const b = polyline[i + 1]
    const segLen = haversineM(a, b)
    if (segLen <= 0) continue

    while (nextSample <= cumDist + segLen && nextSample <= maxDist) {
      const t = (nextSample - cumDist) / segLen
      const lat = a[0] + t * (b[0] - a[0])
      const lon = a[1] + t * (b[1] - a[1])
      const dLat = b[0] - a[0]
      const dLon = (b[1] - a[1]) * Math.cos((lat * Math.PI) / 180)
      const angleDeg = Math.atan2(-dLat, dLon) * (180 / Math.PI)

      arrows.push({
        lat: Number(lat.toFixed(6)),
        lon: Number(lon.toFixed(6)),
        angleDeg: Number(angleDeg.toFixed(1)),
      })
      nextSample += intervalM
    }

    cumDist += segLen
  }

  return arrows
}

/**
 * Normalizes, filters (<40m), sorts, and merges overlapping or adjacent bus lane sections.
 */
export function mergeBusLaneSections(
  sections: BusLaneSection[],
  gapToleranceM = 40,
): BusLaneSection[] {
  const normalized = sections
    .map((s) => ({
      id: s.id,
      startDistM: Math.min(s.startDistM, s.endDistM),
      endDistM: Math.max(s.startDistM, s.endDistM),
    }))
    .filter((s) => s.endDistM - s.startDistM >= 40)
    .sort((a, b) => a.startDistM - b.startDistM)

  const merged: BusLaneSection[] = []
  for (const sec of normalized) {
    const prev = merged[merged.length - 1]
    if (prev && sec.startDistM <= prev.endDistM + gapToleranceM) {
      prev.endDistM = Math.max(prev.endDistM, sec.endDistM)
    } else {
      merged.push({ ...sec })
    }
  }
  return merged
}

function getNearestCorridorSpeeds(
  midpoint: LatLon,
  corridors: CorridorSnapshot[],
): { currentSpeed: number; freeFlowSpeed: number; matched: boolean } {
  let bestDist = Infinity
  let best: CorridorSnapshot | null = null

  for (const c of corridors) {
    const d = haversineM(midpoint, [c.lat, c.lon])
    if (d < bestDist) {
      bestDist = d
      best = c
    }
  }

  if (best && bestDist <= 600) {
    return {
      currentSpeed: Math.max(6, best.currentSpeed),
      freeFlowSpeed: Math.max(15, best.freeFlowSpeed),
      matched: true,
    }
  }

  return { currentSpeed: 22, freeFlowSpeed: 40, matched: false }
}

function getBaseSegmentSpeed(
  _currentSpeed: number,
  freeFlowSpeed: number,
  matched: boolean,
  speedMode: BusSpeedMode,
): number {
  if (speedMode === 'rush') {
    return matched ? Math.max(9, Math.min(16, freeFlowSpeed * 0.45)) : 14
  }
  if (speedMode === 'freeflow') {
    return matched ? Math.max(22, Math.min(34, freeFlowSpeed * 0.9)) : 30
  }
  // 'live' -> Average Daytime bus moving speed
  return matched ? Math.max(16, Math.min(25, freeFlowSpeed * 0.72)) : 22
}

function getBusLaneSegmentSpeed(
  baseSpeed: number,
  freeFlowSpeed: number,
  busLaneType: BusLaneType,
): number {
  if (busLaneType === 'painted') {
    return Math.min(freeFlowSpeed * 0.85, Math.max(baseSpeed, baseSpeed * 1.15))
  }
  if (busLaneType === 'brt') {
    return Math.max(baseSpeed, Math.min(freeFlowSpeed * 0.95, 45))
  }
  // 'enforced' (Tbilisi / London / Paris)
  return Math.max(baseSpeed, Math.min(freeFlowSpeed * 0.85, 38))
}

function isInBusLane(
  segMidDistM: number,
  fullRouteBusLane: boolean,
  busLaneSections: BusLaneSection[],
): boolean {
  if (fullRouteBusLane) return true
  for (const sec of busLaneSections) {
    const lo = Math.min(sec.startDistM, sec.endDistM)
    const hi = Math.max(sec.startDistM, sec.endDistM)
    if (segMidDistM >= lo && segMidDistM <= hi) return true
  }
  return false
}

/**
 * Simulates end-to-end bus route time using corridor speeds, partial/full bus lanes,
 * stop dwell, and per-intersection smart traffic light delays.
 */
export function computeBusSimulation(params: {
  coordinates: LatLon[]
  stops: BusStop[]
  corridors: CorridorSnapshot[]
  dwellSec?: number
  busLaneSections?: BusLaneSection[]
  busLaneType?: BusLaneType
  fullRouteBusLane?: boolean
  trafficLights?: TrafficLight[]
  signalizedIntersections?: number
  normalSignalSec?: number
  smartSignalSec?: number
  speedMode: BusSpeedMode
}): BusSimulationResult {
  const {
    coordinates,
    stops,
    corridors,
    dwellSec = 25,
    busLaneSections = [],
    busLaneType = 'enforced',
    fullRouteBusLane = false,
    trafficLights = [],
    signalizedIntersections = 10,
    normalSignalSec: customNormalSignalSec,
    smartSignalSec = 8,
    speedMode,
  } = params

  let totalLengthM = 0
  let busLaneLengthM = 0
  let drivingHours = 0

  for (let i = 0; i < coordinates.length - 1; i++) {
    const a = coordinates[i]
    const b = coordinates[i + 1]
    const segM = haversineM(a, b)
    if (segM <= 0) continue

    const segMidDistM = totalLengthM + segM / 2
    totalLengthM += segM

    const mid: LatLon = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
    const { currentSpeed, freeFlowSpeed, matched } = getNearestCorridorSpeeds(mid, corridors)
    const baseSpeed = getBaseSegmentSpeed(currentSpeed, freeFlowSpeed, matched, speedMode)

    const hasLane = isInBusLane(segMidDistM, fullRouteBusLane, busLaneSections)
    if (hasLane) busLaneLengthM += segM

    const segSpeedKmh = hasLane
      ? getBusLaneSegmentSpeed(baseSpeed, freeFlowSpeed, busLaneType)
      : baseSpeed

    drivingHours += (segM / 1000) / Math.max(5, segSpeedKmh)
  }

  const drivingTimeMin = drivingHours * 60
  let totalDwellSec = 0
  let reentryDelaySec = 0
  for (const s of stops) {
    totalDwellSec += s.dwellSec ?? dwellSec
    if (speedMode === 'rush' && !isInBusLane(s.distFromStartM, fullRouteBusLane, busLaneSections)) {
      reentryDelaySec += 5
    }
  }
  const dwellTimeMin = (totalDwellSec + reentryDelaySec) / 60

  const defaultNormalSec = speedMode === 'rush' ? 45 : speedMode === 'freeflow' ? 20 : 30
  const normalSignalSec = customNormalSignalSec ?? defaultNormalSec
  let signalDelaySec = 0
  if (trafficLights.length > 0) {
    for (const light of trafficLights) {
      signalDelaySec += light.smart ? smartSignalSec : (light.delaySec ?? normalSignalSec)
    }
  } else {
    signalDelaySec = signalizedIntersections * normalSignalSec
  }
  const signalDelayMin = signalDelaySec / 60
  const totalRouteTimeMin = drivingTimeMin + dwellTimeMin + signalDelayMin

  const totalLengthKm = totalLengthM / 1000
  const avgSpeedKmh = totalRouteTimeMin > 0 ? totalLengthKm / (totalRouteTimeMin / 60) : 0

  return {
    totalLengthKm: Number(totalLengthKm.toFixed(2)),
    busLaneLengthKm: Number((busLaneLengthM / 1000).toFixed(2)),
    drivingTimeMin: Number(drivingTimeMin.toFixed(1)),
    dwellTimeMin: Number(dwellTimeMin.toFixed(1)),
    signalDelayMin: Number(signalDelayMin.toFixed(1)),
    totalRouteTimeMin: Number(totalRouteTimeMin.toFixed(1)),
    avgSpeedKmh: Number(avgSpeedKmh.toFixed(1)),
    stopCount: stops.length,
  }
}

function findNearestStop(point: LatLon, stops: BusStop[]): { stop: BusStop; straightM: number } {
  let nearest = stops[0]
  let bestDist = Infinity
  for (const s of stops) {
    const d = haversineM(point, [s.lat, s.lon])
    if (d < bestDist) {
      bestDist = d
      nearest = s
    }
  }
  return { stop: nearest, straightM: bestDist }
}

/**
 * Calculates a full Start (A) -> End (B) door-to-door trip (Walk A + Bus Ride + Walk B).
 */
export function computeDoorToDoorTrip(params: {
  origin: LatLon
  destination: LatLon
  coordinates: LatLon[]
  stops: BusStop[]
  corridors: CorridorSnapshot[]
  dwellSec?: number
  busLaneSections?: BusLaneSection[]
  busLaneType?: BusLaneType
  fullRouteBusLane?: boolean
  trafficLights?: TrafficLight[]
  normalSignalSec?: number
  smartSignalSec?: number
  speedMode: BusSpeedMode
  walkSpeedKmh?: number
}): DoorToDoorTripResult | null {
  const {
    origin,
    destination,
    coordinates,
    stops,
    corridors,
    dwellSec = 25,
    busLaneSections = [],
    busLaneType = 'enforced',
    fullRouteBusLane = false,
    trafficLights = [],
    normalSignalSec: customNormalSignalSec,
    smartSignalSec = 8,
    speedMode,
    walkSpeedKmh = 4.8,
  } = params

  if (stops.length === 0) return null

  const { stop: boardStop, straightM: originStraight } = findNearestStop(origin, stops)
  const { stop: alightStop, straightM: destStraight } = findNearestStop(destination, stops)

  const walkOriginM = Math.round(originStraight * 1.28)
  const walkDestM = Math.round(destStraight * 1.28)
  const walkOriginMin = (walkOriginM / 1000 / walkSpeedKmh) * 60
  const walkDestMin = (walkDestM / 1000 / walkSpeedKmh) * 60

  const loDist = Math.min(boardStop.distFromStartM, alightStop.distFromStartM)
  const hiDist = Math.max(boardStop.distFromStartM, alightStop.distFromStartM)
  const busRideM = Math.round(hiDist - loDist)

  let drivingHours = 0
  let cumDist = 0
  for (let i = 0; i < coordinates.length - 1; i++) {
    const a = coordinates[i]
    const b = coordinates[i + 1]
    const segM = haversineM(a, b)
    if (segM <= 0) continue

    const segStart = cumDist
    const segEnd = cumDist + segM
    cumDist = segEnd

    const overlapStart = Math.max(segStart, loDist)
    const overlapEnd = Math.min(segEnd, hiDist)
    if (overlapEnd <= overlapStart) continue

    const overlapM = overlapEnd - overlapStart
    const segMidDistM = (overlapStart + overlapEnd) / 2
    const mid: LatLon = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
    const { currentSpeed, freeFlowSpeed, matched } = getNearestCorridorSpeeds(mid, corridors)
    const baseSpeed = getBaseSegmentSpeed(currentSpeed, freeFlowSpeed, matched, speedMode)

    const hasLane = isInBusLane(segMidDistM, fullRouteBusLane, busLaneSections)
    const segSpeedKmh = hasLane
      ? getBusLaneSegmentSpeed(baseSpeed, freeFlowSpeed, busLaneType)
      : baseSpeed

    drivingHours += (overlapM / 1000) / Math.max(5, segSpeedKmh)
  }

  const passedStops = stops.filter(
    (s) => s.distFromStartM > loDist && s.distFromStartM < hiDist,
  )
  const stopsPassed = passedStops.length
  let totalDwellSec = 0
  let reentryDelaySec = 0
  for (const s of passedStops) {
    totalDwellSec += s.dwellSec ?? dwellSec
    if (speedMode === 'rush' && !isInBusLane(s.distFromStartM, fullRouteBusLane, busLaneSections)) {
      reentryDelaySec += 5
    }
  }
  const dwellMin = (totalDwellSec + reentryDelaySec) / 60

  const defaultNormalSec = speedMode === 'rush' ? 45 : speedMode === 'freeflow' ? 20 : 30
  const normalSignalSec = customNormalSignalSec ?? defaultNormalSec
  let signalSec = 0
  for (const light of trafficLights) {
    if (light.distFromStartM >= loDist && light.distFromStartM <= hiDist) {
      signalSec += light.smart ? smartSignalSec : (light.delaySec ?? normalSignalSec)
    }
  }
  const busRideMin = drivingHours * 60 + dwellMin + signalSec / 60
  const totalWalkMin = walkOriginMin + walkDestMin
  const totalTripMin = totalWalkMin + busRideMin

  return {
    boardStop,
    alightStop,
    walkOriginM,
    walkOriginMin: Number(walkOriginMin.toFixed(1)),
    busRideM,
    busRideMin: Number(busRideMin.toFixed(1)),
    walkDestM,
    walkDestMin: Number(walkDestMin.toFixed(1)),
    totalWalkMin: Number(totalWalkMin.toFixed(1)),
    totalTripMin: Number(totalTripMin.toFixed(1)),
    stopsPassed,
  }
}

/**
 * Legacy single-origin helper (kept for compatibility).
 */
export function computePassengerTrip(
  origin: LatLon,
  stops: BusStop[],
  totalLengthM: number,
  avgSpeedKmh: number,
  walkSpeedKmh = 4.8,
): PassengerTripResult | null {
  if (stops.length === 0) return null
  const { stop: nearest, straightM } = findNearestStop(origin, stops)
  const streetWalkM = Math.round(straightM * 1.28)
  const walkTimeMin = (streetWalkM / 1000 / walkSpeedKmh) * 60
  const remainingM = Math.max(0, totalLengthM - nearest.distFromStartM)
  const rideTimeToEndMin = (remainingM / 1000 / Math.max(5, avgSpeedKmh)) * 60

  return {
    nearestStop: nearest,
    straightWalkM: Math.round(straightM),
    streetWalkM,
    walkTimeMin: Number(walkTimeMin.toFixed(1)),
    rideTimeToEndMin: Number(rideTimeToEndMin.toFixed(1)),
    totalTripMin: Number((walkTimeMin + rideTimeMin).toFixed(1)),
  }
}

/**
 * Snaps a list of [lat, lon] waypoints to real streets using the public OSRM driving router.
 * Falls back gracefully to straight-line waypoints on any network or API error.
 */
export async function fetchOsrmRoute(waypoints: LatLon[]): Promise<LatLon[]> {
  if (waypoints.length < 2) return waypoints

  const coordStr = waypoints.map(([lat, lon]) => `${lon},${lat}`).join(';')
  const url = `https://router.project-osrm.org/route/v1/driving/${coordStr}?overview=full&geometries=geojson`

  try {
    const res = await fetch(url)
    if (!res.ok) return waypoints
    const data = (await res.json()) as {
      routes?: Array<{
        geometry?: {
          coordinates?: Array<[number, number]>
        }
      }>
    }
    const coords = data.routes?.[0]?.geometry?.coordinates
    if (!Array.isArray(coords) || coords.length < 2) return waypoints
    return coords.map(([lon, lat]) => [lat, lon] as LatLon)
  } catch {
    return waypoints
  }
}
