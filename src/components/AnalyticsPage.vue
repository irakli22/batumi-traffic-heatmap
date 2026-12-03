<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import {
  type BaselineMode,
  type Corridor,
  type Granularity,
  type AnalyticsHistoryResponse,
  type PeriodComparisonResponse,
  BASELINE_MODE_OPTIONS,
} from '../types'

const props = defineProps<{
  corridors: Corridor[]
  baselineMode: BaselineMode
}>()

const emit = defineEmits<{
  (e: 'backToMap'): void
  (e: 'focusCorridorOnMap', corridorId: string): void
  (e: 'update:baselineMode', mode: BaselineMode): void
}>()

const activeBaselineOption = computed(
  () => BASELINE_MODE_OPTIONS.find((o) => o.id === props.baselineMode) ?? BASELINE_MODE_OPTIONS[0]!
)

const activeTab = ref<'explorer' | 'reconstruction'>('explorer')

// --- Tab 1: Historical Explorer state ---
const granularity = ref<Granularity>('day')
const selectedCorridorId = ref<string>('all')
const fromDate = ref<string>('')
const toDate = ref<string>('')
const historyData = ref<AnalyticsHistoryResponse | null>(null)
const loadingHistory = ref<boolean>(false)
const historyError = ref<string | null>(null)

// --- Tab 2: Reconstruction Comparison state ---
const compCorridorId = ref<string>('all')
const periodAFrom = ref<string>('')
const periodATo = ref<string>('')
const periodBFrom = ref<string>('')
const periodBTo = ref<string>('')
const excludeRain = ref<boolean>(false)
const compData = ref<PeriodComparisonResponse | null>(null)
const loadingComp = ref<boolean>(false)
const compError = ref<string | null>(null)

async function fetchHistory() {
  loadingHistory.value = true
  historyError.value = null
  try {
    const params = new URLSearchParams({
      granularity: granularity.value,
      corridorId: selectedCorridorId.value,
      baselineMode: props.baselineMode,
    })
    if (fromDate.value) params.set('from', fromDate.value)
    if (toDate.value) params.set('to', toDate.value)

    const res = await fetch(`/api/analytics/history?${params.toString()}`)
    if (!res.ok) throw new Error('Failed to fetch historical analytics')
    const json: AnalyticsHistoryResponse = await res.json()
    historyData.value = json

    // Initialize default Period A / Period B dates once from DB min/max
    if (!periodAFrom.value && json.meta.min_date && json.meta.max_date) {
      const minD = json.meta.min_date
      const maxD = json.meta.max_date
      if (minD === maxD) {
        periodAFrom.value = minD
        periodATo.value = minD
        periodBFrom.value = maxD
        periodBTo.value = maxD
      } else {
        // Split available range into first half vs second half by default
        const startMs = new Date(minD + 'T00:00:00Z').getTime()
        const endMs = new Date(maxD + 'T00:00:00Z').getTime()
        const midMs = startMs + Math.floor((endMs - startMs) / 2)
        const midDate = new Date(midMs).toISOString().slice(0, 10)
        const nextAfterMid = new Date(midMs + 86400000).toISOString().slice(0, 10)
        periodAFrom.value = minD
        periodATo.value = midDate
        periodBFrom.value = nextAfterMid <= maxD ? nextAfterMid : maxD
        periodBTo.value = maxD
      }
    }
  } catch (err) {
    historyError.value = err instanceof Error ? err.message : 'Unknown error'
  } finally {
    loadingHistory.value = false
  }
}

async function fetchComparison() {
  if (!periodAFrom.value || !periodATo.value || !periodBFrom.value || !periodBTo.value) return
  loadingComp.value = true
  compError.value = null
  try {
    const params = new URLSearchParams({
      periodAFrom: periodAFrom.value,
      periodATo: periodATo.value,
      periodBFrom: periodBFrom.value,
      periodBTo: periodBTo.value,
      corridorId: compCorridorId.value,
      excludeRain: String(excludeRain.value),
      baselineMode: props.baselineMode,
    })
    const res = await fetch(`/api/analytics/compare-periods?${params.toString()}`)
    if (!res.ok) throw new Error('Failed to compare periods')
    compData.value = await res.json()
  } catch (err) {
    compError.value = err instanceof Error ? err.message : 'Unknown error'
  } finally {
    loadingComp.value = false
  }
}

function setQuickRange(preset: 'all' | '7d' | '30d' | 'year') {
  const maxD = historyData.value?.meta.max_date
  if (!maxD || preset === 'all') {
    fromDate.value = ''
    toDate.value = ''
    return
  }
  toDate.value = maxD
  const end = new Date(maxD + 'T00:00:00Z')
  if (preset === '7d') {
    fromDate.value = new Date(end.getTime() - 6 * 86400000).toISOString().slice(0, 10)
  } else if (preset === '30d') {
    fromDate.value = new Date(end.getTime() - 29 * 86400000).toISOString().slice(0, 10)
  } else if (preset === 'year') {
    fromDate.value = `${maxD.slice(0, 4)}-01-01`
  }
}

