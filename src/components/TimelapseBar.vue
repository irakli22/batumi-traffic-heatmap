<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { DaySummary, WeatherLog } from '../types'

const props = defineProps<{
  dates: DaySummary[]
  selectedDate: string
  slotIndex: number
  totalSlots: number
  timeLabel: string
  currentWeather: WeatherLog | null
  cityAvgRatio: number
}>()

const emit = defineEmits<{
  (e: 'update:selectedDate', date: string): void
  (e: 'update:slotIndex', index: number): void
}>()

const isPlaying = ref(false)
const speedOptions = [
  { label: '0.5x', ms: 1000 },
  { label: '1x', ms: 600 },
  { label: '2x', ms: 300 },
] as const
const speedIndex = ref(1) // Default to 1x (600ms per 30-min slot — comfortable, slower pace)
const currentSpeedOption = computed(() => speedOptions[speedIndex.value] ?? speedOptions[1])

let timer: ReturnType<typeof setInterval> | null = null

function startPlay() {
  if (timer) clearInterval(timer)
  isPlaying.value = true
  timer = setInterval(() => {
    const maxSlot = Math.max(1, props.totalSlots)
    const next = (props.slotIndex + 1) % maxSlot
    emit('update:slotIndex', next)
  }, currentSpeedOption.value.ms)
}

function cycleSpeed() {
  speedIndex.value = (speedIndex.value + 1) % speedOptions.length
  if (isPlaying.value) {
    startPlay()
  }
}

function stopPlay() {
  isPlaying.value = false
  if (timer) {
    clearInterval(timer)
    timer = null
  }
}

function togglePlay() {
  if (isPlaying.value) {
    stopPlay()
  } else {
    startPlay()
  }
}

function stepBy(delta: number) {
  stopPlay()
  const maxSlot = Math.max(1, props.totalSlots)
  const next = (props.slotIndex + delta + maxSlot) % maxSlot
  emit('update:slotIndex', next)
}

function jumpToTime(slot: number) {
  stopPlay()
  emit('update:slotIndex', slot)
}

watch(
  () => props.selectedDate,
  () => {
    // Pause playback briefly if needed or keep playing seamlessly
  }
)

onBeforeUnmount(() => {
  stopPlay()
})

const weatherInfo = computed(() => {
  const w = props.currentWeather
  if (!w) {
    return {
      icon: '☁️',
      label: 'Cloudy',
      temp: '--°C',
      rain: '0.0 mm/h',
      isRaining: false,
      isHeavyRain: false,
    }
  }

  const rain = Number(w.rain_mm ?? 0)
  const temp = `${Math.round(w.temp_c)}°C`

  if (rain >= 2.5 || w.weather_code >= 65) {
    return {
      icon: '⛈️',
      label: 'Heavy Rain',
      temp,
      rain: `${rain.toFixed(1)} mm/h`,
      isRaining: true,
      isHeavyRain: true,
    }
  }
  if (rain >= 0.4 || w.weather_code >= 61) {
    return {
      icon: '🌧️',
      label: 'Rain',
      temp,
      rain: `${rain.toFixed(1)} mm/h`,
      isRaining: true,
      isHeavyRain: false,
    }
  }
  if (w.weather_code >= 2) {
    return {
      icon: '⛅',
      label: 'Partly Cloudy',
      temp,
      rain: '0.0 mm/h',
      isRaining: false,
      isHeavyRain: false,
    }
  }
  return {
    icon: '☀️',
    label: 'Clear / Dry',
    temp,
    rain: '0.0 mm/h',
    isRaining: false,
    isHeavyRain: false,
  }
})

function formatDateOption(d: DaySummary): string {
  const dateObj = new Date(d.date + 'T12:00:00')
  const weekday = dateObj.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
  if (d.max_rain_mm >= 2.0) {
    return `🌧️ ${weekday} (${d.date}) • Rainy (${d.max_rain_mm}mm)`
  }
  if (d.max_rain_mm > 0) {
    return `🌦️ ${weekday} (${d.date}) • Light Rain`
  }
  return `☀️ ${weekday} (${d.date}) • Dry`
}

