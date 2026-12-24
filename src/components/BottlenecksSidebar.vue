<script setup lang="ts">
import { computed, ref } from 'vue'
import type { CorridorSnapshot } from '../types'
import { useI18n } from '../i18n'

const { t, translateLevel } = useI18n()

const props = defineProps<{
  corridors: CorridorSnapshot[]
  selectedCorridorId: string | null
  timeLabel: string
}>()

const emit = defineEmits<{
  (e: 'selectCorridor', id: string): void
}>()

const isCollapsed = ref(typeof window !== 'undefined' ? window.innerWidth < 768 : false)

// Rank Top 5 slowest corridors by lowest ratio (highest delay %)
const topBottlenecks = computed<CorridorSnapshot[]>(() => {
  return [...props.corridors]
    .sort((a, b) => a.ratio - b.ratio || a.currentSpeed - b.currentSpeed)
    .slice(0, 5)
})
</script>

<template>
  <aside
    :class="[
      'absolute z-20 pointer-events-auto transition-all duration-200 md:top-3 md:right-3 md:bottom-auto md:left-auto md:w-80',
      isCollapsed ? 'bottom-[116px] right-3 w-auto' : 'bottom-[116px] left-3 right-3 md:left-auto',
    ]"
  >
    <div
      class="bg-slate-900/92 backdrop-blur-xl border border-slate-800 rounded-2xl shadow-2xl overflow-hidden"
    >
      <!-- Sidebar Header -->
      <div class="flex items-center justify-between gap-2 px-3 py-2.5 md:px-4 md:py-3 border-b border-slate-800/80">
        <div>
          <div class="flex items-center gap-2">
            <span class="w-2 h-2 rounded-full bg-red-500 animate-ping"></span>
            <h2 class="text-xs font-bold uppercase tracking-wider text-slate-200">
              {{ t('top5Bottlenecks') }}
            </h2>
          </div>
          <p v-show="!isCollapsed" class="text-[11px] text-slate-400 mt-0.5">
            {{ t('rankedByDropAt') }}
            <span class="font-mono text-slate-200">{{ timeLabel }}</span>
          </p>
        </div>

        <button
          type="button"
          @click="isCollapsed = !isCollapsed"
          class="p-1.5 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-slate-300 transition cursor-pointer"
          :title="isCollapsed ? t('expandSidebar') : t('collapseSidebar')"
        >
          <svg
            class="w-4 h-4 transition-transform"
            :class="isCollapsed ? 'rotate-180' : ''"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            viewBox="0 0 24 24"
          >
            <path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" />
          </svg>
        </button>
      </div>

      <!-- Ranked List -->
      <div v-show="!isCollapsed" class="p-2.5 flex flex-col gap-2 max-h-[42dvh] md:max-h-none overflow-y-auto dark-scroll">
        <button
          v-for="(item, idx) in topBottlenecks"
          :key="item.id"
          type="button"
          @click="emit('selectCorridor', item.id)"
          class="w-full text-left p-2.5 rounded-xl border transition cursor-pointer group"
          :class="
            selectedCorridorId === item.id
              ? 'bg-slate-800/95 border-slate-600 shadow-md'
              : 'bg-slate-950/60 hover:bg-slate-800/70 border-slate-800/80'
          "
        >
          <div class="flex items-center justify-between gap-2 mb-1.5">
            <div class="flex items-center gap-2 min-w-0">
              <span
                class="w-5 h-5 rounded-md flex items-center justify-center text-[11px] font-bold shrink-0"
                :style="{
                  backgroundColor: item.color + '25',
                  color: item.color,
                  border: `1px solid ${item.color}55`,
                }"
              >
                #{{ idx + 1 }}
              </span>
              <span class="text-xs font-semibold text-slate-100 truncate group-hover:text-white">
                {{ item.name }}
              </span>
            </div>

            <span
              class="text-xs font-mono font-bold px-2 py-0.5 rounded-full shrink-0"
              :style="{
                backgroundColor: item.color + '20',
                color: item.color,
              }"
            >
              -{{ item.delayPercent }}%
            </span>
          </div>

          <!-- Progress Bar & Speed Readout -->
          <div class="flex items-center justify-between text-[11px] text-slate-400 mb-1">
            <span>
              <strong class="text-slate-200 font-mono">{{ item.currentSpeed.toFixed(1) }}</strong>
              / {{ Number(item.freeFlowSpeed.toFixed(1)) }} {{ t('kmh') }}
            </span>
            <span class="text-[10px] uppercase tracking-wide" :style="{ color: item.color }">
              {{ translateLevel(item.levelLabel) }}
            </span>
          </div>

          <div class="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden">
            <div
              class="h-full rounded-full transition-all duration-300"
              :style="{
                width: `${Math.max(8, Math.min(100, Math.round(item.ratio * 100)))}%`,
                backgroundColor: item.color,
              }"
            ></div>
          </div>
        </button>

        <div class="px-1 pt-0.5 text-[10px] text-slate-500 text-center">
          {{ t('clickCorridorToFocus') }}
        </div>
      </div>
    </div>
  </aside>
</template>
