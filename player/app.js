// dashcam web player: the recording of an agent's browser run, with
// DevTools-style panels kept in step with the video.
import { CATEGORIES, DEFAULTS, SETTINGS, normalize as normalizeSettings } from '/player/settings-schema.js'

const q = sel => document.querySelector(sel)
const els = {
  recSelect: q('#rec-select'),
  chips: q('#chips'),
  layout: q('main.layout'),
  settings: q('#settings'),
  settingsNav: q('#settings-nav'),
  settingsBody: q('#settings-body'),
  settingsBtn: q('#settings-btn'),
  video: q('#video'),
  videoEmpty: q('#video-empty'),
  scrubber: q('#scrubber'),
  lanes: q('#lanes'),
  ticks: q('#ticks'),
  playhead: q('#playhead'),
  hoverTip: q('#hover-tip'),
  play: q('#play'),
  clock: q('#clock'),
  speed: q('#speed'),
  follow: q('#follow'),
  now: q('#now'),
  tabs: q('#tabs'),
  toolbar: q('#toolbar'),
  panel: q('#panel'),
  details: q('#details'),
  help: q('#help'),
  toast: q('#toast'),
}

const state = {
  recordings: [],
  key: null,
  s: null,
  timeline: [],
  t: 0,
  duration: 0,
  tab: 'timeline',
  sel: {},
  detailTab: 'headers',
  follow: true,
  filters: {
    timeline: new Set(['action', 'nav', 'net', 'console', 'error']),
    consoleLevel: 'all',
    netType: 'all',
    netFailedOnly: false,
  },
  search: {},
  snapshotPin: null,
  domCache: new Map(),
  // The shared settings (~/.dashcam/settings.json), kept current by the server.
  settings: { ...DEFAULTS },
}

// ---------- helpers ----------
const esc = v =>
  String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const fmtT = t => {
  const v = t ?? 0
  if (state.settings['player.timeFormat'] !== 'clock') return `${v.toFixed(2)}s`
  const m = Math.floor(Math.abs(v) / 60)
  return `${v < 0 ? '-' : ''}${m}:${(Math.abs(v) - m * 60).toFixed(2).padStart(5, '0')}`
}
const fmtMs = ms => (ms == null || ms < 0 ? '—' : ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${Math.round(ms)} ms`)
const fmtBytes = n => (n == null ? '—' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} kB` : `${(n / 1048576).toFixed(1)} MB`)
const clamp = (v, a, b) => Math.min(b, Math.max(a, v))
const pathOf = url => {
  try {
    const u = new URL(url)
    return u.pathname + u.search || '/'
  } catch {
    return url
  }
}
const nameOf = url => {
  const p = pathOf(url)
  const last = p.split('?')[0].split('/').filter(Boolean).pop()
  return last || p
}
const tryJson = text => {
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch {
    return { ok: false }
  }
}
const highlightJson = value =>
  esc(JSON.stringify(value, null, 2)).replace(
    /(&quot;(?:\\.|[^&]|&(?!quot;))*?&quot;)(\s*:)?|\b(true|false)\b|\bnull\b|-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi,
    (m, str, colon, bool) => {
      if (str) return colon ? `<span class="j-key">${str}</span>${colon}` : `<span class="j-str">${str}</span>`
      if (bool) return `<span class="j-bool">${m}</span>`
      if (m === 'null') return `<span class="j-null">null</span>`
      return `<span class="j-num">${m}</span>`
    },
  )
const mark = (text, needle) => {
  const safe = esc(text)
  if (!needle) return safe
  const re = new RegExp(esc(needle).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')
  return safe.replace(re, m => `<mark>${m}</mark>`)
}
let toastTimer
const toast = msg => {
  els.toast.textContent = msg
  els.toast.classList.add('show')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => els.toast.classList.remove('show'), 1600)
}
const copy = async (text, what = 'Copied') => {
  try {
    await navigator.clipboard.writeText(text)
    toast(what)
  } catch {
    toast('Could not copy')
  }
}

// ---------- data ----------
const LEVEL = { warning: 'warn', warn: 'warn', error: 'error', assert: 'error', info: 'info', debug: 'debug', trace: 'debug', log: 'log' }
const levelOf = c => LEVEL[c.level] ?? 'log'
const isBadNet = n => !!n.failure || (n.status ?? 0) >= 400
const endOf = n => n.end ?? n.responseAt ?? n.t
const NET_TYPES = {
  fetch: ['fetch', 'xhr', 'eventsource', 'websocket'],
  doc: ['document'],
  css: ['stylesheet'],
  js: ['script'],
  img: ['image', 'media'],
  font: ['font'],
  other: null,
}
const netTypeOf = n => Object.entries(NET_TYPES).find(([, v]) => v?.includes(n.resourceType))?.[0] ?? 'other'

function normalize(s) {
  s.console ??= []
  s.errors ??= []
  s.network ??= []
  s.actions ??= []
  s.navigations ??= []
  s.snapshots ??= []
  s.metrics ??= []
  s.pageTimings ??= []
  const items = []
  for (const a of s.actions) {
    const what = a.label ? `"${a.label}"` : a.kind === 'goto' || a.kind === 'waitForURL' ? pathOf(a.url) : a.selector
    items.push({
      kind: 'action', id: a.id, t: a.t, end: a.end, ref: a, bad: !a.ok,
      icon: '•', cls: 'k-action',
      label: `${a.kind} ${what ?? ''}${a.kind === 'fill' ? `  =  ${a.value}` : ''}`,
      side: a.end != null ? fmtMs((a.end - a.t) * 1000) : '',
    })
  }
  for (const v of s.navigations) items.push({ kind: 'nav', id: v.id, t: v.t, ref: v, icon: '↪', cls: 'k-nav', label: `navigated to ${pathOf(v.url)}`, side: '' })
  for (const n of s.network) {
    items.push({
      kind: 'net', id: n.id, t: n.t, end: endOf(n), ref: n, bad: isBadNet(n), icon: '⇄', cls: 'k-net',
      label: `${n.method} ${pathOf(n.url)}  →  ${n.failure ?? n.status ?? '…'}`,
      side: fmtMs((endOf(n) - n.t) * 1000),
    })
  }
  for (const c of s.console) {
    const lvl = levelOf(c)
    items.push({ kind: 'console', id: c.id, t: c.t, ref: c, lvl, bad: lvl === 'error', icon: lvl === 'error' ? '✕' : lvl === 'warn' ? '!' : 'ℹ', cls: lvl === 'info' ? 'k-info' : '', label: c.text, side: srcOf(c.location) })
  }
  for (const e of s.errors) items.push({ kind: 'error', id: e.id, t: e.t, ref: e, lvl: 'error', bad: true, icon: '✕', label: `Uncaught ${e.name}: ${e.message}`, side: topFrame(e.stack) })
  items.sort((a, b) => a.t - b.t)
  return items
}
const srcOf = loc => (loc?.url ? `${nameOf(loc.url)}:${(loc.lineNumber ?? 0) + 1}` : '')
const topFrame = stack => {
  const m = /\(?((?:https?|file):\/\/[^\s)]+):(\d+):(\d+)\)?/.exec(stack ?? '')
  return m ? `${nameOf(m[1])}:${m[2]}` : ''
}
const byId = id => state.timeline.find(i => i.id === id)

// ---------- time ----------
const offset = () => state.s?.video?.offset ?? 0
const hasVideo = () => !!els.video.currentSrc && !els.video.error
const getT = () => (hasVideo() ? clamp(els.video.currentTime - offset(), 0, state.duration) : state.t)

function seek(t, { select } = {}) {
  const target = clamp(t, 0, state.duration)
  state.t = target
  if (hasVideo()) els.video.currentTime = target + offset()
  if (select) selectItem(select.tab ?? state.tab, select.id, { seek: false })
  update(true)
}

let rafId
function loop() {
  update()
  if (!els.video.paused) rafId = requestAnimationFrame(loop)
}
function togglePlay(force) {
  if (!hasVideo()) return
  const shouldPlay = force ?? els.video.paused
  if (shouldPlay) {
    if (getT() >= state.duration - 0.05) seek(0)
    els.video.play()
  } else els.video.pause()
}
els.video.addEventListener('play', () => {
  els.play.textContent = '❚❚'
  els.play.setAttribute('aria-label', 'Pause')
  cancelAnimationFrame(rafId)
  loop()
  postState(true)
})
els.video.addEventListener('pause', () => {
  els.play.textContent = '▶'
  els.play.setAttribute('aria-label', 'Play')
  update(true)
  postState(true)
})
els.video.addEventListener('seeked', () => update(true))
els.video.addEventListener('error', () => {
  els.videoEmpty.hidden = false
})

