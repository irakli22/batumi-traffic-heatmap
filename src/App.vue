<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, watch, nextTick } from 'vue'
import TrafficMap from './components/TrafficMap.vue'
import TimelapseBar from './components/TimelapseBar.vue'
import BottlenecksSidebar from './components/BottlenecksSidebar.vue'
import AnalyticsPage from './components/AnalyticsPage.vue'
import BusSimulatorPage from './components/BusSimulatorPage.vue'
import LanguageSwitcher from './components/LanguageSwitcher.vue'
import { useI18n } from './i18n'
import {
  type Corridor,
  type DaySummary,
  type DayDataResponse,
  type CorridorSnapshot,
  type CorridorComparison,
  type WeatherLog,
  getCongestionStyle,
} from './types'

const { t } = useI18n()

const mapRef = ref<InstanceType<typeof TrafficMap> | null>(null)

const corridors = ref<Corridor[]>([])
const dates = ref<DaySummary[]>([])
const selectedDate = ref<string>('2026-11-29') // Default to rainy day to showcase full color range
const dayData = ref<DayDataResponse | null>(null)
const selectedSlotIndex = ref<number>(36) // Default to 18:00 evening rush hour (slot 36 of 48)
const selectedCorridorId = ref<string | null>(null)

const comparisonItems = ref<CorridorComparison[]>([])
const showMobileLegend = ref<boolean>(false)
function parseViewFromHash(): 'map' | 'analytics' | 'bus' {
  const h = window.location.hash
  if (h.startsWith('#bus')) return 'bus'
  if (h.startsWith('#analytics')) return 'analytics'
  return 'map'
}

