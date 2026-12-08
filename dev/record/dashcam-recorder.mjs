// Records browser runs the way dashcam lays them out on disk
// (docs/recording-policy.md, sections 3 and 4):
//
//   <root>/<date>_<session title>_<short id>/
//     session.json                     session ids, title, project, start time
//     <request>-<scenario>_<title>[_fail]/
//       video.mp4                      the screen (see video-capture.mjs)
//       recording.json                 every action, console message, page error,
//                                      request, navigation, DOM and storage
//                                      snapshot and metric sample, each stamped
//                                      with `t`, seconds since this video started
//       console.log, network.har, actions.md   readable copies, written at the end
//
// One browser and one page stay open for the whole session. Each scenario cuts
// its own video and its own recording; sign-ins and app state carry over unless
// the scenario asks for a fresh state.
//
//   const session = await openSession({ root, title, claudeSession })
//   session.request('With dashcam: sign in and sign out')
//   const act = await session.startScenario({ title: 'Sign in and sign out' })
//   await act.goto(url); await act.click('#login'); ...
//   await session.endScenario({ result: 'pass', note: '...' })
//   await session.close()
import { chromium } from 'playwright-core'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { startVideoCapture } from './video-capture.mjs'

const BODY_LIMIT = 100_000
const DOM_LIMIT = 400_000
const TEXTUAL = /json|text|javascript|ecmascript|xml|svg|html|css|x-www-form-urlencoded/i
const MASK = '••••••••'
// Headers that carry tokens or cookies; their values are masked.
const SECRET_HEADERS = /^(cookie|set-cookie|authorization|proxy-authorization|x-api-key|x-auth-token)$/i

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
const wallNow = () => performance.timeOrigin + performance.now()
const pad2 = n => String(n).padStart(2, '0')