// ---------- scrubber ----------
const pct = t => `${(clamp(t, 0, state.duration) / (state.duration || 1)) * 100}%`
function renderScrubber() {
  const s = state.s
  const lanes = [
    { label: 'Actions', items: s.actions.map(a => ({ t: a.t, end: a.end, cls: a.ok ? 'action' : 'action error', id: a.id, tip: `${a.kind} ${a.label ?? a.selector ?? a.url ?? ''}` })) },
    { label: 'Network', items: s.network.map(n => ({ t: n.t, end: endOf(n), cls: `net ${isBadNet(n) ? 'bad' : ''}`, id: n.id, tip: `${n.method} ${pathOf(n.url)} → ${n.failure ?? n.status}` })) },
    {
      label: 'Console',
      items: s.console.map(c => ({ t: c.t, cls: levelOf(c) === 'error' ? 'error' : levelOf(c) === 'warn' ? 'warn' : levelOf(c) === 'info' ? 'info' : '', id: c.id, tip: c.text })),
    },
    {
      label: 'Page',
      items: [
        ...s.navigations.map(v => ({ t: v.t, cls: 'nav', id: v.id, tip: `navigated to ${pathOf(v.url)}` })),
        ...s.errors.map(e => ({ t: e.t, cls: 'error', id: e.id, tip: `${e.name}: ${e.message}` })),
      ],
    },
  ]
  els.lanes.innerHTML = lanes
    .map(
      (lane, i) =>
        `<div class="lane" style="top:${i * 16}px"><span class="lane-label">${lane.label}</span>${lane.items
          .map(m => {
            const isSpan = m.end != null && m.end - m.t > 0.02
            const width = isSpan ? `width:calc(${pct(m.end)} - ${pct(m.t)});` : ''
            return `<div class="mark ${m.cls} ${isSpan ? 'span' : ''}" style="left:${pct(m.t)};${width}" data-id="${esc(m.id)}" data-t="${m.t}" data-tip="${esc(`${fmtT(m.t)}  ${m.tip}`)}"></div>`
          })
          .join('')}</div>`,
    )
    .join('')
  const step = state.duration > 20 ? 5 : state.duration > 8 ? 2 : 1
  const ticks = []
  for (let t = 0; t <= state.duration + 0.001; t += step) ticks.push(`<span class="tick" style="left:${pct(t)}">${t}s</span>`)
  els.ticks.innerHTML = ticks.join('')
}
const lanesBox = () => els.lanes.getBoundingClientRect()
const tAtX = x => {
  const b = lanesBox()
  return clamp((x - b.left) / b.width, 0, 1) * state.duration
}
let dragging = false
els.scrubber.addEventListener('pointerdown', e => {
  const markEl = e.target.closest('.mark')
  if (markEl) {
    const item = byId(markEl.dataset.id)
    seek(Number(markEl.dataset.t), { select: item ? { tab: tabForKind(item.kind), id: item.id } : undefined })
    if (item) switchTab(tabForKind(item.kind))
    return
  }
  dragging = true
  els.scrubber.setPointerCapture(e.pointerId)
  seek(tAtX(e.clientX))
})
els.scrubber.addEventListener('pointermove', e => {
  if (dragging) seek(tAtX(e.clientX))
  const markEl = e.target.closest('.mark')
  const b = els.scrubber.getBoundingClientRect()
  els.hoverTip.hidden = false
  els.hoverTip.style.left = `${e.clientX - b.left}px`
  els.hoverTip.textContent = markEl ? markEl.dataset.tip : fmtT(tAtX(e.clientX))
})
els.scrubber.addEventListener('pointerup', () => (dragging = false))
els.scrubber.addEventListener('pointerleave', () => (els.hoverTip.hidden = true))

// ---------- tabs ----------
const tabForKind = kind => ({ action: 'actions', nav: 'timeline', net: 'network', console: 'console', error: 'console' })[kind] ?? 'timeline'

const TABS = [
  { id: 'timeline', label: 'Timeline' },
  { id: 'console', label: 'Console', badge: () => consoleCounts() },
  { id: 'network', label: 'Network', badge: () => netBadge() },
  { id: 'actions', label: 'Actions', badge: () => ({ n: state.s.actions.length }) },
  { id: 'elements', label: 'Elements' },
  { id: 'application', label: 'Application' },
  { id: 'performance', label: 'Performance' },
  { id: 'environment', label: 'Environment' },
]
function consoleCounts() {
  const errs = state.s.console.filter(c => levelOf(c) === 'error').length + state.s.errors.length
  const warns = state.s.console.filter(c => levelOf(c) === 'warn').length
  return errs ? { n: errs, cls: 'bad' } : warns ? { n: warns, cls: 'warn' } : { n: state.s.console.length }
}
function netBadge() {
  const bad = state.s.network.filter(isBadNet).length
  return bad ? { n: bad, cls: 'bad' } : { n: state.s.network.length }
}
function renderTabs() {
  els.tabs.innerHTML = TABS.map((t, i) => {
    const b = t.badge?.()
    return `<button class="tab" role="tab" data-tab="${t.id}" aria-selected="${t.id === state.tab}" title="${t.label} (${i + 1})">${t.label}${b && b.n ? `<span class="badge ${b.cls ?? ''}">${b.n}</span>` : ''}</button>`
  }).join('')
}
els.tabs.addEventListener('click', e => {
  const b = e.target.closest('[data-tab]')
  if (b) switchTab(b.dataset.tab)
})
function switchTab(id) {
  if (state.tab === id) return
  state.tab = id
  renderTabs()
  renderTab()
  postState()
  saveHash()
}

function renderTab() {
  const fn = {
    timeline: renderTimeline,
    console: renderConsole,
    network: renderNetwork,
    actions: renderActions,
    elements: renderElements,
    application: renderApplication,
    performance: renderPerformance,
    environment: renderEnvironment,
  }[state.tab]
  fn()
  renderDetails()
  update(true)
}

const searchBox = (placeholder = 'Filter') =>
  `<input type="search" id="search" placeholder="${placeholder}" value="${esc(state.search[state.tab] ?? '')}" aria-label="${placeholder}">`
function bindSearch(rerender) {
  const box = q('#search')
  box?.addEventListener('input', () => {
    state.search[state.tab] = box.value
    rerender()
    const again = q('#search')
    again.focus()
    again.setSelectionRange(again.value.length, again.value.length)
  })
}
const segButtons = (name, options, current) =>
  `<div class="seg" data-seg="${name}">${options.map(([v, label]) => `<button data-v="${v}" class="${v === current ? 'on' : ''}">${label}</button>`).join('')}</div>`

function rowHtml(item, { wrap = false } = {}) {
  const lvlCls = item.lvl === 'error' || item.bad ? 'lvl-error' : item.lvl === 'warn' ? 'lvl-warn' : item.lvl === 'debug' ? 'lvl-debug' : ''
  const needle = state.search[state.tab]
  return `<div class="row ${lvlCls} ${wrap ? 'wrap' : ''}" data-id="${esc(item.id)}" data-t="${item.t}" ${item.end != null ? `data-end="${item.end}"` : ''}>
    <span class="time">${fmtT(item.t)}</span><span class="ico ${item.cls ?? ''}">${item.icon}</span>
    <span class="main">${mark(item.label, needle)}</span><span class="side">${esc(item.side ?? '')}</span></div>`
}
function bindRows(tab) {
  els.panel.querySelectorAll('[data-id]').forEach(row =>
    row.addEventListener('click', () => {
      const item = byId(row.dataset.id)
      selectItem(tab, row.dataset.id, { seek: true, t: item?.t ?? Number(row.dataset.t) })
    }),
  )
}
function selectItem(tab, id, { seek: doSeek = true, t } = {}) {
  state.sel[tab] = id
  if (tab === 'network') state.detailTab = state.detailTab ?? 'headers'
  if (doSeek) {
    const item = byId(id)
    seek((t ?? item?.t ?? state.t) + 0.01)
  }
  if (tab === state.tab) {
    renderDetails()
    update(true)
  }
  postState()
  saveHash()
}

// Timeline
function renderTimeline() {
  const f = state.filters.timeline
  const kinds = [
    ['action', 'Actions'],
    ['nav', 'Navigation'],
    ['net', 'Network'],
    ['console', 'Console'],
    ['error', 'Errors'],
  ]
  els.toolbar.innerHTML = `${searchBox('Filter events')}<div class="seg" data-seg="kinds">${kinds
    .map(([k, l]) => `<button data-v="${k}" class="${f.has(k) ? 'on' : ''}">${l}</button>`)
    .join('')}</div><span class="note">${state.timeline.length} events · ${fmtT(state.duration)}</span>`
  els.toolbar.querySelector('[data-seg=kinds]').addEventListener('click', e => {
    const v = e.target.dataset.v
    if (!v) return
    f.has(v) ? f.delete(v) : f.add(v)
    renderTimeline()
    update(true)
  })
  const needle = (state.search.timeline ?? '').toLowerCase()
  const items = state.timeline.filter(i => f.has(i.kind) && (!needle || i.label.toLowerCase().includes(needle)))
  els.panel.innerHTML = items.length ? `<div class="rows">${items.map(i => rowHtml(i)).join('')}</div>` : `<div class="empty">No events match.</div>`
  bindSearch(renderTimeline)
  bindRows('timeline')
}

