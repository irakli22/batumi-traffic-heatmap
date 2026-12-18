<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue'
import L from 'leaflet'
import type {
  BusLaneSection,
  BusLaneType,
  BusLineData,
  BusSpeedMode,
  BusStop,
  CorridorSnapshot,
  TrafficLight,
} from '../types'
import {
  BUS_LANE_BENCHMARKS,
  computeBusSimulation,
  computeDoorToDoorTrip,
  mergeBusLaneSections,
  pointAtDistance,
  projectPointOntoPolyline,
  samplePolylineArrows,
  slicePolylineByDistance,
  type LatLon,
} from '../utils/busSim'

const props = defineProps<{
  corridors: CorridorSnapshot[]
  timeLabel: string
  dateLabel: string
}>()

const emit = defineEmits<{
  (e: 'backToMap'): void
}>()

const mapContainer = ref<HTMLElement | null>(null)
let map: L.Map | null = null
let routeGlowLayer: L.Polyline | null = null
let routeMainLayer: L.Polyline | null = null
let busLaneLayerGroup: L.LayerGroup | null = null
let routeArrowsLayerGroup: L.LayerGroup | null = null
let lanePreviewLayer: L.Polyline | null = null
let circlesLayerGroup: L.LayerGroup | null = null
let stopsLayerGroup: L.LayerGroup | null = null
let signalsLayerGroup: L.LayerGroup | null = null
let userLayerGroup: L.LayerGroup | null = null

const loading = ref(true)
const error = ref<string | null>(null)

const busLine = ref<BusLineData | null>(null)
const direction = ref<'outbound' | 'return'>('outbound')
const stops = ref<BusStop[]>([])
const baselineStops = ref<BusStop[]>([])
const trafficLights = ref<TrafficLight[]>([])

// UI & Scenario controls
const clickMode = ref<'none' | 'pin-start' | 'pin-end' | 'add-stop' | 'mark-lane' | 'add-signal'>('none')

function toggleClickMode(mode: 'pin-start' | 'pin-end' | 'add-stop' | 'mark-lane' | 'add-signal') {
  pendingLaneStart.value = null
  const next = clickMode.value === mode ? 'none' : mode
  clickMode.value = next
  selectedLightId.value = null
  selectedStopId.value = null
}
const resultsTab = ref<'line' | 'trip'>('line')
const speedMode = ref<BusSpeedMode>('live')

const fullRouteBusLane = ref(false)
const busLaneType = ref<BusLaneType>('enforced')
const busLaneSections = ref<BusLaneSection[]>([])
const pendingLaneStart = ref<{ lat: number; lon: number; distM: number } | null>(null)

const dwellSec = ref(25)
const normalSignalSec = ref(30)
const smartSignalSec = ref(8)
const walkRadiusM = ref<0 | 300 | 500>(300)

const selectedStopId = ref<string | null>(null)
const selectedStop = computed<BusStop | null>(
  () => stops.value.find((s) => s.id === selectedStopId.value) ?? null,
)

function setSelectedStopName(name: string) {
  if (!selectedStopId.value) return
  stops.value = stops.value.map((s) => (s.id === selectedStopId.value ? { ...s, name } : s))
}

function setSelectedStopDwell(sec: number) {
  if (!selectedStopId.value) return
  stops.value = stops.value.map((s) => (s.id === selectedStopId.value ? { ...s, dwellSec: sec } : s))
}

function clearSelectedStopDwell() {
  if (!selectedStopId.value) return
  stops.value = stops.value.map((s) => {
    if (s.id !== selectedStopId.value) return s
    const { dwellSec: _removed, ...rest } = s
    return rest
  })
}

function removeSelectedStop() {
  if (!selectedStopId.value || stops.value.length <= 1) return
  stops.value = stops.value.filter((s) => s.id !== selectedStopId.value)
  selectedStopId.value = null
}

const selectedLightId = ref<string | null>(null)
const selectedLight = computed<TrafficLight | null>(
  () => trafficLights.value.find((l) => l.id === selectedLightId.value) ?? null,
)

function toggleSelectedLightSmart() {
  if (!selectedLightId.value) return
  trafficLights.value = trafficLights.value.map((l) =>
    l.id === selectedLightId.value ? { ...l, smart: !l.smart } : l,
  )
}

function setSelectedLightDelay(sec: number) {
  if (!selectedLightId.value) return
  trafficLights.value = trafficLights.value.map((l) =>
    l.id === selectedLightId.value ? { ...l, delaySec: sec } : l,
  )
}

function clearSelectedLightDelay() {
  if (!selectedLightId.value) return
  trafficLights.value = trafficLights.value.map((l) => {
    if (l.id !== selectedLightId.value) return l
    const { delaySec: _removed, ...rest } = l
    return rest
  })
}

function removeSelectedLight() {
  if (!selectedLightId.value) return
  trafficLights.value = trafficLights.value.filter((l) => l.id !== selectedLightId.value)
  selectedLightId.value = null
}

// Start (A) & End (B) coordinates
const originCoord = ref<LatLon>([41.6442, 41.6335])
const destCoord = ref<LatLon>([41.6295, 41.6085])
const originInput = ref('41.6442, 41.6335')
const destInput = ref('41.6295, 41.6085')
const coordError = ref<string | null>(null)

let customStopCounter = 1
let customLaneCounter = 1

const smartLightsCount = computed(() => trafficLights.value.filter((l) => l.smart).length)
const allSmartLights = computed(
  () => trafficLights.value.length > 0 && smartLightsCount.value === trafficLights.value.length,
)

const defaultDwellSec = computed(() => {
  if (speedMode.value === 'rush') return 30
  if (speedMode.value === 'freeflow') return 20
  return 25
})

const defaultNormalSignalSec = computed(() => {
  if (speedMode.value === 'rush') return 45
  if (speedMode.value === 'freeflow') return 20
  return 30
})

let skipNextDwellSync = false

watch(speedMode, () => {
  if (skipNextDwellSync) {
    skipNextDwellSync = false
    return
  }
  dwellSec.value = defaultDwellSec.value
  normalSignalSec.value = defaultNormalSignalSec.value
})

const baselineLights = computed<TrafficLight[]>(() =>
  trafficLights.value.map((l) => ({ ...l, smart: false })),
)

const baselineSim = computed(() => {
  if (!busLine.value) return null
  return computeBusSimulation({
    coordinates: busLine.value.coordinates,
    stops: baselineStops.value,
    corridors: props.corridors,
    dwellSec: defaultDwellSec.value,
    busLaneSections: [],
    busLaneType: busLaneType.value,
    fullRouteBusLane: false,
    trafficLights: baselineLights.value,
    signalizedIntersections: busLine.value.signalizedIntersections,
    normalSignalSec: defaultNormalSignalSec.value,
    smartSignalSec: smartSignalSec.value,
    speedMode: speedMode.value,
  })
})

const currentSim = computed(() => {
  if (!busLine.value) return null
  return computeBusSimulation({
    coordinates: busLine.value.coordinates,
    stops: stops.value,
    corridors: props.corridors,
    dwellSec: dwellSec.value,
    busLaneSections: busLaneSections.value,
    busLaneType: busLaneType.value,
    fullRouteBusLane: fullRouteBusLane.value,
    trafficLights: trafficLights.value,
    signalizedIntersections: busLine.value.signalizedIntersections,
    normalSignalSec: normalSignalSec.value,
    smartSignalSec: smartSignalSec.value,
    speedMode: speedMode.value,
  })
})

const routeDeltaMin = computed(() => {
  if (!baselineSim.value || !currentSim.value) return 0
  return Number((currentSim.value.totalRouteTimeMin - baselineSim.value.totalRouteTimeMin).toFixed(1))
})

const routeDeltaPct = computed(() => {
  if (!baselineSim.value || baselineSim.value.totalRouteTimeMin <= 0) return 0
  return Math.round((routeDeltaMin.value / baselineSim.value.totalRouteTimeMin) * 100)
})

const driveDeltaMin = computed(() => {
  if (!baselineSim.value || !currentSim.value) return 0
  return Number((currentSim.value.drivingTimeMin - baselineSim.value.drivingTimeMin).toFixed(1))
})

const stopsDeltaMin = computed(() => {
  if (!baselineSim.value || !currentSim.value) return 0
  return Number((currentSim.value.dwellTimeMin - baselineSim.value.dwellTimeMin).toFixed(1))
})

const signalsDeltaMin = computed(() => {
  if (!baselineSim.value || !currentSim.value) return 0
  return Number((currentSim.value.signalDelayMin - baselineSim.value.signalDelayMin).toFixed(1))
})

const minSavedPerKm = computed(() => {
  if (!currentSim.value || currentSim.value.busLaneLengthKm <= 0 || routeDeltaMin.value >= 0) return null
  return Number((Math.abs(routeDeltaMin.value) / currentSim.value.busLaneLengthKm).toFixed(1))
})

const baselineTrip = computed(() => {
  if (!busLine.value) return null
  return computeDoorToDoorTrip({
    origin: originCoord.value,
    destination: destCoord.value,
    coordinates: busLine.value.coordinates,
    stops: baselineStops.value,
    corridors: props.corridors,
    dwellSec: defaultDwellSec.value,
    busLaneSections: [],
    busLaneType: busLaneType.value,
    fullRouteBusLane: false,
    trafficLights: baselineLights.value,
    normalSignalSec: defaultNormalSignalSec.value,
    smartSignalSec: smartSignalSec.value,
    speedMode: speedMode.value,
  })
})

const currentTrip = computed(() => {
  if (!busLine.value) return null
  return computeDoorToDoorTrip({
    origin: originCoord.value,
    destination: destCoord.value,
    coordinates: busLine.value.coordinates,
    stops: stops.value,
    corridors: props.corridors,
    dwellSec: dwellSec.value,
    busLaneSections: busLaneSections.value,
    busLaneType: busLaneType.value,
    fullRouteBusLane: fullRouteBusLane.value,
    trafficLights: trafficLights.value,
    normalSignalSec: normalSignalSec.value,
    smartSignalSec: smartSignalSec.value,
    speedMode: speedMode.value,
  })
})

const tripTotalDeltaMin = computed(() => {
  if (!baselineTrip.value || !currentTrip.value) return 0
  return Number((currentTrip.value.totalTripMin - baselineTrip.value.totalTripMin).toFixed(1))
})

const tripWalkDeltaMin = computed(() => {
  if (!baselineTrip.value || !currentTrip.value) return 0
  return Number((currentTrip.value.totalWalkMin - baselineTrip.value.totalWalkMin).toFixed(1))
})

