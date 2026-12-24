<script setup lang="ts">
import { computed } from 'vue'
import type { CorridorComparison } from '../types'
import { useI18n } from '../i18n'

const { t } = useI18n()

const props = defineProps<{
  open: boolean
  items: CorridorComparison[]
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'selectCorridor', id: string): void
  (e: 'jumpToPreset', preset: 'dry-rush' | 'rainy-rush'): void
}>()

const avgCityDrop = computed(() => {
  if (props.items.length === 0) return 0
  const sum = props.items.reduce((acc, i) => acc + i.rain_drop_percent, 0)
  return Number((sum / props.items.length).toFixed(1))
})

const worstRainCorridor = computed(() => {
  return props.items[0] ?? null
})
</script>

<template>
  <div
    v-if="open"
    class="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-950/75 backdrop-blur-sm pointer-events-auto"
    @click.self="emit('close')"
  >
    <div
      class="w-full max-w-3xl bg-slate-900 border border-slate-700/90 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90dvh]"
    >
      <!-- Modal Header -->
      <div class="flex items-center justify-between px-4 py-3 sm:px-6 sm:py-4 border-b border-slate-800">
        <div>
          <div class="flex items-center gap-2">
            <span class="text-lg">☀️ vs ⛈️</span>
            <h2 class="text-base font-bold text-white">
              {{ t('rainModalTitle') }}
            </h2>
          </div>
          <p class="text-xs text-slate-400 mt-0.5">
            {{ t('rainModalSubtitlePrefix') }} (<span class="font-mono text-slate-300">08:00–10:00</span> &amp;
            <span class="font-mono text-slate-300">17:00–19:30</span>) {{ t('rainModalSubtitleDry') }}
            {{ t('rainModalSubtitleVs') }}
          </p>
        </div>

        <button
          type="button"
          @click="emit('close')"
          class="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition cursor-pointer"
        >
          <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>

      <!-- Summary KPI Cards & Quick Preset Buttons -->
      <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5 sm:gap-3 px-4 py-3 sm:px-6 sm:py-4 bg-slate-950/50 border-b border-slate-800/80">
        <div class="bg-slate-900/90 border border-slate-800 rounded-xl p-3">
          <div class="text-[11px] uppercase tracking-wider text-slate-400">{{ t('citywideRainSlowdown') }}</div>
          <div class="text-2xl font-bold font-mono text-sky-400 mt-1">
            -{{ avgCityDrop }}%
          </div>
          <div class="text-[11px] text-slate-400 mt-0.5">{{ t('avgSpeedLossRain') }}</div>
        </div>

        <div class="bg-slate-900/90 border border-slate-800 rounded-xl p-3">
          <div class="text-[11px] uppercase tracking-wider text-slate-400">{{ t('mostRainSensitive') }}</div>
          <div class="text-sm font-bold text-white truncate mt-1">
            {{ worstRainCorridor?.corridor_name ?? 'Bagrationi St' }}
          </div>
          <div class="text-xs font-mono text-red-400 font-semibold mt-0.5">
            {{ t('slowerInRain', { pct: worstRainCorridor?.rain_drop_percent ?? 0 }) }}
          </div>
        </div>

        <div class="bg-slate-900/90 border border-slate-800 rounded-xl p-3 flex flex-col justify-between gap-1.5">
          <div class="text-[11px] uppercase tracking-wider text-slate-400">{{ t('instantMapPresets') }}</div>
          <div class="flex items-center gap-2">
            <button
              type="button"
              @click="emit('jumpToPreset', 'dry-rush')"
              class="flex-1 px-2.5 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-300 text-xs font-semibold transition cursor-pointer"
            >
              {{ t('dry1800') }}
            </button>
            <button
              type="button"
              @click="emit('jumpToPreset', 'rainy-rush')"
              class="flex-1 px-2.5 py-1.5 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/40 text-sky-300 text-xs font-semibold transition cursor-pointer"
            >
              {{ t('rain1800') }}
            </button>
          </div>
        </div>
      </div>

      <!-- Corridor Comparison Table -->
      <div class="overflow-y-auto px-4 py-3 sm:px-6 sm:py-4 space-y-2.5">
        <div
          v-for="row in items"
          :key="row.corridor_id"
          @click="
            emit('selectCorridor', row.corridor_id);
            emit('close')
          "
          class="p-3 rounded-xl bg-slate-950/70 hover:bg-slate-800/70 border border-slate-800/90 transition cursor-pointer"
        >
          <div class="flex flex-wrap items-center justify-between gap-2 mb-2">
            <div class="flex items-center gap-2">
              <span class="text-sm font-semibold text-white">{{ row.corridor_name }}</span>
              <span class="text-[11px] text-slate-400 font-mono">
                {{ t('observedMaxLabel', { speed: row.free_flow_speed }) }}
              </span>
            </div>

            <div class="flex items-center gap-3 text-xs font-mono">
              <span class="text-amber-300">
                ☀️ {{ t('dryShort') }} <strong>{{ row.dry_avg_speed }}</strong> {{ t('kmh') }}
              </span>
              <span class="text-sky-300">
                ⛈️ {{ t('rainShort') }} <strong>{{ row.rainy_avg_speed }}</strong> {{ t('kmh') }}
              </span>
              <span
                class="px-2 py-0.5 rounded-full font-bold bg-red-500/15 text-red-400 border border-red-500/30"
              >
                -{{ row.rain_drop_percent }}%
              </span>
            </div>
          </div>

          <!-- Dual Comparison Bars -->
          <div class="space-y-1.5">
            <div class="flex items-center gap-2">
              <span class="w-14 text-[10px] uppercase text-slate-400">{{ t('dryBarLabel') }}</span>
              <div class="flex-1 h-2 bg-slate-800 rounded-full overflow-hidden">
                <div
                  class="h-full bg-amber-400 rounded-full"
                  :style="{
                    width: `${Math.min(100, Math.round((row.dry_avg_speed / row.free_flow_speed) * 100))}%`,
                  }"
                ></div>
              </div>
            </div>

            <div class="flex items-center gap-2">
              <span class="w-14 text-[10px] uppercase text-sky-400">{{ t('rainyBarLabel') }}</span>
              <div class="flex-1 h-2 bg-slate-800 rounded-full overflow-hidden">
                <div
                  class="h-full bg-sky-400 rounded-full"
                  :style="{
                    width: `${Math.min(100, Math.round((row.rainy_avg_speed / row.free_flow_speed) * 100))}%`,
                  }"
                ></div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
