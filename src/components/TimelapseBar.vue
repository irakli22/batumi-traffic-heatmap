<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { DaySummary, WeatherLog } from '../types'
import { useI18n } from '../i18n'

const { locale, t } = useI18n()

const props = defineProps<{
  dates: DaySummary[]
  selectedDate: string
  slotIndex: number
  totalSlots: number
  weatherSlots: WeatherLog[]
  timeLabel: string
  currentWeather: WeatherLog | null
  cityAvgRatio: number
}>()

const emit = defineEmits<{
  (e: 'update:selectedDate', date: string): void
  (e: 'update:slotIndex', index: number): void
}>()

const isPlaying = ref(false)
const isScrubbing = ref(false)
const didWrapAround = ref(false)

const speedOptions = [
  { label: '0.5x', ms: 1800 },
  { label: '1x', ms: 1100 },
  { label: '2x', ms: 550 },
] as const
const speedIndex = ref(1) // Default to 1x (1100ms per hourly slot — relaxed, easy-to-follow pace)
const currentSpeedOption = computed(() => speedOptions[speedIndex.value] ?? speedOptions[1])

const progressPercent = computed(() => {
  const denom = Math.max(1, props.totalSlots - 1)
  if (props.totalSlots <= 1) return 0
  return Math.min(100, Math.max(0, (props.slotIndex / denom) * 100))
})

const scrubberTransitionStyle = computed(() => {
  if (isScrubbing.value || didWrapAround.value) {
    return 'none'
  }
  if (isPlaying.value) {
    return `${currentSpeedOption.value.ms}ms linear`
  }
  return '180ms ease-out'
})

watch(
  () => props.slotIndex,
  (newSlot, oldSlot) => {
    // When playback wraps from the last slot back to 00:00, snap instantly without sliding backward
    if (isPlaying.value && oldSlot > 0 && newSlot === 0) {
      didWrapAround.value = true
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          didWrapAround.value = false
        })
      })
    }
  }
)

let timer: ReturnType<typeof setInterval> | null = null

function advanceStep() {
  const maxSlot = Math.max(1, props.totalSlots)
  const next = (props.slotIndex + 1) % maxSlot
  emit('update:slotIndex', next)
}

function startPlay() {
  if (timer) clearInterval(timer)
  isPlaying.value = true
  // Kick off the first step immediately so the thumb starts gliding right away
  requestAnimationFrame(() => {
    if (isPlaying.value) {
      advanceStep()
    }
  })
  timer = setInterval(advanceStep, currentSpeedOption.value.ms)
}

function cycleSpeed() {
  speedIndex.value = (speedIndex.value + 1) % speedOptions.length
  if (isPlaying.value) {
    if (timer) clearInterval(timer)
    timer = setInterval(advanceStep, currentSpeedOption.value.ms)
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
      label: t('weatherCloudy'),
      temp: '--°C',
      rain: `0.0 ${t('mmh')}`,
      isRaining: false,
      isHeavyRain: false,
    }
  }

  const rain = Number(w.rain_mm ?? 0)
  const temp = `${Math.round(w.temp_c)}°C`

  if (rain >= 2.5 || w.weather_code >= 65) {
    return {
      icon: '⛈️',
      label: t('weatherHeavyRain'),
      temp,
      rain: `${rain.toFixed(1)} ${t('mmh')}`,
      isRaining: true,
      isHeavyRain: true,
    }
  }
  if (rain >= 0.4 || w.weather_code >= 61) {
    return {
      icon: '🌧️',
      label: t('weatherRain'),
      temp,
      rain: `${rain.toFixed(1)} ${t('mmh')}`,
      isRaining: true,
      isHeavyRain: false,
    }
  }
  if (w.weather_code >= 2) {
    return {
      icon: '⛅',
      label: t('weatherPartlyCloudy'),
      temp,
      rain: `0.0 ${t('mmh')}`,
      isRaining: false,
      isHeavyRain: false,
    }
  }
  return {
    icon: '☀️',
    label: t('weatherClearDry'),
    temp,
    rain: `0.0 ${t('mmh')}`,
    isRaining: false,
    isHeavyRain: false,
  }
})

