<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, watch } from 'vue'
import L from 'leaflet'
import type { CorridorSnapshot } from '../types'
import { useI18n } from '../i18n'

const { locale, t, translateLevel } = useI18n()

const props = defineProps<{
  corridors: CorridorSnapshot[]
  selectedCorridorId?: string | null
}>()

const emit = defineEmits<{
  (e: 'selectCorridor', id: string): void
}>()

const mapContainer = ref<HTMLElement | null>(null)
let map: L.Map | null = null
const polylineLayers = new Map<string, { glow: L.Polyline; main: L.Polyline }>()

function buildPopupHtml(c: CorridorSnapshot): string {
  return `
    <div style="min-width: 210px; padding: 2px 0;">
      <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:6px;">
        <span style="font-weight:700; font-size:14px; color:#f8fafc;">${c.name}</span>
      </div>
      <div style="display:inline-flex; align-items:center; gap:6px; padding:2px 8px; border-radius:9999px; font-size:11px; font-weight:600; background:${c.color}22; color:${c.color}; border:1px solid ${c.color}55; margin-bottom:10px;">
        <span style="width:7px; height:7px; border-radius:9999px; background:${c.color}; display:inline-block;"></span>
        ${translateLevel(c.levelLabel)}
      </div>
      <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px; background:rgba(2,6,23,0.65); padding:8px 10px; border-radius:8px; border:1px solid rgba(51,65,85,0.6);">
        <div>
          <div style="font-size:10px; color:#94a3b8; text-transform:uppercase;">${t('popupCurrent')}</div>
          <div style="font-size:15px; font-weight:700; color:#f8fafc;">${c.currentSpeed.toFixed(1)} <span style="font-size:11px; font-weight:400; color:#94a3b8;">${t('kmh')}</span></div>
        </div>
        <div>
          <div style="font-size:10px; color:#94a3b8; text-transform:uppercase;">${t('popupObservedMax')}</div>
          <div style="font-size:15px; font-weight:700; color:#cbd5e1;">${c.freeFlowSpeed.toFixed(1)} <span style="font-size:11px; font-weight:400; color:#94a3b8;">${t('kmh')}</span></div>
        </div>
      </div>
      <div style="margin-top:8px; display:flex; justify-content:space-between; font-size:12px; color:#cbd5e1;">
        <span style="color:#94a3b8;">${t('popupSpeedDropDelay')}</span>
        <span style="font-weight:700; color:${c.color};">-${c.delayPercent}%</span>
      </div>
    </div>
  `
}

function renderPolylines() {
  if (!map) return

  for (const c of props.corridors) {
    const existing = polylineLayers.get(c.id)
    const isSelected = props.selectedCorridorId === c.id

    if (existing) {
      existing.glow.setStyle({
        color: c.color,
        weight: isSelected ? 18 : 13,
        opacity: isSelected ? 0.45 : 0.25,
      })

      existing.main.setStyle({
        color: c.color,
        weight: isSelected ? 8 : 6,
        opacity: 0.95,
      })

      if (existing.main.getPopup()) {
        existing.main.setPopupContent(buildPopupHtml(c))
      }
    } else {
      // Subtle outer glow polyline for better dark-map visibility
      const glow = L.polyline(c.coordinates, {
        color: c.color,
        weight: 13,
        opacity: 0.25,
        lineCap: 'round',
        lineJoin: 'round',
        interactive: false,
        className: 'corridor-polyline',
      }).addTo(map)

      // Crisp main road polyline
      const main = L.polyline(c.coordinates, {
        color: c.color,
        weight: 6,
        opacity: 0.95,
        lineCap: 'round',
        lineJoin: 'round',
        className: 'corridor-polyline',
      }).addTo(map)

      main.bindPopup(buildPopupHtml(c), {
        closeButton: true,
        offset: [0, -4],
      })

      main.on('mouseover', () => {
        main.setStyle({ weight: 8 })
        glow.setStyle({ weight: 18, opacity: 0.4 })
      })

      main.on('mouseout', () => {
        const stillSelected = props.selectedCorridorId === c.id
        main.setStyle({ weight: stillSelected ? 8 : 6 })
        glow.setStyle({ weight: stillSelected ? 18 : 13, opacity: stillSelected ? 0.45 : 0.25 })
      })

      main.on('click', () => {
        emit('selectCorridor', c.id)
      })

      polylineLayers.set(c.id, { glow, main })
    }
  }
}

function focusCorridor(id: string) {
  if (!map) return
  const target = props.corridors.find((c) => c.id === id)
  const layer = polylineLayers.get(id)
  if (target && layer) {
    map.flyTo([target.lat, target.lon], Math.max(map.getZoom(), 14), { duration: 0.5 })
    layer.main.openPopup([target.lat, target.lon])
  }
}

defineExpose({ focusCorridor })

onMounted(() => {
  if (!mapContainer.value) return

  // Centered on Batumi: 41.6420, 41.6350, zoom 13 (from PROJECT_SPEC.md)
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

  renderPolylines()
})

watch(
  () => [props.corridors, props.selectedCorridorId, locale.value],
  () => {
    renderPolylines()
  },
  { deep: true }
)

onBeforeUnmount(() => {
  if (map) {
    map.remove()
    map = null
  }
})
</script>

<template>
  <div ref="mapContainer" class="w-full h-full z-0"></div>
</template>
