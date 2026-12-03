<script setup lang="ts">
import { ref, computed, onMounted, watch, nextTick } from 'vue'
import TrafficMap from './components/TrafficMap.vue'
import TimelapseBar from './components/TimelapseBar.vue'
import BottlenecksSidebar from './components/BottlenecksSidebar.vue'
import RainComparisonModal from './components/RainComparisonModal.vue'
import AnalyticsPage from './components/AnalyticsPage.vue'
import {
  type BaselineMode,
  type Corridor,
  type DaySummary,
  type DayDataResponse,
  type CorridorSnapshot,
  type CorridorComparison,
  type WeatherLog,
  BASELINE_MODE_OPTIONS,
  getCongestionStyle,
  resolveCorridorBaseline,
} from './types'

const mapRef = ref<InstanceType<typeof TrafficMap> | null>(null)

const corridors = ref<Corridor[]>([])
const dates = ref<DaySummary[]>([])
const selectedDate = ref<string>('2026-11-29') // Default to rainy day to showcase full color range
const dayData = ref<DayDataResponse | null>(null)
const selectedSlotIndex = ref<number>(36) // Default to 18:00 evening rush hour (slot 36 of 48)
const selectedCorridorId = ref<string | null>(null)

const comparisonItems = ref<CorridorComparison[]>([])
const showComparisonModal = ref<boolean>(false)
const presentationMode = ref<boolean>(false)
const activeView = ref<'map' | 'analytics'>('map')

const savedMode = typeof window !== 'undefined' ? window.localStorage.getItem('batumi_baseline_mode') : null
const baselineMode = ref<BaselineMode>(
  savedMode === 'google_static' || savedMode === 'road_limit' || savedMode === 'observed_max'
    ? savedMode
    : 'observed_max'
)

const activeBaselineOption = computed(
  () => BASELINE_MODE_OPTIONS.find((o) => o.id === baselineMode.value) ?? BASELINE_MODE_OPTIONS[0]!
)

const loading = ref<boolean>(true)
const error = ref<string | null>(null)

const totalSlots = computed(() => dayData.value?.weather.length ?? 48)

const currentWeather = computed<WeatherLog | null>(() => {
  if (!dayData.value || dayData.value.weather.length === 0) return null
  return dayData.value.weather[selectedSlotIndex.value] ?? dayData.value.weather[0] ?? null
})

const currentTimestamp = computed(() => {
  return currentWeather.value ? currentWeather.value.timestamp : ''
})

const currentTimeLabel = computed(() => {
  return currentTimestamp.value ? currentTimestamp.value.slice(11, 16) : '18:00'
})

const corridorSnapshots = computed<CorridorSnapshot[]>(() => {
  const ts = currentTimestamp.value
  const trafficAtTime = new Map(
    (dayData.value?.traffic ?? [])
      .filter((t) => t.timestamp === ts)
      .map((t) => [t.corridor_id, t])
  )

  const colTitle = activeBaselineOption.value.baselineColumnTitle

  return corridors.value.map((c) => {
    const log = trafficAtTime.get(c.id)
    const fallbackBase = resolveCorridorBaseline(c, baselineMode.value, null)
    const currentSpeed = log ? log.current_speed : Number((fallbackBase * 0.9).toFixed(1))
    const freeFlowSpeed = resolveCorridorBaseline(c, baselineMode.value, log?.free_flow_speed)
    const style = getCongestionStyle(currentSpeed, freeFlowSpeed)

    return {
      ...c,
      currentSpeed,
      freeFlowSpeed,
      baselineLabel: colTitle,
      ...style,
    }
  })
})

const cityAvgRatio = computed(() => {
  if (corridorSnapshots.value.length === 0) return 1
  const sum = corridorSnapshots.value.reduce((acc, c) => acc + c.ratio, 0)
  return sum / corridorSnapshots.value.length
})

function handleSelectAndFocusCorridor(id: string) {
  activeView.value = 'map'
  selectedCorridorId.value = id
  nextTick(() => {
    mapRef.value?.focusCorridor(id)
  })
}

function jumpToHour(targetTime: string) {
  const weather = dayData.value?.weather ?? []
  if (weather.length === 0) return
  const exactIdx = weather.findIndex((w) => w.timestamp.slice(11, 16) === targetTime)
  if (exactIdx !== -1) {
    selectedSlotIndex.value = exactIdx
    return
  }
  const targetHour = Number(targetTime.slice(0, 2))
  let bestIdx = 0
  let bestDiff = Infinity
  weather.forEach((w, idx) => {
    const h = Number(w.timestamp.slice(11, 13))
    const diff = Math.abs(h - targetHour)
    if (diff < bestDiff) {
      bestDiff = diff
      bestIdx = idx
    }
  })
  selectedSlotIndex.value = bestIdx
}

