export type BaselineMode = 'observed_max' | 'google_static' | 'road_limit'

export const BASELINE_MODE_OPTIONS: Array<{
  id: BaselineMode
  shortLabel: string
  label: string
  baselineColumnTitle: string
  description: string
}> = [
  {
    id: 'observed_max',
    shortLabel: 'Observed Max',
    label: 'Observed Max (Historical Top Speed)',
    baselineColumnTitle: 'Observed Max',
    description: 'Fastest real speed recorded on each street (typically empty night hours)',
  },
  {
    id: 'google_static',
    shortLabel: 'Google Baseline',
    label: 'Google Static Baseline',
    baselineColumnTitle: 'Google Free-Flow',
    description: "Google's end-to-end static travel speed including traffic lights & intersections",
  },
  {
    id: 'road_limit',
    shortLabel: 'Road Speed Limit',
    label: 'Road Speed Limit (40–65 km/h)',
    baselineColumnTitle: 'Speed Limit',
    description: 'Posted / nominal open-road speed limit per corridor from corridors.json',
  },
]

export interface Corridor {
  id: string
  name: string
  lat: number
  lon: number
  coordinates: [number, number][]
  observedMaxSpeed?: number
  googleFreeFlowSpeed?: number
  configuredMaxSpeed?: number
}

export interface TrafficLog {
  corridor_id: string
  timestamp: string
  current_speed: number
  free_flow_speed: number
  confidence: number
}

export interface WeatherLog {
  timestamp: string
  temp_c: number
  rain_mm: number
  weather_code: number
}

export interface DaySummary {
  date: string
  max_rain_mm: number
  avg_temp_c: number
}

export interface DayDataResponse {
  date: string
  weather: WeatherLog[]
  traffic: TrafficLog[]
}

export interface CorridorSnapshot {
  id: string
  name: string
  lat: number
  lon: number
  coordinates: [number, number][]
  currentSpeed: number
  freeFlowSpeed: number
  baselineLabel: string
  ratio: number
  delayPercent: number
  color: string
  levelLabel: string
}

export interface CorridorComparison {
  corridor_id: string
  corridor_name: string
  free_flow_speed: number
  dry_avg_speed: number
  rainy_avg_speed: number
  rain_drop_percent: number
}

export type Granularity = 'day' | 'month' | 'year'

export interface HistorySeriesPoint {
  period: string
  free_flow_speed: number | null
  daytime_avg_speed: number | null
  peak_avg_speed: number | null
  peak_min_speed: number | null
  night_avg_speed: number | null
  overall_avg_speed: number | null
  daytime_delay_pct: number | null
  peak_delay_pct: number | null
  night_delay_pct: number | null
  avg_temp_c: number | null
  max_rain_mm: number | null
  avg_rain_mm: number | null
  sample_count: number
}

export interface CorridorHistoryStats {
  corridor_id: string
  corridor_name: string
  free_flow_speed: number | null
  daytime_avg_speed: number | null
  peak_avg_speed: number | null
  peak_min_speed: number | null
  night_avg_speed: number | null
  overall_avg_speed: number | null
  daytime_delay_pct: number | null
  peak_delay_pct: number | null
  night_delay_pct: number | null
  sample_count: number
}

export interface AnalyticsHistoryResponse {
  granularity: Granularity
  corridorId: string
  meta: {
    min_date: string | null
    max_date: string | null
    total_logs: number
    total_days: number
  }
  series: HistorySeriesPoint[]
  byCorridor: CorridorHistoryStats[]
}

export interface PeriodComparisonCorridorRow {
  corridor_id: string
  corridor_name: string
  free_flow_speed: number | null
  periodA: {
    daytime_avg: number | null
    peak_avg: number | null
    peak_min: number | null
    night_avg: number | null
    samples: number
  }
  periodB: {
    daytime_avg: number | null
    peak_avg: number | null
    peak_min: number | null
    night_avg: number | null
    samples: number
  }
  delta: {
    daytime_kmh: number | null
    daytime_pct: number | null
    peak_kmh: number | null
    peak_pct: number | null
    night_kmh: number | null
    night_pct: number | null
  }
}

export interface PeriodComparisonResponse {
  periodA: { from: string; to: string }
  periodB: { from: string; to: string }
  excludeRain: boolean
  corridorId: string
  summary: {
    daytime_a: number | null
    daytime_b: number | null
    daytime_delta_kmh: number | null
    daytime_delta_pct: number | null
    peak_a: number | null
    peak_b: number | null
    peak_delta_kmh: number | null
    peak_delta_pct: number | null
    night_a: number | null
    night_b: number | null
    night_delta_kmh: number | null
    night_delta_pct: number | null
  }
  corridors: PeriodComparisonCorridorRow[]
}

export function resolveCorridorBaseline(
  corridor: Corridor,
  mode: BaselineMode,
  slotLogFreeFlow?: number | null
): number {
  if (mode === 'observed_max') {
    return corridor.observedMaxSpeed ?? slotLogFreeFlow ?? corridor.configuredMaxSpeed ?? 45
  }
  if (mode === 'road_limit') {
    return corridor.configuredMaxSpeed ?? corridor.observedMaxSpeed ?? slotLogFreeFlow ?? 45
  }
  // google_static: prefer corridor's clean googleFreeFlowSpeed or the slot's raw free_flow_speed (unclamping legacy 10.0 floor when currentSpeed < 9.5)
  if (slotLogFreeFlow != null && slotLogFreeFlow > 0) {
    if (slotLogFreeFlow === 10 && corridor.googleFreeFlowSpeed && corridor.googleFreeFlowSpeed < 10) {
      return corridor.googleFreeFlowSpeed
    }
    return slotLogFreeFlow
  }
  return corridor.googleFreeFlowSpeed ?? corridor.observedMaxSpeed ?? 45
}

export function getCongestionStyle(currentSpeed: number, freeFlowSpeed: number): {
  ratio: number
  delayPercent: number
  color: string
  levelLabel: string
} {
  const rawRatio = freeFlowSpeed > 0 ? currentSpeed / freeFlowSpeed : 1
  const ratio = Math.min(1, Math.max(0, rawRatio))
  const delayPercent = Math.max(0, Math.round((1 - ratio) * 100))

  if (ratio >= 0.75) {
    return { ratio, delayPercent, color: '#22c55e', levelLabel: 'Free flow' }
  }
  if (ratio >= 0.50) {
    return { ratio, delayPercent, color: '#eab308', levelLabel: 'Moderate' }
  }
  if (ratio >= 0.30) {
    return { ratio, delayPercent, color: '#f97316', levelLabel: 'Heavy' }
  }
  return { ratio, delayPercent, color: '#ef4444', levelLabel: 'Gridlock' }
}