// Console
function consoleItems() {
  return state.timeline.filter(i => i.kind === 'console' || i.kind === 'error')
}
function renderConsole() {
  const level = state.filters.consoleLevel
  const all = consoleItems()
  const count = l => all.filter(i => (l === 'error' ? i.lvl === 'error' : i.lvl === l)).length
  els.toolbar.innerHTML = `${searchBox('Filter console')}${segButtons(
    'level',
    [
      ['all', `All ${all.length}`],
      ['error', `Errors ${count('error')}`],
      ['warn', `Warnings ${count('warn')}`],
      ['info', `Info ${count('info') + count('log')}`],
      ['debug', `Verbose ${count('debug')}`],
    ],
    level,
  )}`
  els.toolbar.querySelector('[data-seg=level]').addEventListener('click', e => {
    if (!e.target.dataset.v) return
    state.filters.consoleLevel = e.target.dataset.v
    renderConsole()
    update(true)
  })
  const needle = (state.search.console ?? '').toLowerCase()
  const items = all.filter(
    i =>
      (level === 'all' || (level === 'info' ? i.lvl === 'info' || i.lvl === 'log' : i.lvl === level)) &&
      (!needle || i.label.toLowerCase().includes(needle)),
  )
  els.panel.innerHTML = items.length ? `<div class="rows">${items.map(i => rowHtml(i, { wrap: true })).join('')}</div>` : `<div class="empty">No console messages match.</div>`
  bindSearch(renderConsole)
  bindRows('console')
}

// Network
function renderNetwork() {
  const s = state.s
  const type = state.filters.netType
  const total = s.network.reduce((sum, n) => sum + (n.sizes ? n.sizes.responseBodySize + n.sizes.responseHeadersSize : 0), 0)
  els.toolbar.innerHTML = `${searchBox('Filter URLs')}${segButtons(
    'type',
    [
      ['all', 'All'],
      ['fetch', 'Fetch/XHR'],
      ['doc', 'Doc'],
      ['css', 'CSS'],
      ['js', 'JS'],
      ['img', 'Img'],
      ['font', 'Font'],
      ['other', 'Other'],
    ],
    type,
  )}<label class="ctl-check"><input type="checkbox" id="failed-only" ${state.filters.netFailedOnly ? 'checked' : ''}> Failed only</label>
  <span class="note">${s.network.length} requests · ${fmtBytes(total)} transferred</span>`
  els.toolbar.querySelector('[data-seg=type]').addEventListener('click', e => {
    if (!e.target.dataset.v) return
    state.filters.netType = e.target.dataset.v
    renderNetwork()
    update(true)
  })
  q('#failed-only').addEventListener('change', e => {
    state.filters.netFailedOnly = e.target.checked
    renderNetwork()
    update(true)
  })
  const needle = (state.search.network ?? '').toLowerCase()
  const rows = s.network.filter(
    n => (type === 'all' || netTypeOf(n) === type) && (!state.filters.netFailedOnly || isBadNet(n)) && (!needle || n.url.toLowerCase().includes(needle)),
  )
  const span = state.duration || 1
  const wf = n => {
    const start = (n.t / span) * 100
    const end = (endOf(n) / span) * 100
    const wait = n.responseAt != null ? ((n.responseAt - n.t) / span) * 100 : 0
    return `<div class="wf"><div class="wf-bar wait ${isBadNet(n) ? 'bad' : ''}" style="left:${start}%;width:${Math.max(wait, 0.3)}%"></div><div class="wf-bar ${isBadNet(n) ? 'bad' : ''}" style="left:${start + wait}%;width:${Math.max(end - start - wait, 0.3)}%"></div></div>`
  }
  const status = n =>
    n.failure ? esc(n.failure) : n.status == null ? '(pending)' : `<span class="${n.status < 300 ? 'st-ok' : n.status < 400 ? 'st-redir' : ''}">${n.status}</span> ${esc(n.statusText ?? '')}`
  els.panel.innerHTML = rows.length
    ? `<table class="net"><colgroup><col style="width:30%"><col style="width:58px"><col style="width:92px"><col style="width:74px"><col style="width:64px"><col style="width:58px"><col></colgroup>
      <thead><tr><th>Name</th><th>Method</th><th>Status</th><th>Type</th><th>Size</th><th>Time</th><th class="wf-head">Waterfall<div class="wf-now" id="wf-now"></div></th></tr></thead>
      <tbody>${rows
        .map(
          n => `<tr data-id="${esc(n.id)}" data-t="${n.t}" data-end="${endOf(n)}" class="${isBadNet(n) ? 'bad' : ''}" title="${esc(n.url)}">
        <td>${mark(nameOf(n.url), needle)}</td><td>${esc(n.method)}</td><td>${status(n)}</td><td>${esc(n.resourceType)}</td>
        <td>${n.sizes ? fmtBytes(n.sizes.responseBodySize + n.sizes.responseHeadersSize) : n.bodySize ? fmtBytes(n.bodySize) : '—'}</td>
        <td>${fmtMs((endOf(n) - n.t) * 1000)}</td><td>${wf(n)}</td></tr>`,
        )
        .join('')}</tbody></table>`
    : `<div class="empty">No requests match.</div>`
  bindSearch(renderNetwork)
  els.panel.querySelectorAll('tr[data-id]').forEach(tr => tr.addEventListener('click', () => selectItem('network', tr.dataset.id)))
}

// Actions
function renderActions() {
  els.toolbar.innerHTML = `${searchBox('Filter actions')}<span class="note">${state.s.actions.length} actions · ${state.s.result?.ok === false ? 'run failed' : 'run finished'}</span>`
  const needle = (state.search.actions ?? '').toLowerCase()
  const items = state.timeline.filter(i => i.kind === 'action' && (!needle || i.label.toLowerCase().includes(needle)))
  els.panel.innerHTML = items.length ? `<div class="rows">${items.map(i => rowHtml(i)).join('')}</div>` : `<div class="empty">No actions match.</div>`
  bindSearch(renderActions)
  bindRows('actions')
}

// Snapshots (Elements, Application)
const snapshotAt = t => {
  const snaps = state.s.snapshots
  if (!snaps.length) return null
  if (state.snapshotPin) return snaps.find(x => x.id === state.snapshotPin) ?? null
  let found = snaps[0]
  for (const x of snaps) if (x.t <= t + 0.001) found = x
  return found
}
const prevSnapshot = snap => {
  const i = state.s.snapshots.indexOf(snap)
  return i > 0 ? state.s.snapshots[i - 1] : null
}
function snapshotToolbar(extra = '') {
  const snaps = state.s.snapshots
  const cur = snapshotAt(state.t)
  return `<select id="snap-select" aria-label="Snapshot">
      <option value="">Follow playhead${cur && !state.snapshotPin ? ` (${fmtT(cur.t)})` : ''}</option>
      ${snaps.map(x => `<option value="${x.id}" ${state.snapshotPin === x.id ? 'selected' : ''}>${fmtT(x.t)} · ${esc(x.reason)}</option>`).join('')}
    </select>${extra}<span class="note">${cur ? `Snapshot ${fmtT(cur.t)} · ${esc(cur.reason)} · ${esc(pathOf(cur.url))}` : 'No snapshots'}</span>`
}
function bindSnapshotSelect(rerender) {
  q('#snap-select')?.addEventListener('change', e => {
    state.snapshotPin = e.target.value || null
    const snap = snapshotAt(state.t)
    if (snap && state.snapshotPin) seek(snap.t)
    rerender()
  })
}