// Headline summary computed over current series
const explorerSummary = computed(() => {
  const rows = historyData.value?.series ?? []
  if (rows.length === 0) {
    return {
      daytimeAvg: null as number | null,
      daytimeDelay: null as number | null,
      peakAvg: null as number | null,
      peakMin: null as number | null,
      peakDelay: null as number | null,
      nightAvg: null as number | null,
      nightDelay: null as number | null,
      freeFlow: null as number | null,
      samples: 0,
    }
  }

  const avg = (vals: Array<number | null>) => {
    const valid = vals.filter((v): v is number => v != null)
    return valid.length ? Number((valid.reduce((a, b) => a + b, 0) / valid.length).toFixed(1)) : null
  }
  const minVal = (vals: Array<number | null>) => {
    const valid = vals.filter((v): v is number => v != null)
    return valid.length ? Number(Math.min(...valid).toFixed(1)) : null
  }

  const freeFlow = avg(rows.map((r) => r.free_flow_speed))
  const daytimeAvg = avg(rows.map((r) => r.daytime_avg_speed))
  const peakAvg = avg(rows.map((r) => r.peak_avg_speed))
  const peakMin = minVal(rows.map((r) => r.peak_min_speed))
  const nightAvg = avg(rows.map((r) => r.night_avg_speed))
  const samples = rows.reduce((s, r) => s + r.sample_count, 0)

  const delay = (spd: number | null) =>
    spd != null && freeFlow && freeFlow > 0 ? Math.max(0, Number(((1 - spd / freeFlow) * 100).toFixed(1))) : null

  return {
    daytimeAvg,
    daytimeDelay: delay(daytimeAvg),
    peakAvg,
    peakMin,
    peakDelay: delay(peakAvg),
    nightAvg,
    nightDelay: delay(nightAvg),
    freeFlow,
    samples,
  }
})

// Simple responsive SVG chart coordinates
const chartModel = computed(() => {
  const rows = historyData.value?.series ?? []
  const width = 860
  const height = 210
  const padLeft = 42
  const padRight = 18
  const padTop = 16
  const padBottom = 30
  const plotW = width - padLeft - padRight
  const plotH = height - padTop - padBottom

  const maxSpd = Math.max(
    60,
    ...rows.map((r) => Math.max(r.free_flow_speed ?? 0, r.night_avg_speed ?? 0, r.daytime_avg_speed ?? 0))
  )

  const toX = (i: number) => (rows.length <= 1 ? padLeft + plotW / 2 : padLeft + (i / (rows.length - 1)) * plotW)
  const toY = (v: number | null) => (v == null ? null : padTop + plotH - (Math.min(maxSpd, Math.max(0, v)) / maxSpd) * plotH)

  function buildPath(getter: (r: (typeof rows)[number]) => number | null): string {
    const pts: string[] = []
    rows.forEach((r, idx) => {
      const y = toY(getter(r))
      if (y != null) {
        pts.push(`${pts.length === 0 ? 'M' : 'L'} ${toX(idx).toFixed(1)} ${y.toFixed(1)}`)
      }
    })
    return pts.join(' ')
  }

  return {
    width,
    height,
    maxSpd,
    padLeft,
    padRight,
    padTop,
    plotH,
    toX,
    toY,
    daytimePath: buildPath((r) => r.daytime_avg_speed),
    peakPath: buildPath((r) => r.peak_avg_speed),
    nightPath: buildPath((r) => r.night_avg_speed),
    rows,
  }
})

function formatDeltaBadge(pct: number | null): string {
  if (pct == null) return 'N/A'
  return `${pct > 0 ? '+' : ''}${pct}%`
}

function deltaColorClass(pct: number | null): string {
  if (pct == null || pct === 0) return 'text-slate-400 bg-slate-800 border-slate-700'
  // Positive speed delta = faster traffic (improvement!)
  return pct > 0
    ? 'text-emerald-300 bg-emerald-500/15 border-emerald-500/30'
    : 'text-red-300 bg-red-500/15 border-red-500/30'
}

function downloadExplorerCsv() {
  const rows = historyData.value?.series ?? []
  if (rows.length === 0) return
  const headers = [
    'Period',
    'Granularity',
    'Corridor',
    'FreeFlow_kmh',
    'Daytime_Avg_kmh (07:00-22:00)',
    'Daytime_Delay_Pct',
    'Peak_Avg_kmh (08:00-10:00 & 17:00-19:30)',
    'Peak_Worst_kmh',
    'Peak_Delay_Pct',
    'Nighttime_Avg_kmh (22:00-07:00)',
    'Overall_24h_Avg_kmh',
    'Avg_Temp_C',
    'Max_Rain_mm',
    'Samples',
  ]
  const lines = [
    headers.join(','),
    ...rows.map((r) =>
      [
        r.period,
        granularity.value,
        selectedCorridorId.value,
        r.free_flow_speed ?? '',
        r.daytime_avg_speed ?? '',
        r.daytime_delay_pct ?? '',
        r.peak_avg_speed ?? '',
        r.peak_min_speed ?? '',
        r.peak_delay_pct ?? '',
        r.night_avg_speed ?? '',
        r.overall_avg_speed ?? '',
        r.avg_temp_c ?? '',
        r.max_rain_mm ?? '',
        r.sample_count,
      ].join(',')
    ),
  ]
  triggerCsvDownload(`batumi-traffic-${granularity.value}-${selectedCorridorId.value}.csv`, lines.join('\n'))
}

