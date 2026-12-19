<script setup lang="ts">
import { useI18n } from '../i18n'

const { locale, setLocale } = useI18n()
</script>

<template>
  <div
    class="inline-flex items-center p-0.5 rounded-xl bg-slate-950/90 border border-slate-700/80 shrink-0"
    role="group"
    aria-label="Language"
  >
    <button
      type="button"
      @click="setLocale('ka')"
      :class="[
        'px-2 py-1 rounded-lg text-[11px] font-semibold transition cursor-pointer',
        locale === 'ka'
          ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
          : 'text-slate-400 hover:text-slate-200 border border-transparent',
      ]"
    >
      ქარ
    </button>
    <button
      type="button"
      @click="setLocale('en')"
      :class="[
        'px-2 py-1 rounded-lg text-[11px] font-semibold transition cursor-pointer',
        locale === 'en'
          ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
          : 'text-slate-400 hover:text-slate-200 border border-transparent',
      ]"
    >
      EN
    </button>
  </div>
</template>