const activeView = ref<'map' | 'analytics' | 'bus'>(parseViewFromHash())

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

  return corridors.value.map((c) => {
    const log = trafficAtTime.get(c.id)
    const freeFlowSpeed = c.observedMaxSpeed ?? log?.free_flow_speed ?? 45
    const currentSpeed = log ? log.current_speed : Number((freeFlowSpeed * 0.9).toFixed(1))
    const style = getCongestionStyle(currentSpeed, freeFlowSpeed)

    return {
      ...c,
      currentSpeed,
      freeFlowSpeed,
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
  activeView.value = 'map'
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
}

async function fetchDayData(date: string) {
  loading.value = true
  error.value = null
  try {
    const dayRes = await fetch(`/api/day?date=${encodeURIComponent(date)}`)
    if (!dayRes.ok) {
      throw new Error(t('failedLoadTraffic', { date }))
    }
    const json: DayDataResponse = await dayRes.json()
    dayData.value = json
    if (json.weather.length > 0 && selectedSlotIndex.value >= json.weather.length) {
      selectedSlotIndex.value = json.weather.length - 1
    }
  } catch (err) {
    error.value = err instanceof Error ? err.message : t('unknownDayError')
  } finally {
    loading.value = false
  }
}

async function loadInitialData() {
  loading.value = true
  error.value = null
  try {
    const [corridorsRes, datesRes, comparisonRes] = await Promise.all([
      fetch('/api/corridors'),
      fetch('/api/dates'),
      fetch('/api/comparison'),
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

watch(activeView, (view) => {
  if (view === 'bus') {
    if (!window.location.hash.startsWith('#bus')) {
      window.location.hash = '#bus'
    }
  } else if (view === 'analytics') {
    if (!window.location.hash.startsWith('#analytics')) {
      window.location.hash = '#analytics'
    }
  } else if (window.location.hash) {
    history.replaceState(null, '', window.location.pathname + window.location.search)
  }
})

function handleHashChange() {
  activeView.value = parseViewFromHash()
}

onMounted(() => {
  window.addEventListener('hashchange', handleHashChange)
  loadInitialData()
})

onBeforeUnmount(() => {
  window.removeEventListener('hashchange', handleHashChange)
})
</script>

<template>
  <div class="flex flex-col w-screen h-[100dvh] overflow-hidden bg-slate-950 text-slate-100 select-none">
    <!-- Unified Top Navigation Bar -->
    <header class="h-14 shrink-0 z-40 bg-slate-950/95 backdrop-blur-xl border-b border-slate-800/90 px-3 sm:px-5 flex items-center justify-between gap-3">
      <!-- Brand & Live Snapshot -->
      <div class="flex items-center gap-2.5 min-w-0">
        <div class="w-8 h-8 rounded-xl bg-gradient-to-br from-emerald-500/20 to-sky-500/20 border border-emerald-500/40 flex items-center justify-center shrink-0">
          <span class="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse"></span>
        </div>
        <div class="min-w-0">
          <h1 class="text-sm sm:text-[15px] font-bold tracking-tight text-white truncate">
            {{ t('appTitle') }}
          </h1>
          <p class="hidden xl:block text-[11px] text-slate-400 leading-tight">
            {{ t('activeCorridorsSnapshot', { count: corridors.length }) }}
            <span class="text-slate-200 font-mono font-semibold">{{ dayData?.date }} {{ currentTimeLabel }}</span>
          </p>
        </div>
      </div>

      <!-- Desktop Center Segmented Navigation -->
      <nav class="hidden md:flex items-center bg-slate-900 p-1 rounded-xl border border-slate-800/90 shrink-0">
        <button
          type="button"
          @click="activeView = 'map'"
          :class="[
            'flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer whitespace-nowrap',
            activeView === 'map'
              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 shadow-sm'
              : 'text-slate-400 hover:text-white border border-transparent',
          ]"
        >
          <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="3 6 9 3 15 6 21 3 21 18 15 21 9 18 3 21"/><line x1="9" x2="9" y1="3" y2="18"/><line x1="15" x2="15" y1="6" y2="21"/></svg>
          <span>{{ t('navMap') }}</span>
        </button>

        <button
          type="button"
          @click="activeView = 'bus'"
          :class="[
            'flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer whitespace-nowrap',
            activeView === 'bus'
              ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40 shadow-sm'
              : 'text-slate-400 hover:text-white border border-transparent',
          ]"
        >
          <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 6v6M16 6v6M2 12h20M4 18h16v-8a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v8z"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="18" r="2"/></svg>
          <span>{{ t('navBus') }}</span>
        </button>

        <button
          type="button"
          @click="activeView = 'analytics'"
          :class="[
            'flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer whitespace-nowrap',
            activeView === 'analytics'
              ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40 shadow-sm'
              : 'text-slate-400 hover:text-white border border-transparent',
          ]"
        >
          <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v18h18"/><path d="m19 9-5 5-4-4-3 3"/></svg>
          <span>{{ t('navAnalytics') }}</span>
        </button>
      </nav>

      <!-- Right Utility Actions -->
      <div class="flex items-center gap-2 shrink-0">
        <LanguageSwitcher />
      </div>
    </header>

    <!-- Main Workspace -->
    <main class="relative flex-1 min-h-0 overflow-hidden">
      <AnalyticsPage
        v-if="activeView === 'analytics'"
        :corridors="corridors"
        :comparison-items="comparisonItems"
        @back-to-map="activeView = 'map'"
        @focus-corridor-on-map="handleSelectAndFocusCorridor"
        @jump-to-preset="handleJumpToPreset"
      />

      <BusSimulatorPage
        v-else-if="activeView === 'bus'"
        :corridors="corridorSnapshots"
        :time-label="currentTimeLabel"
        :date-label="dayData?.date ?? selectedDate"
        @back-to-map="activeView = 'map'"
      />

      <div v-show="activeView === 'map'" class="relative w-full h-full overflow-hidden">
        <!-- Full-bleed Interactive Leaflet Dark Map -->
        <TrafficMap
          ref="mapRef"
          :corridors="corridorSnapshots"
          :selected-corridor-id="selectedCorridorId"
          @select-corridor="(id) => (selectedCorridorId = id)"
        />

        <!-- Minimal Floating Congestion Legend Pill (Top-Left) -->
        <div class="absolute top-3 left-3 z-20 pointer-events-auto flex flex-col items-start gap-2">
          <button
            type="button"
            @click="showMobileLegend = !showMobileLegend"
            class="sm:hidden flex items-center gap-1.5 px-2.5 py-1.5 rounded-full bg-slate-900/90 backdrop-blur-xl border border-slate-700/80 text-[11px] font-semibold text-slate-200 shadow-lg cursor-pointer"
          >
            <span class="w-2 h-2 rounded-full bg-emerald-400"></span>
            <span>{{ t('levelFreeFlow') }} / {{ t('levelGridlock') }}</span>
          </button>

          <div
            :class="[
              'bg-slate-900/88 backdrop-blur-xl border border-slate-800/90 rounded-2xl sm:rounded-full px-3.5 py-2 shadow-xl text-[11px]',
              showMobileLegend ? 'flex flex-col sm:flex-row gap-2 sm:gap-3.5' : 'hidden sm:flex items-center gap-3.5',
            ]"
          >
            <div class="flex items-center gap-1.5 whitespace-nowrap">
              <span class="w-2.5 h-2.5 rounded-full bg-[#22c55e]"></span>
              <span class="text-slate-200 font-medium">{{ t('levelFreeFlow') }}</span>
              <span class="text-slate-400">{{ t('legendFreeFlowRange') }}</span>
            </div>
            <div class="flex items-center gap-1.5 whitespace-nowrap">
              <span class="w-2.5 h-2.5 rounded-full bg-[#eab308]"></span>
              <span class="text-slate-200 font-medium">{{ t('levelModerate') }}</span>
              <span class="text-slate-400">{{ t('legendModerateRange') }}</span>
            </div>
            <div class="flex items-center gap-1.5 whitespace-nowrap">
              <span class="w-2.5 h-2.5 rounded-full bg-[#f97316]"></span>
              <span class="text-slate-200 font-medium">{{ t('levelHeavy') }}</span>
              <span class="text-slate-400">{{ t('legendHeavyRange') }}</span>
            </div>
            <div class="flex items-center gap-1.5 whitespace-nowrap">
              <span class="w-2.5 h-2.5 rounded-full bg-[#ef4444]"></span>
              <span class="text-slate-200 font-medium">{{ t('levelGridlock') }}</span>
              <span class="text-slate-400">{{ t('legendGridlockRange') }}</span>
            </div>
          </div>
        </div>

        <!-- Top-Right Top 5 Bottlenecks Sidebar -->
        <BottlenecksSidebar
          :corridors="corridorSnapshots"
          :selected-corridor-id="selectedCorridorId"
          :time-label="currentTimeLabel"
          @select-corridor="handleSelectAndFocusCorridor"
        />

        <!-- Loading / Error Banner -->
        <div
          v-if="loading || error"
          class="absolute top-3 left-1/2 -translate-x-1/2 z-30 bg-slate-900/95 border border-slate-800 rounded-xl px-4 py-2 text-xs shadow-lg"
        >
          <span v-if="loading" class="text-slate-300 animate-pulse">{{ t('loadingCorridors') }}</span>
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
    </main>

    <!-- Mobile Bottom Navigation Bar (< md) -->
    <nav class="md:hidden shrink-0 z-40 bg-slate-950/95 backdrop-blur-xl border-t border-slate-800/90 grid grid-cols-3 px-2 py-1.5">
      <button
        type="button"
        @click="activeView = 'map'"
        :class="[
          'flex flex-col items-center justify-center gap-0.5 py-1 rounded-xl text-[10px] font-semibold transition cursor-pointer',
          activeView === 'map' ? 'text-emerald-300 bg-emerald-500/10' : 'text-slate-400',
        ]"
      >
        <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="3 6 9 3 15 6 21 3 21 18 15 21 9 18 3 21"/><line x1="9" x2="9" y1="3" y2="18"/><line x1="15" x2="15" y1="6" y2="21"/></svg>
        <span class="truncate max-w-full px-1">{{ t('navMap') }}</span>
      </button>

      <button
        type="button"
        @click="activeView = 'bus'"
        :class="[
          'flex flex-col items-center justify-center gap-0.5 py-1 rounded-xl text-[10px] font-semibold transition cursor-pointer',
          activeView === 'bus' ? 'text-amber-300 bg-amber-500/10' : 'text-slate-400',
        ]"
      >
        <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 6v6M16 6v6M2 12h20M4 18h16v-8a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v8z"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="18" r="2"/></svg>
        <span class="truncate max-w-full px-1">{{ t('navBus') }}</span>
      </button>

      <button
        type="button"
        @click="activeView = 'analytics'"
        :class="[
          'flex flex-col items-center justify-center gap-0.5 py-1 rounded-xl text-[10px] font-semibold transition cursor-pointer',
          activeView === 'analytics' ? 'text-sky-300 bg-sky-500/10' : 'text-slate-400',
        ]"
      >
        <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v18h18"/><path d="m19 9-5 5-4-4-3 3"/></svg>
        <span class="truncate max-w-full px-1">{{ t('navAnalytics') }}</span>
      </button>
    </nav>
  </div>
</template>