const tripBusDeltaMin = computed(() => {
  if (!baselineTrip.value || !currentTrip.value) return 0
  return Number((currentTrip.value.busRideMin - baselineTrip.value.busRideMin).toFixed(1))
})

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function renderRoute() {
  if (!map || !busLine.value || !busLaneLayerGroup) return
  if (routeGlowLayer) routeGlowLayer.remove()
  if (routeMainLayer) routeMainLayer.remove()
  busLaneLayerGroup.clearLayers()
  routeArrowsLayerGroup?.clearLayers()

  routeGlowLayer = L.polyline(busLine.value.coordinates, {
    color: '#38bdf8',
    weight: 10,
    opacity: 0.18,
    lineCap: 'round',
    lineJoin: 'round',
  }).addTo(map)

  routeMainLayer = L.polyline(busLine.value.coordinates, {
    color: '#38bdf8',
    weight: 4,
    opacity: 0.85,
    lineCap: 'round',
    lineJoin: 'round',
  }).addTo(map)

  if (fullRouteBusLane.value) {
    L.polyline(busLine.value.coordinates, {
      color: '#10b981',
      weight: 6.5,
      opacity: 0.95,
      lineCap: 'round',
      lineJoin: 'round',
    }).addTo(busLaneLayerGroup)
  } else {
    for (const sec of busLaneSections.value) {
      const sliced = slicePolylineByDistance(busLine.value.coordinates, sec.startDistM, sec.endDistM)
      if (sliced.length >= 2) {
        const lenKm = ((sec.endDistM - sec.startDistM) / 1000).toFixed(2)
        const isLaneEditable = clickMode.value === 'mark-lane'
        const laneLine = L.polyline(sliced, {
          color: '#10b981',
          weight: 7,
          opacity: 0.96,
          lineCap: 'round',
          lineJoin: 'round',
          interactive: isLaneEditable,
        }).addTo(busLaneLayerGroup)

        if (isLaneEditable) {
          laneLine.bindTooltip(`Bus Lane (${lenKm} km) — click to remove`, {
            sticky: true,
          })

          const lanePopup = `
            <div style="min-width:175px;padding:2px 0;">
              <div style="font-weight:700;font-size:13px;color:#34d399;margin-bottom:4px;">Bus Lane Section</div>
              <div style="font-size:11px;color:#94a3b8;margin-bottom:8px;">
                ${(sec.startDistM / 1000).toFixed(2)} – ${(sec.endDistM / 1000).toFixed(2)} km (<strong style="color:#e2e8f0;">${lenKm} km</strong>)
              </div>
              <button
                type="button"
                data-remove-lane-id="${escapeHtml(sec.id)}"
                style="width:100%;padding:5px 8px;border-radius:6px;background:rgba(239,68,68,0.18);border:1px solid rgba(239,68,68,0.45);color:#fca5a5;font-size:11px;font-weight:600;cursor:pointer;"
              >
                Remove Bus Lane
              </button>
            </div>
          `
          laneLine.bindPopup(lanePopup)
          laneLine.on('popupopen', () => {
            const btn = document.querySelector(`[data-remove-lane-id="${sec.id}"]`)
            if (btn) {
              btn.addEventListener('click', () => removeLaneSection(sec.id), { once: true })
            }
          })
        }

        // Draggable start & end handles (only when Bus Lane tool is active)
        if (isLaneEditable) {
          const endpoints: Array<{ role: 'start' | 'end'; distM: number }> = [
            { role: 'start', distM: sec.startDistM },
            { role: 'end', distM: sec.endDistM },
          ]
          for (const ep of endpoints) {
            const [hLat, hLon] = pointAtDistance(busLine.value.coordinates, ep.distM)
            const handleIcon = L.divIcon({
              className: 'lane-endpoint-handle',
              html: `<div style="width:12px;height:12px;border-radius:9999px;background:#10b981;border:2px solid #ffffff;box-shadow:0 0 8px rgba(16,185,129,0.85);cursor:grab;"></div>`,
              iconSize: [12, 12],
              iconAnchor: [6, 6],
            })
            const handle = L.marker([hLat, hLon], {
              icon: handleIcon,
              draggable: true,
            })
              .bindTooltip('Drag to extend or shrink bus lane', { direction: 'top', offset: [0, -6] })
              .addTo(busLaneLayerGroup)

            handle.on('dragend', () => {
              if (!busLine.value) return
              const pos = handle.getLatLng()
              const proj = projectPointOntoPolyline([pos.lat, pos.lng], busLine.value.coordinates)
              const updated = busLaneSections.value.map((item) => {
                if (item.id !== sec.id) return item
                return ep.role === 'start'
                  ? { ...item, startDistM: proj.distFromStartM }
                  : { ...item, endDistM: proj.distFromStartM }
              })
              busLaneSections.value = mergeBusLaneSections(updated)
            })
          }
        }
      }
    }
  }

  if (!pendingLaneStart.value && lanePreviewLayer) {
    lanePreviewLayer.remove()
    lanePreviewLayer = null
  }
  if (pendingLaneStart.value) {
    const startIcon = L.divIcon({
      className: 'lane-start-icon',
      html: `<div style="width:14px;height:14px;border-radius:9999px;background:#10b981;border:2.5px solid #ffffff;box-shadow:0 0 10px #10b981;"></div>`,
      iconSize: [14, 14],
      iconAnchor: [7, 7],
    })
    L.marker([pendingLaneStart.value.lat, pendingLaneStart.value.lon], {
      icon: startIcon,
      interactive: false,
    }).addTo(busLaneLayerGroup)
  }

  if (routeArrowsLayerGroup) {
    const arrows = samplePolylineArrows(busLine.value.coordinates, 550)
    for (const { lat, lon, angleDeg } of arrows) {
      const arrowIcon = L.divIcon({
        className: 'bus-route-arrow-icon',
        html: `<svg width="10" height="10" viewBox="0 0 12 12" style="display:block;transform:rotate(${angleDeg.toFixed(1)}deg);filter:drop-shadow(0 1px 1.5px rgba(2,6,23,0.65));"><path d="M3 2.2 L8.8 6 L3 9.8" fill="none" stroke="rgba(255,255,255,0.78)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
        iconSize: [10, 10],
        iconAnchor: [5, 5],
      })
      L.marker([lat, lon], {
        icon: arrowIcon,
        interactive: false,
        keyboard: false,
      }).addTo(routeArrowsLayerGroup)
    }
  }
}

function renderStopsAndCircles() {
  if (!map || !circlesLayerGroup || !stopsLayerGroup) return
  circlesLayerGroup.clearLayers()
  stopsLayerGroup.clearLayers()

  const radius = walkRadiusM.value
  const highlightAllStops = clickMode.value === 'add-stop' && !selectedStopId.value

  for (const s of stops.value) {
    const isSelected = selectedStopId.value === s.id
    if (radius > 0 && (highlightAllStops || isSelected)) {
      L.circle([s.lat, s.lon], {
        radius,
        color: '#38bdf8',
        weight: isSelected ? 1.5 : 1,
        opacity: isSelected ? 0.55 : 0.3,
        fillColor: '#38bdf8',
        fillOpacity: isSelected ? 0.12 : 0.07,
        interactive: false,
      }).addTo(circlesLayerGroup)
    }

    const border = isSelected ? '#ffffff' : '#38bdf8'
    const shadow = isSelected
      ? '0 0 0 2.5px rgba(56,189,248,0.85), 0 0 10px rgba(56,189,248,0.65)'
      : highlightAllStops
        ? '0 0 0 2px rgba(56,189,248,0.45), 0 0 8px rgba(56,189,248,0.35)'
        : '0 0 6px rgba(0,0,0,0.65)'
    const scale = isSelected ? 'transform:scale(1.25);' : highlightAllStops ? 'transform:scale(1.1);' : ''

    const isStopToolActive = clickMode.value === 'add-stop'
    const icon = L.divIcon({
      className: 'bus-stop-div-icon',
      html: `<div style="width:13px;height:13px;border-radius:9999px;background:#0f172a;border:2.5px solid ${border};box-shadow:${shadow};${scale}cursor:${isStopToolActive ? 'pointer' : 'inherit'};transition:transform 120ms ease;"></div>`,
      iconSize: [13, 13],
      iconAnchor: [6.5, 6.5],
    })

    const marker = L.marker([s.lat, s.lon], {
      icon,
      interactive: isStopToolActive,
      draggable: isStopToolActive,
    })
      .bindTooltip(`${s.name} (${s.dwellSec ?? dwellSec.value}s dwell) — click to edit, drag to move`, {
        direction: 'top',
        offset: [0, -6],
      })
      .addTo(stopsLayerGroup)

    if (isStopToolActive) {
      marker.on('click', () => {
        selectedStopId.value = selectedStopId.value === s.id ? null : s.id
      })

      marker.on('contextmenu', (e: L.LeafletMouseEvent) => {
        L.DomEvent.stopPropagation(e)
        if (stops.value.length <= 1) return
        if (selectedStopId.value === s.id) selectedStopId.value = null
        removeStop(s.id)
      })

      marker.on('dragend', () => {
        if (!busLine.value) return
        const pos = marker.getLatLng()
        const proj = projectPointOntoPolyline([pos.lat, pos.lng], busLine.value.coordinates)
        stops.value = stops.value
          .map((item) =>
            item.id === s.id
              ? { ...item, lat: proj.lat, lon: proj.lon, distFromStartM: proj.distFromStartM }
              : item,
          )
          .sort((a, b) => a.distFromStartM - b.distFromStartM)
      })
    }
  }
}

function renderTrafficLights() {
  if (!signalsLayerGroup) return
  signalsLayerGroup.clearLayers()

  const highlightAll = clickMode.value === 'add-signal' && !selectedLightId.value

  for (const light of trafficLights.value) {
    const isSmart = Boolean(light.smart)
    const isSelected = selectedLightId.value === light.id
    const border = isSelected
      ? '#38bdf8'
      : highlightAll
        ? '#c4b5fd'
        : isSmart
          ? 'rgba(167,139,250,0.6)'
          : 'rgba(248,113,113,0.52)'
    const glow = isSelected
      ? '0 0 0 2.5px rgba(56,189,248,0.85), 0 0 12px rgba(56,189,248,0.6)'
      : highlightAll
        ? '0 0 0 2px rgba(167,139,250,0.65), 0 0 10px rgba(167,139,250,0.45)'
        : `0 0 5px ${isSmart ? 'rgba(167,139,250,0.32)' : 'rgba(239,68,68,0.25)'}`
    const scale = isSelected ? 'transform:scale(1.18);' : highlightAll ? 'transform:scale(1.08);' : ''
    const topBulb = isSmart ? '#334155' : '#f87171'
    const midBulb = '#334155'
    const botBulb = isSmart ? '#c4b5fd' : '#334155'

    const isSignalToolActive = clickMode.value === 'add-signal'
    const icon = L.divIcon({
      className: 'traffic-light-icon',
      html: `<div title="${escapeHtml(light.name)}" style="width:16px;height:22px;border-radius:5px;background:rgba(15,23,42,0.94);border:1px solid ${border};box-shadow:${glow};${scale}display:flex;flex-direction:column;align-items:center;justify-content:space-evenly;padding:2px 0;cursor:${isSignalToolActive ? 'pointer' : 'inherit'};transition:transform 120ms ease;">
        <span style="width:4px;height:4px;border-radius:9999px;background:${topBulb};display:block;"></span>
        <span style="width:4px;height:4px;border-radius:9999px;background:${midBulb};display:block;"></span>
        <span style="width:4px;height:4px;border-radius:9999px;background:${botBulb};display:block;"></span>
      </div>`,
      iconSize: [16, 22],
      iconAnchor: [8, 11],
    })

    const delayLabel = isSmart ? `Smart TSP (${smartSignalSec.value}s)` : `Normal (${light.delaySec ?? normalSignalSec.value}s)`
    const m = L.marker([light.lat, light.lon], {
      icon,
      interactive: isSignalToolActive,
      draggable: isSignalToolActive,
    })
      .bindTooltip(
        `${light.name}: ${delayLabel} — click to edit, drag to move`,
        { direction: 'top', offset: [0, -6] },
      )
      .addTo(signalsLayerGroup)

    if (isSignalToolActive) {
      m.on('click', () => {
        selectedLightId.value = selectedLightId.value === light.id ? null : light.id
      })

      m.on('dragend', () => {
        if (!busLine.value) return
        const pos = m.getLatLng()
        const proj = projectPointOntoPolyline([pos.lat, pos.lng], busLine.value.coordinates)
        trafficLights.value = trafficLights.value
          .map((item) =>
            item.id === light.id
              ? { ...item, lat: proj.lat, lon: proj.lon, distFromStartM: proj.distFromStartM }
              : item,
          )
          .sort((a, b) => a.distFromStartM - b.distFromStartM)
      })

      m.on('contextmenu', (e: L.LeafletMouseEvent) => {
        L.DomEvent.stopPropagation(e)
        if (selectedLightId.value === light.id) selectedLightId.value = null
        trafficLights.value = trafficLights.value.filter((item) => item.id !== light.id)
      })
    }
  }
}

let customSignalCounter = 1

function addSignalAt(lat: number, lon: number) {
  if (!busLine.value) return
  const proj = projectPointOntoPolyline([lat, lon], busLine.value.coordinates)
  const newLight: TrafficLight = {
    id: `custom-signal-${Date.now()}-${customSignalCounter++}`,
    name: `Signal ${trafficLights.value.length + 1}`,
    lat: proj.lat,
    lon: proj.lon,
    distFromStartM: proj.distFromStartM,
    smart: false,
  }
  trafficLights.value = [...trafficLights.value, newLight].sort((a, b) => a.distFromStartM - b.distFromStartM)
}

function renderUserPins() {
  if (!userLayerGroup || !currentTrip.value) return
  userLayerGroup.clearLayers()

  const trip = currentTrip.value

  // Origin A -> Board Stop
  L.polyline(
    [originCoord.value, [trip.boardStop.lat, trip.boardStop.lon]],
    {
      color: '#f59e0b',
      weight: 2.5,
      dashArray: '6, 6',
      opacity: 0.9,
      interactive: false,
    },
  ).addTo(userLayerGroup)

  const pinA = L.divIcon({
    className: 'pin-a-icon',
    html: `<div style="width:22px;height:22px;border-radius:9999px;background:#f59e0b;border:2.5px solid #0f172a;color:#0f172a;font-size:11px;font-weight:800;display:flex;align-items:center;justify-content:center;box-shadow:0 0 10px rgba(245,158,11,0.75);">A</div>`,
    iconSize: [22, 22],
    iconAnchor: [11, 11],
  })
  L.marker(originCoord.value, { icon: pinA })
    .bindTooltip(`Start (A) → ${trip.boardStop.name} (${trip.walkOriginMin}m walk)`, {
      direction: 'top',
      offset: [0, -10],
    })
    .addTo(userLayerGroup)

  // Alight Stop -> Destination B
  L.polyline(
    [[trip.alightStop.lat, trip.alightStop.lon], destCoord.value],
    {
      color: '#f43f5e',
      weight: 2.5,
      dashArray: '6, 6',
      opacity: 0.9,
      interactive: false,
    },
  ).addTo(userLayerGroup)

  const pinB = L.divIcon({
    className: 'pin-b-icon',
    html: `<div style="width:22px;height:22px;border-radius:9999px;background:#f43f5e;border:2.5px solid #0f172a;color:#ffffff;font-size:11px;font-weight:800;display:flex;align-items:center;justify-content:center;box-shadow:0 0 10px rgba(244,63,94,0.75);">B</div>`,
    iconSize: [22, 22],
    iconAnchor: [11, 11],
  })
  L.marker(destCoord.value, { icon: pinB })
    .bindTooltip(`End (B) ← ${trip.alightStop.name} (${trip.walkDestMin}m walk)`, {
      direction: 'top',
      offset: [0, -10],
    })
    .addTo(userLayerGroup)
}

function removeStop(stopId: string) {
  if (stops.value.length <= 1) return
  stops.value = stops.value.filter((s) => s.id !== stopId)
}

function addStopAt(lat: number, lon: number) {
  if (!busLine.value) return
  const proj = projectPointOntoPolyline([lat, lon], busLine.value.coordinates)
  const newStop: BusStop = {
    id: `custom-stop-${customStopCounter++}`,
    name: `Custom Stop ${customStopCounter - 1}`,
    lat: proj.lat,
    lon: proj.lon,
    distFromStartM: proj.distFromStartM,
  }
  stops.value = [...stops.value, newStop].sort((a, b) => a.distFromStartM - b.distFromStartM)
}

function handleMarkLaneClick(lat: number, lon: number) {
  if (!busLine.value) return
  const proj = projectPointOntoPolyline([lat, lon], busLine.value.coordinates)
  if (!pendingLaneStart.value) {
    pendingLaneStart.value = { lat: proj.lat, lon: proj.lon, distM: proj.distFromStartM }
    return
  }
  const startDistM = Math.min(pendingLaneStart.value.distM, proj.distFromStartM)
  const endDistM = Math.max(pendingLaneStart.value.distM, proj.distFromStartM)
  pendingLaneStart.value = null
  if (endDistM - startDistM < 50) return

  fullRouteBusLane.value = false
  busLaneSections.value = mergeBusLaneSections([
    ...busLaneSections.value,
    { id: `lane-${customLaneCounter++}`, startDistM, endDistM },
  ])
}

function removeLaneSection(id: string) {
  busLaneSections.value = busLaneSections.value.filter((s) => s.id !== id)
}

function toggleAllSmartLights() {
  const next = !allSmartLights.value
  trafficLights.value = trafficLights.value.map((l) => ({ ...l, smart: next }))
}

function parseLatLon(raw: string): LatLon | null {
  const parts = raw
    .trim()
    .split(/[,\s]+/)
    .filter(Boolean)
  if (parts.length !== 2) return null
  const lat = Number(parts[0])
  const lon = Number(parts[1])
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < 41.4 || lat > 41.9 || lon < 41.4 || lon > 41.9) {
    return null
  }
  return [Number(lat.toFixed(6)), Number(lon.toFixed(6))]
}

function applyOriginInput() {
  coordError.value = null
  const parsed = parseLatLon(originInput.value)
  if (!parsed) {
    coordError.value = 'Enter valid Batumi "lat, lon" (e.g. 41.6442, 41.6335)'
    return
  }
  originCoord.value = parsed
  resultsTab.value = 'trip'
  map?.panTo(parsed)
}

function applyDestInput() {
  coordError.value = null
  const parsed = parseLatLon(destInput.value)
  if (!parsed) {
    coordError.value = 'Enter valid Batumi "lat, lon" (e.g. 41.6295, 41.6085)'
    return
  }
  destCoord.value = parsed
  resultsTab.value = 'trip'
  map?.panTo(parsed)
}

const STORAGE_KEY = 'batumi-bus-line3-scenario-v1'
const SAVES_LIST_KEY = 'batumi-bus-line3-saves-v1'
function getStorageKey() {
  return direction.value === 'return' ? `${STORAGE_KEY}-return` : STORAGE_KEY
}
const saveStatus = ref<'idle' | 'saved' | 'copied'>('idle')
let saveStatusTimer: ReturnType<typeof setTimeout> | null = null

interface SavedBusScenario {
  stops: BusStop[]
  busLaneSections: BusLaneSection[]
  fullRouteBusLane: boolean
  busLaneType: BusLaneType
  smartLightIds: string[]
  trafficLights?: TrafficLight[]
  dwellSec: number
  normalSignalSec?: number
  smartSignalSec?: number
  speedMode: BusSpeedMode
  walkRadiusM: 0 | 300 | 500
  originCoord: LatLon
  destCoord: LatLon
}

interface SavedScenarioEntry {
  id: string
  name: string
  savedAt: string
  data: SavedBusScenario
}

const savedScenarios = ref<SavedScenarioEntry[]>([])
const showSavesPanel = ref(false)
const newSaveName = ref('')
const activeSaveId = ref<string | null>(null)

function loadSavedList() {
  try {
    const raw = localStorage.getItem(SAVES_LIST_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw) as SavedScenarioEntry[]
    if (Array.isArray(parsed)) {
      savedScenarios.value = parsed.filter((item) => item && item.id && item.data)
    }
  } catch {
    // Ignore invalid localStorage data
  }
}

function persistSavedList() {
  try {
    localStorage.setItem(SAVES_LIST_KEY, JSON.stringify(savedScenarios.value))
  } catch {
    // Ignore storage quota errors
  }
}

function saveNewScenario() {
  const data = getCurrentScenario()
  const name = newSaveName.value.trim() || `Scenario #${savedScenarios.value.length + 1}`
  const entry: SavedScenarioEntry = {
    id: `save-${Date.now()}`,
    name,
    savedAt: new Date().toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
    data,
  }
  savedScenarios.value = [entry, ...savedScenarios.value]
  activeSaveId.value = entry.id
  newSaveName.value = ''
  persistSavedList()
  try {
    localStorage.setItem(getStorageKey(), JSON.stringify(data))
  } catch {
    // Ignore
  }
  setFeedback('saved')
}

function loadSavedScenario(entry: SavedScenarioEntry) {
  applyScenario(entry.data)
  activeSaveId.value = entry.id
  try {
    localStorage.setItem(getStorageKey(), JSON.stringify(entry.data))
  } catch {
    // Ignore
  }
}

function overwriteSavedScenario(id: string) {
  const data = getCurrentScenario()
  const savedAt = new Date().toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  savedScenarios.value = savedScenarios.value.map((item) =>
    item.id === id ? { ...item, data, savedAt } : item,
  )
  activeSaveId.value = id
  persistSavedList()
  try {
    localStorage.setItem(getStorageKey(), JSON.stringify(data))
  } catch {
    // Ignore
  }
  setFeedback('saved')
}

function deleteSavedScenario(id: string) {
  savedScenarios.value = savedScenarios.value.filter((item) => item.id !== id)
  if (activeSaveId.value === id) activeSaveId.value = null
  persistSavedList()
}

function setFeedback(status: 'saved' | 'copied') {
  saveStatus.value = status
  if (saveStatusTimer) clearTimeout(saveStatusTimer)
  saveStatusTimer = setTimeout(() => {
    saveStatus.value = 'idle'
  }, 2200)
}

function encodeScenario(s: SavedBusScenario): string {
  const json = JSON.stringify(s)
  const bytes = new TextEncoder().encode(json)
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function decodeScenario(encoded: string): SavedBusScenario | null {
  try {
    const b64 = encoded.replace(/-/g, '+').replace(/_/g, '/')
    const bin = atob(b64)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    const json = new TextDecoder().decode(bytes)
    const parsed = JSON.parse(json) as SavedBusScenario
    if (!parsed || !Array.isArray(parsed.stops)) return null
    return parsed
  } catch {
    return null
  }
}

function getCurrentScenario(): SavedBusScenario {
  return {
    stops: stops.value,
    busLaneSections: busLaneSections.value,
    fullRouteBusLane: fullRouteBusLane.value,
    busLaneType: busLaneType.value,
    smartLightIds: trafficLights.value.filter((l) => l.smart).map((l) => l.id),
    trafficLights: trafficLights.value,
    dwellSec: dwellSec.value,
    normalSignalSec: normalSignalSec.value,
    smartSignalSec: smartSignalSec.value,
    speedMode: speedMode.value,
    walkRadiusM: walkRadiusM.value,
    originCoord: originCoord.value,
    destCoord: destCoord.value,
  }
}

function applyScenario(s: SavedBusScenario) {
  if (Array.isArray(s.stops) && s.stops.length > 0) {
    stops.value = s.stops
  }
  if (Array.isArray(s.busLaneSections)) {
    busLaneSections.value = s.busLaneSections
  }
  fullRouteBusLane.value = Boolean(s.fullRouteBusLane)
  if (s.busLaneType === 'painted' || s.busLaneType === 'enforced' || s.busLaneType === 'brt') {
    busLaneType.value = s.busLaneType
  }
  if (Array.isArray(s.trafficLights) && s.trafficLights.length > 0) {
    trafficLights.value = s.trafficLights
  } else if (Array.isArray(s.smartLightIds)) {
    const smartSet = new Set(s.smartLightIds)
    trafficLights.value = trafficLights.value.map((l) => ({ ...l, smart: smartSet.has(l.id) }))
  }
  if (s.speedMode === 'live' || s.speedMode === 'rush' || s.speedMode === 'freeflow') {
    if (speedMode.value !== s.speedMode) {
      skipNextDwellSync = true
      speedMode.value = s.speedMode
    }
  }
  if (typeof s.dwellSec === 'number' && s.dwellSec >= 15 && s.dwellSec <= 45) {
    dwellSec.value = s.dwellSec
  }
  if (typeof s.normalSignalSec === 'number' && s.normalSignalSec >= 15 && s.normalSignalSec <= 90) {
    normalSignalSec.value = s.normalSignalSec
  }
  if (typeof s.smartSignalSec === 'number' && s.smartSignalSec >= 0 && s.smartSignalSec <= 20) {
    smartSignalSec.value = s.smartSignalSec
  }
  if (s.walkRadiusM === 0 || s.walkRadiusM === 300 || s.walkRadiusM === 500) {
    walkRadiusM.value = s.walkRadiusM
  }
  if (Array.isArray(s.originCoord) && s.originCoord.length === 2) {
    originCoord.value = s.originCoord
    originInput.value = `${s.originCoord[0]}, ${s.originCoord[1]}`
  }
  if (Array.isArray(s.destCoord) && s.destCoord.length === 2) {
    destCoord.value = s.destCoord
    destInput.value = `${s.destCoord[0]}, ${s.destCoord[1]}`
  }
}

function resetScenario() {
  stops.value = baselineStops.value.map((s) => ({ ...s }))
  trafficLights.value = (busLine.value?.trafficLights ?? []).map((l) => ({ ...l, smart: false }))
  speedMode.value = 'live'
  fullRouteBusLane.value = false
  busLaneSections.value = []
  pendingLaneStart.value = null
  busLaneType.value = 'enforced'
  dwellSec.value = 25
  normalSignalSec.value = 30
  smartSignalSec.value = 8
  walkRadiusM.value = 300
  activeSaveId.value = null
  localStorage.removeItem(getStorageKey())
  if (window.location.hash.startsWith('#bus?')) {
    history.replaceState(null, '', `${window.location.pathname}${window.location.search}#bus`)
  }
}

function initMap() {
  if (!mapContainer.value) return
  map = L.map(mapContainer.value, {
    center: [41.642, 41.635],
    zoom: 13,
    zoomControl: false,
  })

  L.control.zoom({ position: 'bottomright' }).addTo(map)

  // OpenStreetMap tiles (100% free, no API key required) styled into dark mode via CSS
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    maxZoom: 19,
    className: 'dark-map-tiles',
  }).addTo(map)

  circlesLayerGroup = L.layerGroup().addTo(map)
  busLaneLayerGroup = L.layerGroup().addTo(map)
  routeArrowsLayerGroup = L.layerGroup().addTo(map)
  stopsLayerGroup = L.layerGroup().addTo(map)
  signalsLayerGroup = L.layerGroup().addTo(map)
  userLayerGroup = L.layerGroup().addTo(map)

  map.on('mousemove', (e: L.LeafletMouseEvent) => {
    if (clickMode.value !== 'mark-lane' || !pendingLaneStart.value || !busLine.value || !map) {
      if (lanePreviewLayer) {
        lanePreviewLayer.remove()
        lanePreviewLayer = null
      }
      return
    }
    const proj = projectPointOntoPolyline([e.latlng.lat, e.latlng.lng], busLine.value.coordinates)
    const sliced = slicePolylineByDistance(
      busLine.value.coordinates,
      pendingLaneStart.value.distM,
      proj.distFromStartM,
    )
    if (lanePreviewLayer) {
      lanePreviewLayer.remove()
      lanePreviewLayer = null
    }
    if (sliced.length >= 2) {
      lanePreviewLayer = L.polyline(sliced, {
        color: '#34d399',
        weight: 6,
        opacity: 0.75,
        dashArray: '8, 8',
        interactive: false,
      }).addTo(map)
    }
  })

  map.on('click', (e: L.LeafletMouseEvent) => {
    const lat = Number(e.latlng.lat.toFixed(6))
    const lon = Number(e.latlng.lng.toFixed(6))
    coordError.value = null

    if (clickMode.value === 'pin-start') {
      originCoord.value = [lat, lon]
      originInput.value = `${lat}, ${lon}`
      resultsTab.value = 'trip'
    } else if (clickMode.value === 'pin-end') {
      destCoord.value = [lat, lon]
      destInput.value = `${lat}, ${lon}`
      resultsTab.value = 'trip'
    } else if (clickMode.value === 'add-stop') {
      addStopAt(lat, lon)
    } else if (clickMode.value === 'add-signal') {
      addSignalAt(lat, lon)
    } else if (clickMode.value === 'mark-lane') {
      handleMarkLaneClick(lat, lon)
    }
  })
}

async function loadBusLine() {
  loading.value = true
  error.value = null
  try {
    const res = await fetch(`/api/bus/line-3?dir=${direction.value}`)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const data = (await res.json()) as BusLineData
    busLine.value = data
    baselineStops.value = data.stops.map((s) => ({ ...s }))
    stops.value = data.stops.map((s) => ({ ...s }))
    trafficLights.value = (data.trafficLights ?? []).map((l) => ({ ...l, smart: false }))

    // Restore from shareable URL hash (?s=...) first, otherwise from localStorage
    const hashQueryIdx = direction.value === 'outbound' ? window.location.hash.indexOf('?s=') : -1
    let restored = false
    if (hashQueryIdx !== -1) {
      const encoded = window.location.hash.slice(hashQueryIdx + 3)
      const decoded = decodeScenario(encoded)
      if (decoded) {
        applyScenario(decoded)
        restored = true
      }
    }
    if (!restored) {
      try {
        const savedRaw = localStorage.getItem(getStorageKey())
        if (savedRaw) {
          const parsed = JSON.parse(savedRaw) as SavedBusScenario
          applyScenario(parsed)
        }
      } catch {
        // Ignore invalid localStorage payload
      }
    }

    renderRoute()
    renderStopsAndCircles()
    renderTrafficLights()
    renderUserPins()

    if (map && data.coordinates.length > 0) {
      const bounds = L.latLngBounds(data.coordinates.map(([la, lo]) => [la, lo] as [number, number]))
      map.fitBounds(bounds, { padding: [50, 50] })
    }
  } catch (err) {
    error.value = err instanceof Error ? err.message : 'Failed to load Bus Line 3'
  } finally {
    loading.value = false
  }
}

function switchDirection(dir: 'outbound' | 'return') {
  if (dir === direction.value) return
  clickMode.value = 'none'
  selectedStopId.value = null
  selectedLightId.value = null
  pendingLaneStart.value = null
  busLaneSections.value = []
  fullRouteBusLane.value = false
  activeSaveId.value = null
  direction.value = dir
  loadBusLine()
}

watch(clickMode, (mode) => {
  if (mapContainer.value) {
    mapContainer.value.style.cursor = mode !== 'none' ? 'crosshair' : ''
  }
  renderRoute()
})

watch([stops, walkRadiusM, selectedStopId, clickMode], () => {
  renderStopsAndCircles()
  renderUserPins()
}, { deep: true })

watch([busLaneSections, fullRouteBusLane, pendingLaneStart], () => {
  renderRoute()
}, { deep: true })

watch([trafficLights, selectedLightId, clickMode], () => {
  renderTrafficLights()
}, { deep: true })

watch([originCoord, destCoord, currentTrip], () => {
  renderUserPins()
})

const defaultSignalsStatus = ref<'idle' | 'saving' | 'saved' | 'error'>('idle')

async function saveDefaultSignals() {
  defaultSignalsStatus.value = 'saving'
  try {
    const res = await fetch(`/api/bus/line-3/signals?dir=${direction.value}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trafficLights: trafficLights.value }),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    if (busLine.value) {
      busLine.value.trafficLights = trafficLights.value.map((l) => ({ ...l, smart: false }))
      busLine.value.signalizedIntersections = trafficLights.value.length
    }
    defaultSignalsStatus.value = 'saved'
    setTimeout(() => {
      defaultSignalsStatus.value = 'idle'
    }, 2200)
  } catch {
    defaultSignalsStatus.value = 'error'
    setTimeout(() => {
      defaultSignalsStatus.value = 'idle'
    }, 2500)
  }
}

async function shareScenarioLink() {
  const encoded = encodeScenario(getCurrentScenario())
  const newHash = `#bus?s=${encoded}`
  history.replaceState(null, '', `${window.location.pathname}${window.location.search}${newHash}`)
  try {
    await navigator.clipboard.writeText(window.location.href)
  } catch {
    // Clipboard may be blocked on non-HTTPS; URL is still updated in address bar
  }
  setFeedback('copied')
}

onMounted(() => {
  loadSavedList()
  initMap()
  loadBusLine()
})

onBeforeUnmount(() => {
  map?.remove()
  map = null
})
</script>

<template>
  <div class="relative w-screen h-screen overflow-hidden bg-slate-950 text-slate-100 select-none">
    <!-- Full-screen Leaflet Map -->
    <div ref="mapContainer" class="w-full h-full z-0"></div>

    <!-- Floating Top-Center Map Tool Pill (Desktop: centered over map area) -->
    <div
      :class="[
        'hidden md:flex flex-col items-center gap-2 absolute top-4 left-[372px] z-20 pointer-events-none transition-all',
        clickMode === 'add-stop' || clickMode === 'mark-lane' || clickMode === 'add-signal' ? 'right-[320px]' : 'right-4',
      ]"
    >
      <div class="pointer-events-auto inline-flex items-center gap-1 p-1.5 rounded-2xl bg-slate-900/90 backdrop-blur-xl border border-slate-700/80 shadow-2xl">
        <button
          type="button"
          @click="toggleClickMode('pin-start')"
          :class="[
            'flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition cursor-pointer',
            clickMode === 'pin-start'
              ? 'bg-amber-500/25 text-amber-200 border border-amber-500/50 shadow-sm'
              : 'text-slate-300 hover:bg-slate-800/80 hover:text-white border border-transparent',
          ]"
        >
          <svg class="w-3.5 h-3.5 text-amber-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>
          <span>Pin A</span>
        </button>

        <button
          type="button"
          @click="toggleClickMode('pin-end')"
          :class="[
            'flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition cursor-pointer',
            clickMode === 'pin-end'
              ? 'bg-rose-500/25 text-rose-200 border border-rose-500/50 shadow-sm'
              : 'text-slate-300 hover:bg-slate-800/80 hover:text-white border border-transparent',
          ]"
        >
          <svg class="w-3.5 h-3.5 text-rose-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" x2="4" y1="22" y2="15"/></svg>
          <span>Pin B</span>
        </button>

        <div class="w-px h-5 bg-slate-700/80 mx-0.5"></div>

        <button
          type="button"
          @click="toggleClickMode('add-stop')"
          :class="[
            'flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition cursor-pointer',
            clickMode === 'add-stop'
              ? 'bg-sky-500/25 text-sky-200 border border-sky-500/50 shadow-sm'
              : 'text-slate-300 hover:bg-slate-800/80 hover:text-white border border-transparent',
          ]"
        >
          <svg class="w-3.5 h-3.5 text-sky-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="3" width="12" height="10" rx="2"/><path d="M12 13v8M9 21h6M9 8h6"/></svg>
          <span>Stop</span>
        </button>

        <button
          type="button"
          @click="toggleClickMode('mark-lane')"
          :class="[
            'flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition cursor-pointer',
            clickMode === 'mark-lane'
              ? 'bg-emerald-500/25 text-emerald-200 border border-emerald-500/50 shadow-sm'
              : 'text-slate-300 hover:bg-slate-800/80 hover:text-white border border-transparent',
          ]"
        >
          <svg class="w-3.5 h-3.5 text-emerald-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19 8 5M16 5l4 14M12 6v2m0 4v2m0 4v2"/></svg>
          <span>Bus Lane</span>
        </button>

        <button
          type="button"
          @click="toggleClickMode('add-signal')"
          :class="[
            'flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition cursor-pointer',
            clickMode === 'add-signal'
              ? 'bg-violet-500/25 text-violet-200 border border-violet-500/50 shadow-sm'
              : 'text-slate-300 hover:bg-slate-800/80 hover:text-white border border-transparent',
          ]"
        >
          <svg class="w-3.5 h-3.5 text-rose-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><rect x="7" y="2" width="10" height="20" rx="3"/><circle cx="12" cy="7" r="1.5" fill="currentColor"/></svg>
          <span>Signal</span>
        </button>
      </div>

      <!-- Contextual Hint Pill when marking a Bus Lane -->
      <div
        v-if="clickMode === 'mark-lane'"
        class="pointer-events-auto inline-flex items-center gap-2.5 px-3.5 py-1.5 rounded-full bg-slate-900/92 backdrop-blur-xl border border-emerald-500/40 text-xs text-emerald-300 shadow-xl"
      >
        <span>{{ pendingLaneStart ? 'Click END point on the route to finish...' : 'Click START point on the route for a bus lane' }}</span>
        <button
          v-if="pendingLaneStart"
          type="button"
          @click="pendingLaneStart = null"
          class="px-2 py-0.5 rounded-full bg-slate-800 hover:bg-slate-700 border border-slate-600 text-[10px] text-slate-200 cursor-pointer"
        >
          Cancel
        </button>
      </div>
    </div>

    <!-- Floating Left Sidebar -->
    <div class="absolute top-4 left-4 max-h-[calc(100vh-2rem)] z-20 w-[348px] max-w-[calc(100vw-2rem)] flex flex-col gap-2.5 overflow-y-auto dark-scroll pr-1 pointer-events-none">
      <!-- Top Header Card -->
      <div class="pointer-events-auto bg-slate-900/92 backdrop-blur-xl border border-slate-800 rounded-2xl p-3.5 shadow-2xl">
        <div class="flex items-center justify-between gap-1.5 mb-2.5">
          <button
            type="button"
            @click="emit('backToMap')"
            class="flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] font-medium text-slate-200 transition cursor-pointer"
          >
            <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>
            <span>Map</span>
          </button>

          <div class="flex items-center gap-1">
            <button
              type="button"
              @click="showSavesPanel = !showSavesPanel"
              :class="[
                'flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] font-semibold transition cursor-pointer',
                showSavesPanel
                  ? 'bg-emerald-500/25 border-emerald-500/60 text-emerald-200'
                  : 'bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-500/40 text-emerald-300',
              ]"
            >
              <svg class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/></svg>
              <span>{{ saveStatus === 'saved' ? 'Saved' : savedScenarios.length }}</span>
            </button>
            <button
              type="button"
              @click="shareScenarioLink"
              title="Copy shareable link"
              class="flex items-center gap-1 px-2 py-1 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/40 text-[11px] font-semibold text-sky-300 transition cursor-pointer"
            >
              <svg class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
              <span>{{ saveStatus === 'copied' ? 'Copied' : 'Share' }}</span>
            </button>
            <button
              type="button"
              @click="resetScenario"
              title="Reset scenario"
              class="flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-800/80 hover:bg-slate-700 border border-slate-700 text-[11px] text-slate-300 transition cursor-pointer"
            >
              <svg class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>
            </button>
          </div>
        </div>

        <div class="flex items-center gap-2">
          <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-sky-500/20 border border-sky-500/40 text-sky-300 text-xs font-bold shrink-0">
            <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 6v6M16 6v6M2 12h20M4 18h16v-8a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v8z"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="18" r="2"/></svg>
            <span>3</span>
          </span>
          <h1 class="text-sm font-bold text-white truncate">
            {{ busLine?.name ?? 'Batumi Bus Line 3' }}
          </h1>
        </div>

        <!-- Direction Switcher -->
        <div class="grid grid-cols-2 gap-1 mt-2 p-1 bg-slate-950/80 rounded-xl border border-slate-800">
          <button
            type="button"
            @click="switchDirection('outbound')"
            :class="[
              'py-1 px-2 rounded-lg text-[11px] font-semibold transition cursor-pointer truncate',
              direction === 'outbound'
                ? 'bg-sky-500/20 text-sky-200 border border-sky-500/40 shadow-sm'
                : 'text-slate-400 hover:text-slate-200 border border-transparent',
            ]"
          >
            Apkhazeti → Kaczynski
          </button>
          <button
            type="button"
            @click="switchDirection('return')"
            :class="[
              'py-1 px-2 rounded-lg text-[11px] font-semibold transition cursor-pointer truncate',
              direction === 'return'
                ? 'bg-sky-500/20 text-sky-200 border border-sky-500/40 shadow-sm'
                : 'text-slate-400 hover:text-slate-200 border border-transparent',
            ]"
          >
            Kaczynski → Apkhazeti
          </button>
        </div>

        <p class="text-[11px] text-slate-400 mt-1">
          {{ currentSim?.totalLengthKm ?? '—' }} km &bull;
          <span class="text-slate-200 font-semibold">{{ stops.length }}</span> stops
          <span class="text-slate-500">(base {{ baselineStops.length }})</span>
        </p>

        <!-- Global Traffic Condition Switcher -->
        <div class="grid grid-cols-3 gap-1 mt-2.5 p-1 bg-slate-950/80 rounded-xl border border-slate-800">
          <button
            v-for="m in ([
              { id: 'live', label: 'Average' },
              { id: 'rush', label: 'Rush Hour' },
              { id: 'freeflow', label: 'Off-Peak' },
            ] as const)"
            :key="m.id"
            type="button"
            @click="speedMode = m.id"
            :class="[
              'py-1 px-2 rounded-lg text-[11px] font-medium transition cursor-pointer',
              speedMode === m.id ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-slate-200',
            ]"
          >
            {{ m.label }}
          </button>
        </div>

        <!-- Mobile-only tool buttons (hidden on md+ where top floating pill is shown) -->
        <div class="grid grid-cols-4 gap-1 mt-2.5 p-1 bg-slate-950/80 rounded-xl border border-slate-800 md:hidden">
          <button
            type="button"
            @click="toggleClickMode('pin-start')"
            :class="['py-1 rounded-lg text-[10px] font-semibold', clickMode === 'pin-start' ? 'bg-amber-500/25 text-amber-200' : 'text-slate-400']"
          >
            Pin A
          </button>
          <button
            type="button"
            @click="toggleClickMode('pin-end')"
            :class="['py-1 rounded-lg text-[10px] font-semibold', clickMode === 'pin-end' ? 'bg-rose-500/25 text-rose-200' : 'text-slate-400']"
          >
            Pin B
          </button>
          <button
            type="button"
            @click="toggleClickMode('add-stop')"
            :class="['py-1 rounded-lg text-[10px] font-semibold', clickMode === 'add-stop' ? 'bg-sky-500/25 text-sky-200' : 'text-slate-400']"
          >
            + Stop
          </button>
          <button
            type="button"
            @click="toggleClickMode('mark-lane')"
            :class="['py-1 rounded-lg text-[10px] font-semibold', clickMode === 'mark-lane' ? 'bg-emerald-500/25 text-emerald-200' : 'text-slate-400']"
          >
            + Lane
          </button>
        </div>
      </div>

      <!-- Saved Scenarios Drawer -->
      <div v-if="showSavesPanel" class="pointer-events-auto bg-slate-900/92 backdrop-blur-xl border border-emerald-500/35 rounded-2xl p-3.5 shadow-2xl space-y-2.5">
        <div class="flex items-center justify-between">
          <span class="text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
            Saved Scenarios
          </span>
          <button
            type="button"
            @click="showSavesPanel = false"
            class="text-xs text-slate-400 hover:text-slate-200 px-1 cursor-pointer"
          >
            &times;
          </button>
        </div>

        <form @submit.prevent="saveNewScenario" class="flex gap-1.5">
          <input
            v-model="newSaveName"
            type="text"
            placeholder="Name (e.g. Center Bus Lane + TSP)"
            class="flex-1 bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-[11px] text-slate-100 focus:outline-none focus:border-emerald-400"
          />
          <button
            type="submit"
            class="px-3 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-300 text-[11px] font-semibold transition cursor-pointer"
          >
            Save
          </button>
        </form>

        <div v-if="savedScenarios.length === 0" class="text-[11px] text-slate-500 text-center py-2">
          No saved scenarios yet. Give your setup a name and click Save.
        </div>

        <div v-else class="space-y-1.5 max-h-40 overflow-y-auto dark-scroll pr-0.5">
          <div
            v-for="entry in savedScenarios"
            :key="entry.id"
            :class="[
              'flex items-center justify-between gap-2 rounded-xl px-2.5 py-2 border text-[11px]',
              activeSaveId === entry.id
                ? 'bg-emerald-500/10 border-emerald-500/40'
                : 'bg-slate-950/70 border-slate-800',
            ]"
          >
            <div class="min-w-0">
              <div class="font-semibold text-slate-100 truncate">{{ entry.name }}</div>
              <div class="text-[10px] text-slate-400">
                {{ entry.savedAt }} &bull; {{ entry.data.stops.length }} stops
              </div>
            </div>

            <div class="flex items-center gap-1 shrink-0">
              <button
                type="button"
                @click="loadSavedScenario(entry)"
                class="px-2 py-1 rounded-md bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/40 text-sky-300 text-[10px] font-semibold cursor-pointer"
              >
                Load
              </button>
              <button
                type="button"
                @click="overwriteSavedScenario(entry.id)"
                title="Overwrite with current edits"
                class="px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 text-[10px] cursor-pointer"
              >
                Update
              </button>
              <button
                type="button"
                @click="deleteSavedScenario(entry.id)"
                title="Delete save"
                class="px-1.5 py-1 rounded-md text-slate-400 hover:text-rose-400 text-xs font-bold cursor-pointer"
              >
                &times;
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- Hero Comparison Card: Full Line vs A -> B Trip -->
      <div class="pointer-events-auto bg-slate-900/92 backdrop-blur-xl border border-slate-800 rounded-2xl p-3.5 shadow-2xl space-y-2.5">
        <div class="grid grid-cols-2 gap-1 p-1 bg-slate-950/80 rounded-xl border border-slate-800">
          <button
            type="button"
            @click="resultsTab = 'line'"
            :class="[
              'py-1.5 px-2 rounded-lg text-[11px] font-semibold transition cursor-pointer',
              resultsTab === 'line' ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-slate-200',
            ]"
          >
            Full Line ({{ currentSim?.totalLengthKm ?? '—' }} km)
          </button>
          <button
            type="button"
            @click="resultsTab = 'trip'"
            :class="[
              'flex items-center justify-center gap-1 py-1.5 px-2 rounded-lg text-[11px] font-semibold transition cursor-pointer',
              resultsTab === 'trip' ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-slate-200',
            ]"
          >
            <svg class="w-3 h-3 text-amber-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>
            <span>A &rarr; B</span>
            <svg class="w-3 h-3 text-rose-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" x2="4" y1="22" y2="15"/></svg>
          </button>
        </div>

        <!-- Tab 1: Full Line Comparison -->
        <div v-if="resultsTab === 'line' && currentSim && baselineSim" class="space-y-2.5">
          <div class="flex items-center justify-between h-6">
            <span class="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Before vs. After
            </span>
            <span
              v-if="routeDeltaMin !== 0"
              :class="[
                'h-6 inline-flex items-center px-2.5 rounded-full text-[11px] font-bold tabular-nums',
                routeDeltaMin < 0
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                  : 'bg-rose-500/20 text-rose-300 border border-rose-500/40',
              ]"
            >
              {{ routeDeltaMin > 0 ? '+' : '' }}{{ routeDeltaMin }}m ({{ routeDeltaPct > 0 ? '+' : '' }}{{ routeDeltaPct }}%)
            </span>
            <span
              v-else
              class="h-6 inline-flex items-center px-2.5 rounded-full text-[11px] font-medium bg-slate-950/60 border border-slate-800 text-slate-500"
            >
              Baseline
            </span>
          </div>

          <div class="grid grid-cols-[1fr_auto_1fr_1px_1fr] items-center text-center bg-slate-950/75 border border-slate-800/80 rounded-xl px-2 py-2.5">
            <div>
              <div class="text-[10px] text-slate-400 uppercase">Before</div>
              <div class="text-base font-bold text-slate-300 font-mono tabular-nums">
                {{ baselineSim.totalRouteTimeMin }}<span class="text-[10px] font-normal text-slate-500">m</span>
              </div>
            </div>
            <span class="text-slate-600 text-xs px-0.5">&rarr;</span>
            <div>
              <div class="text-[10px] text-slate-400 uppercase">After</div>
              <div :class="['text-base font-bold font-mono tabular-nums', routeDeltaMin < 0 ? 'text-emerald-300' : routeDeltaMin > 0 ? 'text-rose-300' : 'text-white']">
                {{ currentSim.totalRouteTimeMin }}<span class="text-[10px] font-normal text-slate-400">m</span>
              </div>
            </div>
            <div class="h-7 bg-slate-800/90 mx-1"></div>
            <div>
              <div class="text-[10px] text-slate-400 uppercase">Avg Speed</div>
              <div class="text-base font-bold text-sky-300 font-mono tabular-nums">
                {{ currentSim.avgSpeedKmh }}<span class="text-[10px] font-normal text-slate-400"> km/h</span>
              </div>
            </div>
          </div>

          <div class="grid grid-cols-3 gap-2 text-slate-400">
            <div class="bg-slate-950/60 border border-slate-800/80 rounded-xl px-2.5 py-2.5">
              <div class="flex items-center gap-1.5 text-[11px] font-medium text-slate-300">
                <svg class="w-3.5 h-3.5 text-emerald-400 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19 8 5M16 5l4 14M12 6v2m0 4v2m0 4v2"/></svg>
                <span>Drive</span>
              </div>
              <div class="text-base font-bold text-white font-mono tabular-nums mt-1">
                {{ currentSim.drivingTimeMin }}<span class="text-[11px] font-normal text-slate-400">m</span>
              </div>
              <div class="h-4 mt-0.5 font-mono tabular-nums">
                <span
                  v-if="driveDeltaMin !== 0"
                  :class="['text-[11px] font-bold', driveDeltaMin < 0 ? 'text-emerald-300' : 'text-rose-300']"
                >
                  {{ driveDeltaMin > 0 ? '+' : '' }}{{ driveDeltaMin }}m
                </span>
                <span v-else class="text-[10px] text-slate-600">—</span>
              </div>
            </div>

            <div class="bg-slate-950/60 border border-slate-800/80 rounded-xl px-2.5 py-2.5">
              <div class="flex items-center gap-1.5 text-[11px] font-medium text-slate-300">
                <svg class="w-3.5 h-3.5 text-sky-400 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="3" width="12" height="10" rx="2"/><path d="M12 13v8M9 21h6M9 8h6"/></svg>
                <span>Stops</span>
              </div>
              <div class="text-base font-bold text-white font-mono tabular-nums mt-1">
                {{ currentSim.dwellTimeMin }}<span class="text-[11px] font-normal text-slate-400">m</span>
              </div>
              <div class="h-4 mt-0.5 font-mono tabular-nums">
                <span
                  v-if="stopsDeltaMin !== 0"
                  :class="['text-[11px] font-bold', stopsDeltaMin < 0 ? 'text-emerald-300' : 'text-rose-300']"
                >
                  {{ stopsDeltaMin > 0 ? '+' : '' }}{{ stopsDeltaMin }}m
                </span>
                <span v-else class="text-[10px] text-slate-600">—</span>
              </div>
            </div>

            <div class="bg-slate-950/60 border border-slate-800/80 rounded-xl px-2.5 py-2.5">
              <div class="flex items-center gap-1.5 text-[11px] font-medium text-slate-300">
                <svg class="w-3.5 h-3.5 text-rose-400 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><rect x="7" y="2" width="10" height="20" rx="3"/><circle cx="12" cy="7" r="1.5" fill="currentColor"/></svg>
                <span>Signals</span>
              </div>
              <div class="text-base font-bold text-white font-mono tabular-nums mt-1">
                {{ currentSim.signalDelayMin }}<span class="text-[11px] font-normal text-slate-400">m</span>
              </div>
              <div class="h-4 mt-0.5 font-mono tabular-nums">
                <span
                  v-if="signalsDeltaMin !== 0"
                  :class="['text-[11px] font-bold', signalsDeltaMin < 0 ? 'text-emerald-300' : 'text-rose-300']"
                >
                  {{ signalsDeltaMin > 0 ? '+' : '' }}{{ signalsDeltaMin }}m
                </span>
                <span v-else class="text-[10px] text-slate-600">—</span>
              </div>
            </div>
          </div>
        </div>

        <!-- Tab 2: Start (A) -> End (B) Door-to-Door Trip -->
        <div v-if="resultsTab === 'trip'" class="space-y-2">
          <form @submit.prevent="applyOriginInput" class="flex items-center gap-1.5">
            <span class="w-5 h-5 rounded-lg bg-amber-500/20 border border-amber-500/40 text-amber-300 flex items-center justify-center shrink-0" title="Start (A)">
              <svg class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>
            </span>
            <input
              v-model="originInput"
              type="text"
              placeholder="Start lat, lon"
              class="flex-1 bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-[11px] font-mono text-slate-100 focus:outline-none focus:border-amber-400"
            />
            <button type="submit" class="px-2.5 py-1 rounded-lg bg-amber-500/20 border border-amber-500/40 text-amber-300 text-[11px] font-semibold cursor-pointer">
              Go
            </button>
          </form>

          <form @submit.prevent="applyDestInput" class="flex items-center gap-1.5">
            <span class="w-5 h-5 rounded-lg bg-rose-500/20 border border-rose-500/40 text-rose-300 flex items-center justify-center shrink-0" title="End (B)">
              <svg class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" x2="4" y1="22" y2="15"/></svg>
            </span>
            <input
              v-model="destInput"
              type="text"
              placeholder="End lat, lon"
              class="flex-1 bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-[11px] font-mono text-slate-100 focus:outline-none focus:border-rose-400"
            />
            <button type="submit" class="px-2.5 py-1 rounded-lg bg-rose-500/20 border border-rose-500/40 text-rose-300 text-[11px] font-semibold cursor-pointer">
              Go
            </button>
          </form>

          <p v-if="coordError" class="text-[11px] text-rose-400">{{ coordError }}</p>

          <div v-if="currentTrip && baselineTrip" class="bg-slate-950/75 border border-slate-800 rounded-xl p-2.5 space-y-2 text-[11px]">
            <div class="flex justify-between gap-2 text-slate-400 text-[10px]">
              <span class="truncate">Board: <strong class="text-slate-200">{{ currentTrip.boardStop.name }}</strong></span>
              <span class="truncate">Alight: <strong class="text-slate-200">{{ currentTrip.alightStop.name }}</strong></span>
            </div>

            <div class="grid grid-cols-4 gap-1 text-center pt-1.5 border-t border-slate-800 text-[10px] text-slate-400 uppercase">
              <div class="text-left">Metric</div>
              <div>Before</div>
              <div>After</div>
              <div>Diff</div>
            </div>

            <div class="grid grid-cols-4 gap-1 text-center items-center font-mono">
              <div class="text-left font-sans text-amber-300">Walk A+B</div>
              <div class="text-slate-300">{{ baselineTrip.totalWalkMin }}m</div>
              <div class="text-white font-semibold">{{ currentTrip.totalWalkMin }}m</div>
              <div :class="tripWalkDeltaMin > 0 ? 'text-rose-300' : tripWalkDeltaMin < 0 ? 'text-emerald-300' : 'text-slate-500'">
                {{ tripWalkDeltaMin > 0 ? '+' : '' }}{{ tripWalkDeltaMin }}m
              </div>
            </div>

            <div class="grid grid-cols-4 gap-1 text-center items-center font-mono">
              <div class="text-left font-sans text-sky-300">Bus Ride</div>
              <div class="text-slate-300">{{ baselineTrip.busRideMin }}m</div>
              <div class="text-white font-semibold">{{ currentTrip.busRideMin }}m</div>
              <div :class="tripBusDeltaMin > 0 ? 'text-rose-300' : tripBusDeltaMin < 0 ? 'text-emerald-300' : 'text-slate-500'">
                {{ tripBusDeltaMin > 0 ? '+' : '' }}{{ tripBusDeltaMin }}m
              </div>
            </div>

            <div class="grid grid-cols-4 gap-1 text-center items-center font-mono pt-1.5 border-t border-slate-800 font-bold">
              <div class="text-left font-sans text-white">Total</div>
              <div class="text-slate-300">{{ baselineTrip.totalTripMin }}m</div>
              <div class="text-white text-sm">{{ currentTrip.totalTripMin }}m</div>
              <div :class="tripTotalDeltaMin > 0 ? 'text-rose-300' : tripTotalDeltaMin < 0 ? 'text-emerald-300' : 'text-slate-500'">
                {{ tripTotalDeltaMin > 0 ? '+' : '' }}{{ tripTotalDeltaMin }}m
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Floating Top-Right Tool Inspector (only shown when Stop, Bus Lane, or Signal is active) -->
    <div
      v-if="clickMode === 'add-stop' || clickMode === 'mark-lane' || clickMode === 'add-signal'"
      class="absolute top-4 right-4 z-20 w-[300px] max-w-[calc(100vw-2rem)] max-h-[calc(100vh-5rem)] overflow-y-auto dark-scroll pointer-events-auto bg-slate-900/92 backdrop-blur-xl border border-slate-800 rounded-2xl p-3.5 shadow-2xl space-y-3"
    >
      <div class="flex items-center justify-between pb-2 border-b border-slate-800">
        <div class="flex items-center gap-1.5 text-xs font-bold">
          <svg v-if="clickMode === 'add-stop'" class="w-3.5 h-3.5 text-sky-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="3" width="12" height="10" rx="2"/><path d="M12 13v8M9 21h6M9 8h6"/></svg>
          <svg v-else-if="clickMode === 'mark-lane'" class="w-3.5 h-3.5 text-emerald-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19 8 5M16 5l4 14M12 6v2m0 4v2m0 4v2"/></svg>
          <svg v-else class="w-3.5 h-3.5 text-violet-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="7" y="2" width="10" height="20" rx="3"/><circle cx="12" cy="7" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="12" cy="17" r="1.5"/></svg>
          <span :class="clickMode === 'add-stop' ? 'text-sky-300' : clickMode === 'mark-lane' ? 'text-emerald-300' : 'text-violet-300'">
            {{ clickMode === 'add-stop' ? 'Bus Stops' : clickMode === 'mark-lane' ? 'Bus Lanes' : 'Traffic Signals' }}
          </span>
        </div>
        <button
          type="button"
          @click="toggleClickMode(clickMode)"
          title="Close tool"
          class="text-slate-400 hover:text-white text-sm leading-none px-1.5 py-0.5 rounded hover:bg-slate-800 cursor-pointer"
        >
          &times;
        </button>
      </div>

      <!-- Inspector 1: Stops -->
      <div v-if="clickMode === 'add-stop'" class="space-y-3">
          <!-- Selected Individual Stop Editor -->
          <template v-if="selectedStop">
            <div class="flex items-center justify-between gap-2 pb-2 border-b border-slate-800/80">
              <div class="min-w-0 flex-1">
                <input
                  :value="selectedStop.name"
                  @input="setSelectedStopName(($event.target as HTMLInputElement).value)"
                  type="text"
                  class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-[11px] font-bold text-sky-300 focus:outline-none focus:border-sky-400"
                />
                <div class="text-[10px] text-slate-400 mt-0.5">
                  Route km {{ (selectedStop.distFromStartM / 1000).toFixed(2) }} km
                </div>
              </div>
              <button
                type="button"
                @click="selectedStopId = null"
                class="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[10px] text-slate-200 shrink-0 cursor-pointer"
              >
                &larr; General
              </button>
            </div>

            <div>
              <div class="flex items-center justify-between text-[11px] mb-1">
                <span class="text-slate-300">Stop Dwell Time</span>
                <div class="flex items-center gap-1.5">
                  <span class="font-mono text-sky-300 font-semibold">
                    {{ selectedStop.dwellSec ?? dwellSec }}s
                  </span>
                  <span class="text-[10px] text-slate-500">
                    ({{ selectedStop.dwellSec !== undefined ? 'custom' : 'default' }})
                  </span>
                  <button
                    v-if="selectedStop.dwellSec !== undefined"
                    type="button"
                    @click="clearSelectedStopDwell"
                    class="text-[10px] text-sky-400 hover:underline cursor-pointer"
                  >
                    Reset
                  </button>
                </div>
              </div>
              <input
                :value="selectedStop.dwellSec ?? dwellSec"
                @input="setSelectedStopDwell(Number(($event.target as HTMLInputElement).value))"
                type="range"
                min="10"
                max="60"
                step="5"
                class="w-full accent-sky-400 cursor-pointer"
              />
            </div>

            <div>
              <label class="text-[11px] text-slate-300 block mb-1.5">Walk Coverage Circle</label>
              <div class="grid grid-cols-3 gap-1 bg-slate-950/80 p-1 rounded-xl border border-slate-800">
                <button
                  v-for="opt in ([
                    { val: 300, label: '300m (~4m)' },
                    { val: 500, label: '500m (~6m)' },
                    { val: 0, label: 'Off' },
                  ] as const)"
                  :key="opt.val"
                  type="button"
                  @click="walkRadiusM = opt.val"
                  :class="[
                    'py-1 px-2 rounded-lg text-[11px] font-medium transition cursor-pointer',
                    walkRadiusM === opt.val ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-slate-200',
                  ]"
                >
                  {{ opt.label }}
                </button>
              </div>
            </div>

            <button
              type="button"
              :disabled="stops.length <= 1"
              @click="removeSelectedStop"
              class="w-full py-1.5 px-2.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-rose-300 text-[11px] font-semibold transition cursor-pointer disabled:opacity-40"
            >
              Remove This Stop
            </button>
          </template>

          <!-- General Stop Settings -->
          <template v-else>
            <div>
              <div class="flex justify-between text-[11px] mb-1">
                <span class="text-slate-300">Stop Dwell Time</span>
                <span class="font-mono text-slate-200 font-semibold">{{ dwellSec }}s / stop</span>
              </div>
              <input
                v-model.number="dwellSec"
                type="range"
                min="15"
                max="45"
                step="5"
                class="w-full accent-sky-400 cursor-pointer"
              />
            </div>

            <div>
              <label class="text-[11px] text-slate-300 block mb-1.5">Walk Coverage Circles</label>
              <div class="grid grid-cols-3 gap-1 bg-slate-950/80 p-1 rounded-xl border border-slate-800">
                <button
                  v-for="opt in ([
                    { val: 300, label: '300m (~4m)' },
                    { val: 500, label: '500m (~6m)' },
                    { val: 0, label: 'Off' },
                  ] as const)"
                  :key="opt.val"
                  type="button"
                  @click="walkRadiusM = opt.val"
                  :class="[
                    'py-1 px-2 rounded-lg text-[11px] font-medium transition cursor-pointer',
                    walkRadiusM === opt.val ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-slate-200',
                  ]"
                >
                  {{ opt.label }}
                </button>
              </div>
            </div>
          </template>
        </div>

        <!-- Inspector 2: Bus Lanes -->
        <div v-if="clickMode === 'mark-lane'" class="space-y-2.5">
          <div class="flex items-center justify-between">
            <span class="text-[11px] text-slate-300 font-medium">Full-Line Bus Lane</span>
            <button
              type="button"
              role="switch"
              :aria-checked="fullRouteBusLane"
              @click="fullRouteBusLane = !fullRouteBusLane"
              class="inline-flex items-center gap-2 cursor-pointer"
            >
              <span :class="['text-[11px] font-semibold', fullRouteBusLane ? 'text-emerald-300' : 'text-slate-400']">
                {{ fullRouteBusLane ? 'ON' : 'OFF' }}
              </span>
              <span
                :class="[
                  'w-9 h-5 rounded-full p-0.5 transition-colors flex items-center',
                  fullRouteBusLane ? 'bg-emerald-500 justify-end' : 'bg-slate-700 justify-start',
                ]"
              >
                <span class="w-4 h-4 rounded-full bg-white shadow"></span>
              </span>
            </button>
          </div>

          <div class="grid grid-cols-3 gap-1 bg-slate-950/80 p-1 rounded-xl border border-slate-800">
            <button
              v-for="(info, key) in BUS_LANE_BENCHMARKS"
              :key="key"
              type="button"
              @click="busLaneType = key"
              :class="[
                'py-1 px-1.5 rounded-lg text-[10px] font-medium transition cursor-pointer',
                busLaneType === key ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40' : 'text-slate-400 hover:text-slate-200',
              ]"
            >
              {{ info.shortLabel }}
            </button>
          </div>
          <div class="text-[10px] text-slate-400">
            {{ BUS_LANE_BENCHMARKS[busLaneType].cities }} &bull; {{ BUS_LANE_BENCHMARKS[busLaneType].gainNote }}
          </div>

          <div v-if="busLaneSections.length > 0 && !fullRouteBusLane" class="space-y-1 pt-1 border-t border-slate-800/80">
            <div class="flex items-center justify-between text-[10px] text-slate-400">
              <span>Marked Sections ({{ busLaneSections.length }})</span>
              <button
                v-if="busLaneSections.length > 1"
                type="button"
                @click="busLaneSections = []"
                class="text-slate-400 hover:text-rose-400 cursor-pointer"
              >
                Clear all
              </button>
            </div>
            <div class="space-y-1 max-h-32 overflow-y-auto dark-scroll pr-0.5">
              <div
                v-for="(sec, idx) in busLaneSections"
                :key="sec.id"
                class="flex items-center justify-between text-[11px] bg-slate-950/70 border border-slate-800 rounded-lg px-2.5 py-1"
              >
                <span class="text-emerald-300 font-mono">
                  Section {{ idx + 1 }}: {{ (sec.startDistM / 1000).toFixed(2) }}–{{ (sec.endDistM / 1000).toFixed(2) }} km
                </span>
                <button
                  type="button"
                  @click="removeLaneSection(sec.id)"
                  class="text-slate-400 hover:text-rose-400 font-bold px-1 cursor-pointer"
                >
                  &times;
                </button>
              </div>
            </div>
          </div>

          <p v-else-if="!fullRouteBusLane" class="text-[10px] text-slate-500 pt-1 border-t border-slate-800/80">
            Use <strong>+ Bus Lane</strong> at the top to mark sections, or drag the green endpoint handles to extend/merge.
          </p>

          <div
            v-if="currentSim && currentSim.busLaneLengthKm > 0"
            class="flex items-center justify-between text-[11px] bg-emerald-500/10 border border-emerald-500/30 rounded-lg px-2.5 py-1.5 text-emerald-300"
          >
            <span>Coverage: <strong>{{ currentSim.busLaneLengthKm }}</strong> / {{ currentSim.totalLengthKm }} km</span>
            <span v-if="minSavedPerKm !== null"><strong>{{ minSavedPerKm }}m</strong> saved/km</span>
          </div>
        </div>

        <!-- Inspector 3: Smart Lights -->
        <div v-if="clickMode === 'add-signal'" class="space-y-3">
          <!-- Selected Individual Light Editor -->
          <template v-if="selectedLight">
            <div class="flex items-center justify-between gap-2 pb-2 border-b border-slate-800/80">
              <div class="min-w-0">
                <div class="text-[11px] font-bold text-sky-300 truncate">{{ selectedLight.name }}</div>
                <div class="text-[10px] text-slate-400">
                  Route km {{ (selectedLight.distFromStartM / 1000).toFixed(2) }} km
                </div>
              </div>
              <button
                type="button"
                @click="selectedLightId = null"
                class="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[10px] text-slate-200 shrink-0 cursor-pointer"
              >
                &larr; General
              </button>
            </div>

            <div class="flex items-center justify-between">
              <div>
                <div class="text-[11px] text-slate-200 font-semibold">Smart TSP on this light</div>
                <div class="text-[10px] text-slate-400">
                  {{ selectedLight.smart ? `Prioritized (${smartSignalSec}s delay)` : 'Standard signal timing' }}
                </div>
              </div>
              <button
                type="button"
                role="switch"
                :aria-checked="Boolean(selectedLight.smart)"
                @click="toggleSelectedLightSmart"
                class="inline-flex items-center gap-2 cursor-pointer"
              >
                <span :class="['text-[11px] font-semibold', selectedLight.smart ? 'text-violet-300' : 'text-slate-400']">
                  {{ selectedLight.smart ? 'ON' : 'OFF' }}
                </span>
                <span
                  :class="[
                    'w-9 h-5 rounded-full p-0.5 transition-colors flex items-center',
                    selectedLight.smart ? 'bg-violet-500 justify-end' : 'bg-slate-700 justify-start',
                  ]"
                >
                  <span class="w-4 h-4 rounded-full bg-white shadow"></span>
                </span>
              </button>
            </div>

            <div>
              <div class="flex items-center justify-between text-[11px] mb-1">
                <span class="text-slate-300">Red Light Delay</span>
                <div class="flex items-center gap-1.5">
                  <span class="font-mono text-rose-300 font-semibold">
                    {{ selectedLight.delaySec ?? normalSignalSec }}s
                  </span>
                  <span class="text-[10px] text-slate-500">
                    ({{ selectedLight.delaySec !== undefined ? 'custom' : 'default' }})
                  </span>
                  <button
                    v-if="selectedLight.delaySec !== undefined"
                    type="button"
                    @click="clearSelectedLightDelay"
                    class="text-[10px] text-sky-400 hover:underline cursor-pointer"
                  >
                    Reset
                  </button>
                </div>
              </div>
              <input
                :value="selectedLight.delaySec ?? normalSignalSec"
                @input="setSelectedLightDelay(Number(($event.target as HTMLInputElement).value))"
                type="range"
                min="15"
                max="90"
                step="5"
                class="w-full accent-sky-400 cursor-pointer"
              />
            </div>

            <button
              type="button"
              @click="removeSelectedLight"
              class="w-full py-1.5 px-2.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-rose-300 text-[11px] font-semibold transition cursor-pointer"
            >
              Remove This Light
            </button>
          </template>

          <!-- General Signal Settings (when no light is selected) -->
          <template v-else>
            <div class="flex items-center justify-between">
              <div>
                <div class="text-[11px] text-slate-200 font-semibold">Smart Traffic Lights (TSP)</div>
                <div class="text-[10px] text-slate-400">
                  {{ smartLightsCount }} / {{ trafficLights.length }} signals prioritized
                </div>
              </div>
              <button
                type="button"
                role="switch"
                :aria-checked="allSmartLights"
                @click="toggleAllSmartLights"
                class="inline-flex items-center gap-2 cursor-pointer"
              >
                <span :class="['text-[11px] font-semibold', allSmartLights ? 'text-violet-300' : 'text-slate-400']">
                  {{ allSmartLights ? 'ALL ON' : 'OFF' }}
                </span>
                <span
                  :class="[
                    'w-9 h-5 rounded-full p-0.5 transition-colors flex items-center',
                    allSmartLights ? 'bg-violet-500 justify-end' : 'bg-slate-700 justify-start',
                  ]"
                >
                  <span class="w-4 h-4 rounded-full bg-white shadow"></span>
                </span>
              </button>
            </div>

            <div class="w-full h-1.5 bg-slate-950 rounded-full overflow-hidden border border-slate-800">
              <div
                class="h-full bg-violet-400 transition-all duration-300"
                :style="{ width: `${trafficLights.length ? (smartLightsCount / trafficLights.length) * 100 : 0}%` }"
              ></div>
            </div>

            <div class="space-y-2">
              <div>
                <div class="flex justify-between text-[11px] mb-1">
                  <span class="text-slate-300">Normal Red Light Delay</span>
                  <span class="font-mono text-rose-300 font-semibold">{{ normalSignalSec }}s / light</span>
                </div>
                <input
                  v-model.number="normalSignalSec"
                  type="range"
                  min="15"
                  max="90"
                  step="5"
                  class="w-full accent-rose-400 cursor-pointer"
                />
              </div>

              <div>
                <div class="flex justify-between text-[11px] mb-1">
                  <span class="text-slate-300">Smart TSP Delay</span>
                  <span class="font-mono text-violet-300 font-semibold">{{ smartSignalSec }}s / light</span>
                </div>
                <input
                  v-model.number="smartSignalSec"
                  type="range"
                  min="0"
                  max="20"
                  step="2"
                  class="w-full accent-violet-400 cursor-pointer"
                />
              </div>
            </div>

            <div class="bg-slate-950/70 border border-slate-800 rounded-xl p-2.5 space-y-2 text-[11px] text-slate-400">
              <div class="flex justify-between">
                <span>Active Bus Stops:</span>
                <span class="text-slate-200 font-semibold">{{ stops.length }} (baseline {{ baselineStops.length }})</span>
              </div>
              <p class="text-[10px] text-slate-500">
                Click any traffic light on the map to edit its timing, drag to move, or right-click to remove.
              </p>
              <button
                type="button"
                @click="saveDefaultSignals"
                :disabled="defaultSignalsStatus === 'saving'"
                class="w-full py-1.5 px-2.5 rounded-lg bg-violet-500/15 hover:bg-violet-500/25 border border-violet-500/40 text-violet-200 text-[11px] font-semibold transition cursor-pointer disabled:opacity-50"
              >
                {{
                  defaultSignalsStatus === 'saving'
                    ? 'Saving...'
                    : defaultSignalsStatus === 'saved'
                      ? 'Saved to bus-line-3.json ✓'
                      : defaultSignalsStatus === 'error'
                        ? 'Save failed'
                        : `Save ${trafficLights.length} Lights as Permanent Default`
                }}
              </button>
            </div>
          </template>
        </div>
      </div>

    <!-- Minimal Floating Map Legend (Bottom Center-Right) -->
    <div class="hidden md:flex items-center gap-4 absolute bottom-4 left-[372px] z-20 px-3.5 py-2 rounded-full bg-slate-900/88 backdrop-blur-xl border border-slate-800 text-[11px] text-slate-300 shadow-xl pointer-events-auto">
      <span class="flex items-center gap-1.5"><span class="w-3 h-1 rounded-full bg-sky-400"></span>Route</span>
      <span class="flex items-center gap-1.5"><span class="w-3 h-1 rounded-full bg-emerald-400"></span>Bus Lane</span>
      <span class="flex items-center gap-1.5">
        <svg class="w-3.5 h-3.5 text-rose-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="7" y="2" width="10" height="20" rx="3"/><circle cx="12" cy="7" r="1.5" fill="currentColor"/></svg>
        Signal
      </span>
      <span class="flex items-center gap-1.5">
        <svg class="w-3.5 h-3.5 text-violet-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="7" y="2" width="10" height="20" rx="3"/><circle cx="12" cy="17" r="1.5" fill="currentColor"/></svg>
        Smart TSP
      </span>
    </div>

    <!-- Loading / Error Toast -->
    <div
      v-if="loading"
      class="absolute top-4 right-4 z-30 bg-slate-900/90 border border-slate-700 rounded-xl px-4 py-2 text-xs text-slate-200 shadow-xl"
    >
      Loading Bus Line 3 route &amp; stops...
    </div>
    <div
      v-if="error"
      class="absolute top-4 right-4 z-30 bg-rose-950/90 border border-rose-700 rounded-xl px-4 py-2 text-xs text-rose-200 shadow-xl"
    >
      {{ error }}
    </div>
  </div>
</template>

<style scoped>
:deep(.bus-route-arrow-icon) {
  pointer-events: none;
  background: transparent;
  border: none;
}
</style>
