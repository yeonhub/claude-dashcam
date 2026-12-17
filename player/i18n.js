// UI language packs for the player. English (i18n/en.js) is the source of
// truth; another pack may leave keys out, and those fall back to English.
// Recorded data (console text, URLs, network, DOM) is never translated.
import en from '/player/i18n/en.js'
import ko from '/player/i18n/ko.js'

const PACKS = { en, ko }
let current = 'en'

// The `player.language` setting to a pack: `system` follows the browser.
export function resolveLanguage(setting) {
  if (PACKS[setting]) return setting
  return (navigator.language ?? '').toLowerCase().startsWith('ko') ? 'ko' : 'en'
}

export function setLanguage(lang) {
  current = PACKS[lang] ? lang : 'en'
  document.documentElement.lang = current
}

export const language = () => current

const fill = (text, vars) => (vars ? text.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : text)

// The text for `key` with `{name}` placeholders filled; the key itself when no pack has it.
export function t(key, vars) {
  return fill(PACKS[current][key] ?? en[key] ?? key, vars)
}

// Like t(), with `fallback` when no pack has the key (settings labels live in the schema).
export function tOr(key, fallback, vars) {
  return fill(PACKS[current][key] ?? en[key] ?? fallback, vars)
}

// Counted text: `<key>.one` for 1, `<key>.other` otherwise, with {n} filled.
export function tn(key, n, vars) {
  return t(`${key}.${n === 1 ? 'one' : 'other'}`, { n, ...vars })
}

// Static markup names its text by key: data-i18n (text), data-i18n-title,
// data-i18n-aria (aria-label), data-i18n-placeholder.
export function translateStatic(root = document) {
  for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n)
  for (const el of root.querySelectorAll('[data-i18n-title]')) el.title = t(el.dataset.i18nTitle)
  for (const el of root.querySelectorAll('[data-i18n-aria]')) el.setAttribute('aria-label', t(el.dataset.i18nAria))
  for (const el of root.querySelectorAll('[data-i18n-placeholder]')) el.placeholder = t(el.dataset.i18nPlaceholder)
}
