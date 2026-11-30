// Records one browser run as a dashcam session:
//   <out>/video.webm    the screen, as Playwright records it
//   <out>/session.json  every action, console message, page error, request,
//                       navigation, DOM and storage snapshot and metric sample,
//                       each stamped with `t`, seconds since the video started
//
// The scenario drives the page through `act`, so every step is recorded with
// its selector, timing and outcome, and a DOM/storage snapshot follows it.
import { chromium } from 'playwright-core'
import { mkdir, rename, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { performance } from 'node:perf_hooks'

const BODY_LIMIT = 100_000
const DOM_LIMIT = 400_000
const TEXTUAL = /json|text|javascript|ecmascript|xml|svg|html|css|x-www-form-urlencoded/i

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

const round = n => Math.round(n * 1000) / 1000

export async function record({ out, title, viewport = { width: 1280, height: 800 }, scenario, headless = true }) {
  const videoTmp = join(tmpdir(), `dashcam-video-${Date.now()}`)
  await mkdir(out, { recursive: true })

  const browser = await chromium.launch({ headless })
  const context = await browser.newContext({ viewport, recordVideo: { dir: videoTmp, size: viewport } })
  await context.addInitScript(POINTER_SCRIPT)
  const page = await context.newPage()
  const t0 = performance.now()
  const startedAt = Date.now()
  const now = () => round((performance.now() - t0) / 1000)

  const session = {
    version: 1,
    id: `${new Date(startedAt).toISOString().replace(/[:.]/g, '-')}`,
    title,
    startedAt,
    duration: 0,
    env: {
      viewport,
      userAgent: await page.evaluate(() => navigator.userAgent),
      browser: { name: 'chromium', version: browser.version() },
      platform: process.platform,
    },
    video: { file: 'video.webm', offset: 0 },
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

  let seq = 0
  const nextId = prefix => `${prefix}${++seq}`
  const pending = new Set()
  const track = p => {
    pending.add(p)
    p.finally(() => pending.delete(p))
    return p
  }

  // Console and page errors.
  page.on('console', msg => {
    const entry = { id: nextId('c'), t: now(), level: msg.type(), text: msg.text(), location: msg.location(), args: [] }
    session.console.push(entry)
    track(
      Promise.all(
        msg.args().map(a =>
          a.jsonValue().then(
            v => v,
            () => a.toString(),
          ),
        ),
      ).then(args => {
        entry.args = args
      }),
    )
  })
  page.on('pageerror', err => {
    session.errors.push({ id: nextId('e'), t: now(), name: err.name, message: err.message, stack: err.stack ?? '' })
  })

  // Network.
  const byRequest = new Map()
  page.on('request', req => {
    const entry = {
      id: nextId('n'),
      t: now(),
      end: null,
      method: req.method(),
      url: req.url(),
      resourceType: req.resourceType(),
      isNavigation: req.isNavigationRequest(),
      requestHeaders: req.headers(),
      postData: req.postData() ?? null,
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
    }
    byRequest.set(req, entry)
    session.network.push(entry)
    track(req.allHeaders().then(h => (entry.requestHeaders = h), () => {}))
  })
  page.on('response', res => {
    const entry = byRequest.get(res.request())
    if (!entry) return
    entry.status = res.status()
    entry.statusText = res.statusText()
    entry.responseAt = now()
    track(
      res.allHeaders().then(h => {
        entry.responseHeaders = h
        entry.mimeType = (h['content-type'] ?? '').split(';')[0]
      }, () => {}),
    )
    track(res.serverAddr().then(a => (entry.remote = a), () => {}))
  })
  page.on('requestfinished', req => {
    const entry = byRequest.get(req)
    if (!entry) return
    entry.end = now()
    entry.timing = req.timing()
    track(req.sizes().then(s => (entry.sizes = s), () => {}))
    track(
      req.response().then(async res => {
        if (!res) return
        const type = res.headers()['content-type'] ?? ''
        const buf = await res.body().catch(() => null)
        if (!buf) return
        if (TEXTUAL.test(type)) {
          entry.body = buf.toString('utf8').slice(0, BODY_LIMIT)
          entry.bodyTruncated = buf.length > BODY_LIMIT
          entry.bodyEncoding = 'text'
        } else {
          entry.bodyEncoding = 'binary'
          entry.bodySize = buf.length
        }
      }),
    )
  })
  page.on('requestfailed', req => {
    const entry = byRequest.get(req)
    if (!entry) return
    entry.end = now()
    entry.failure = req.failure()?.errorText ?? 'failed'
    entry.timing = req.timing()
  })

  // Navigation and lifecycle.
  page.on('framenavigated', frame => {
    if (frame === page.mainFrame()) session.navigations.push({ id: nextId('v'), t: now(), url: frame.url() })
  })
  page.on('domcontentloaded', () => session.lifecycle.push({ t: now(), event: 'DOMContentLoaded', url: page.url() }))
  page.on('load', () => {
    session.lifecycle.push({ t: now(), event: 'load', url: page.url() })
    const at = now()
    track(
      page
        .evaluate(() => {
          const nav = performance.getEntriesByType('navigation')[0]?.toJSON() ?? null
          const paints = performance.getEntriesByType('paint').map(p => ({ name: p.name, startTime: p.startTime }))
          return { nav, paints }
        })
        .then(r => session.pageTimings.push({ t: at, url: page.url(), ...r }), () => {}),
    )
  })

  // Metrics, sampled through the DevTools protocol.
  const cdp = await context.newCDPSession(page)
  await cdp.send('Performance.enable')
  const sample = async () => {
    const t = now()
    const { metrics } = await cdp.send('Performance.getMetrics')
    const m = Object.fromEntries(metrics.map(x => [x.name, x.value]))
    session.metrics.push({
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
  let sampling = true
  const sampler = (async () => {
    while (sampling) {
      await sample().catch(() => {})
      await new Promise(r => setTimeout(r, 250))
    }
  })()

  // DOM and storage at a moment, kept after each action.
  const snapshot = async (reason, actionId) => {
    const t = now()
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
      context.cookies().catch(() => []),
    ])
    session.snapshots.push({
      id: nextId('s'),
      t,
      reason,
      actionId: actionId ?? null,
      ...storage,
      cookies,
      html: html.slice(0, DOM_LIMIT),
      htmlTruncated: html.length > DOM_LIMIT,
    })
  }

  // The scenario's handle: every step is recorded.
  const step = async (kind, details, run) => {
    const action = { id: nextId('a'), kind, ...details, t: now(), end: null, ok: true, error: null, pageUrl: page.url() }
    session.actions.push(action)
    try {
      await run()
    } catch (err) {
      action.ok = false
      action.error = String(err?.message ?? err).split('\n')[0]
    }
    action.end = now()
    await snapshot(`after ${kind}`, action.id)
    if (!action.ok) throw new Error(`${kind} failed: ${action.error}`)
  }
  const act = {
    page,
    goto: url => step('goto', { url }, () => page.goto(url, { waitUntil: 'load' })),
    click: (selector, label) => step('click', { selector, label: label ?? null }, () => page.locator(selector).click()),
    fill: (selector, value, { secret = false } = {}) =>
      step('fill', { selector, value: secret ? '••••••••' : value }, () =>
        page.locator(selector).pressSequentially(value, { delay: 35 }),
      ),
    press: (selector, key) => step('press', { selector, key }, () => page.locator(selector).press(key)),
    waitForURL: url => step('waitForURL', { url }, () => page.waitForURL(url)),
    pause: ms => new Promise(r => setTimeout(r, ms)),
  }

  let failure = null
  try {
    await scenario(act)
  } catch (err) {
    failure = String(err?.message ?? err)
  }

  await snapshot('end of run')
  sampling = false
  await sampler
  await Promise.allSettled([...pending])
  session.duration = now()
  session.result = failure ? { ok: false, error: failure } : { ok: true }

  const video = page.video()
  await context.close()
  await browser.close()
  if (video) await rename(await video.path(), join(out, 'video.webm'))
  await rm(videoTmp, { recursive: true, force: true })

  // Keep the lists in time order.
  for (const key of ['actions', 'console', 'errors', 'network', 'navigations', 'snapshots', 'metrics']) {
    session[key].sort((a, b) => a.t - b.t)
  }
  await writeFile(join(out, 'session.json'), JSON.stringify(session, null, 2))
  return session
}