let lastSnapshotDrawn = null
function renderElements() {
  const snap = snapshotAt(state.t)
  lastSnapshotDrawn = snap?.id ?? null
  els.toolbar.innerHTML = snapshotToolbar(`${searchBox('Find in DOM')}<button class="mini" id="expand-all">Expand all</button><button class="mini" id="copy-html">Copy HTML</button>`)
  bindSnapshotSelect(renderElements)
  bindSearch(renderElements)
  if (!snap) {
    els.panel.innerHTML = `<div class="empty">This recording has no DOM snapshots.</div>`
    return
  }
  const needle = state.search.elements ?? ''
  const doc = new DOMParser().parseFromString(snap.html, 'text/html')
  els.panel.innerHTML = `<div class="dom">${domHtml(doc.documentElement, 0, needle)}${snap.htmlTruncated ? '<div class="t-cmt">… truncated</div>' : ''}</div>`
  q('#expand-all').addEventListener('click', () => els.panel.querySelectorAll('details').forEach(d => (d.open = true)))
  q('#copy-html').addEventListener('click', () => copy(snap.html, 'HTML copied'))
}
function attrsHtml(el, needle) {
  return [...el.attributes].map(a => ` <span class="t-attr">${mark(a.name, needle)}</span>=<span class="t-val">"${mark(a.value, needle)}"</span>`).join('')
}
function domHtml(node, depth, needle) {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.textContent.trim()
    return text ? `<div class="leaf t-text">${mark(text.length > 300 ? `${text.slice(0, 300)}…` : text, needle)}</div>` : ''
  }
  if (node.nodeType === Node.COMMENT_NODE) return `<div class="leaf t-cmt">&lt;!--${esc(node.textContent.slice(0, 200))}--&gt;</div>`
  if (node.nodeType !== Node.ELEMENT_NODE || node.hasAttribute('data-dashcam')) return ''
  const tag = node.tagName.toLowerCase()
  const open = `&lt;<span class="t-tag">${tag}</span>${attrsHtml(node, needle)}&gt;`
  const close = `&lt;/<span class="t-tag">${tag}</span>&gt;`
  const kids = [...node.childNodes].filter(c => (c.nodeType === Node.ELEMENT_NODE && !c.hasAttribute('data-dashcam')) || (c.nodeType === Node.TEXT_NODE && c.textContent.trim()) || c.nodeType === Node.COMMENT_NODE)
  if (!kids.length) return `<div class="leaf">${open}${close}</div>`
  if (kids.length === 1 && kids[0].nodeType === Node.TEXT_NODE && kids[0].textContent.trim().length < 80 && tag !== 'script' && tag !== 'style') {
    return `<div class="leaf">${open}<span class="t-text">${mark(kids[0].textContent.trim(), needle)}</span>${close}</div>`
  }
  const inner = tag === 'script' || tag === 'style' ? `<div class="leaf t-cmt">${esc(node.textContent.trim().slice(0, 160))}${node.textContent.length > 160 ? '…' : ''}</div>` : kids.map(k => domHtml(k, depth + 1, needle)).join('')
  const isOpen = needle || depth < 3
  return `<details ${isOpen ? 'open' : ''}><summary>${open}</summary><div class="kids">${inner}</div><div class="leaf">${close}</div></details>`
}

function renderApplication() {
  const snap = snapshotAt(state.t)
  lastSnapshotDrawn = snap?.id ?? null
  els.toolbar.innerHTML = snapshotToolbar()
  bindSnapshotSelect(renderApplication)
  if (!snap) {
    els.panel.innerHTML = `<div class="empty">This recording has no storage snapshots.</div>`
    return
  }
  const prev = prevSnapshot(snap)
  const table = (title, cur, before, cols = ['Key', 'Value']) => {
    const keys = [...new Set([...Object.keys(cur ?? {}), ...Object.keys(before ?? {})])]
    if (!keys.length) return `<div class="sec">${title}</div><div class="empty" style="padding:8px;text-align:left">Empty</div>`
    return `<div class="sec">${title}</div><table class="kvt"><tr>${cols.map(c => `<th>${c}</th>`).join('')}</tr>${keys
      .map(k => {
        const has = cur && k in cur
        const had = before && k in before
        const diff = !prev ? '' : has && !had ? 'added' : !has && had ? 'removed' : cur[k] !== before[k] ? 'changed' : ''
        const v = has ? cur[k] : before[k]
        const parsed = tryJson(v)
        return `<tr class="${diff}"><td>${esc(k)}${diff ? `<span class="diff-tag ${diff}">${diff}</span>` : ''}</td><td>${parsed.ok && typeof parsed.value === 'object' ? highlightJson(parsed.value) : esc(v)}</td></tr>`
      })
      .join('')}</table>`
  }
  const cookieMap = list => Object.fromEntries((list ?? []).map(c => [c.name, JSON.stringify(c)]))
  const cookies = snap.cookies ?? []
  const prevCookies = cookieMap(prev?.cookies)
  const cookieRows = cookies.length
    ? `<table class="kvt"><tr><th>Name</th><th>Value</th><th>Domain</th><th>Path</th><th>Expires</th><th>HttpOnly</th><th>Secure</th><th>SameSite</th></tr>${cookies
        .map(c => {
          const diff = !prev ? '' : !(c.name in prevCookies) ? 'added' : prevCookies[c.name] !== JSON.stringify(c) ? 'changed' : ''
          return `<tr class="${diff}"><td>${esc(c.name)}${diff ? `<span class="diff-tag ${diff}">${diff}</span>` : ''}</td><td>${esc(c.value)}</td><td>${esc(c.domain)}</td><td>${esc(c.path)}</td><td>${c.expires > 0 ? new Date(c.expires * 1000).toISOString() : 'Session'}</td><td>${c.httpOnly ? '✓' : ''}</td><td>${c.secure ? '✓' : ''}</td><td>${esc(c.sameSite)}</td></tr>`
        })
        .join('')}</table>`
    : `<div class="empty" style="padding:8px;text-align:left">No cookies</div>`
  els.panel.innerHTML = `<div class="d-body">
    <dl class="kv"><dt>URL</dt><dd>${esc(snap.url)}</dd><dt>Title</dt><dd>${esc(snap.title)}</dd><dt>Compared with</dt><dd>${prev ? `${fmtT(prev.t)} · ${esc(prev.reason)}` : 'first snapshot'}</dd></dl>
    ${table('Local storage', snap.localStorage, prev?.localStorage)}
    ${table('Session storage', snap.sessionStorage, prev?.sessionStorage)}
    <div class="sec">Cookies</div>${cookieRows}</div>`
}