function formatDateOption(d: DaySummary): string {
  const dateObj = new Date(d.date + 'T12:00:00')
  const dateLocale = locale.value === 'ka' ? 'ka-GE' : 'en-US'
  const weekday = dateObj.toLocaleDateString(dateLocale, { weekday: 'short', month: 'short', day: 'numeric' })
  if (d.max_rain_mm >= 2.0) {
    return `🌧️ ${weekday} (${d.date}) • ${t('dateRainy', { mm: d.max_rain_mm })}`
  }
  if (d.max_rain_mm > 0) {
    return `🌦️ ${weekday} (${d.date}) • ${t('dateLightRain')}`
  }
  return `☀️ ${weekday} (${d.date}) • ${t('dateDry')}`
}

function formatMarkerLabel(hhmm: string, compact: boolean): { label: string; isRush: boolean } {
  const isRush = hhmm === '09:00' || hhmm === '18:00'
  if (isRush && !compact) {
    return { label: `${hhmm} ${t('rushSuffix')}`, isRush: true }
  }
  return { label: hhmm, isRush }
}

const timeMarkers = computed(() => {
  const slots = props.weatherSlots
  if (slots && slots.length > 0) {
    const n = slots.length
    // If <= 12 logged hours so far, show every actual timestamp (e.g., 00:00, 01:00, ..., 11:00)
    if (n <= 12) {
      const compact = n > 9
      return slots.map((w, idx) => {
        const hhmm = w.timestamp.slice(11, 16)
        const { label, isRush } = formatMarkerLabel(hhmm, compact)
        return { label, slot: idx, isRush }
      })
    }

    // For > 12 logged slots (up to 24h or 48 half-hours), pick ~8 evenly spaced real timestamps
    // while preferring key rush hours (09:00, 18:00) when present
    const targetCount = 8
    const step = (n - 1) / (targetCount - 1)
    const pickedIndices = new Set<number>()
    for (let i = 0; i < targetCount; i++) {
      pickedIndices.add(Math.round(i * step))
    }

    // Ensure 09:00 and 18:00 are represented if logged, replacing nearest neighbor to avoid crowding
    for (const rushTime of ['09:00', '18:00']) {
      const rushIdx = slots.findIndex((w) => w.timestamp.slice(11, 16) === rushTime)
      if (rushIdx !== -1 && !pickedIndices.has(rushIdx)) {
        let nearest = -1
        let minDiff = Infinity
        for (const existing of pickedIndices) {
          if (existing === 0 || existing === n - 1) continue
          const diff = Math.abs(existing - rushIdx)
          if (diff < minDiff) {
            minDiff = diff
            nearest = existing
          }
        }
        if (nearest !== -1 && minDiff <= Math.ceil(step)) {
          pickedIndices.delete(nearest)
        }
        pickedIndices.add(rushIdx)
      }
    }

    return Array.from(pickedIndices)
      .sort((a, b) => a - b)
      .map((idx) => {
        const hhmm = slots[idx]!.timestamp.slice(11, 16)
        const { label, isRush } = formatMarkerLabel(hhmm, false)
        return { label, slot: idx, isRush }
      })
  }

  // Fallback if weatherSlots hasn't loaded yet
  return [
    { label: '00:00', slot: 0, isRush: false },
    { label: '06:00', slot: 6, isRush: false },
    { label: `09:00 ${t('rushSuffix')}`, slot: 9, isRush: true },
    { label: '12:00', slot: 12, isRush: false },
    { label: '15:00', slot: 15, isRush: false },
    { label: `18:00 ${t('rushSuffix')}`, slot: 18, isRush: true },
    { label: '21:00', slot: 21, isRush: false },
    { label: '23:00', slot: 23, isRush: false },
  ]
})
</script>