// Turns a title into a folder name: letters of any language are kept, ASCII
// letters go lower case, spaces and punctuation runs become one "-", characters
// a file system can't take and emoji are dropped, at most 40 characters.
export function slugify(title) {
  const cleaned = String(title ?? '')
    .normalize('NFC')
    .replace(/[\p{Extended_Pictographic}‍️]/gu, '')
    .replace(/[/\\:*?"<>|\p{Cc}]/gu, '')
    .replace(/[A-Z]+/g, s => s.toLowerCase())
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
  const cut = [...cleaned].slice(0, 40).join('').replace(/-+$/, '')
  return cut || 'untitled'
}

// Sizes the window so the page's own area is exactly `want`. The screencast
// sends what the window shows, so an emulated viewport would not be enough.
async function fitWindow(page, cdp, want) {
  const { windowId, bounds } = await cdp.send('Browser.getWindowForTarget')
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
  return page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
}

// ---------- readable copies ----------

function consoleLog(rec) {
  const lines = [
    ...rec.console.map(c => {
      const at = c.location?.url ? `  (${c.location.url}:${(c.location.lineNumber ?? 0) + 1})` : ''
      return { t: c.t, text: `${c.level.padEnd(7)} ${c.text}${at}` }
    }),
    ...rec.errors.map(e => ({ t: e.t, text: `${'error'.padEnd(7)} Uncaught ${e.name}: ${e.message}${e.stack ? `\n${e.stack.replace(/^/gm, '            ')}` : ''}` })),
  ].sort((a, b) => a.t - b.t)
  return `# ${rec.title}\n# console of ${rec.id}, times in seconds since the video started\n${lines.map(l => `[${l.t.toFixed(3).padStart(8)}] ${l.text}`).join('\n')}\n`
}

function har(rec, creatorVersion) {
  const headers = h => Object.entries(h ?? {}).map(([name, value]) => ({ name, value: String(value) }))
  const iso = t => new Date(rec.startedAt + t * 1000).toISOString()
  const span = (a, b) => (a >= 0 && b >= 0 && b >= a ? round(b - a) : -1)
  const entries = rec.network.map(n => {
    const tm = n.timing ?? {}
    const url = new URL(n.url)
    const wait = span(tm.requestStart, tm.responseStart)
    const receive = span(tm.responseStart, tm.responseEnd)
    const time = n.end != null ? round((n.end - n.t) * 1000) : 0
    const entry = {
      pageref: 'page_1',
      startedDateTime: iso(n.t),
      time,
      request: {
        method: n.method,
        url: n.url,
        httpVersion: 'HTTP/1.1',
        cookies: [],
        headers: headers(n.requestHeaders),
        queryString: [...url.searchParams].map(([name, value]) => ({ name, value })),
        headersSize: -1,
        bodySize: n.postData ? Buffer.byteLength(n.postData) : 0,
      },
      response: {
        status: n.status ?? 0,
        statusText: n.statusText ?? '',
        httpVersion: 'HTTP/1.1',
        cookies: [],
        headers: headers(n.responseHeaders),
        content: {
          size: n.bodyEncoding === 'binary' ? (n.bodySize ?? 0) : n.body != null ? Buffer.byteLength(n.body) : 0,
          mimeType: n.mimeType || 'x-unknown',
          ...(n.bodyEncoding === 'text' && n.body != null ? { text: n.body } : {}),
        },
        redirectURL: n.responseHeaders?.location ?? '',
        headersSize: -1,
        bodySize: n.sizes?.responseBodySize ?? -1,
      },
      cache: {},
      timings: {
        blocked: -1,
        dns: span(tm.domainLookupStart, tm.domainLookupEnd),
        connect: span(tm.connectStart, tm.connectEnd),
        ssl: span(tm.secureConnectionStart, tm.connectEnd),
        send: 0,
        wait: wait >= 0 ? wait : time,
        receive: receive >= 0 ? receive : 0,
      },
    }
    if (n.postData != null) {
      entry.request.postData = { mimeType: n.requestHeaders?.['content-type'] ?? '', text: n.postData }
    }
    if (n.remote?.ipAddress) entry.serverIPAddress = n.remote.ipAddress
    if (n.failure) entry._failure = n.failure
    return entry
  })
  return {
    log: {
      version: '1.2',
      creator: { name: 'dashcam', version: creatorVersion },
      browser: { name: rec.env.browser.name, version: rec.env.browser.version },
      pages: [{ startedDateTime: iso(0), id: 'page_1', title: rec.title, pageTimings: {} }],
      entries,
    },
  }
}

function actionsMarkdown(rec) {
  const { request, scenario } = rec.source
  const mark = { pass: '✓ pass', fail: '✗ fail', unclear: '? unclear' }[scenario.result] ?? scenario.result
  const target = a =>
    a.kind === 'goto' || a.kind === 'waitForURL'
      ? a.url
      : [a.label ? `"${a.label}"` : null, `\`${a.selector}\``, a.value != null ? `← "${a.value}"` : null, a.key ? `key ${a.key}` : null]
          .filter(Boolean)
          .join(' ')
  return [
    `# ${rec.title}`,
    '',
    `- **Request ${request.index}:** ${request.text}`,
    `- **Scenario ${scenario.index}:** ${scenario.title}`,
    `- **Result:** ${mark}${scenario.note ? `. ${scenario.note}` : ''}`,
    `- **Recorded:** ${new Date(rec.startedAt).toISOString()}, ${rec.duration.toFixed(1)} s`,
    '',
    '| Time | Step | Target | |',
    '|---:|---|---|---|',
    ...rec.actions.map(a => `| ${a.t.toFixed(2)} s | ${a.kind} | ${target(a).replace(/\|/g, '\\|')} | ${a.ok ? '✓' : `✗ ${a.error ?? ''}`} |`),
    '',
  ].join('\n')
}

// ---------- the session ----------

export async function openSession({
  root,
  title,
  claudeSession,
  project = process.cwd(),
  date = new Date(),
  viewport = { width: 1280, height: 800 },
  headless = true,
  creatorVersion = '0.1.0',
}) {
  const shortId = claudeSession.slice(0, 8)
  const day = typeof date === 'string' ? date : `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
  const folder = join(root, `${day}_${slugify(title)}_${shortId}`)
  await mkdir(folder, { recursive: true })
  const sessionInfo = { version: 1, ids: [claudeSession], shortId, title, project, startedAt: Date.now(), keep: false }
  await writeFile(join(folder, 'session.json'), `${JSON.stringify(sessionInfo, null, 2)}\n`)

  const browser = await chromium.launch({ channel: 'chrome', headless })
  const context = await browser.newContext({ viewport: null })
  await context.addInitScript(POINTER_SCRIPT)
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  const actual = await fitWindow(page, cdp, viewport)
  const env = {
    viewport: actual,
    userAgent: await page.evaluate(() => navigator.userAgent),
    browser: { name: 'chrome', version: browser.version() },
    platform: process.platform,
    headless,
  }
  const capture = await startVideoCapture({ browser, page, size: actual })

  // Secret values typed in this session, masked wherever they show up again.
  const secrets = new Set()
  const scrub = text => {
    if (typeof text !== 'string') return text
    let out = text
    for (const s of secrets) out = out.split(s).join(MASK)
    return out
  }
  const scrubHeaders = h => Object.fromEntries(Object.entries(h ?? {}).map(([k, v]) => [k, SECRET_HEADERS.test(k) ? MASK : scrub(v)]))

  let requests = 0
  let request = null
  let rec = null
  let seq = 0
  const nextId = prefix => `${prefix}${++seq}`
  const pending = new Set()
  const track = p => {
    pending.add(p)
    p.finally(() => pending.delete(p))
    return p
  }
  // Seconds since `r`'s video started.
  const tIn = (r, wall = wallNow()) => round((wall - r.t0) / 1000)

  // Console and page errors.
  page.on('console', msg => {
    const r = rec
    if (!r) return
    const entry = { id: nextId('c'), t: tIn(r), level: msg.type(), text: scrub(msg.text()), location: msg.location(), args: [] }
    r.console.push(entry)
    track(
      Promise.all(msg.args().map(a => a.jsonValue().then(v => v, () => a.toString()))).then(args => {
        entry.args = JSON.parse(scrub(JSON.stringify(args)) ?? 'null') ?? []
      }),
    )
  })
  page.on('pageerror', err => {
    const r = rec
    if (r) r.errors.push({ id: nextId('e'), t: tIn(r), name: err.name, message: scrub(err.message), stack: scrub(err.stack ?? '') })
  })

  // Network. A request belongs to the recording it started in.
  const byRequest = new Map()
  const keepBody = async (entry, res) => {
    const type = res.headers()['content-type'] ?? ''
    const buf = await res.body().catch(() => null)
    if (!buf || entry.bodyEncoding) return
    if (TEXTUAL.test(type)) {
      entry.body = scrub(buf.toString('utf8').slice(0, BODY_LIMIT))
      entry.bodyTruncated = buf.length > BODY_LIMIT
      entry.bodyEncoding = 'text'
    } else {
      entry.bodyEncoding = 'binary'
      entry.bodySize = buf.length
    }
  }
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
      postData: scrub(req.postData() ?? null),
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
  })

  // Navigation and lifecycle.
  page.on('framenavigated', frame => {
    if (rec && frame === page.mainFrame()) rec.navigations.push({ id: nextId('v'), t: tIn(rec), url: frame.url() })
  })
  page.on('domcontentloaded', () => rec?.lifecycle.push({ t: tIn(rec), event: 'DOMContentLoaded', url: page.url() }))
  page.on('load', () => {
    const r = rec
    if (!r) return
    const at = tIn(r)
    r.lifecycle.push({ t: at, event: 'load', url: page.url() })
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

  // Metrics, sampled through the DevTools protocol.
  await cdp.send('Performance.enable')
  let sampling = true
  const sampler = (async () => {
    while (sampling) {
      const r = rec
      if (r) {
        const t = tIn(r)
        const got = await cdp.send('Performance.getMetrics').catch(() => null)
        if (got && rec === r) {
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
      }
      await new Promise(res => setTimeout(res, 250))
    }
  })()

  // DOM and storage at a moment, kept at the start, after each action and at the end.
  const snapshot = async (reason, actionId) => {
    const r = rec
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
      context.cookies().catch(() => []),
    ])
    const scrubbed = html.slice(0, DOM_LIMIT)
    r.snapshots.push({
      id: nextId('s'),
      t,
      reason,
      actionId: actionId ?? null,
      ...JSON.parse(scrub(JSON.stringify(storage))),
      cookies: cookies.map(c => ({ ...c, value: MASK })),
      html: scrub(scrubbed),
      htmlTruncated: html.length > DOM_LIMIT,
    })
  }

  // The scenario's handle: every step is recorded, then a snapshot follows it.
  const step = async (kind, details, run) => {
    const action = { id: nextId('a'), kind, ...details, t: tIn(rec), end: null, ok: true, error: null, pageUrl: page.url() }
    rec.actions.push(action)
    try {
      await run()
    } catch (err) {
      action.ok = false
      action.error = String(err?.message ?? err).split('\n')[0]
    }
    action.end = tIn(rec)
    await snapshot(`after ${kind}`, action.id)
    if (!action.ok) throw new Error(`${kind} failed: ${action.error}`)
  }
  const act = {
    page,
    goto: url => step('goto', { url }, () => page.goto(url, { waitUntil: 'load' })),
    click: (selector, label) => step('click', { selector, label: label ?? null }, () => page.locator(selector).click()),
    fill: (selector, value, { secret = false } = {}) => {
      if (secret) secrets.add(value)
      return step('fill', { selector, value: secret ? MASK : value }, () => page.locator(selector).pressSequentially(value, { delay: 35 }))
    },
    press: (selector, key) => step('press', { selector, key }, () => page.locator(selector).press(key)),
    waitForURL: url => step('waitForURL', { url }, () => page.waitForURL(url)),
    pause: ms => new Promise(r => setTimeout(r, ms)),
  }

  const writeJson = async (path, data) => {
    const tmp = `${path}.tmp`
    await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`)
    await rename(tmp, path)
  }
  const recordingJson = r => {
    const { t0, dir, ...data } = r
    return data
  }

  return {
    folder,
    page,
    env,

    // A new message from the person. Its number is given when its first recording starts.
    request(text) {
      request = { index: null, text, scenarios: 0 }
    },

    async startScenario({ title: scenarioTitle, freshState = false }) {
      if (rec) throw new Error('a scenario is already recording')
      if (!request) throw new Error('call request() first')
      if (request.index == null) request.index = ++requests
      const scenarioIndex = ++request.scenarios
      if (freshState) {
        await context.clearCookies()
        await page.evaluate(() => (localStorage.clear(), sessionStorage.clear())).catch(() => {})
      }
      const name = `${pad2(request.index)}-${scenarioIndex}_${slugify(scenarioTitle)}`
      const dir = join(folder, name)
      await mkdir(dir, { recursive: true })
      const video = await capture.startSegment(join(dir, 'video.mp4'))
      if (video.format !== 'mp4') console.warn(`dashcam: MP4 isn't available in this browser; recording WebM (${video.mimeType})`)
      const file = `video.${video.format}`
      if (file !== 'video.mp4') await rename(join(dir, 'video.mp4'), join(dir, file))
      rec = {
        t0: video.startedAt,
        dir,
        version: 2,
        id: name,
        title: scenarioTitle,
        startedAt: Math.round(video.startedAt),
        duration: 0,
        status: 'recording',
        source: {
          claudeSession,
          request: { index: request.index, text: request.text },
          scenario: { index: scenarioIndex, title: scenarioTitle, result: null, note: null, freshState },
        },
        env,
        video: { file, mimeType: video.mimeType, offset: 0 },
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
      // Written now, and again at the end, so an interrupted run still leaves one.
      await writeJson(join(dir, 'recording.json'), recordingJson(rec))
      await snapshot('start of scenario')
      return act
    },

    async endScenario({ result = 'unclear', note = null } = {}) {
      const r = rec
      if (!r) return null
      await snapshot('end of scenario')
      // A response the page never read may never report "finished": ask for
      // its body directly, and let it end when its response arrived.
      for (const found of byRequest.values()) {
        if (found.r !== r || found.entry.end != null || !found.res) continue
        track(Promise.race([keepBody(found.entry, found.res), new Promise(res => setTimeout(res, 500))]))
        found.entry.end = found.entry.responseAt
      }
      await Promise.race([Promise.allSettled([...pending]), new Promise(res => setTimeout(res, 3000))])
      rec = null
      const video = await capture.stopSegment()
      r.duration = round(video.duration)
      // Frames reach the video a little after the page drew them; a lag worth
      // correcting becomes the offset the player adds to every event time.
      r.video.offset = video.lagMs.median > 30 ? round(video.lagMs.median / 1000) : 0
      r.video.frames = video.frames
      r.video.lagMs = video.lagMs
      r.status = 'ended'
      r.source.scenario.result = result
      r.source.scenario.note = note
      r.result = result === 'fail' ? { ok: false, error: note ?? 'failed' } : { ok: true }
      for (const key of ['actions', 'console', 'errors', 'network', 'navigations', 'snapshots', 'metrics']) {
        r[key].sort((a, b) => a.t - b.t)
      }
      let dir = r.dir
      if (result === 'fail') {
        const failed = `${dir}_fail`
        await rename(dir, failed)
        dir = failed
        r.id = `${r.id}_fail`
      }
      await writeJson(join(dir, 'recording.json'), recordingJson(r))
      await writeFile(join(dir, 'console.log'), consoleLog(r))
      await writeJson(join(dir, 'network.har'), har(r, creatorVersion))
      await writeFile(join(dir, 'actions.md'), actionsMarkdown(r))
      return { dir, recording: r, video }
    },

    async close() {
      if (rec) await this.endScenario({ result: 'unclear', note: 'Closed before the scenario ended' })
      sampling = false
      await sampler
      await capture.close()
      await browser.close()
    },
  }
}