// Performance
const METRIC_CHARTS = [
  { key: 'jsHeapUsed', label: 'JS heap used', fmt: v => fmtBytes(v) },
  { key: 'nodes', label: 'DOM nodes', fmt: v => String(v) },
  { key: 'listeners', label: 'Event listeners', fmt: v => String(v) },
  { key: 'layouts', label: 'Layouts (cumulative)', fmt: v => String(v) },
]
function renderPerformance() {
  const m = state.s.metrics
  els.toolbar.innerHTML = `<span class="note">${m.length} samples · every ~250 ms · click a chart to seek</span>`
  const W = 600
  const H = 90
  const chart = c => {
    const vals = m.map(x => x[c.key] ?? 0)
    const max = Math.max(1, ...vals)
    const min = Math.min(...vals)
    const y = v => H - 8 - ((v - min) / (max - min || 1)) * (H - 16)
    const pts = m.map(x => `${((x.t / (state.duration || 1)) * W).toFixed(1)},${y(x[c.key] ?? 0).toFixed(1)}`).join(' ')
    const at = [...m].reverse().find(x => x.t <= state.t) ?? m[0]
    return `<div class="chart" data-chart="${c.key}"><h4><span>${c.label}</span><span class="mono" data-val="${c.key}">${at ? c.fmt(at[c.key]) : '—'}</span></h4>
      <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" data-key="${c.key}"><polyline points="${pts}" fill="none" stroke="var(--blue)" stroke-width="1.6" vector-effect="non-scaling-stroke"/>
      ${state.s.errors.map(e => `<line x1="${(e.t / (state.duration || 1)) * W}" x2="${(e.t / (state.duration || 1)) * W}" y1="0" y2="${H}" stroke="var(--red)" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"/>`).join('')}
      <line class="perf-now" x1="0" x2="0" y1="0" y2="${H}" stroke="var(--accent)" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg></div>`
  }
  const nav = state.s.pageTimings
    .map(p => {
      const n = p.nav ?? {}
      const fcp = p.paints?.find(x => x.name === 'first-contentful-paint')?.startTime
      return `<tr><td>${esc(pathOf(p.url))}</td><td>${fmtMs(n.domainLookupEnd - n.domainLookupStart)}</td><td>${fmtMs(n.connectEnd - n.connectStart)}</td><td>${fmtMs(n.responseStart - n.requestStart)}</td><td>${fmtMs(n.domContentLoadedEventEnd)}</td><td>${fmtMs(n.loadEventEnd)}</td><td>${fmtMs(fcp)}</td><td>${fmtBytes(n.transferSize)}</td></tr>`
    })
    .join('')
  els.panel.innerHTML = `<div class="charts">${m.length ? METRIC_CHARTS.map(chart).join('') : '<div class="empty">No metric samples.</div>'}
    <div><div class="sec">Page loads</div>${nav ? `<table class="kvt"><tr><th>Page</th><th>DNS</th><th>Connect</th><th>TTFB</th><th>DOMContentLoaded</th><th>Load</th><th>FCP</th><th>Transfer</th></tr>${nav}</table>` : '<div class="empty" style="padding:8px;text-align:left">No full page loads (single-page navigations only).</div>'}</div></div>`
  els.panel.querySelectorAll('svg[data-key]').forEach(svg =>
    svg.addEventListener('click', e => {
      const b = svg.getBoundingClientRect()
      seek(((e.clientX - b.left) / b.width) * state.duration)
    }),
  )
}

// Environment
function renderEnvironment() {
  const s = state.s
  els.toolbar.innerHTML = `<button class="mini" id="copy-summary">Copy summary for Claude</button><button class="mini" id="copy-json">Copy session JSON</button>`
  const errs = s.errors.length + s.console.filter(c => levelOf(c) === 'error').length
  els.panel.innerHTML = `<div class="d-body"><dl class="kv">
    <dt>Title</dt><dd>${esc(s.title)}</dd>
    <dt>Recorded</dt><dd>${esc(new Date(s.startedAt).toLocaleString())}</dd>
    <dt>Duration</dt><dd>${fmtT(s.duration)}</dd>
    <dt>Result</dt><dd>${s.result?.ok === false ? `<span style="color:var(--red)">failed: ${esc(s.result.error)}</span>` : 'finished'}</dd>
    <dt>Browser</dt><dd>${esc(s.env?.browser?.name)} ${esc(s.env?.browser?.version)}</dd>
    <dt>Viewport</dt><dd>${s.env?.viewport ? `${s.env.viewport.width} × ${s.env.viewport.height}` : '—'}</dd>
    <dt>User agent</dt><dd>${esc(s.env?.userAgent)}</dd>
    <dt>Platform</dt><dd>${esc(s.env?.platform)}</dd>
    <dt>Recording</dt><dd>${esc(state.key)}</dd></dl>
    <div class="sec">Counts</div><dl class="kv">
    <dt>Actions</dt><dd>${s.actions.length} (${s.actions.filter(a => !a.ok).length} failed)</dd>
    <dt>Requests</dt><dd>${s.network.length} (${s.network.filter(isBadNet).length} failed)</dd>
    <dt>Console</dt><dd>${s.console.length}</dd>
    <dt>Errors</dt><dd>${errs}</dd>
    <dt>Snapshots</dt><dd>${s.snapshots.length}</dd>
    <dt>Metric samples</dt><dd>${s.metrics.length}</dd></dl></div>`
  q('#copy-summary').addEventListener('click', () => copy(summaryForClaude(), 'Summary copied'))
  q('#copy-json').addEventListener('click', () => copy(JSON.stringify(s, null, 2), 'Session JSON copied'))
}

// ---------- details ----------
function renderDetails() {
  const tab = state.tab
  const id = state.sel[tab]
  const item = id ? byId(id) : null
  const showFor = ['timeline', 'console', 'network', 'actions']
  if (!item || !showFor.includes(tab)) {
    els.details.hidden = true
    els.details.innerHTML = ''
    return
  }
  els.details.hidden = false
  if (item.kind === 'net') return renderNetDetails(item.ref)
  if (item.kind === 'console') return renderConsoleDetails(item.ref)
  if (item.kind === 'error') return renderErrorDetails(item.ref)
  if (item.kind === 'action') return renderActionDetails(item.ref)
  if (item.kind === 'nav') return renderGenericDetails(`Navigated to ${item.ref.url}`, `<dl class="kv"><dt>URL</dt><dd>${esc(item.ref.url)}</dd><dt>At</dt><dd>${fmtT(item.ref.t)}</dd></dl>`)
}
const closeBtn = `<button class="d-close" id="d-close" title="Close (Esc)" aria-label="Close">✕</button>`
function bindDetailsCommon() {
  q('#d-close')?.addEventListener('click', closeDetails)
  els.details.querySelectorAll('[data-jump]').forEach(a =>
    a.addEventListener('click', () => {
      const target = byId(a.dataset.jump)
      if (!target) return
      const tab = tabForKind(target.kind)
      switchTab(tab)
      selectItem(tab, target.id)
    }),
  )
}
function closeDetails() {
  delete state.sel[state.tab]
  renderDetails()
  update(true)
  saveHash()
}
function renderGenericDetails(title, body) {
  els.details.innerHTML = `<div class="d-head"><span class="d-title">${esc(title)}</span>${closeBtn}</div><div class="d-body">${body}</div>`
  bindDetailsCommon()
}
const related = (t, { before = 0.6, after = 0.3, skip } = {}) =>
  state.timeline.filter(i => i.id !== skip && i.bad && i.t >= t - before && i.t <= t + after)
const relatedHtml = list =>
  list.length
    ? `<div class="sec">Around this moment</div>${list.map(i => `<div><span class="link" data-jump="${esc(i.id)}">${fmtT(i.t)} ${esc(i.label)}</span></div>`).join('')}`
    : ''

function renderNetDetails(n) {
  const tabs = [
    ['headers', 'Headers'],
    ['payload', 'Payload'],
    ['preview', 'Preview'],
    ['response', 'Response'],
    ['timing', 'Timing'],
  ]
  const dt = state.detailTab ?? 'headers'
  const kv = obj =>
    Object.keys(obj ?? {}).length
      ? `<dl class="kv">${Object.entries(obj)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`)
          .join('')}</dl>`
      : '<div class="empty" style="padding:6px;text-align:left">None</div>'
  let body = ''
  if (dt === 'headers') {
    body = `<div class="sec">General</div><dl class="kv">
      <dt>Request URL</dt><dd>${esc(n.url)}</dd><dt>Request method</dt><dd>${esc(n.method)}</dd>
      <dt>Status code</dt><dd>${n.failure ? `<span style="color:var(--red)">${esc(n.failure)}</span>` : `${n.status ?? '—'} ${esc(n.statusText)}`}</dd>
      <dt>Remote address</dt><dd>${n.remote ? `${esc(n.remote.ipAddress)}:${n.remote.port}` : '—'}</dd>
      <dt>Resource type</dt><dd>${esc(n.resourceType)}${n.isNavigation ? ' (navigation)' : ''}</dd>
      <dt>Started</dt><dd>${fmtT(n.t)}</dd><dt>Duration</dt><dd>${fmtMs((endOf(n) - n.t) * 1000)}</dd></dl>
      <div class="sec">Response headers</div>${kv(n.responseHeaders)}<div class="sec">Request headers</div>${kv(n.requestHeaders)}`
  } else if (dt === 'payload') {
    if (!n.postData) body = '<div class="empty" style="text-align:left">This request has no payload.</div>'
    else {
      const j = tryJson(n.postData)
      body = `<div class="sec">Request payload</div><pre class="code">${j.ok ? highlightJson(j.value) : esc(n.postData)}</pre>`
    }
    const qs = (() => {
      try {
        return Object.fromEntries(new URL(n.url).searchParams)
      } catch {
        return {}
      }
    })()
    if (Object.keys(qs).length) body += `<div class="sec">Query string</div>${kv(qs)}`
  } else if (dt === 'preview') {
    const j = n.body != null ? tryJson(n.body) : { ok: false }
    body = j.ok ? jsonTree(j.value) : n.body != null ? `<pre class="code">${esc(n.body)}</pre>` : `<div class="empty" style="text-align:left">${n.bodyEncoding === 'binary' ? `Binary body (${fmtBytes(n.bodySize)})` : 'No response body recorded.'}</div>`
  } else if (dt === 'response') {
    body = n.body != null ? `<pre class="code">${esc(n.body)}${n.bodyTruncated ? '\n… truncated' : ''}</pre>` : `<div class="empty" style="text-align:left">No response body recorded.</div>`
  } else if (dt === 'timing') body = timingHtml(n)
  els.details.innerHTML = `<div class="d-head"><span class="d-title" title="${esc(n.url)}">${esc(n.method)} ${esc(pathOf(n.url))}</span>
    <div class="d-tabs">${tabs.map(([v, l]) => `<button data-dtab="${v}" class="${v === dt ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="d-actions"><button id="cp-curl">cURL</button><button id="cp-fetch">fetch</button><button id="cp-claude" title="Copy a summary to paste to Claude">For Claude</button></div>${closeBtn}</div>
    <div class="d-body">${body}${relatedHtml(related(endOf(n), { skip: n.id, before: 0.2, after: 0.4 }))}</div>`
  els.details.querySelectorAll('[data-dtab]').forEach(b =>
    b.addEventListener('click', () => {
      state.detailTab = b.dataset.dtab
      renderNetDetails(n)
    }),
  )
  q('#cp-curl').addEventListener('click', () => copy(curlOf(n), 'cURL copied'))
  q('#cp-fetch').addEventListener('click', () => copy(fetchOf(n), 'fetch() copied'))
  q('#cp-claude').addEventListener('click', () => copy(requestForClaude(n), 'Summary copied'))
  bindDetailsCommon()
}
function timingHtml(n) {
  const tm = n.timing
  const total = (endOf(n) - n.t) * 1000
  if (!tm) return `<div class="empty" style="text-align:left">No timing recorded.</div>`
  const ph = (a, b) => (a >= 0 && b >= 0 && b >= a ? b - a : null)
  const phases = [
    ['DNS lookup', tm.domainLookupStart, tm.domainLookupEnd, 'var(--green)'],
    ['Initial connection', tm.connectStart, tm.connectEnd, 'var(--yellow)'],
    ['SSL', tm.secureConnectionStart, tm.connectEnd, 'var(--purple)'],
    ['Waiting for server (TTFB)', tm.requestStart, tm.responseStart, 'color-mix(in srgb, var(--green) 85%, transparent)'],
    ['Content download', tm.responseStart, tm.responseEnd, 'var(--blue)'],
  ]
  const span = Math.max(total, tm.responseEnd > 0 ? tm.responseEnd : 0, 1)
  const rows = phases
    .map(([label, a, b, color]) => {
      const d = ph(a, b)
      if (d == null || (label === 'SSL' && tm.secureConnectionStart <= 0)) return `<span>${label}</span><div class="bar-track"></div><span class="ms">—</span>`
      const left = Math.min((a / span) * 100, 99)
      const width = Math.min(Math.max((d / span) * 100, 1), 100 - left)
      return `<span>${label}</span><div class="bar-track"><div class="bar" style="left:${left}%;width:${width}%;background:${color}"></div></div><span class="ms">${fmtMs(d)}</span>`
    })
    .join('')
  const sz = n.sizes
  return `<div class="timing">${rows}<span><b>Total</b></span><div></div><span class="ms"><b>${fmtMs(total)}</b></span></div>
    ${sz ? `<div class="sec">Sizes</div><dl class="kv"><dt>Request headers</dt><dd>${fmtBytes(sz.requestHeadersSize)}</dd><dt>Request body</dt><dd>${fmtBytes(sz.requestBodySize)}</dd><dt>Response headers</dt><dd>${fmtBytes(sz.responseHeadersSize)}</dd><dt>Response body</dt><dd>${fmtBytes(sz.responseBodySize)}</dd></dl>` : ''}`
}
function jsonTree(value, key) {
  const label = key != null ? `<span class="j-key">${esc(JSON.stringify(key))}</span>: ` : ''
  if (value === null || typeof value !== 'object') return `<div style="font:12px/1.6 var(--mono)">${label}${highlightJson(value)}</div>`
  const entries = Array.isArray(value) ? value.map((v, i) => [i, v]) : Object.entries(value)
  const brief = Array.isArray(value) ? `Array(${value.length})` : `{${Object.keys(value).slice(0, 4).join(', ')}${Object.keys(value).length > 4 ? ', …' : ''}}`
  return `<details class="jt" open><summary>${label}<span class="t-cmt">${esc(brief)}</span></summary><div class="jt-children">${entries.map(([k, v]) => jsonTree(v, k)).join('')}</div></details>`
}
function renderConsoleDetails(c) {
  const args = (c.args ?? []).filter(a => typeof a === 'object' && a !== null)
  renderGenericDetails(
    `console.${c.level}`,
    `<pre class="code">${esc(c.text)}</pre>
     <dl class="kv" style="margin-top:10px"><dt>Level</dt><dd>${esc(c.level)}</dd><dt>At</dt><dd>${fmtT(c.t)}</dd><dt>Source</dt><dd>${esc(c.location?.url ?? '—')}${c.location?.url ? `:${(c.location.lineNumber ?? 0) + 1}:${(c.location.columnNumber ?? 0) + 1}` : ''}</dd></dl>
     ${args.length ? `<div class="sec">Arguments</div>${args.map(a => `<pre class="code">${highlightJson(a)}</pre>`).join('')}` : ''}
     ${relatedHtml(related(c.t, { skip: c.id }))}`,
  )
}
function renderErrorDetails(e) {
  renderGenericDetails(
    `Uncaught ${e.name}`,
    `<pre class="code" style="color:var(--red)">${esc(e.name)}: ${esc(e.message)}</pre>
     <div class="sec">Stack trace</div><div class="stack">${esc(e.stack || '(no stack)')}</div>
     <dl class="kv" style="margin-top:10px"><dt>At</dt><dd>${fmtT(e.t)}</dd></dl>
     ${relatedHtml(related(e.t, { skip: e.id, before: 1 }))}
     <div class="sec">Copy</div><button class="mini" id="cp-err">For Claude</button>`,
  )
  q('#cp-err').addEventListener('click', () => copy(errorForClaude(e), 'Summary copied'))
}
function renderActionDetails(a) {
  renderGenericDetails(
    `${a.kind} ${a.label ?? a.selector ?? a.url ?? ''}`,
    `<dl class="kv"><dt>Action</dt><dd>${esc(a.kind)}</dd>
      ${a.selector ? `<dt>Selector</dt><dd>${esc(a.selector)}</dd>` : ''}${a.label ? `<dt>Label</dt><dd>${esc(a.label)}</dd>` : ''}
      ${a.value != null ? `<dt>Value</dt><dd>${esc(a.value)}</dd>` : ''}${a.url ? `<dt>URL</dt><dd>${esc(a.url)}</dd>` : ''}${a.key ? `<dt>Key</dt><dd>${esc(a.key)}</dd>` : ''}
      <dt>Page</dt><dd>${esc(a.pageUrl ?? '')}</dd><dt>Started</dt><dd>${fmtT(a.t)}</dd><dt>Duration</dt><dd>${a.end != null ? fmtMs((a.end - a.t) * 1000) : '—'}</dd>
      <dt>Outcome</dt><dd>${a.ok ? 'ok' : `<span style="color:var(--red)">${esc(a.error)}</span>`}</dd></dl>
     <div class="sec">State after this action</div><button class="mini" id="a-dom">Show DOM</button> <button class="mini" id="a-storage">Show storage</button>
     ${relatedHtml(related(a.end ?? a.t, { skip: a.id, before: 0.2, after: 0.6 }))}`,
  )
  const goSnap = tab => {
    const snap = state.s.snapshots.find(x => x.actionId === a.id)
    if (snap) {
      state.snapshotPin = null
      seek(snap.t)
    }
    switchTab(tab)
  }
  q('#a-dom').addEventListener('click', () => goSnap('elements'))
  q('#a-storage').addEventListener('click', () => goSnap('application'))
}

// ---------- copy helpers ----------
const shq = s => `'${String(s).replace(/'/g, `'\\''`)}'`
function curlOf(n) {
  const h = Object.entries(n.requestHeaders ?? {}).filter(([k]) => !k.startsWith(':'))
  return [`curl ${shq(n.url)}`, ...(n.method !== 'GET' ? [`-X ${n.method}`] : []), ...h.map(([k, v]) => `-H ${shq(`${k}: ${v}`)}`), ...(n.postData ? [`--data-raw ${shq(n.postData)}`] : [])].join(' \\\n  ')
}
function fetchOf(n) {
  const headers = Object.fromEntries(Object.entries(n.requestHeaders ?? {}).filter(([k]) => !k.startsWith(':')))
  return `await fetch(${JSON.stringify(n.url)}, ${JSON.stringify({ method: n.method, headers, ...(n.postData ? { body: n.postData } : {}) }, null, 2)})`
}
function requestForClaude(n) {
  const near = related(endOf(n), { skip: n.id, before: 0.2, after: 0.4 })
  return [
    `dashcam: ${n.method} ${n.url} → ${n.failure ?? `${n.status} ${n.statusText}`} (${fmtMs((endOf(n) - n.t) * 1000)}) at ${fmtT(n.t)} in "${state.s.title}"`,
    n.postData ? `Request body: ${n.postData}` : null,
    n.body ? `Response body: ${n.body.slice(0, 2000)}` : null,
    near.length ? `Around it:\n${near.map(i => `- ${fmtT(i.t)} ${i.label}`).join('\n')}` : null,
  ]
    .filter(Boolean)
    .join('\n')
}
function errorForClaude(e) {
  const near = related(e.t, { skip: e.id, before: 1 })
  return [`dashcam: Uncaught ${e.name}: ${e.message} at ${fmtT(e.t)} in "${state.s.title}"`, e.stack, near.length ? `Around it:\n${near.map(i => `- ${fmtT(i.t)} ${i.label}`).join('\n')}` : null]
    .filter(Boolean)
    .join('\n')
}
function summaryForClaude() {
  const s = state.s
  const bad = state.timeline.filter(i => i.bad)
  return [
    `dashcam recording "${s.title}" (${fmtT(s.duration)}, ${s.env?.browser?.name} ${s.env?.browser?.version}, ${s.env?.viewport?.width}×${s.env?.viewport?.height})`,
    `Actions: ${s.actions.map(a => `${a.kind} ${a.label ?? a.selector ?? a.url ?? ''}`).join(' → ')}`,
    bad.length ? `Problems:\n${bad.map(i => `- ${fmtT(i.t)} ${i.label}`).join('\n')}` : 'No errors or failed requests.',
  ].join('\n')
}

// ---------- now card, playhead, row states ----------
function renderNow(t) {
  const s = state.s
  const url = [...s.navigations].reverse().find(v => v.t <= t + 0.001)?.url ?? s.snapshots[0]?.url ?? ''
  const act = [...s.actions].reverse().find(a => a.t <= t + 0.001)
  const actRunning = act && (act.end == null || t <= act.end)
  const inflight = s.network.filter(n => n.t <= t && t < endOf(n))
  const lastLog = [...s.console].reverse().find(c => c.t <= t && t - c.t < 2.5)
  const lastErr = [...s.errors].reverse().find(e => e.t <= t && t - e.t < 4)
  const lastBadNet = [...s.network].reverse().find(n => isBadNet(n) && endOf(n) <= t && t - endOf(n) < 4)
  const row = (k, v, bad = false) => `<div class="now-row"><span class="k">${k}</span><span class="v ${bad ? 'bad' : ''}">${v}</span></div>`
  els.now.innerHTML = `<h3>At ${fmtT(t)}</h3>
    ${row('Page', esc(pathOf(url)) || '—')}
    ${row('Action', act ? `${esc(act.kind)} ${esc(act.label ?? act.selector ?? pathOf(act.url ?? ''))}${actRunning ? ' <span style="color:var(--accent)">running…</span>' : ''}` : '—', act && !act.ok)}
    ${row('In flight', inflight.length ? inflight.map(n => `${esc(n.method)} ${esc(pathOf(n.url))}`).join(', ') : '—')}
    ${row('Console', lastLog ? `${esc(lastLog.level)}: ${esc(lastLog.text)}` : '—', lastLog && levelOf(lastLog) === 'error')}
    ${lastErr || lastBadNet ? row('Problem', lastErr ? `${esc(lastErr.name)}: ${esc(lastErr.message)}` : `${esc(lastBadNet.method)} ${esc(pathOf(lastBadNet.url))} → ${lastBadNet.failure ?? lastBadNet.status}`, true) : ''}`
}

let lastNowKey = ''
function update(force = false) {
  if (!state.s) return
  const t = getT()
  state.t = t
  const left = `calc(64px + (100% - 72px) * ${t / (state.duration || 1)})`
  els.playhead.style.left = left
  els.clock.textContent = `${fmtT(t)} / ${fmtT(state.duration)}`
  const nowKey = t.toFixed(1)
  if (force || nowKey !== lastNowKey) {
    renderNow(t)
    lastNowKey = nowKey
  }
  // Row states in the open panel.
  const rows = els.panel.querySelectorAll('[data-t]')
  let current = null
  rows.forEach(r => {
    const rt = Number(r.dataset.t)
    const end = r.dataset.end != null ? Number(r.dataset.end) : null
    r.classList.toggle('future', rt > t + 0.001)
    r.classList.toggle('inflight', end != null && rt <= t && t < end)
    r.classList.toggle('selected', r.dataset.id === state.sel[state.tab])
    r.classList.remove('current')
    if (rt <= t + 0.001) current = r
  })
  if (current) {
    current.classList.add('current')
    if (state.follow && !els.video.paused) current.scrollIntoView({ block: 'nearest' })
  }
  const wfNow = q('#wf-now')
  if (wfNow) wfNow.style.left = `${(t / (state.duration || 1)) * 100}%`
  els.panel.querySelectorAll('.perf-now').forEach(l => {
    const x = (t / (state.duration || 1)) * 600
    l.setAttribute('x1', x)
    l.setAttribute('x2', x)
  })
  els.panel.querySelectorAll('[data-val]').forEach(v => {
    const c = METRIC_CHARTS.find(x => x.key === v.dataset.val)
    const at = [...state.s.metrics].reverse().find(x => x.t <= t) ?? state.s.metrics[0]
    if (c && at) v.textContent = c.fmt(at[c.key])
  })
  // Elements and Application follow the playhead's snapshot.
  if ((state.tab === 'elements' || state.tab === 'application') && !state.snapshotPin) {
    const snap = snapshotAt(t)
    if ((snap?.id ?? null) !== lastSnapshotDrawn) (state.tab === 'elements' ? renderElements : renderApplication)()
  }
  postState()
  saveHash()
}

// ---------- navigation between events ----------
function tabEvents() {
  return [...els.panel.querySelectorAll('[data-id][data-t]')].map(r => ({ id: r.dataset.id, t: Number(r.dataset.t) }))
}
function stepEvent(dir) {
  const list = tabEvents()
  if (!list.length) return
  const t = state.t
  const target = dir > 0 ? list.find(i => i.t > t + 0.01) : [...list].reverse().find(i => i.t < t - 0.01)
  if (target) selectItem(state.tab, target.id, { t: target.t + 0.05 })
}
function nextError() {
  const bad = state.timeline.filter(i => i.bad)
  const target = bad.find(i => i.t > state.t + 0.06) ?? bad[0]
  if (!target) return toast('No errors in this recording')
  const tab = tabForKind(target.kind)
  switchTab(tab)
  selectItem(tab, target.id)
}

// ---------- controls ----------
els.play.addEventListener('click', () => togglePlay())
q('#back').addEventListener('click', () => seek(state.t - 0.5))
q('#fwd').addEventListener('click', () => seek(state.t + 0.5))
q('#prev-ev').addEventListener('click', () => stepEvent(-1))
q('#next-ev').addEventListener('click', () => stepEvent(1))
q('#next-err').addEventListener('click', nextError)
// The default rate survives a recording switch (a new src resets playbackRate to it).
const setRate = rate => {
  els.video.defaultPlaybackRate = rate
  els.video.playbackRate = rate
}
els.speed.addEventListener('change', () => setRate(Number(els.speed.value)))
els.follow.addEventListener('change', () => (state.follow = els.follow.checked))
q('#help-btn').addEventListener('click', () => (els.help.hidden = false))
q('#help-close').addEventListener('click', () => (els.help.hidden = true))
els.help.addEventListener('click', e => {
  if (e.target === els.help) els.help.hidden = true
})
els.recSelect.addEventListener('change', () => loadRecording(els.recSelect.value))
els.settingsBtn.addEventListener('click', () => toggleSettings())

document.addEventListener('keydown', e => {
  const typing = /input|select|textarea/i.test(e.target.tagName) && e.target.type !== 'checkbox'
  if (e.key === 'Escape') {
    if (!els.help.hidden) els.help.hidden = true
    else if (typing) e.target.blur()
    else if (settingsView.isOpen) toggleSettings(false)
    else closeDetails()
    return
  }
  if (typing || e.metaKey || e.ctrlKey || e.altKey) return
  const k = e.key
  if (k === 's' || k === 'S') {
    e.preventDefault()
    toggleSettings()
    return
  }
  // While the settings page is open, the player's own keys are off.
  if (settingsView.isOpen && k !== '?') return
  if (k === ' ') {
    e.preventDefault()
    togglePlay()
  } else if (k === 'ArrowLeft') seek(state.t - (e.shiftKey ? 2 : 0.5))
  else if (k === 'ArrowRight') seek(state.t + (e.shiftKey ? 2 : 0.5))
  else if (k === ',') seek(state.t - 1 / 25)
  else if (k === '.') seek(state.t + 1 / 25)
  else if (k === 'j' || k === 'J') stepEvent(1)
  else if (k === 'k' || k === 'K') stepEvent(-1)
  else if (k === 'e' || k === 'E') nextError()
  else if (k === 'f' || k === 'F') {
    state.follow = !state.follow
    els.follow.checked = state.follow
  } else if (k === '/') {
    const box = q('#search')
    if (box) {
      e.preventDefault()
      box.focus()
    }
  } else if (k === '?') els.help.hidden = !els.help.hidden
  else if (/^[1-8]$/.test(k)) switchTab(TABS[Number(k) - 1].id)
  else return
  e.preventDefault()
})

// ---------- pane sync ----------
let lastPost = 0
let postTimer
function postState(now = false) {
  if (!state.key) return
  const send = () => {
    lastPost = Date.now()
    fetch('/api/state', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ recording: state.key, t: Math.round(state.t * 1000) / 1000, isPlaying: !els.video.paused, tab: state.tab, selection: state.sel[state.tab] ?? null }),
    }).catch(() => {})
  }
  clearTimeout(postTimer)
  if (now || Date.now() - lastPost > 300) send()
  else postTimer = setTimeout(send, 300)
}
// The Claude Code session this window belongs to (from ?session=), so the
// server can tell whether that session already has a player open.
const SESSION = new URLSearchParams(location.search).get('session')