async function handleJumpToPreset(preset: 'dry-rush' | 'rainy-rush') {
  if (preset === 'dry-rush') {
    const dryDay = dates.value.find((d) => d.max_rain_mm === 0)
    if (dryDay && dryDay.date !== selectedDate.value) {
      selectedDate.value = dryDay.date
      await fetchDayData(dryDay.date)
    }
    jumpToHour('18:00')
  } else {
    const rainyDay = dates.value.find((d) => d.max_rain_mm >= 2.0) ?? dates.value.find((d) => d.max_rain_mm > 0)
    if (rainyDay && rainyDay.date !== selectedDate.value) {
      selectedDate.value = rainyDay.date
      await fetchDayData(rainyDay.date)
    }
    jumpToHour('18:00')
  }
  showComparisonModal.value = false
}

async function fetchDayData(date: string) {
  loading.value = true
  error.value = null
  try {
    const dayRes = await fetch(`/api/day?date=${encodeURIComponent(date)}`)
    if (!dayRes.ok) {
      throw new Error(`Failed to load traffic logs for ${date}`)
    }
    const json: DayDataResponse = await dayRes.json()
    dayData.value = json
    if (json.weather.length > 0 && selectedSlotIndex.value >= json.weather.length) {
      selectedSlotIndex.value = json.weather.length - 1
    }
  } catch (err) {
    error.value = err instanceof Error ? err.message : 'Unknown error loading day data'
  } finally {
    loading.value = false
  }
}

async function fetchComparisonData() {
  try {
    const res = await fetch(`/api/comparison?baselineMode=${encodeURIComponent(baselineMode.value)}`)
    if (res.ok) {
      comparisonItems.value = await res.json()
    }
  } catch {
    // Ignore optional comparison fetch error
  }
}

async function loadInitialData() {
  loading.value = true
  error.value = null
  try {
    const [corridorsRes, datesRes, comparisonRes] = await Promise.all([
      fetch('/api/corridors'),
      fetch('/api/dates'),
      fetch(`/api/comparison?baselineMode=${encodeURIComponent(baselineMode.value)}`),
    ])

    if (!corridorsRes.ok || !datesRes.ok) {
      throw new Error('Failed to load initial data from backend API')
    }

    corridors.value = await corridorsRes.json()
    const availableDates: DaySummary[] = await datesRes.json()
    dates.value = availableDates

    if (comparisonRes.ok) {
      comparisonItems.value = await comparisonRes.json()
    }

    if (availableDates.length > 0) {
      const hasDefault = availableDates.some((d) => d.date === selectedDate.value)
      if (!hasDefault && availableDates[0]) {
        selectedDate.value = availableDates[0].date
      }
    }

    await fetchDayData(selectedDate.value)
  } catch (err) {
    error.value = err instanceof Error ? err.message : 'Unknown error loading data'
    loading.value = false
  }
}

watch(selectedDate, (newDate) => {
  if (newDate) {
    fetchDayData(newDate)
  }
})

watch(baselineMode, (newMode) => {
  if (typeof window !== 'undefined') {
    window.localStorage.setItem('batumi_baseline_mode', newMode)
  }
  fetchComparisonData()
})

onMounted(() => {
  loadInitialData()
})
</script>