<template>
  <div
    class="absolute bottom-3 sm:bottom-4 left-1/2 -translate-x-1/2 z-20 w-[calc(100vw-1.5rem)] sm:w-[min(96vw,1160px)] pointer-events-auto"
  >
    <div
      class="bg-slate-900/95 backdrop-blur-xl border border-slate-700/80 rounded-2xl px-3 py-2.5 sm:px-5 sm:py-4 shadow-2xl shadow-black/70"
    >
      <!-- Top Row: Date Picker, Playback Controls, Live Clock + Weather Pill -->
      <div class="flex flex-wrap xl:flex-nowrap items-center justify-between gap-2 sm:gap-3 mb-2 sm:mb-3.5">
        <!-- Date Selector -->
        <div class="flex items-center gap-2 shrink-0">
          <label for="date-picker" class="hidden sm:inline text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            {{ t('dateLabel') }}
          </label>
          <select
            id="date-picker"
            :value="selectedDate"
            @change="emit('update:selectedDate', ($event.target as HTMLSelectElement).value)"
            class="max-w-[155px] sm:max-w-none truncate bg-slate-800/90 hover:bg-slate-800 text-slate-100 text-[11px] sm:text-xs font-medium rounded-xl px-2.5 sm:px-3 py-1.5 sm:py-2 border border-slate-700 focus:outline-none focus:border-emerald-500 transition cursor-pointer"
          >
            <option v-for="d in dates" :key="d.date" :value="d.date">
              {{ formatDateOption(d) }}
            </option>
          </select>
        </div>

        <!-- Center Playback Buttons & Digital Clock -->
        <div class="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <button
            type="button"
            @click="stepBy(-1)"
            :title="t('previousHour')"
            class="p-1.5 sm:p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700 transition cursor-pointer"
          >
            <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M15 19l-7-7 7-7" />
            </svg>
          </button>

          <button
            type="button"
            @click="togglePlay"
            class="w-auto sm:min-w-[7rem] whitespace-nowrap justify-center flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-3.5 py-1.5 sm:py-2 rounded-xl font-semibold text-xs transition cursor-pointer shadow-md"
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
            <span class="hidden sm:inline">{{ isPlaying ? t('pause') : t('play24h') }}</span>
          </button>

          <button
            type="button"
            @click="stepBy(1)"
            :title="t('nextHour')"
            class="p-1.5 sm:p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700 transition cursor-pointer"
          >
            <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7" />
            </svg>
          </button>

          <!-- Speed Selector Button (0.5x / 1x / 2x) -->
          <button
            type="button"
            @click="cycleSpeed"
            :title="t('playbackSpeedTitle')"
            class="w-10 sm:w-12 py-1.5 sm:py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white border border-slate-700 font-mono text-[11px] sm:text-xs font-semibold transition cursor-pointer text-center"
          >
            {{ currentSpeedOption.label }}
          </button>

          <!-- Big Timestamp Readout -->
          <div
            class="w-14 sm:w-20 text-center ml-0.5 sm:ml-1 py-1 sm:py-1.5 rounded-xl bg-slate-950/90 border border-slate-800 font-mono text-sm sm:text-lg font-bold tracking-wider text-white shadow-inner tabular-nums"
          >
            {{ timeLabel }}
          </div>
        </div>

        <!-- Weather Pill & City Speed Badge -->
        <div class="hidden sm:flex items-center gap-2 min-w-0 max-w-full">
          <div
            class="w-auto max-w-full min-w-0 justify-center flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs font-medium transition-colors whitespace-nowrap"
            :class="
              weatherInfo.isHeavyRain
                ? 'bg-sky-950/80 border-sky-500/60 text-sky-200'
                : weatherInfo.isRaining
                  ? 'bg-sky-900/50 border-sky-700/60 text-sky-200'
                  : 'bg-slate-800/80 border-slate-700 text-slate-200'
            "
          >
            <span class="text-base leading-none shrink-0">{{ weatherInfo.icon }}</span>
            <div class="flex items-center gap-1.5 tabular-nums min-w-0">
              <span class="font-bold text-white shrink-0">{{ weatherInfo.temp }}</span>
              <span class="text-slate-400 shrink-0">•</span>
              <span class="shrink-0" :class="weatherInfo.isRaining ? 'text-sky-300 font-semibold' : 'text-slate-300'">
                {{ weatherInfo.rain }}
              </span>
              <span class="hidden sm:inline text-slate-400 truncate max-w-[180px]">({{ weatherInfo.label }})</span>
            </div>
          </div>

          <div
            class="w-auto shrink-0 hidden md:flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-800/70 border border-slate-700/80 text-xs whitespace-nowrap tabular-nums"
            :title="t('cityFlowTitle')"
          >
            <span class="text-slate-400">{{ t('cityFlowLabel') }}</span>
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

      <!-- Bottom Row: Smooth-Gliding Range Scrubber + Subtle Step Ticks + Quick Jump Tick Marks -->
      <div class="flex flex-col gap-1.5">
        <div class="relative flex items-center h-6 px-2 select-none">
          <!-- Custom Track Background & Filled Progress Bar -->
          <div class="relative w-full h-2 bg-slate-800/90 rounded-full overflow-visible">
            <!-- Filled Progress -->
            <div
              class="absolute inset-y-0 left-0 bg-gradient-to-r from-emerald-500/45 to-emerald-400/85 rounded-full pointer-events-none"
              :style="{
                width: `${progressPercent}%`,
                transition: `width ${scrubberTransitionStyle}`,
              }"
            ></div>

            <!-- Subtle vertical tick (|) for each timeline step -->
            <div
              class="absolute inset-0 flex items-center justify-between pointer-events-none z-10"
              aria-hidden="true"
            >
              <span
                v-for="idx in totalSlots"
                :key="idx"
                class="w-px rounded-full transition-colors duration-300"
                :class="
                  idx - 1 === slotIndex
                    ? 'h-3.5 bg-emerald-300/90'
                    : (idx - 1) % 6 === 0
                      ? 'h-3 bg-slate-300/35'
                      : 'h-2 bg-slate-300/18'
                "
              ></span>
            </div>

            <!-- Custom Smooth-Gliding Thumb ("Ball") -->
            <div
              class="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-4 h-4 rounded-full bg-emerald-400 border-2 border-slate-950 shadow-[0_0_12px_rgba(52,211,153,0.75)] pointer-events-none z-20"
              :style="{
                left: `${progressPercent}%`,
                transition: `left ${scrubberTransitionStyle}`,
              }"
            ></div>
          </div>

          <!-- Invisible Native Range Input Overlay for Instant Click, Drag & Keyboard Accessibility -->
          <input
            type="range"
            min="0"
            :max="Math.max(0, totalSlots - 1)"
            :value="slotIndex"
            @pointerdown="isScrubbing = true"
            @pointerup="isScrubbing = false"
            @pointercancel="isScrubbing = false"
            @blur="isScrubbing = false"
            @input="
              stopPlay();
              emit('update:slotIndex', Number(($event.target as HTMLInputElement).value))
            "
            class="absolute inset-0 z-30 w-full h-full opacity-0 cursor-pointer"
          />
        </div>

        <!-- Clickable Time Bookmarks -->
        <div class="flex items-center justify-between text-[9px] sm:text-[11px] font-mono text-slate-400 px-0.5">
          <button
            v-for="(mark, mIdx) in timeMarkers"
            :key="mark.slot"
            type="button"
            @click="jumpToTime(mark.slot)"
            class="hover:text-emerald-300 transition cursor-pointer px-0.5 sm:px-1 py-0.5 rounded"
            :class="[
              slotIndex === mark.slot
                ? 'text-emerald-400 font-bold bg-emerald-500/10'
                : mark.isRush
                  ? 'text-amber-300/80'
                  : '',
              mIdx % 2 === 1 && !mark.isRush && slotIndex !== mark.slot ? 'hidden sm:inline-block' : '',
            ]"
          >
            {{ mark.label }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