function connectPane() {
  const es = new EventSource(`/api/control/stream${SESSION ? `?session=${encodeURIComponent(SESSION)}` : ''}`)
  es.addEventListener('settings', e => receiveSettings(JSON.parse(e.data)))
  es.addEventListener('control', async e => {
    const cmd = JSON.parse(e.data)
    if (cmd.recording && cmd.recording !== state.key) await loadRecording(cmd.recording)
    if (cmd.type === 'seek') {
      if (cmd.tab) switchTab(cmd.tab)
      seek(cmd.t ?? 0)
      if (cmd.id) {
        const item = byId(cmd.id)
        const tab = cmd.tab ?? (item ? tabForKind(item.kind) : state.tab)
        switchTab(tab)
        selectItem(tab, cmd.id, { seek: false })
      }
    } else if (cmd.type === 'play') togglePlay(true)
    else if (cmd.type === 'pause') togglePlay(false)
    else if (cmd.type === 'tab' && cmd.tab) switchTab(cmd.tab)
    else if (cmd.type === 'next-error') nextError()
  })
}

// ---------- settings ----------
// One page in place of the recording view; every change is saved at once to
// the shared file and reaches the other open players through the server.
const settingsView = { isOpen: false, category: CATEGORIES[0].id, meta: { file: '', version: '' } }