<template>
  <AnalyticsPage
    v-if="activeView === 'analytics'"
    :corridors="corridors"
    v-model:baseline-mode="baselineMode"
    @back-to-map="activeView = 'map'"
    @focus-corridor-on-map="handleSelectAndFocusCorridor"
  />

  <div v-show="activeView === 'map'" class="relative w-screen h-screen overflow-hidden bg-slate-950 text-slate-100 select-none">
    <!-- Full-screen Interactive Leaflet Dark Map -->
    <TrafficMap
      ref="mapRef"
      :corridors="corridorSnapshots"
      :selected-corridor-id="selectedCorridorId"
      @select-corridor="(id) => (selectedCorridorId = id)"
    />

    <!-- Top-Left Title, Action Buttons & Congestion Color Legend Overlay -->
    <div class="absolute top-4 left-4 z-20 flex flex-col gap-3 pointer-events-auto max-w-sm">
      <div class="bg-slate-900/92 backdrop-blur-xl border border-slate-800 rounded-2xl px-4 py-3 shadow-2xl">
        <div class="flex items-center justify-between gap-3">
          <div class="flex items-center gap-2.5">
            <span class="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse"></span>
            <h1 class="text-base font-bold tracking-tight text-white">
              Batumi Traffic &amp; Bottleneck Heatmap
            </h1>
          </div>
        </div>

        <p class="text-xs text-slate-400 mt-1">
          {{ corridors.length }} Active Corridors • Snapshot:
          <span class="text-slate-200 font-mono font-semibold">{{ dayData?.date }} {{ currentTimeLabel }}</span>
        </p>

        <!-- Pitch Action Toolbar (hidden when Presentation Mode is active) -->
        <div v-if="!presentationMode" class="flex flex-wrap items-center gap-2 mt-3 pt-2.5 border-t border-slate-800/90">
          <button
            type="button"
            @click="activeView = 'analytics'"
            class="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-300 text-xs font-semibold transition cursor-pointer"
          >
            <span>📊</span>
            <span>Historical &amp; Reconstruction Data</span>
          </button>

          <button
            type="button"
            @click="showComparisonModal = true"
            class="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/40 text-sky-300 text-xs font-semibold transition cursor-pointer"
          >
            <span>☀️ vs ⛈️</span>
            <span>Dry vs. Rainy Analysis</span>
          </button>

          <button
            type="button"
            @click="presentationMode = true"
            title="Hide controls for projector / screen-sharing"
            class="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 hover:text-white text-xs font-medium transition cursor-pointer"
          >
            <span>📽️</span>
            <span>Presentation Mode</span>
          </button>
        </div>
      </div>

      <!-- Congestion Ratio Legend + Easy Baseline Switcher -->
      <div class="bg-slate-900/90 backdrop-blur-md border border-slate-800 rounded-2xl px-4 py-3 shadow-xl">
        <div class="flex items-center justify-between gap-2 mb-2">
          <div class="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Baseline Speed Mode
          </div>
        </div>

        <!-- 3-Way Segmented Switcher -->
        <div class="grid grid-cols-3 gap-1 p-1 rounded-xl bg-slate-950/90 border border-slate-800 mb-2">
          <button
            v-for="opt in BASELINE_MODE_OPTIONS"
            :key="opt.id"
            type="button"
            @click="baselineMode = opt.id"
            :title="opt.description"
            class="px-2 py-1.5 rounded-lg text-[11px] font-semibold transition cursor-pointer text-center leading-tight"
            :class="
              baselineMode === opt.id
                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 shadow-sm'
                : 'text-slate-400 hover:text-slate-200 border border-transparent'
            "
          >
            {{ opt.shortLabel }}
          </button>
        </div>

        <p class="text-[10px] text-slate-400 mb-2.5 leading-snug">
          {{ activeBaselineOption.description }}
        </p>

        <div class="pt-2 border-t border-slate-800/80">
          <div class="text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
            Flow Color (Current / {{ activeBaselineOption.shortLabel }})
          </div>
          <div class="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
            <div class="flex items-center gap-2">
              <span class="w-3 h-1.5 rounded-full bg-[#22c55e]"></span>
              <span class="text-slate-200">Free flow <span class="text-slate-400">(&ge;75%)</span></span>
            </div>
            <div class="flex items-center gap-2">
              <span class="w-3 h-1.5 rounded-full bg-[#eab308]"></span>
              <span class="text-slate-200">Moderate <span class="text-slate-400">(50-74%)</span></span>
            </div>
            <div class="flex items-center gap-2">
              <span class="w-3 h-1.5 rounded-full bg-[#f97316]"></span>
              <span class="text-slate-200">Heavy <span class="text-slate-400">(30-49%)</span></span>
            </div>
            <div class="flex items-center gap-2">
              <span class="w-3 h-1.5 rounded-full bg-[#ef4444]"></span>
              <span class="text-slate-200">Gridlock <span class="text-slate-400">(&lt;30%)</span></span>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Subtle Exit Presentation Mode Pill -->
    <button
      v-if="presentationMode"
      type="button"
      @click="presentationMode = false"
      class="fixed bottom-4 right-16 z-30 px-3 py-1.5 rounded-full bg-slate-900/80 hover:bg-slate-800 border border-slate-700/80 text-[11px] text-slate-300 hover:text-white backdrop-blur-md transition cursor-pointer pointer-events-auto"
    >
      Exit Presentation Mode
    </button>

    <!-- Top-Right Top 5 Bottlenecks Sidebar -->
    <BottlenecksSidebar
      :corridors="corridorSnapshots"
      :selected-corridor-id="selectedCorridorId"
      :time-label="currentTimeLabel"
      :baseline-label="activeBaselineOption.shortLabel"
      @select-corridor="handleSelectAndFocusCorridor"
    />

    <!-- Dry vs. Rainy Day Comparison Modal -->
    <RainComparisonModal
      :open="showComparisonModal"
      :items="comparisonItems"
      :baseline-label="activeBaselineOption.shortLabel"
      @close="showComparisonModal = false"
      @select-corridor="handleSelectAndFocusCorridor"
      @jump-to-preset="handleJumpToPreset"
    />

    <!-- Loading / Error Banner -->
    <div
      v-if="loading || error"
      class="fixed top-4 left-1/2 -translate-x-1/2 z-30 bg-slate-900/95 border border-slate-800 rounded-xl px-4 py-2 text-xs shadow-lg"
    >
      <span v-if="loading" class="text-slate-300 animate-pulse">Loading Batumi corridors...</span>
      <span v-else-if="error" class="text-red-400">{{ error }}</span>
    </div>

    <!-- Bottom Floating 24-Hour Timelapse Slider & Weather Bar -->
    <TimelapseBar
      :dates="dates"
      v-model:selected-date="selectedDate"
      v-model:slot-index="selectedSlotIndex"
      :total-slots="totalSlots"
      :weather-slots="dayData?.weather ?? []"
      :time-label="currentTimeLabel"
      :current-weather="currentWeather"
      :city-avg-ratio="cityAvgRatio"
    />
  </div>
</template>