function downloadComparisonCsv() {
  const rows = compData.value?.corridors ?? []
  if (rows.length === 0) return
  const headers = [
    'Corridor_ID',
    'Corridor_Name',
    'FreeFlow_kmh',
    'PeriodA_Daytime_kmh',
    'PeriodB_Daytime_kmh',
    'Daytime_Delta_kmh',
    'Daytime_Delta_Pct',
    'PeriodA_Peak_kmh',
    'PeriodB_Peak_kmh',
    'Peak_Delta_kmh',
    'Peak_Delta_Pct',
    'PeriodA_Night_kmh',
    'PeriodB_Night_kmh',
    'Night_Delta_Pct',
  ]
  const lines = [
    headers.join(','),
    ...rows.map((r) =>
      [
        r.corridor_id,
        `"${r.corridor_name.replace(/"/g, '""')}"`,
        r.free_flow_speed ?? '',
        r.periodA.daytime_avg ?? '',
        r.periodB.daytime_avg ?? '',
        r.delta.daytime_kmh ?? '',
        r.delta.daytime_pct ?? '',
        r.periodA.peak_avg ?? '',
        r.periodB.peak_avg ?? '',
        r.delta.peak_kmh ?? '',
        r.delta.peak_pct ?? '',
        r.periodA.night_avg ?? '',
        r.periodB.night_avg ?? '',
        r.delta.night_pct ?? '',
      ].join(',')
    ),
  ]
  triggerCsvDownload(
    `batumi-reconstruction-compare-${periodAFrom.value}_vs_${periodBFrom.value}.csv`,
    lines.join('\n')
  )
}