async function loadSettings() {
  try {
    const r = await (await fetch('/api/settings')).json()
    settingsView.meta = { file: r.file, version: r.version }
    receiveSettings(r.values, { isFirst: true })
  } catch {
    applySettings({})
  }
}

// Brings the player in line with the settings; `prev` says what changed.
function applySettings(prev) {
  const v = state.settings
  if (v['player.theme'] === 'system') delete document.documentElement.dataset.theme
  else document.documentElement.dataset.theme = v['player.theme']
  if (prev['player.speed'] !== v['player.speed']) {
    els.speed.value = v['player.speed']
    setRate(Number(v['player.speed']))
  }
  if (prev['player.follow'] !== v['player.follow']) {
    state.follow = v['player.follow']
    els.follow.checked = state.follow
  }
  if (prev['player.timeFormat'] && prev['player.timeFormat'] !== v['player.timeFormat'] && state.s) {
    renderScrubber()
    renderTab()
    update(true)
  }
}

function receiveSettings(values, { isFirst = false } = {}) {
  const next = normalizeSettings(values)
  if (!isFirst && JSON.stringify(next) === JSON.stringify(state.settings)) return
  const prev = isFirst ? {} : state.settings
  state.settings = next
  applySettings(prev)
  // Redraw an open page, unless someone is typing in it.
  if (settingsView.isOpen && document.activeElement?.tagName !== 'TEXTAREA') renderSettings()
}

