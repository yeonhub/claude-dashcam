// One Claude Code session's dashcam browser and its recordings
// (docs/recording-policy.md, sections 1 to 4).
//
// - The browser is the installed Chrome (or Edge) with a profile of its own,
//   opened on the first tool call and kept open between requests.
// - A recording is one scenario. It starts at mcp__dashcam__scenario_start, or by
//   itself at the first action outside a scenario, and ends at
//   mcp__dashcam__scenario_end, or when the request ends. It is kept only when it
//   has a UI action (click, type, choose, press), unless the settings say so.
// - The video follows the active tab; console and network come from every tab.
// - Everything is written as it goes: the video about once a second, and
//   recording.json every few seconds with status "recording".
import { createHash } from 'node:crypto'
import { access, constants, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { chromium } from './vendor/playwright-core/index.mjs'
import { addProject } from '../server/projects.mjs'
import { actionsMarkdown, consoleLog, har, slugify } from './readable.mjs'
import { startVideoCapture } from './video-capture.mjs'

const VERSION = '0.1.0'
const BODY_LIMIT = 100_000
const DOM_LIMIT = 400_000
const TEXTUAL = /json|text|javascript|ecmascript|xml|svg|html|css|x-www-form-urlencoded/i
const MASK = '••••••••'
// Headers that carry tokens or cookies; their values are masked.
const SECRET_HEADERS = /^(cookie|set-cookie|authorization|proxy-authorization|x-api-key|x-auth-token)$/i
const UI_ACTIONS = new Set(['click', 'fill', 'select', 'press'])
// The player server's port; must match PORT in hooks/register.tsx.
const PLAYER_PORT = 47121

// Tells open player windows the list changed. Best effort: with no player
// server running there is nobody to tell.
function announceRecordings() {
  fetch(`http://127.0.0.1:${PLAYER_PORT}/api/recordings/changed`, { method: 'POST', signal: AbortSignal.timeout(2000) }).catch(() => {})
}
const SETTINGS_FILE = join(homedir(), '.dashcam', 'settings.json')
const DEFAULT_SETTINGS = {
  'recording.enabled': true,
  'recording.video': true,
  'recording.videoFormat': 'mp4',
  'recording.keepWithoutActions': false,
  'browser.app': 'auto',
  'browser.show': 'window',
  'browser.viewport': '1280x800',
  'after.summaryToClaude': true,
  'privacy.maskPasswords': true,
  'privacy.maskSecrets': true,
  'storage.location': 'project',
  'storage.folder': '',
  'storage.followTitle': true,
  'storage.markFailed': true,
}

// Draws the pointer and a ripple at each click, so the video shows them.
const POINTER_SCRIPT = `(() => {
  const css = 'position:fixed;pointer-events:none;z-index:2147483647;border-radius:50%;'
  let dot
  const ensure = () => {
    if (dot || !document.body) return
    dot = document.createElement('div')
    dot.setAttribute('data-dashcam', '')
    dot.style.cssText = css + 'width:14px;height:14px;margin:-7px 0 0 -7px;background:rgba(217,119,87,.9);box-shadow:0 0 0 3px rgba(255,255,255,.9);left:-50px;top:-50px;transition:left .12s,top .12s'
    document.body.appendChild(dot)
  }
  addEventListener('mousemove', e => { ensure(); if (dot) { dot.style.left = e.clientX + 'px'; dot.style.top = e.clientY + 'px' } }, true)
  addEventListener('mousedown', e => {
    ensure()
    const r = document.createElement('div')
    r.setAttribute('data-dashcam', '')
    r.style.cssText = css + 'width:12px;height:12px;margin:-6px 0 0 -6px;border:3px solid rgba(217,119,87,.95);left:' + e.clientX + 'px;top:' + e.clientY + 'px;transition:transform .45s ease-out,opacity .45s ease-out'
    document.body.appendChild(r)
    requestAnimationFrame(() => { r.style.transform = 'scale(4)'; r.style.opacity = '0' })
    setTimeout(() => r.remove(), 500)
  }, true)
})()`

// What Claude reads of a page: headings, landmarks, text and every control,
// in document order, each control tagged with a ref ("e12") that the action
// tools take. Refs are kept on the elements (data-dcref), so they stay the
// same across snapshots; they are taken out of the recorded DOM.
const SNAPSHOT_SCRIPT = `(() => {
  const MAX_LINES = 400
  const lines = []
  let next = Number(document.documentElement.dataset.dcrefNext || 0)
  const visible = el => {
    const r = el.getBoundingClientRect()
    if (r.width === 0 && r.height === 0) return false
    const s = getComputedStyle(el)
    return s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0'
  }
  const clean = t => (t || '').replace(/\\s+/g, ' ').trim()
  const cut = (t, n = 80) => (t.length > n ? t.slice(0, n - 1) + '…' : t)
  const labelOf = el => {
    const aria = el.getAttribute('aria-label')
    if (aria) return clean(aria)
    const by = el.getAttribute('aria-labelledby')
    if (by) return clean(by.split(/\\s+/).map(id => document.getElementById(id)?.innerText || '').join(' '))
    if (el.id) {
      const l = document.querySelector('label[for="' + CSS.escape(el.id) + '"]')
      if (l) return clean(l.innerText)
    }
    const wrap = el.closest('label')
    if (wrap && wrap !== el) return clean(wrap.innerText)
    return clean(el.getAttribute('placeholder') || el.getAttribute('alt') || el.getAttribute('title') || '')
  }
  const roleOf = el => {
    const role = el.getAttribute('role')
    if (role) return role
    const tag = el.tagName
    if (tag === 'A' && el.hasAttribute('href')) return 'link'
    if (tag === 'BUTTON' || tag === 'SUMMARY') return 'button'
    if (tag === 'SELECT') return 'combobox'
    if (tag === 'TEXTAREA') return 'textbox'
    if (tag === 'INPUT') {
      const t = (el.getAttribute('type') || 'text').toLowerCase()
      return { checkbox: 'checkbox', radio: 'radio', button: 'button', submit: 'button', reset: 'button', range: 'slider', file: 'file', hidden: null }[t] ?? 'textbox'
    }
    if (el.isContentEditable) return 'textbox'
    if (el.hasAttribute('onclick') || el.tabIndex >= 0) return 'clickable'
    return null
  }
  const CONTROL_ROLES = new Set(['link', 'button', 'combobox', 'textbox', 'checkbox', 'radio', 'slider', 'file', 'tab', 'menuitem', 'option', 'switch', 'clickable', 'searchbox', 'spinbutton'])
  const ref = el => {
    if (!el.dataset.dcref) el.dataset.dcref = 'e' + ++next
    return el.dataset.dcref
  }
  const walk = (el, depth) => {
    if (lines.length >= MAX_LINES) return
    if (el.nodeType !== 1 || el.hasAttribute('data-dashcam')) return
    const tag = el.tagName
    if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'HEAD'].includes(tag)) return
    if (!visible(el) && tag !== 'BODY') return
    const pad = '  '.repeat(Math.min(depth, 6))
    const role = roleOf(el)
    if (role && CONTROL_ROLES.has(role)) {
      const name = cut(labelOf(el) || clean(el.innerText) || clean(el.value))
      let extra = ''
      if (role === 'textbox' || role === 'searchbox') {
        const type = (el.getAttribute('type') || '').toLowerCase()
        const value = type === 'password' ? (el.value ? '••••' : '') : el.value ?? clean(el.innerText)
        if (type) extra += ' type=' + type
        if (value) extra += ' value="' + cut(String(value), 60) + '"'
      }
      if (role === 'checkbox' || role === 'radio' || role === 'switch') extra += el.checked || el.getAttribute('aria-checked') === 'true' ? ' checked' : ''
      if (role === 'combobox' && tag === 'SELECT') extra += ' value="' + cut(el.selectedOptions[0]?.text || '', 40) + '" options=[' + [...el.options].slice(0, 12).map(o => '"' + cut(clean(o.text), 30) + '"').join(', ') + ']'
      if (role === 'link') extra += ' href=' + (el.getAttribute('href') || '')
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') extra += ' disabled'
      lines.push(pad + '- ' + role + (name ? ' "' + name + '"' : '') + ' [ref=' + ref(el) + ']' + extra)
      if (tag === 'SELECT' || tag === 'BUTTON' || tag === 'A' || tag === 'INPUT' || tag === 'TEXTAREA') return
    } else if (/^H[1-6]$/.test(tag)) {
      lines.push(pad + '- heading "' + cut(clean(el.innerText), 100) + '" [level=' + tag[1] + ']')
      return
    } else if (el.getAttribute('role') === 'alert' || el.getAttribute('role') === 'status' || el.getAttribute('aria-live')) {
      const t = clean(el.innerText)
      if (t) lines.push(pad + '- ' + (el.getAttribute('role') || 'live') + ' "' + cut(t, 160) + '"')
      return
    } else if (tag === 'IMG') {
      const alt = clean(el.getAttribute('alt'))
      if (alt) lines.push(pad + '- img "' + cut(alt) + '"')
      return
    } else {
      const own = [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join(' ')
      const t = clean(own)
      if (t && t.length > 1) lines.push(pad + '- text "' + cut(t, 160) + '"')
    }
    const landmark = ['MAIN', 'NAV', 'HEADER', 'FOOTER', 'FORM', 'DIALOG', 'SECTION', 'ASIDE', 'UL', 'OL', 'TABLE'].includes(tag)
    if (landmark) lines.push(pad + '- ' + tag.toLowerCase() + (el.getAttribute('aria-label') ? ' "' + clean(el.getAttribute('aria-label')) + '"' : ''))
    for (const child of el.children) walk(child, landmark ? depth + 1 : depth)
  }
  walk(document.body, 0)
  document.documentElement.dataset.dcrefNext = String(next)
  if (lines.length >= MAX_LINES) lines.push('- … (cut at ' + MAX_LINES + ' lines; scroll or open a narrower page)')
  return lines.join('\\n')
})()`

const round = n => Math.round(n * 1000) / 1000
const wallNow = () => performance.timeOrigin + performance.now()
const pad2 = n => String(n).padStart(2, '0')
const shortHash = text => createHash('sha1').update(text).digest('hex').slice(0, 8)
const expandHome = p => (p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p)
const clock = seconds => `${Math.floor(seconds / 60)}:${pad2(Math.floor(seconds % 60))}`
const stripRefs = html => html.replace(/ data-dcref="[^"]*"/g, '').replace(/ data-dcref-next="[^"]*"/g, '')

async function readSettings() {
  try {
    return { ...DEFAULT_SETTINGS, ...JSON.parse(await readFile(SETTINGS_FILE, 'utf8')) }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

async function writeJson(path, data) {
  const tmp = `${path}.tmp`
  await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`)
  await rename(tmp, path)
}

async function isWritableDir(dir) {
  try {
    await mkdir(dir, { recursive: true })
    await access(dir, constants.W_OK)
    return true
  } catch {
    return false
  }
}

// Sizes the window so the page's own area is exactly `want`. The screencast
// sends what the window shows, so an emulated viewport would not be enough.
async function fitWindow(page, want) {
  const cdp = await page.context().newCDPSession(page)
  try {
    const { windowId } = await cdp.send('Browser.getWindowForTarget')
    for (let i = 0; i < 3; i++) {
      const inner = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
      if (inner.width === want.width && inner.height === want.height) return inner
      const now = (await cdp.send('Browser.getWindowBounds', { windowId })).bounds
      await cdp.send('Browser.setWindowBounds', {
        windowId,
        bounds: { width: now.width + want.width - inner.width, height: now.height + want.height - inner.height },
      })
      await page.waitForTimeout(150)
    }
  } catch {
  } finally {
    await cdp.detach().catch(() => {})
  }
  return page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
}

// ---------- where recordings go ----------

// The recordings folder for a project, by the settings; `notice` says why it
// isn't the one asked for (docs: "Choosing another folder" and "When the
// project folder can't be used").
async function recordingsRoot(project, settings) {
  const home = homedir()
  const named = `${basename(project) || 'project'}_${shortHash(project)}`
  const fallback = resolve(project) === resolve(home) ? join(home, '.dashcam', 'recordings') : join(home, '.dashcam', 'recordings', named)
  if (settings['storage.location'] === 'folder' && String(settings['storage.folder'] ?? '').trim()) {
    const chosen = join(expandHome(String(settings['storage.folder']).trim()), named)
    if (await isWritableDir(chosen)) return { root: chosen, notice: null }
  }
  const own = join(project, '.dashcam', 'recordings')
  if (resolve(project) !== resolve(home) && (await isWritableDir(own))) {
    const ignore = join(project, '.dashcam', '.gitignore')
    await readFile(ignore).catch(() => writeFile(ignore, '*\n').catch(() => {}))
    const wanted = settings['storage.location'] === 'folder' && String(settings['storage.folder'] ?? '').trim()
    return { root: own, notice: wanted ? { kind: 'folder-unusable', path: own } : null }
  }
  await mkdir(fallback, { recursive: true })
  return { root: fallback, notice: resolve(project) === resolve(home) ? null : { kind: 'project-unusable', path: fallback } }
}

// ---------- the session ----------

export function createSession({ sessionIds, project, profileDir, log = () => {} }) {
  let settings = { ...DEFAULT_SETTINGS }
  // The browser, once opened: { context, helperBrowser, capture, channel, env, size }.
  let browser = null
  let opening = null
  const tabs = [] // { page, index, metrics? }
  let active = null
  let tabSeq = 0
  // The message from the person being worked on: { id, text, index, kept }.
  let request = null
  // The open recording, or null.
  let rec = null
  let starting = null
  // The session folder, once a recording needed it: { root, folder, info, lastRequest }.
  let place = null
  let title = null
  // Secret values typed in this session, masked wherever they show up again.
  const secrets = new Set()
  // What was recorded during the current request, for its end.
  let madeThisRequest = []
  // Console errors and failed requests not yet told to Claude.
  let unseen = { errors: [], failed: [] }
  let seq = 0
  const nextId = prefix => `${prefix}${++seq}`
  const pending = new Set()
  const track = p => {
    pending.add(p)
    p.finally(() => pending.delete(p))
    return p
  }
  const tIn = (r, wall = wallNow()) => round((wall - r.t0) / 1000)
  const scrub = text => {
    if (typeof text !== 'string' || !settings['privacy.maskSecrets']) return text
    let out = text
    for (const s of secrets) out = out.split(s).join(MASK)
    return out
  }
  const scrubPassword = text => {
    if (typeof text !== 'string') return text
    let out = text
    for (const s of secrets) out = out.split(s).join(MASK)
    return out
  }
  const clean = text => scrubPassword(scrub(text))
  const scrubHeaders = h =>
    Object.fromEntries(Object.entries(h ?? {}).map(([k, v]) => [k, settings['privacy.maskSecrets'] && SECRET_HEADERS.test(k) ? MASK : clean(v)]))

  // ---------- the browser ----------

  function attach(page) {
    const tab = { page, index: ++tabSeq, cdp: null }
    tabs.push(tab)
    page.on('console', msg => {
      const r = rec
      const entry = { id: nextId('c'), t: r ? tIn(r) : 0, level: msg.type(), text: clean(msg.text()), location: msg.location(), args: [], tab: tab.index }
      if (msg.type() === 'error') unseen.errors.push(entry.text)
      if (!r) return
      r.console.push(entry)
      track(
        Promise.all(msg.args().map(a => a.jsonValue().then(v => v, () => a.toString()))).then(args => {
          entry.args = JSON.parse(clean(JSON.stringify(args)) ?? 'null') ?? []
        }),
      )
    })
    page.on('pageerror', err => {
      unseen.errors.push(`Uncaught ${err.name}: ${err.message}`)
      const r = rec
      if (r) r.errors.push({ id: nextId('e'), t: tIn(r), name: err.name, message: clean(err.message), stack: clean(err.stack ?? ''), tab: tab.index })
    })
    const byRequest = new Map()
    const keepBody = async (entry, res) => {
      const type = res.headers()['content-type'] ?? ''
      const buf = await res.body().catch(() => null)
      if (!buf || entry.bodyEncoding) return
      if (TEXTUAL.test(type)) {
        entry.body = clean(buf.toString('utf8').slice(0, BODY_LIMIT))
        entry.bodyTruncated = buf.length > BODY_LIMIT
        entry.bodyEncoding = 'text'
      } else {
        entry.bodyEncoding = 'binary'
        entry.bodySize = buf.length
      }
    }
    tab.byRequest = byRequest
    tab.keepBody = keepBody
    page.on('request', req => {
      const r = rec
      if (!r) return
      const entry = {
        id: nextId('n'),
        t: tIn(r),
        end: null,
        method: req.method(),
        url: req.url(),
        resourceType: req.resourceType(),
        isNavigation: req.isNavigationRequest(),
        requestHeaders: scrubHeaders(req.headers()),
        postData: clean(req.postData() ?? null),
        status: null,
        statusText: '',
        mimeType: '',
        responseHeaders: {},
        remote: null,
        timing: null,
        sizes: null,
        body: null,
        bodyTruncated: false,
        bodyEncoding: null,
        failure: null,
        tab: tab.index,
      }
      byRequest.set(req, { r, entry })
      r.network.push(entry)
      track(req.allHeaders().then(h => (entry.requestHeaders = scrubHeaders(h)), () => {}))
    })
    page.on('response', res => {
      const found = byRequest.get(res.request())
      if (!found) return
      const { r, entry } = found
      found.res = res
      entry.status = res.status()
      entry.statusText = res.statusText()
      entry.responseAt = tIn(r)
      if (entry.status >= 400) unseen.failed.push(`${entry.method} ${entry.url} → ${entry.status}`)
      track(
        res.allHeaders().then(h => {
          entry.responseHeaders = scrubHeaders(h)
          entry.mimeType = (h['content-type'] ?? '').split(';')[0]
        }, () => {}),
      )
      track(res.serverAddr().then(a => (entry.remote = a), () => {}))
    })
    page.on('requestfinished', req => {
      const found = byRequest.get(req)
      if (!found) return
      const { r, entry } = found
      entry.end = tIn(r)
      entry.timing = req.timing()
      track(req.sizes().then(s => (entry.sizes = s), () => {}))
      track(req.response().then(res => res && keepBody(entry, res)))
    })
    page.on('requestfailed', req => {
      const found = byRequest.get(req)
      if (!found) return
      const { r, entry } = found
      entry.end = tIn(r)
      entry.failure = req.failure()?.errorText ?? 'failed'
      entry.timing = req.timing()
      unseen.failed.push(`${entry.method} ${entry.url} → ${entry.failure}`)
    })
    page.on('framenavigated', frame => {
      if (rec && frame === page.mainFrame()) rec.navigations.push({ id: nextId('v'), t: tIn(rec), url: frame.url(), tab: tab.index })
    })
    page.on('domcontentloaded', () => rec?.lifecycle.push({ t: tIn(rec), event: 'DOMContentLoaded', url: page.url(), tab: tab.index }))
    page.on('load', () => {
      const r = rec
      if (!r) return
      const at = tIn(r)
      r.lifecycle.push({ t: at, event: 'load', url: page.url(), tab: tab.index })
      track(
        page
          .evaluate(() => {
            const nav = performance.getEntriesByType('navigation')[0]?.toJSON() ?? null
            const paints = performance.getEntriesByType('paint').map(p => ({ name: p.name, startTime: p.startTime }))
            return { nav, paints }
          })
          .then(x => r.pageTimings.push({ t: at, url: page.url(), ...x }), () => {}),
      )
    })
    page.on('close', () => {
      const i = tabs.indexOf(tab)
      if (i >= 0) tabs.splice(i, 1)
      if (active === tab) {
        const back = tabs.at(-1) ?? null
        if (back) void activate(back, 'tab closed')
        else active = null
      }
    })
    return tab
  }

  // Makes `tab` the one the tools act on and the video films.
  async function activate(tab, why) {
    if (active === tab) return
    active = tab
    await tab.page.bringToFront().catch(() => {})
    if (browser?.capture) await browser.capture.switchPage(tab.page).catch(err => log(`switch failed: ${err.message}`))
    if (rec) rec.lifecycle.push({ t: tIn(rec), event: 'tab', url: tab.page.url(), tab: tab.index, reason: why })
  }

  async function openBrowser() {
    settings = await readSettings()
    const [w, h] = String(settings['browser.viewport']).split('x').map(Number)
    const size = { width: w || 1280, height: h || 800 }
    const app = settings['browser.app']
    const channels = app === 'chrome' ? ['chrome'] : app === 'edge' ? ['msedge'] : app === 'chromium' ? [undefined] : ['chrome', 'msedge']
    const headless = settings['browser.show'] === 'background'
    let lastError = null
    for (const channel of channels) {
      try {
        await mkdir(profileDir, { recursive: true })
        const context = await chromium.launchPersistentContext(profileDir, {
          channel,
          headless,
          viewport: null,
          chromiumSandbox: true,
          args: [`--window-size=${size.width},${size.height + 120}`],
        })
        const helperBrowser = await chromium.launch({ channel, headless: true })
        await context.addInitScript(POINTER_SCRIPT)
        const first = context.pages()[0] ?? (await context.newPage())
        for (const page of context.pages()) attach(page)
        context.on('page', page => {
          const tab = attach(page)
          void activate(tab, 'new tab')
        })
        context.on('close', () => void browserGone('The browser was closed.'))
        const actual = await fitWindow(first, size)
        const env = {
          viewport: actual,
          userAgent: await first.evaluate(() => navigator.userAgent),
          browser: { name: channel === 'msedge' ? 'edge' : channel ?? 'chromium', version: helperBrowser.version() },
          platform: process.platform,
          headless,
        }
        const capture = await startVideoCapture({ helperBrowser, page: first, size: actual })
        browser = { context, helperBrowser, capture, channel, env, size: actual }
        active = tabs.find(t => t.page === first) ?? tabs[0]
        log(`browser open: ${env.browser.name} ${env.browser.version}, ${actual.width}x${actual.height}, ${headless ? 'background' : 'window'}`)
        return browser
      } catch (err) {
        lastError = err
        log(`launch ${channel ?? 'chromium'} failed: ${err.message.split('\n')[0]}`)
      }
    }
    const missing = /is not found|Executable doesn't exist|not installed/i.test(lastError?.message ?? '')
    const err = new Error(
      missing
        ? 'dashcam needs Google Chrome or Microsoft Edge, and neither was found. Install one of them, or pick another browser in the dashcam settings (Recording → Browser).'
        : `The dashcam browser could not start: ${lastError?.message.split('\n')[0] ?? 'unknown error'}`,
    )
    err.code = missing ? 'no-browser' : 'launch-failed'
    throw err
  }

  async function ensureBrowser() {
    if (browser && !active) {
      // Every tab was closed but the browser is still up: open a fresh tab.
      const page = await browser.context.newPage()
      await activate(tabs.find(t => t.page === page) ?? attach(page), 'new tab')
    }
    if (browser) return browser
    opening ??= openBrowser().finally(() => (opening = null))
    return opening
  }

  async function browserGone(why) {
    const b = browser
    if (!b || b.isGone) return
    b.isGone = true
    // The encoder runs in its own browser, so the video can still be closed properly.
    if (rec) await endScenario({ result: 'unclear', note: why }, { closing: true }).catch(err => log(`end on close failed: ${err.message}`))
    browser = null
    tabs.length = 0
    active = null
    await b.capture.close().catch(() => {})
    await b.helperBrowser.close().catch(() => {})
  }

  // ---------- metrics ----------

  let sampling = true
  const sampler = (async () => {
    while (sampling) {
      const r = rec
      const tab = active
      if (r && tab) {
        try {
          tab.cdp ??= await tab.page.context().newCDPSession(tab.page)
          if (!tab.metricsOn) {
            await tab.cdp.send('Performance.enable')
            tab.metricsOn = true
          }
          const t = tIn(r)
          const got = await tab.cdp.send('Performance.getMetrics')
          if (rec === r) {
            const m = Object.fromEntries(got.metrics.map(x => [x.name, x.value]))
            r.metrics.push({
              t,
              jsHeapUsed: m.JSHeapUsedSize,
              jsHeapTotal: m.JSHeapTotalSize,
              nodes: m.Nodes,
              listeners: m.JSEventListeners,
              documents: m.Documents,
              layouts: m.LayoutCount,
              recalcStyles: m.RecalcStyleCount,
            })
          }
        } catch {
          tab.cdp = null
          tab.metricsOn = false
        }
      }
      await new Promise(res => setTimeout(res, 250))
    }
  })()

  // DOM and storage at a moment: at the start, after each action and at the end.
  async function snapshot(reason, actionId) {
    const r = rec
    const page = active?.page
    if (!r || !page) return
    const t = tIn(r)
    const [html, storage, cookies] = await Promise.all([
      page.content().catch(() => ''),
      page
        .evaluate(() => ({
          url: location.href,
          title: document.title,
          localStorage: Object.fromEntries(Object.keys(localStorage).map(k => [k, localStorage.getItem(k)])),
          sessionStorage: Object.fromEntries(Object.keys(sessionStorage).map(k => [k, sessionStorage.getItem(k)])),
        }))
        .catch(() => ({ url: page.url(), title: '', localStorage: {}, sessionStorage: {} })),
      page.context().cookies().catch(() => []),
    ])
    const dom = stripRefs(html)
    r.snapshots.push({
      id: nextId('s'),
      t,
      reason,
      actionId: actionId ?? null,
      tab: active.index,
      ...JSON.parse(clean(JSON.stringify(storage))),
      cookies: cookies.map(c => ({ ...c, value: settings['privacy.maskSecrets'] ? MASK : c.value })),
      html: clean(dom.slice(0, DOM_LIMIT)),
      htmlTruncated: dom.length > DOM_LIMIT,
    })
  }

  // ---------- the session folder ----------

  // Finds this session's folder (any of its ids in session.json) or makes
  // one, follows the session title, and adds the current id to it.
  async function ensurePlace() {
    const { root, notice } = await recordingsRoot(project, settings)
    let folder = null
    let info = null
    for (const name of (await readdir(root, { withFileTypes: true }).catch(() => [])).filter(d => d.isDirectory()).map(d => d.name)) {
      const candidate = await readFile(join(root, name, 'session.json'), 'utf8').then(JSON.parse, () => null)
      if (candidate && Array.isArray(candidate.ids) && candidate.ids.some(id => sessionIds.includes(id))) {
        folder = join(root, name)
        info = candidate
        break
      }
    }
    const wantTitle = title || request?.text || 'untitled'
    if (!folder) {
      const d = new Date()
      const shortId = sessionIds[0].slice(0, 8)
      folder = join(root, `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}_${slugify(wantTitle)}_${shortId}`)
      await mkdir(folder, { recursive: true })
      info = { version: 1, ids: [], shortId, title: wantTitle, project, startedAt: Date.now(), keep: false }
    } else if (place?.folder !== folder) {
      await markInterrupted(folder)
    }
    // The folder follows the session title: "<date>_<title>_<short id>".
    if (title && settings['storage.followTitle'] && title !== info.title) {
      const [date] = basename(folder).split('_')
      const renamed = join(root, `${date}_${slugify(title)}_${info.shortId}`)
      if (renamed !== folder) {
        try {
          await rename(folder, renamed)
          folder = renamed
        } catch (err) {
          log(`rename failed: ${err.message}`)
        }
      }
      info.title = title
    }
    for (const id of sessionIds) if (!info.ids.includes(id)) info.ids.push(id)
    await writeJson(join(folder, 'session.json'), info)
    await addProject(resolve(project), root).catch(err => log(`projects.json: ${err.message}`))
    const lastRequest = Math.max(0, ...(await readdir(folder).catch(() => [])).map(n => Number(/^(\d+)-\d+_/.exec(n)?.[1] ?? 0)))
    place = { root, folder, info, lastRequest: Math.max(lastRequest, place?.folder === folder ? place.lastRequest : 0) }
    return { place, notice }
  }

  // A recording left at "recording" by a host that stopped is interrupted.
  async function markInterrupted(folder) {
    for (const name of await readdir(folder).catch(() => [])) {
      const path = join(folder, name, 'recording.json')
      const data = await readFile(path, 'utf8').then(JSON.parse, () => null)
      if (data?.status === 'recording') {
        data.status = 'interrupted'
        await writeJson(path, data).catch(() => {})
      }
    }
  }

  // ---------- scenarios ----------

  const isRecording = paused => !paused && settings['recording.enabled'] !== false

  async function startScenario({ title: scenarioTitle, freshState = false, isAuto = false }) {
    if (rec) throw new Error('a scenario is already recording')
    settings = await readSettings()
    const b = await ensureBrowser()
    if (freshState) {
      await b.context.clearCookies()
      for (const t of tabs) await t.page.evaluate(() => (localStorage.clear(), sessionStorage.clear())).catch(() => {})
    }
    const { place: p, notice } = await ensurePlace()
    if (request.index == null) request.index = p.lastRequest + 1
    const scenarioIndex = request.kept + 1
    const name = `${pad2(request.index)}-${scenarioIndex}_${slugify(scenarioTitle)}`
    const dir = join(p.folder, name)
    await rm(dir, { recursive: true, force: true })
    await mkdir(dir, { recursive: true })
    let video = null
    if (settings['recording.video'] !== false) {
      const started = await b.capture.startSegment(join(dir, 'video.mp4'), { prefer: settings['recording.videoFormat'] === 'webm' ? 'webm' : 'mp4' })
      const file = `video.${started.format}`
      if (file !== 'video.mp4') await rename(join(dir, 'video.mp4'), join(dir, file))
      video = { file, mimeType: started.mimeType, offset: 0, startedAt: started.startedAt }
    }
    const t0 = video?.startedAt ?? wallNow()
    rec = {
      t0,
      dir,
      isAuto,
      hasUiAction: false,
      version: 2,
      id: name,
      title: scenarioTitle,
      startedAt: Math.round(t0),
      duration: 0,
      status: 'recording',
      source: {
        claudeSession: sessionIds[0],
        request: { index: request.index, text: request.text },
        scenario: { index: scenarioIndex, title: scenarioTitle, result: null, note: null, freshState },
      },
      env: b.env,
      video: video ? { file: video.file, mimeType: video.mimeType, offset: 0 } : null,
      actions: [],
      console: [],
      errors: [],
      network: [],
      navigations: [],
      lifecycle: [],
      snapshots: [],
      metrics: [],
      pageTimings: [],
    }
    unseen = { errors: [], failed: [] }
    await saveProgress()
    await snapshot('start of scenario')
    rec.saver = setInterval(() => void saveProgress(), 3000)
    return { number: `${pad2(request.index)}-${scenarioIndex}`, dir, notice }
  }

  const recordingJson = r => {
    const { t0, dir, isAuto, hasUiAction, saver, ...data } = r
    return data
  }
  async function saveProgress() {
    const r = rec
    if (!r) return
    r.duration = tIn(r)
    await writeJson(join(r.dir, 'recording.json'), recordingJson(r)).catch(() => {})
  }

  async function endScenario({ result = 'unclear', note = null } = {}, { closing = false } = {}) {
    const r = rec
    if (!r) return null
    clearInterval(r.saver)
    if (!closing) await snapshot('end of scenario')
    // A response the page never read may never report "finished": ask for its
    // body directly, and let it end when its response arrived.
    for (const tab of tabs) {
      for (const found of tab.byRequest.values()) {
        if (found.r !== r || found.entry.end != null || !found.res) continue
        track(Promise.race([tab.keepBody(found.entry, found.res), new Promise(res => setTimeout(res, 500))]))
        found.entry.end = found.entry.responseAt
      }
    }
    await Promise.race([Promise.allSettled([...pending]), new Promise(res => setTimeout(res, 3000))])
    rec = null
    const video = r.video && browser ? await browser.capture.stopSegment().catch(() => null) : null
    r.duration = round(video?.duration ?? tIn(r))
    if (video) {
      r.video.offset = video.lagMs.median > 30 ? round(video.lagMs.median / 1000) : 0
      r.video.frames = video.frames
      r.video.lagMs = video.lagMs
    }
    const number = `${pad2(r.source.request.index)}-${r.source.scenario.index}`
    // Kept only with a UI action, unless the settings keep every recording.
    if (!r.hasUiAction && !settings['recording.keepWithoutActions']) {
      await rm(r.dir, { recursive: true, force: true })
      if (request.kept === 0) request.index = null
      return { kept: false, number, title: r.title }
    }
    request.kept++
    place.lastRequest = Math.max(place.lastRequest, r.source.request.index)
    r.status = 'ended'
    r.source.scenario.result = result
    r.source.scenario.note = note
    r.result = result === 'fail' ? { ok: false, error: note ?? 'failed' } : { ok: true }
    for (const key of ['actions', 'console', 'errors', 'network', 'navigations', 'lifecycle', 'snapshots', 'metrics']) r[key].sort((a, b) => a.t - b.t)
    let dir = r.dir
    if (result === 'fail' && settings['storage.markFailed'] !== false) {
      await rename(dir, `${dir}_fail`)
      dir = `${dir}_fail`
      r.id = `${r.id}_fail`
    }
    await writeJson(join(dir, 'recording.json'), recordingJson(r))
    await writeFile(join(dir, 'console.log'), consoleLog(r))
    await writeJson(join(dir, 'network.har'), har(r, VERSION))
    await writeFile(join(dir, 'actions.md'), actionsMarkdown(r))
    const errors = [...r.errors.map(e => `Uncaught ${e.name}: ${e.message}`), ...r.console.filter(c => c.level === 'error').map(c => c.text)]
    const failed = r.network.filter(n => n.failure || (n.status ?? 0) >= 400).map(n => `${n.method} ${n.url} → ${n.failure ?? n.status}`)
    const made = {
      kept: true,
      key: `${basename(place.folder)}/${basename(dir)}`,
      dir,
      number,
      title: r.title,
      result,
      note,
      duration: r.duration,
      errors,
      failed,
    }
    madeThisRequest.push(made)
    announceRecordings()
    return made
  }

  // ---------- the request ----------

  function setRequest({ id, text }) {
    if (request?.id === id) return
    request = { id, text: text || 'Untitled request', index: null, kept: 0 }
    madeThisRequest = []
  }

  // Opens a recording for an action outside any scenario (the safety net).
  async function ensureRecording(paused) {
    settings = await readSettings()
    if (rec || !isRecording(paused)) return null
    const t = String(request.text).replace(/\s+/g, ' ').trim()
    const autoTitle = t.length > 60 ? `${t.slice(0, 59)}…` : t
    starting ??= startScenario({ title: autoTitle, isAuto: true }).finally(() => (starting = null))
    await starting
    return 'No scenario was open, so dashcam started one titled with the request. Call mcp__dashcam__scenario_start before each test flow, so each gets its own recording and result.'
  }

  // ---------- actions ----------

  async function step(kind, details, run) {
    const r = rec
    const action = r ? { id: nextId('a'), kind, ...details, t: tIn(r), end: null, ok: true, error: null, pageUrl: active?.page.url() ?? null, tab: active?.index ?? null } : null
    if (r) r.actions.push(action)
    if (r && UI_ACTIONS.has(kind)) r.hasUiAction = true
    let error = null
    try {
      await run()
    } catch (err) {
      error = String(err?.message ?? err).split('\n')[0]
    }
    // Let the page react (navigation, requests) before reading it again.
    await active?.page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {})
    await new Promise(res => setTimeout(res, 250))
    if (action) {
      action.end = tIn(r)
      action.ok = !error
      action.error = error
      if (rec === r) await snapshot(`after ${kind}`, action.id)
    }
    if (error) throw new Error(`${kind} failed: ${error}`)
  }

  const locate = ref => {
    if (!active) throw new Error('No page is open. Use mcp__dashcam__navigate first.')
    if (!/^e\d+$/.test(String(ref ?? ''))) throw new Error(`"${ref}" is not a ref. Take a mcp__dashcam__snapshot and use a ref such as e12.`)
    return active.page.locator(`[data-dcref="${ref}"]`).first()
  }
  const exists = async locator => (await locator.count().catch(() => 0)) > 0
  async function mustExist(ref) {
    const l = locate(ref)
    if (!(await exists(l))) throw new Error(`Ref ${ref} is not on the page any more. Take a new mcp__dashcam__snapshot.`)
    return l
  }

  async function pageReport({ withSnapshot = true } = {}) {
    if (!active) return 'No page is open.'
    const page = active.page
    const lines = []
    const pageTitle = await page.title().catch(() => '')
    lines.push(`Page: ${pageTitle ? `${pageTitle} — ` : ''}${page.url()}`)
    if (tabs.length > 1) lines.push(`Tabs: ${tabs.length} open, this is tab ${active.index}. mcp__dashcam__tabs lists them.`)
    if (rec) lines.push(`Recording: ${pad2(rec.source.request.index)}-${rec.source.scenario.index} ${rec.title} (${clock(tIn(rec))})`)
    if (unseen.errors.length) lines.push(`New console errors:\n${unseen.errors.slice(0, 10).map(e => `  - ${e}`).join('\n')}`)
    if (unseen.failed.length) lines.push(`Failed requests:\n${unseen.failed.slice(0, 10).map(e => `  - ${e}`).join('\n')}`)
    unseen = { errors: [], failed: [] }
    if (withSnapshot) {
      const tree = await page.evaluate(SNAPSHOT_SCRIPT).catch(err => `(could not read the page: ${err.message.split('\n')[0]})`)
      lines.push('', tree || '(the page is empty)')
    }
    return lines.join('\n')
  }

  function live() {
    if (!rec) return null
    return {
      number: `${pad2(rec.source.request.index)}-${rec.source.scenario.index}`,
      title: rec.title,
      startedAt: rec.startedAt,
      clicks: rec.actions.filter(a => UI_ACTIONS.has(a.kind)).length,
      requests: rec.network.length,
      errors: rec.errors.length + rec.console.filter(c => c.level === 'error').length,
    }
  }

  // Each tool: (args, ctx) → { text, image? }. ctx: { paused }.
  const tools = {
    async navigate({ url }, ctx) {
      await ensureBrowser()
      const reminder = await ensureRecording(ctx.paused)
      const target = String(url ?? '')
      if (target === 'back') await step('goBack', {}, () => active.page.goBack({ waitUntil: 'load' }))
      else if (target === 'forward') await step('goForward', {}, () => active.page.goForward({ waitUntil: 'load' }))
      else if (target === 'reload') await step('reload', {}, () => active.page.reload({ waitUntil: 'load' }))
      else {
        const full = /^[a-z][a-z0-9+.-]*:/i.test(target) ? target : `http://${target}`
        await step('goto', { url: full }, () => active.page.goto(full, { waitUntil: 'load' }))
      }
      return { text: [reminder, await pageReport()].filter(Boolean).join('\n\n') }
    },
    async snapshot() {
      await ensureBrowser()
      return { text: await pageReport() }
    },
    async click({ ref, element, double = false }, ctx) {
      await ensureBrowser()
      const reminder = await ensureRecording(ctx.paused)
      const l = await mustExist(ref)
      await step('click', { selector: `ref=${ref}`, label: element ?? null }, () => (double ? l.dblclick() : l.click()))
      return { text: [reminder, `Clicked ${element ? `"${element}"` : ref}.`, await pageReport()].filter(Boolean).join('\n\n') }
    },
    async type({ ref, element, text, submit = false, secret = false }, ctx) {
      await ensureBrowser()
      const reminder = await ensureRecording(ctx.paused)
      const l = await mustExist(ref)
      const isPassword = (await l.getAttribute('type').catch(() => null))?.toLowerCase() === 'password'
      const hide = secret || (isPassword && settings['privacy.maskPasswords'] !== false)
      const value = String(text ?? '')
      if (hide && value) secrets.add(value)
      await step('fill', { selector: `ref=${ref}`, label: element ?? null, value: hide ? MASK : value }, async () => {
        await l.fill('')
        // Typed key by key, so the video shows it; long text is filled at once.
        if (value.length <= 80) await l.pressSequentially(value, { delay: 35 })
        else await l.fill(value)
        if (submit) await l.press('Enter')
      })
      return { text: [reminder, `Typed into ${element ? `"${element}"` : ref}${submit ? ' and pressed Enter' : ''}.`, await pageReport()].filter(Boolean).join('\n\n') }
    },
    async select({ ref, element, values }, ctx) {
      await ensureBrowser()
      const reminder = await ensureRecording(ctx.paused)
      const l = await mustExist(ref)
      const list = (Array.isArray(values) ? values : [values]).map(String)
      await step('select', { selector: `ref=${ref}`, label: element ?? null, value: list.join(', ') }, () => l.selectOption(list.map(v => ({ label: v }))).catch(() => l.selectOption(list)))
      return { text: [reminder, `Chose ${list.map(v => `"${v}"`).join(', ')}.`, await pageReport()].filter(Boolean).join('\n\n') }
    },
    async press({ key, ref, element }, ctx) {
      await ensureBrowser()
      const reminder = await ensureRecording(ctx.paused)
      const k = String(key ?? '')
      if (ref) {
        const l = await mustExist(ref)
        await step('press', { selector: `ref=${ref}`, label: element ?? null, key: k }, () => l.press(k))
      } else {
        await step('press', { key: k }, () => active.page.keyboard.press(k))
      }
      return { text: [reminder, `Pressed ${k}.`, await pageReport()].filter(Boolean).join('\n\n') }
    },
    async wait({ text, gone, seconds }, ctx) {
      await ensureBrowser()
      const reminder = await ensureRecording(ctx.paused)
      const page = active.page
      if (text) await step('waitForText', { text: String(text) }, () => page.getByText(String(text)).first().waitFor({ state: 'visible', timeout: 10_000 }))
      else if (gone) await step('waitForText', { text: `gone: ${gone}` }, () => page.getByText(String(gone)).first().waitFor({ state: 'hidden', timeout: 10_000 }))
      else await step('wait', { text: `${Math.min(Number(seconds) || 1, 10)} s` }, () => page.waitForTimeout(Math.min(Number(seconds) || 1, 10) * 1000))
      return { text: [reminder, await pageReport()].filter(Boolean).join('\n\n') }
    },
    async screenshot({ fullPage = false }) {
      await ensureBrowser()
      if (!active) return { text: 'No page is open.' }
      const buf = await active.page.screenshot({ type: 'jpeg', quality: 70, fullPage: Boolean(fullPage) })
      return { text: await pageReport({ withSnapshot: false }), image: buf.toString('base64') }
    },
    async tabs({ action = 'list', tab }, ctx) {
      await ensureBrowser()
      if (action === 'select' || action === 'close') {
        const target = tabs.find(t => t.index === Number(tab))
        if (!target) throw new Error(`No tab ${tab}. mcp__dashcam__tabs lists them.`)
        if (action === 'select') {
          await ensureRecording(ctx.paused)
          await activate(target, 'selected')
        } else await target.page.close()
      }
      const lines = await Promise.all(tabs.map(async t => `${t === active ? '*' : ' '} tab ${t.index}: ${(await t.page.title().catch(() => '')) || '(untitled)'} — ${t.page.url()}`))
      return { text: `${lines.join('\n') || 'No tabs are open.'}\n\n* the tab the tools act on and the video shows.` }
    },
    async logs() {
      const r = rec
      if (!r) return { text: 'No recording is open. Console and network are collected while a scenario records.' }
      const consoleLines = [...r.console.map(c => `[${c.t.toFixed(2)}] ${c.level} ${c.text}`), ...r.errors.map(e => `[${e.t.toFixed(2)}] error Uncaught ${e.name}: ${e.message}`)].slice(-60)
      const net = r.network.slice(-60).map(n => `[${n.t.toFixed(2)}] ${n.method} ${n.url} → ${n.failure ?? n.status ?? '…'}`)
      return { text: `Console (${consoleLines.length}):\n${consoleLines.join('\n') || '(none)'}\n\nNetwork (${net.length} latest):\n${net.join('\n') || '(none)'}` }
    },
    async scenario_start({ title: t, freshState = false }, ctx) {
      const scenarioTitle = String(t ?? '').trim() || 'Untitled scenario'
      settings = await readSettings()
      const notes = []
      if (rec) {
        const ended = await endScenario({ result: 'unclear', note: rec.isAuto ? 'Steps before the first scenario' : 'Ended when the next scenario started' })
        if (ended?.kept) notes.push(`The previous recording ${ended.number} "${ended.title}" was ended without a result.`)
      }
      if (!isRecording(ctx.paused)) {
        await ensureBrowser()
        return { text: `Scenario "${scenarioTitle}" noted, but recording is ${ctx.paused ? 'paused for this session' : 'off in the settings'}, so nothing is recorded. Go on testing.` }
      }
      const started = await startScenario({ title: scenarioTitle, freshState: Boolean(freshState) })
      if (started.notice) notes.push(started.notice.kind === 'folder-unusable' ? `The folder chosen in the settings can't be used, so recordings go to ${started.notice.path}.` : `The project folder can't be written, so recordings go to ${started.notice.path}.`)
      return {
        text: [...notes, `Recording ${started.number} "${scenarioTitle}"${freshState ? ', with cookies and storage cleared' : ''}. Do the flow, then call mcp__dashcam__scenario_end with the result.`, active ? await pageReport({ withSnapshot: false }) : 'No page is open yet: use mcp__dashcam__navigate.'].join('\n\n'),
        notice: started.notice,
      }
    },
    async scenario_end({ result = 'unclear', note = null }) {
      settings = await readSettings()
      if (!rec) return { text: 'No scenario is recording.' }
      const r = ['pass', 'fail', 'unclear'].includes(result) ? result : 'unclear'
      const made = await endScenario({ result: r, note: note ? String(note) : null })
      if (!made.kept) return { text: `Recording ${made.number} "${made.title}" had no click, typing, choice or key press, so it was not kept.` }
      const lines = [`Saved recording ${made.number} "${made.title}" (${r}, ${made.duration.toFixed(1)} s): ${made.dir}`]
      if (settings['after.summaryToClaude'] !== false) {
        lines.push(made.errors.length ? `Console errors (${made.errors.length}):\n${made.errors.slice(0, 10).map(e => `  - ${e}`).join('\n')}` : 'No console errors.')
        lines.push(made.failed.length ? `Failed requests (${made.failed.length}):\n${made.failed.slice(0, 10).map(e => `  - ${e}`).join('\n')}` : 'No failed requests.')
      }
      lines.push('When you report, say where it was saved; renaming the session renames its folder.')
      return { text: lines.join('\n') }
    },
  }

  return {
    setRequest,
    setTitle(t) {
      if (t) title = t
    },
    async call(tool, args, ctx) {
      const fn = tools[tool]
      if (!fn) throw new Error(`unknown tool ${tool}`)
      return fn(args ?? {}, ctx)
    },
    live,
    // The request ended: close an open scenario and say what it made.
    async endRequest() {
      settings = await readSettings()
      if (starting) await starting.catch(() => {})
      if (rec) await endScenario({ result: 'unclear', note: rec.isAuto ? null : 'The request ended before mcp__dashcam__scenario_end' })
      const made = madeThisRequest.filter(m => m.kept)
      madeThisRequest = []
      return { made, summary: await summary() }
    },
    // This session's recordings so far, for the band.
    async summary() {
      return summary()
    },
    async close() {
      sampling = false
      await sampler
      const b = browser
      if (rec) await endScenario({ result: 'unclear', note: 'dashcam was turned off or the session ended' }).catch(() => {})
      browser = null
      if (b) {
        await b.capture.close().catch(() => {})
        await b.context.close().catch(() => {})
        await b.helperBrowser.close().catch(() => {})
      }
    },
  }

  async function summary() {
    if (!place) return null
    let count = 0
    let failed = 0
    let last = null
    for (const name of (await readdir(place.folder).catch(() => [])).sort()) {
      const data = await readFile(join(place.folder, name, 'recording.json'), 'utf8').then(JSON.parse, () => null)
      if (!data || data.status === 'recording') continue
      count++
      const result = data.source?.scenario?.result ?? null
      if (result === 'fail') failed++
      last = { number: `${pad2(data.source?.request?.index ?? 0)}-${data.source?.scenario?.index ?? 0}`, title: data.source?.scenario?.title ?? data.title ?? name, result }
    }
    return last ? { count, failed, last } : null
  }
}