function triggerCsvDownload(filename: string, content: string) {
  const blob = new Blob(['\uFEFF' + content], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}

watch([granularity, selectedCorridorId, fromDate, toDate, () => props.baselineMode], () => {
  fetchHistory()
})

watch([compCorridorId, periodAFrom, periodATo, periodBFrom, periodBTo, excludeRain, () => props.baselineMode], () => {
  if (activeTab.value === 'reconstruction') {
    fetchComparison()
  }
})

watch(activeTab, (tab) => {
  if (tab === 'reconstruction' && !compData.value) {
    fetchComparison()
  }
})

onMounted(() => {
  fetchHistory()
})
</script>

<template>
  <div class="w-screen h-screen overflow-y-auto bg-slate-950 text-slate-100 select-text">
    <!-- Sticky Header -->
    <header class="sticky top-0 z-30 bg-slate-950/92 backdrop-blur-xl border-b border-slate-800 px-6 py-4">
      <div class="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-4">
        <div class="flex items-center gap-3">
          <button
            type="button"
            @click="emit('backToMap')"
            class="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-semibold transition cursor-pointer"
          >
            <span>←</span>
            <span>Live Heatmap</span>
          </button>
          <div>
            <h1 class="text-lg font-bold text-white tracking-tight">
              Batumi Historical Traffic &amp; Reconstruction Analytics
            </h1>
            <p class="text-xs text-slate-400">
              Separates <span class="text-emerald-300 font-semibold">Daytime (07:00–22:00)</span> &amp;
              <span class="text-amber-300 font-semibold">Peak Rush (08:00–10:00, 17:00–19:30)</span> from
              <span class="text-indigo-300 font-semibold">Nighttime (22:00–07:00)</span> so empty night roads don't skew averages
            </p>
          </div>
        </div>

        <!-- Mode & Baseline Switchers -->
        <div class="flex flex-wrap items-center gap-3">
          <div class="flex items-center bg-slate-900 p-1 rounded-xl border border-slate-800">
            <button
              v-for="opt in BASELINE_MODE_OPTIONS"
              :key="opt.id"
              type="button"
              :title="opt.description"
              @click="emit('update:baselineMode', opt.id)"
              :class="[
                'px-2.5 py-1.5 rounded-lg text-[11px] font-semibold transition cursor-pointer',
                props.baselineMode === opt.id
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                  : 'text-slate-400 hover:text-white border border-transparent',
              ]"
            >
              {{ opt.shortLabel }}
            </button>
          </div>

          <div class="flex items-center bg-slate-900 p-1 rounded-xl border border-slate-800">
            <button
              type="button"
              @click="activeTab = 'explorer'"
              :class="[
                'px-3.5 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer',
                activeTab === 'explorer'
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                  : 'text-slate-400 hover:text-white',
              ]"
            >
              📅 Daily / Monthly / Yearly Data
            </button>
            <button
              type="button"
              @click="activeTab = 'reconstruction'"
              :class="[
                'px-3.5 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer',
                activeTab === 'reconstruction'
                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                  : 'text-slate-400 hover:text-white',
              ]"
            >
              🚧 Before vs. After Reconstruction
            </button>
          </div>
        </div>
      </div>
    </header>

    <main class="max-w-7xl mx-auto px-6 py-6 space-y-6">
      <!-- ==================== TAB 1: HISTORICAL EXPLORER ==================== -->
      <template v-if="activeTab === 'explorer'">
        <!-- Filter Controls Bar -->
        <section class="bg-slate-900/90 border border-slate-800 rounded-2xl p-4 flex flex-wrap items-end justify-between gap-4">
          <div class="flex flex-wrap items-end gap-4">
            <!-- Granularity -->
            <div>
              <label class="block text-[11px] uppercase tracking-wider text-slate-400 mb-1.5">Aggregation</label>
              <div class="flex bg-slate-950 p-1 rounded-xl border border-slate-800">
                <button
                  v-for="g in (['day', 'month', 'year'] as Granularity[])"
                  :key="g"
                  type="button"
                  @click="granularity = g"
                  :class="[
                    'px-3 py-1 rounded-lg text-xs font-semibold capitalize transition cursor-pointer',
                    granularity === g ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200',
                  ]"
                >
                  {{ g === 'day' ? 'By Day' : g === 'month' ? 'By Month' : 'By Year' }}
                </button>
              </div>
            </div>

            <!-- Corridor Picker -->
            <div>
              <label class="block text-[11px] uppercase tracking-wider text-slate-400 mb-1.5">Street / Corridor</label>
              <select
                v-model="selectedCorridorId"
                class="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-emerald-500"
              >
                <option value="all">All {{ props.corridors.length }} Batumi Corridors (City Avg)</option>
                <option v-for="c in props.corridors" :key="c.id" :value="c.id">
                  {{ c.name }}
                </option>
              </select>
            </div>

            <!-- Date Range -->
            <div class="flex items-end gap-2">
              <div>
                <label class="block text-[11px] uppercase tracking-wider text-slate-400 mb-1.5">From Date</label>
                <input
                  v-model="fromDate"
                  type="date"
                  class="bg-slate-950 border border-slate-800 rounded-xl px-3 py-1.5 text-xs text-slate-100"
                />
              </div>
              <div>
                <label class="block text-[11px] uppercase tracking-wider text-slate-400 mb-1.5">To Date</label>
                <input
                  v-model="toDate"
                  type="date"
                  class="bg-slate-950 border border-slate-800 rounded-xl px-3 py-1.5 text-xs text-slate-100"
                />
              </div>
            </div>

            <!-- Quick Presets -->
            <div class="flex items-center gap-1.5">
              <button
                type="button"
                @click="setQuickRange('all')"
                class="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 cursor-pointer"
              >
                All
              </button>
              <button
                type="button"
                @click="setQuickRange('7d')"
                class="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 cursor-pointer"
              >
                7D
              </button>
              <button
                type="button"
                @click="setQuickRange('30d')"
                class="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 cursor-pointer"
              >
                30D
              </button>
              <button
                type="button"
                @click="setQuickRange('year')"
                class="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 cursor-pointer"
              >
                YTD
              </button>
            </div>
          </div>

          <button
            type="button"
            @click="downloadExplorerCsv"
            class="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-300 text-xs font-semibold transition cursor-pointer"
          >
            <span>⬇️</span>
            <span>Export CSV</span>
          </button>
        </section>

        <!-- 4 Headline Metric Cards -->
        <section class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div class="bg-slate-900/90 border border-emerald-500/30 rounded-2xl p-4">
            <div class="flex items-center justify-between">
              <span class="text-[11px] font-semibold uppercase tracking-wider text-emerald-400">
                ☀️ Daytime Average
              </span>
              <span class="text-[11px] font-mono text-slate-400">07:00–22:00</span>
            </div>
            <div class="text-2xl font-bold font-mono text-white mt-2">
              {{ explorerSummary.daytimeAvg ?? '—' }} <span class="text-sm font-normal text-slate-400">km/h</span>
            </div>
            <div class="text-xs text-slate-400 mt-1">
              Avg delay:
              <span class="text-emerald-300 font-mono font-semibold">
                -{{ explorerSummary.daytimeDelay ?? 0 }}%
              </span>
              vs {{ explorerSummary.freeFlow ?? '—' }} km/h ({{ activeBaselineOption.shortLabel }})
            </div>
          </div>

          <div class="bg-slate-900/90 border border-amber-500/30 rounded-2xl p-4">
            <div class="flex items-center justify-between">
              <span class="text-[11px] font-semibold uppercase tracking-wider text-amber-400">
                🚦 Peak Rush Hour
              </span>
              <span class="text-[11px] font-mono text-slate-400">08–10 &amp; 17–19:30</span>
            </div>
            <div class="text-2xl font-bold font-mono text-white mt-2">
              {{ explorerSummary.peakAvg ?? '—' }} <span class="text-sm font-normal text-slate-400">km/h</span>
            </div>
            <div class="text-xs text-slate-400 mt-1">
              Worst bottleneck:
              <span class="text-red-400 font-mono font-semibold">{{ explorerSummary.peakMin ?? '—' }} km/h</span>
              ({{ explorerSummary.peakDelay ?? 0 }}% avg rush delay)
            </div>
          </div>

          <div class="bg-slate-900/90 border border-indigo-500/30 rounded-2xl p-4">
            <div class="flex items-center justify-between">
              <span class="text-[11px] font-semibold uppercase tracking-wider text-indigo-300">
                🌙 Nighttime Average
              </span>
              <span class="text-[11px] font-mono text-slate-400">22:00–07:00</span>
            </div>
            <div class="text-2xl font-bold font-mono text-white mt-2">
              {{ explorerSummary.nightAvg ?? '—' }} <span class="text-sm font-normal text-slate-400">km/h</span>
            </div>
            <div class="text-xs text-slate-400 mt-1">
              Kept separate ({{ explorerSummary.nightDelay ?? 0 }}% delay) • Useful for night work
            </div>
          </div>

          <div class="bg-slate-900/90 border border-slate-800 rounded-2xl p-4">
            <div class="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              📦 Database Coverage
            </div>
            <div class="text-2xl font-bold font-mono text-white mt-2">
              {{ historyData?.meta.total_days ?? 0 }} <span class="text-sm font-normal text-slate-400">days</span>
            </div>
            <div class="text-xs text-slate-400 mt-1 font-mono">
              {{ historyData?.meta.min_date ?? '—' }} → {{ historyData?.meta.max_date ?? '—' }}
              ({{ explorerSummary.samples.toLocaleString() }} logs)
            </div>
          </div>
        </section>

        <!-- Trend Line Chart -->
        <section class="bg-slate-900/90 border border-slate-800 rounded-2xl p-5">
          <div class="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div>
              <h2 class="text-sm font-bold text-white">
                Speed Trend ({{ granularity === 'day' ? 'Daily' : granularity === 'month' ? 'Monthly' : 'Yearly' }})
              </h2>
              <p class="text-xs text-slate-400">
                Notice how Nighttime stays near free-flow while Daytime and Peak capture real traffic changes
              </p>
            </div>
            <div class="flex items-center gap-4 text-xs">
              <span class="flex items-center gap-1.5 text-indigo-300">
                <span class="w-3 h-0.5 bg-indigo-400 inline-block"></span> Night (22:00–07:00)
              </span>
              <span class="flex items-center gap-1.5 text-emerald-300">
                <span class="w-3 h-1 rounded bg-emerald-400 inline-block"></span> Daytime (07:00–22:00)
              </span>
              <span class="flex items-center gap-1.5 text-amber-300">
                <span class="w-3 h-1 rounded bg-amber-400 inline-block"></span> Peak Rush
              </span>
            </div>
          </div>

          <div v-if="chartModel.rows.length === 0" class="py-12 text-center text-xs text-slate-400">
            No traffic logs recorded for this filter yet. Once the live collector runs, slots appear here automatically.
          </div>

          <div v-else class="w-full overflow-x-auto">
            <svg :viewBox="`0 0 ${chartModel.width} ${chartModel.height}`" class="w-full min-w-[600px] h-52">
              <!-- Horizontal reference lines -->
              <g v-for="frac in [0, 0.25, 0.5, 0.75, 1]" :key="frac">
                <line
                  :x1="chartModel.padLeft"
                  :x2="chartModel.width - chartModel.padRight"
                  :y1="chartModel.padTop + chartModel.plotH * (1 - frac)"
                  :y2="chartModel.padTop + chartModel.plotH * (1 - frac)"
                  stroke="#1e293b"
                  stroke-width="1"
                />
                <text
                  :x="chartModel.padLeft - 6"
                  :y="chartModel.padTop + chartModel.plotH * (1 - frac) + 4"
                  text-anchor="end"
                  class="fill-slate-500 text-[10px] font-mono"
                >
                  {{ Math.round(chartModel.maxSpd * frac) }}
                </text>
              </g>

              <!-- Nighttime dashed line -->
              <path
                :d="chartModel.nightPath"
                fill="none"
                stroke="#818cf8"
                stroke-width="1.75"
                stroke-dasharray="4 4"
              />
              <!-- Daytime line -->
              <path :d="chartModel.daytimePath" fill="none" stroke="#34d399" stroke-width="2.5" />
              <!-- Peak line -->
              <path :d="chartModel.peakPath" fill="none" stroke="#fbbf24" stroke-width="2.5" />

              <!-- Data points & X labels -->
              <g v-for="(row, idx) in chartModel.rows" :key="row.period">
                <circle
                  v-if="chartModel.toY(row.daytime_avg_speed) != null"
                  :cx="chartModel.toX(idx)"
                  :cy="chartModel.toY(row.daytime_avg_speed)!"
                  r="3.5"
                  fill="#34d399"
                />
                <circle
                  v-if="chartModel.toY(row.peak_avg_speed) != null"
                  :cx="chartModel.toX(idx)"
                  :cy="chartModel.toY(row.peak_avg_speed)!"
                  r="3.5"
                  fill="#fbbf24"
                />
                <text
                  v-if="chartModel.rows.length <= 14 || idx % Math.ceil(chartModel.rows.length / 10) === 0"
                  :x="chartModel.toX(idx)"
                  :y="chartModel.height - 8"
                  text-anchor="middle"
                  class="fill-slate-400 text-[10px] font-mono"
                >
                  {{ row.period }}
                </text>
              </g>
            </svg>
          </div>
        </section>

        <!-- Period Breakdown Table -->
        <section class="bg-slate-900/90 border border-slate-800 rounded-2xl overflow-hidden">
          <div class="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
            <h3 class="text-sm font-bold text-white">
              {{ granularity === 'day' ? 'Daily' : granularity === 'month' ? 'Monthly' : 'Yearly' }} Summary Table
            </h3>
            <span class="text-xs text-slate-400 font-mono">{{ historyData?.series.length ?? 0 }} periods</span>
          </div>
          <div class="overflow-x-auto">
            <table class="w-full text-left text-xs">
              <thead class="bg-slate-950/70 text-slate-400 uppercase text-[11px]">
                <tr>
                  <th class="px-4 py-3">Period</th>
                  <th class="px-4 py-3">☀️ Daytime Avg</th>
                  <th class="px-4 py-3">🚦 Peak Avg</th>
                  <th class="px-4 py-3">🔥 Worst Peak</th>
                  <th class="px-4 py-3">🌙 Night Avg</th>
                  <th class="px-4 py-3">24h Avg</th>
                  <th class="px-4 py-3">Weather (Max Rain)</th>
                  <th class="px-4 py-3 text-right">Samples</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-800/70 font-mono">
                <tr v-for="row in historyData?.series ?? []" :key="row.period" class="hover:bg-slate-800/40">
                  <td class="px-4 py-2.5 font-semibold text-white">{{ row.period }}</td>
                  <td class="px-4 py-2.5 text-emerald-300">
                    {{ row.daytime_avg_speed ?? '—' }} km/h
                    <span v-if="row.daytime_delay_pct != null" class="text-slate-400 text-[11px]">
                      (-{{ row.daytime_delay_pct }}%)
                    </span>
                  </td>
                  <td class="px-4 py-2.5 text-amber-300">
                    {{ row.peak_avg_speed ?? '—' }} km/h
                    <span v-if="row.peak_delay_pct != null" class="text-slate-400 text-[11px]">
                      (-{{ row.peak_delay_pct }}%)
                    </span>
                  </td>
                  <td class="px-4 py-2.5 text-red-300">{{ row.peak_min_speed ?? '—' }} km/h</td>
                  <td class="px-4 py-2.5 text-indigo-300">{{ row.night_avg_speed ?? '—' }} km/h</td>
                  <td class="px-4 py-2.5 text-slate-400">{{ row.overall_avg_speed ?? '—' }} km/h</td>
                  <td class="px-4 py-2.5 text-sky-300">
                    {{ row.avg_temp_c ?? '—' }}°C • {{ row.max_rain_mm ?? 0 }} mm
                  </td>
                  <td class="px-4 py-2.5 text-right text-slate-400">{{ row.sample_count }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <!-- Per-Corridor Ranking Table -->
        <section class="bg-slate-900/90 border border-slate-800 rounded-2xl overflow-hidden">
          <div class="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
            <div>
              <h3 class="text-sm font-bold text-white">All Corridors Breakdown (Selected Date Range)</h3>
              <p class="text-xs text-slate-400">Sorted from slowest daytime traffic to fastest • Click any street to inspect on map</p>
            </div>
          </div>
          <div class="overflow-x-auto">
            <table class="w-full text-left text-xs">
              <thead class="bg-slate-950/70 text-slate-400 uppercase text-[11px]">
                <tr>
                  <th class="px-4 py-3">Corridor</th>
                  <th class="px-4 py-3">{{ activeBaselineOption.baselineColumnTitle }}</th>
                  <th class="px-4 py-3">☀️ Daytime Avg</th>
                  <th class="px-4 py-3">🚦 Peak Avg</th>
                  <th class="px-4 py-3">🔥 Worst Peak</th>
                  <th class="px-4 py-3">🌙 Night Avg</th>
                  <th class="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-800/70">
                <tr
                  v-for="c in historyData?.byCorridor ?? []"
                  :key="c.corridor_id"
                  class="hover:bg-slate-800/50 transition"
                >
                  <td class="px-4 py-2.5 font-semibold text-white">{{ c.corridor_name }}</td>
                  <td class="px-4 py-2.5 font-mono text-slate-400">{{ c.free_flow_speed ?? '—' }} km/h</td>
                  <td class="px-4 py-2.5 font-mono text-emerald-300">
                    {{ c.daytime_avg_speed ?? '—' }} km/h
                    <span v-if="c.daytime_delay_pct != null" class="text-slate-400 text-[11px]">
                      (-{{ c.daytime_delay_pct }}%)
                    </span>
                  </td>
                  <td class="px-4 py-2.5 font-mono text-amber-300">
                    {{ c.peak_avg_speed ?? '—' }} km/h
                  </td>
                  <td class="px-4 py-2.5 font-mono text-red-300">{{ c.peak_min_speed ?? '—' }} km/h</td>
                  <td class="px-4 py-2.5 font-mono text-indigo-300">{{ c.night_avg_speed ?? '—' }} km/h</td>
                  <td class="px-4 py-2.5 text-right">
                    <button
                      type="button"
                      @click="emit('focusCorridorOnMap', c.corridor_id)"
                      class="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] cursor-pointer"
                    >
                      View on Map →
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </template>

      <!-- ==================== TAB 2: BEFORE VS AFTER RECONSTRUCTION ==================== -->
      <template v-else>
        <section class="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 space-y-4">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 class="text-sm font-bold text-white">
                🚧 Road Reconstruction / Policy Impact Comparison (Period A vs. Period B)
              </h2>
              <p class="text-xs text-slate-400">
                Select two date ranges (e.g. before reconstruction vs. during/after reconstruction) to measure exact speed gain or slowdown.
              </p>
            </div>

            <button
              type="button"
              @click="downloadComparisonCsv"
              class="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-300 text-xs font-semibold transition cursor-pointer"
            >
              <span>⬇️</span>
              <span>Export Comparison CSV</span>
            </button>
          </div>

          <div class="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
            <!-- Period A -->
            <div class="bg-slate-950/80 border border-slate-800 rounded-xl p-3.5">
              <div class="text-xs font-bold text-slate-200 mb-2">🅰️ Period A (Baseline / Before)</div>
              <div class="grid grid-cols-2 gap-2">
                <div>
                  <label class="block text-[10px] uppercase text-slate-400 mb-1">Start Date</label>
                  <input
                    v-model="periodAFrom"
                    type="date"
                    class="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white"
                  />
                </div>
                <div>
                  <label class="block text-[10px] uppercase text-slate-400 mb-1">End Date</label>
                  <input
                    v-model="periodATo"
                    type="date"
                    class="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white"
                  />
                </div>
              </div>
            </div>

            <!-- Period B -->
            <div class="bg-slate-950/80 border border-amber-500/30 rounded-xl p-3.5">
              <div class="text-xs font-bold text-amber-300 mb-2">🅱️ Period B (During / After Reconstruction)</div>
              <div class="grid grid-cols-2 gap-2">
                <div>
                  <label class="block text-[10px] uppercase text-slate-400 mb-1">Start Date</label>
                  <input
                    v-model="periodBFrom"
                    type="date"
                    class="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white"
                  />
                </div>
                <div>
                  <label class="block text-[10px] uppercase text-slate-400 mb-1">End Date</label>
                  <input
                    v-model="periodBTo"
                    type="date"
                    class="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white"
                  />
                </div>
              </div>
            </div>

            <!-- Corridor & Fair-Weather Filter -->
            <div class="bg-slate-950/80 border border-slate-800 rounded-xl p-3.5 flex flex-col justify-between gap-2">
              <div>
                <label class="block text-[10px] uppercase text-slate-400 mb-1">Target Street / Scope</label>
                <select
                  v-model="compCorridorId"
                  class="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white"
                >
                  <option value="all">All {{ props.corridors.length }} Corridors (Check Spillover)</option>
                  <option v-for="c in props.corridors" :key="c.id" :value="c.id">
                    {{ c.name }}
                  </option>
                </select>
              </div>

              <label class="flex items-center gap-2 text-xs text-slate-300 cursor-pointer pt-1">
                <input v-model="excludeRain" type="checkbox" class="rounded accent-amber-400" />
                <span>☀️ Dry hours only (remove rain bias)</span>
              </label>
            </div>
          </div>
        </section>

        <!-- Summary Delta KPI Cards -->
        <section v-if="compData" class="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div class="bg-slate-900/90 border border-slate-800 rounded-2xl p-4">
            <div class="flex items-center justify-between">
              <span class="text-xs font-semibold text-emerald-300">☀️ Daytime Speed Impact (07:00–22:00)</span>
              <span
                :class="[
                  'px-2 py-0.5 rounded-full text-xs font-mono font-bold border',
                  deltaColorClass(compData.summary.daytime_delta_pct),
                ]"
              >
                {{ formatDeltaBadge(compData.summary.daytime_delta_pct) }}
              </span>
            </div>
            <div class="mt-3 flex items-baseline gap-3 font-mono">
              <span class="text-slate-400 text-sm">{{ compData.summary.daytime_a ?? '—' }} km/h</span>
              <span class="text-slate-500">→</span>
              <span class="text-2xl font-bold text-white">{{ compData.summary.daytime_b ?? '—' }} km/h</span>
            </div>
          </div>

          <div class="bg-slate-900/90 border border-slate-800 rounded-2xl p-4">
            <div class="flex items-center justify-between">
              <span class="text-xs font-semibold text-amber-300">🚦 Peak Rush Impact (08–10, 17–19:30)</span>
              <span
                :class="[
                  'px-2 py-0.5 rounded-full text-xs font-mono font-bold border',
                  deltaColorClass(compData.summary.peak_delta_pct),
                ]"
              >
                {{ formatDeltaBadge(compData.summary.peak_delta_pct) }}
              </span>
            </div>
            <div class="mt-3 flex items-baseline gap-3 font-mono">
              <span class="text-slate-400 text-sm">{{ compData.summary.peak_a ?? '—' }} km/h</span>
              <span class="text-slate-500">→</span>
              <span class="text-2xl font-bold text-white">{{ compData.summary.peak_b ?? '—' }} km/h</span>
            </div>
          </div>

          <div class="bg-slate-900/90 border border-slate-800 rounded-2xl p-4">
            <div class="flex items-center justify-between">
              <span class="text-xs font-semibold text-indigo-300">🌙 Nighttime Impact (22:00–07:00)</span>
              <span
                :class="[
                  'px-2 py-0.5 rounded-full text-xs font-mono font-bold border',
                  deltaColorClass(compData.summary.night_delta_pct),
                ]"
              >
                {{ formatDeltaBadge(compData.summary.night_delta_pct) }}
              </span>
            </div>
            <div class="mt-3 flex items-baseline gap-3 font-mono">
              <span class="text-slate-400 text-sm">{{ compData.summary.night_a ?? '—' }} km/h</span>
              <span class="text-slate-500">→</span>
              <span class="text-2xl font-bold text-white">{{ compData.summary.night_b ?? '—' }} km/h</span>
            </div>
          </div>
        </section>

        <!-- Per-Corridor Before vs After Table -->
        <section class="bg-slate-900/90 border border-slate-800 rounded-2xl overflow-hidden">
          <div class="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
            <h3 class="text-sm font-bold text-white">Street-by-Street Period A vs. Period B Breakdown</h3>
            <span class="text-xs text-slate-400">Positive % = faster after change • Negative % = slower</span>
          </div>
          <div class="overflow-x-auto">
            <table class="w-full text-left text-xs">
              <thead class="bg-slate-950/70 text-slate-400 uppercase text-[11px]">
                <tr>
                  <th class="px-4 py-3">Corridor</th>
                  <th class="px-4 py-3">☀️ Daytime (A → B)</th>
                  <th class="px-4 py-3">Daytime Δ</th>
                  <th class="px-4 py-3">🚦 Peak Rush (A → B)</th>
                  <th class="px-4 py-3">Peak Δ</th>
                  <th class="px-4 py-3">🌙 Night (A → B)</th>
                  <th class="px-4 py-3 text-right">Samples (A / B)</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-800/70 font-mono">
                <tr
                  v-for="row in compData?.corridors ?? []"
                  :key="row.corridor_id"
                  class="hover:bg-slate-800/40"
                >
                  <td class="px-4 py-3 font-sans font-semibold text-white">{{ row.corridor_name }}</td>
                  <td class="px-4 py-3 text-slate-200">
                    {{ row.periodA.daytime_avg ?? '—' }} → <strong>{{ row.periodB.daytime_avg ?? '—' }}</strong> km/h
                  </td>
                  <td class="px-4 py-3">
                    <span
                      :class="[
                        'px-2 py-0.5 rounded-full text-[11px] font-bold border',
                        deltaColorClass(row.delta.daytime_pct),
                      ]"
                    >
                      {{ formatDeltaBadge(row.delta.daytime_pct) }}
                    </span>
                  </td>
                  <td class="px-4 py-3 text-slate-200">
                    {{ row.periodA.peak_avg ?? '—' }} → <strong>{{ row.periodB.peak_avg ?? '—' }}</strong> km/h
                  </td>
                  <td class="px-4 py-3">
                    <span
                      :class="[
                        'px-2 py-0.5 rounded-full text-[11px] font-bold border',
                        deltaColorClass(row.delta.peak_pct),
                      ]"
                    >
                      {{ formatDeltaBadge(row.delta.peak_pct) }}
                    </span>
                  </td>
                  <td class="px-4 py-3 text-indigo-300">
                    {{ row.periodA.night_avg ?? '—' }} → {{ row.periodB.night_avg ?? '—' }} km/h
                  </td>
                  <td class="px-4 py-3 text-right text-slate-400">
                    {{ row.periodA.samples }} / {{ row.periodB.samples }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </template>

      <div v-if="loadingHistory || loadingComp" class="text-center text-xs text-slate-400 animate-pulse py-2">
        Calculating aggregations...
      </div>
      <div v-if="historyError || compError" class="text-center text-xs text-red-400 py-2">
        {{ historyError || compError }}
      </div>
    </main>
  </div>
</template>