async function saveSettings(body) {
  if (!body.reset) {
    const prev = state.settings
    state.settings = normalizeSettings({ ...prev, ...body })
    applySettings(prev)
  }
  try {
    const r = await fetch('/api/settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const { values } = await r.json()
    receiveSettings(values)
    if (body.reset) renderSettings()
    const saved = q('#settings-saved')
    if (saved) {
      saved.classList.add('show')
      clearTimeout(saveSettings.timer)
      saveSettings.timer = setTimeout(() => saved.classList.remove('show'), 1200)
    }
  } catch {
    toast('Could not save the settings')
  }
}

function toggleSettings(open = !settingsView.isOpen) {
  settingsView.isOpen = open
  els.settings.hidden = !open
  els.layout.hidden = open
  els.settingsBtn.setAttribute('aria-pressed', String(open))
  if (open) {
    togglePlay(false)
    renderSettings()
  }
}

function settingRow(s) {
  const v = state.settings[s.key]
  const label = esc(s.label)
  const soon = s.live === false ? '<span class="set-soon" title="Saved now; takes effect once recording ships">With recording</span>' : ''
  const control =
    s.type === 'boolean'
      ? `<label class="switch"><input type="checkbox" data-key="${s.key}" ${v ? 'checked' : ''} aria-label="${label}" /><span></span></label>`
      : s.type === 'choice'
        ? `<select data-key="${s.key}" aria-label="${label}">${s.options.map(o => `<option value="${esc(o.value)}"${o.value === v ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`
        : `<textarea data-key="${s.key}" aria-label="${label}" spellcheck="false" placeholder="staging.example.com">${esc(v)}</textarea>`
  return `<div class="set-row${s.type === 'text' ? ' top' : ''}">
    <div class="set-text"><div class="set-label">${label}${soon}</div>${s.help ? `<div class="set-help">${esc(s.help)}</div>` : ''}</div>
    ${control}
  </div>`
}

function renderSettings() {
  const cat = CATEGORIES.find(c => c.id === settingsView.category) ?? CATEGORIES[0]
  els.settingsNav.innerHTML = CATEGORIES.map(c => `<button data-cat="${c.id}" class="${c.id === cat.id ? 'on' : ''}">${esc(c.label)}</button>`).join('')
  const head = `<div class="settings-head"><h2>${esc(cat.label)}</h2>${cat.id === 'about' ? '' : '<span class="settings-scope">Applies to all sessions</span>'}<span class="settings-saved" id="settings-saved">Saved</span></div>`
  if (cat.id === 'about') {
    els.settingsBody.innerHTML = `${head}<dl class="about">
      <dt>Version</dt><dd>${esc(settingsView.meta.version || '—')}</dd>
      <dt>Settings file</dt><dd class="mono">${esc(settingsView.meta.file || '—')}</dd>
      <dt>Player server</dt><dd class="mono">${esc(location.host)}</dd>
      <dt>Session</dt><dd class="mono">${esc(SESSION ?? 'Opened by hand')}</dd>
    </dl>`
    return
  }
  els.settingsBody.innerHTML = `${head}${SETTINGS.filter(s => s.category === cat.id).map(settingRow).join('')}
    <button class="ctl set-reset" id="settings-reset">Reset to defaults</button>`
}

els.settingsNav.addEventListener('click', e => {
  const btn = e.target.closest('[data-cat]')
  if (!btn) return
  settingsView.category = btn.dataset.cat
  renderSettings()
})
els.settingsBody.addEventListener('change', e => {
  const key = e.target.dataset?.key
  if (!key || e.target.tagName === 'TEXTAREA') return
  saveSettings({ [key]: e.target.type === 'checkbox' ? e.target.checked : e.target.value })
})
let textTimer
els.settingsBody.addEventListener('input', e => {
  if (e.target.tagName !== 'TEXTAREA' || !e.target.dataset.key) return
  clearTimeout(textTimer)
  const { key } = e.target.dataset
  const { value } = e.target
  textTimer = setTimeout(() => saveSettings({ [key]: value }), 500)
})
els.settingsBody.addEventListener('click', e => {
  if (e.target.id === 'settings-reset') saveSettings({ reset: settingsView.category })
})

// ---------- URL: /<recording>?t=4.30&tab=network&sel=n29 ----------
let hashTimer
function saveHash() {
  clearTimeout(hashTimer)
  hashTimer = setTimeout(() => {
    const p = new URLSearchParams()
    if (SESSION) p.set('session', SESSION)
    p.set('t', state.t.toFixed(2))
    if (state.tab !== 'timeline') p.set('tab', state.tab)
    if (state.sel[state.tab]) p.set('sel', state.sel[state.tab])
    history.replaceState(null, '', `/${state.key ? encodeURIComponent(state.key) : ''}?${p}`)
  }, 400)
}
const readHash = () => {
  const p = new URLSearchParams(location.search)
  const rec = decodeURIComponent(location.pathname.slice(1))
  if (rec) p.set('rec', rec)
  return p
}

// ---------- loading ----------
function renderChips() {
  const s = state.s
  const errs = s.errors.length + s.console.filter(c => levelOf(c) === 'error').length
  const bad = s.network.filter(isBadNet).length
  els.chips.innerHTML = [
    `<span class="chip">${esc(s.env?.browser?.name ?? 'browser')} ${esc((s.env?.browser?.version ?? '').split('.')[0])}</span>`,
    s.env?.viewport ? `<span class="chip">${s.env.viewport.width}×${s.env.viewport.height}</span>` : '',
    `<span class="chip">${fmtT(s.duration)}</span>`,
    errs ? `<span class="chip bad">✕ ${errs} error${errs > 1 ? 's' : ''}</span>` : `<span class="chip ok">no errors</span>`,
    bad ? `<span class="chip bad">${bad} failed request${bad > 1 ? 's' : ''}</span>` : '',
  ].join('')
}
async function loadRecording(key, { t, tab, sel } = {}) {
  const res = await fetch(`/rec/${encodeURIComponent(key)}/session.json`)
  if (!res.ok) return toast('Could not load that recording')
  state.key = key
  state.s = await res.json()
  state.timeline = normalize(state.s)
  state.duration = state.s.duration || 0
  state.sel = {}
  state.snapshotPin = null
  els.recSelect.value = key
  els.videoEmpty.hidden = true
  els.video.src = `/rec/${encodeURIComponent(key)}/${state.s.video?.file ?? 'video.webm'}`
  document.title = `${state.s.title} · dashcam`
  renderChips()
  renderScrubber()
  if (tab && TABS.some(x => x.id === tab)) state.tab = tab
  if (sel) state.sel[state.tab] = sel
  renderTabs()
  renderTab()
  await new Promise(r => (els.video.readyState >= 1 ? r() : els.video.addEventListener('loadedmetadata', r, { once: true })))
  seek(t ?? 0)
}
async function init() {
  await loadSettings()
  const { recordings } = await (await fetch('/api/recordings')).json()
  state.recordings = recordings
  els.recSelect.innerHTML = recordings
    .map(r => `<option value="${esc(r.key)}">${esc(r.title)} · ${new Date(r.startedAt).toLocaleTimeString()}${r.errors ? ` · ✕${r.errors}` : ''}</option>`)
    .join('')
  if (!recordings.length) {
    els.panel.innerHTML = `<div class="empty">No recordings yet.</div>`
    return
  }
  const h = readHash()
  const key = recordings.some(r => r.key === h.get('rec')) ? h.get('rec') : recordings[0].key
  await loadRecording(key, { t: h.has('t') ? Number(h.get('t')) : undefined, tab: h.get('tab') ?? undefined, sel: h.get('sel') ?? undefined })
  connectPane()
}
init()