const timeMarkers = computed(() => {
  const total = Math.max(1, props.totalSlots)
  if (total === 24) {
    return [
      { label: '00:00', slot: 0 },
      { label: '06:00', slot: 6 },
      { label: '09:00 Rush', slot: 9 },
      { label: '12:00', slot: 12 },
      { label: '15:00', slot: 15 },
      { label: '18:00 Rush', slot: 18 },
      { label: '21:00', slot: 21 },
      { label: '23:00', slot: 23 },
    ]
  }
  if (total < 24) {
    // Partial day (live collection in progress today)
    return Array.from({ length: total }, (_, idx) => ({
      label: `Slot ${idx + 1}`,
      slot: idx,
    }))
  }
  return [
    { label: '00:00', slot: 0 },
    { label: '06:00', slot: 12 },
    { label: '09:00 Rush', slot: 18 },
    { label: '12:00', slot: 24 },
    { label: '15:00', slot: 30 },
    { label: '18:00 Rush', slot: 36 },
    { label: '21:00', slot: 42 },
    { label: '23:30', slot: Math.min(47, total - 1) },
  ]
})
</script>

<template>
  <div
    class="fixed bottom-5 left-1/2 -translate-x-1/2 z-20 w-[min(96vw,1060px)] pointer-events-auto"
  >
    <div
      class="bg-slate-900/95 backdrop-blur-xl border border-slate-700/80 rounded-2xl px-5 py-4 shadow-2xl shadow-black/70"
    >
      <!-- Top Row: Date Picker, Playback Controls, Live Clock + Weather Pill (fixed single row on desktop) -->
      <div class="flex flex-wrap lg:flex-nowrap items-center justify-between gap-3 mb-3.5">
        <!-- Date Selector -->
        <div class="flex items-center gap-2 shrink-0">
          <label for="date-picker" class="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Date
          </label>
          <select
            id="date-picker"
            :value="selectedDate"
            @change="emit('update:selectedDate', ($event.target as HTMLSelectElement).value)"
            class="bg-slate-800/90 hover:bg-slate-800 text-slate-100 text-xs font-medium rounded-xl px-3 py-2 border border-slate-700 focus:outline-none focus:border-emerald-500 transition cursor-pointer"
          >
            <option v-for="d in dates" :key="d.date" :value="d.date">
              {{ formatDateOption(d) }}
            </option>
          </select>
        </div>

        <!-- Center Playback Buttons & Digital Clock -->
        <div class="flex items-center gap-2 shrink-0">
          <button
            type="button"
            @click="stepBy(-1)"
            title="Previous 30 min"
            class="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700 transition cursor-pointer"
          >
            <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M15 19l-7-7 7-7" />
            </svg>
          </button>

          <button
            type="button"
            @click="togglePlay"
            class="w-28 justify-center flex items-center gap-2 px-3.5 py-2 rounded-xl font-semibold text-xs transition cursor-pointer shadow-md"
            :class="
              isPlaying
                ? 'bg-amber-500 hover:bg-amber-400 text-slate-950'
                : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
            "
          >
            <!-- Pause Icon -->
            <svg v-if="isPlaying" class="w-4 h-4 shrink-0" fill="currentColor" viewBox="0 0 24 24">
              <path d="M6 5h4v14H6V5zm8 0h4v14h-4V5z" />
            </svg>
            <!-- Play Icon -->
            <svg v-else class="w-4 h-4 shrink-0" fill="currentColor" viewBox="0 0 24 24">
              <path d="M8 5v14l11-7z" />
            </svg>
            <span>{{ isPlaying ? 'Pause' : 'Play 24h' }}</span>
          </button>

          <button
            type="button"
            @click="stepBy(1)"
            title="Next 30 min"
            class="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700 transition cursor-pointer"
          >
            <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7" />
            </svg>
          </button>

          <!-- Speed Selector Button (0.5x / 1x / 2x) -->
          <button
            type="button"
            @click="cycleSpeed"
            title="Click to change playback speed"
            class="w-12 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white border border-slate-700 font-mono text-xs font-semibold transition cursor-pointer text-center"
          >
            {{ currentSpeedOption.label }}
          </button>

          <!-- Big Timestamp Readout -->
          <div
            class="w-20 text-center ml-1 py-1.5 rounded-xl bg-slate-950/90 border border-slate-800 font-mono text-lg font-bold tracking-wider text-white shadow-inner tabular-nums"
          >
            {{ timeLabel }}
          </div>
        </div>

        <!-- Weather Pill & City Speed Badge (Fixed width so changing text never shifts layout) -->
        <div class="flex items-center gap-2 shrink-0">
          <div
            class="w-[245px] justify-center flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs font-medium transition-colors whitespace-nowrap"
            :class="
              weatherInfo.isHeavyRain
                ? 'bg-sky-950/80 border-sky-500/60 text-sky-200'
                : weatherInfo.isRaining
                  ? 'bg-sky-900/50 border-sky-700/60 text-sky-200'
                  : 'bg-slate-800/80 border-slate-700 text-slate-200'
            "
          >
            <span class="text-base leading-none shrink-0">{{ weatherInfo.icon }}</span>
            <div class="flex items-center gap-1.5 tabular-nums">
              <span class="font-bold text-white">{{ weatherInfo.temp }}</span>
              <span class="text-slate-400">•</span>
              <span :class="weatherInfo.isRaining ? 'text-sky-300 font-semibold' : 'text-slate-300'">
                {{ weatherInfo.rain }}
              </span>
              <span class="text-slate-400">({{ weatherInfo.label }})</span>
            </div>
          </div>

          <div
            class="w-[116px] justify-center hidden md:flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-800/70 border border-slate-700/80 text-xs whitespace-nowrap tabular-nums"
            title="Average traffic flow across all 12 Batumi corridors"
          >
            <span class="text-slate-400">City Flow:</span>
            <span
              class="font-mono font-bold"
              :class="
                cityAvgRatio >= 0.75
                  ? 'text-emerald-400'
                  : cityAvgRatio >= 0.5
                    ? 'text-yellow-400'
                    : cityAvgRatio >= 0.3
                      ? 'text-orange-400'
                      : 'text-red-400'
              "
            >
              {{ Math.round(cityAvgRatio * 100) }}%
            </span>
          </div>
        </div>
      </div>

      <!-- Bottom Row: 48-Slot Range Slider + Subtle Step Ticks + Quick Jump Tick Marks -->
      <div class="flex flex-col gap-1.5">
        <div class="relative flex items-center py-1.5">
          <!-- Very light vertical tick (|) for each of the 48 timeline steps -->
          <div
            class="absolute inset-x-1.5 flex items-center justify-between pointer-events-none z-20"
            aria-hidden="true"
          >
            <span
              v-for="idx in totalSlots"
              :key="idx"
              class="w-px rounded-full transition-colors duration-300"
              :class="
                idx - 1 === slotIndex
                  ? 'h-3.5 bg-emerald-300/80'
                  : (idx - 1) % 6 === 0
                    ? 'h-3 bg-slate-300/35'
                    : 'h-2 bg-slate-300/18'
              "
            ></span>
          </div>

          <input
            type="range"
            min="0"
            :max="Math.max(0, totalSlots - 1)"
            :value="slotIndex"
            @input="
              stopPlay();
              emit('update:slotIndex', Number(($event.target as HTMLInputElement).value))
            "
            class="relative z-10 w-full h-2 bg-slate-800/80 rounded-lg appearance-none cursor-pointer accent-emerald-400"
          />
        </div>

        <!-- Clickable Time Bookmarks -->
        <div class="flex items-center justify-between text-[11px] font-mono text-slate-400 px-0.5">
          <button
            v-for="mark in timeMarkers"
            :key="mark.slot"
            type="button"
            @click="jumpToTime(mark.slot)"
            class="hover:text-emerald-300 transition cursor-pointer px-1 py-0.5 rounded"
            :class="
              slotIndex === mark.slot
                ? 'text-emerald-400 font-bold bg-emerald-500/10'
                : mark.label.includes('Rush')
                  ? 'text-amber-300/80'
                  : ''
            "
          >
            {{ mark.label }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
