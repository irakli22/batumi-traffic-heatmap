import { ref } from 'vue'
import { en, type MessageKey } from './en'
import { ka } from './ka'

export type Locale = 'ka' | 'en'
export type { MessageKey }

const STORAGE_KEY = 'batumi_locale'
const messages: Record<Locale, Record<MessageKey, string>> = { ka, en }

function getInitialLocale(): Locale {
  if (typeof window === 'undefined') return 'ka'
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY)
    if (saved === 'ka' || saved === 'en') return saved
  } catch {
    // ignore storage errors
  }
  return 'ka'
}

export const locale = ref<Locale>(getInitialLocale())

function syncDocumentMetadata(loc: Locale) {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = loc
    document.title = messages[loc].appTitle
  }
}

syncDocumentMetadata(locale.value)

export function setLocale(next: Locale) {
  locale.value = next
  try {
    window.localStorage.setItem(STORAGE_KEY, next)
  } catch {
    // ignore storage errors
  }
  syncDocumentMetadata(next)
}

export function toggleLocale() {
  setLocale(locale.value === 'ka' ? 'en' : 'ka')
}

export function t(key: MessageKey, params?: Record<string, string | number>): string {
  const dict = messages[locale.value] ?? messages.ka
  let text = dict[key] ?? messages.en[key] ?? key
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v))
    }
  }
  return text
}

export function translateLevel(label: string): string {
  switch (label) {
    case 'Free flow':
      return t('levelFreeFlow')
    case 'Moderate':
      return t('levelModerate')
    case 'Heavy':
      return t('levelHeavy')
    case 'Gridlock':
      return t('levelGridlock')
    default:
      return label
  }
}

export function useI18n() {
  return {
    locale,
    setLocale,
    toggleLocale,
    t,
    translateLevel,
  }
}
