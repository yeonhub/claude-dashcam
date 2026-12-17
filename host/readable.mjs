// Names and readable copies shared by the browser host and the dev recorder:
// folder names from titles, and the console.log, network.har and actions.md
// written next to recording.json when a recording ends.

const round = n => Math.round(n * 1000) / 1000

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

export function consoleLog(rec) {
  const lines = [
    ...rec.console.map(c => {
      const at = c.location?.url ? `  (${c.location.url}:${(c.location.lineNumber ?? 0) + 1})` : ''
      return { t: c.t, text: `${c.level.padEnd(7)} ${c.text}${at}` }
    }),
    ...rec.errors.map(e => ({ t: e.t, text: `${'error'.padEnd(7)} Uncaught ${e.name}: ${e.message}${e.stack ? `\n${e.stack.replace(/^/gm, '            ')}` : ''}` })),
  ].sort((a, b) => a.t - b.t)
  return `# ${rec.title}\n# console of ${rec.id}, times in seconds since the video started\n${lines.map(l => `[${l.t.toFixed(3).padStart(8)}] ${l.text}`).join('\n')}\n`
}

export function har(rec, creatorVersion) {
  const headers = h => Object.entries(h ?? {}).map(([name, value]) => ({ name, value: String(value) }))
  const iso = t => new Date(rec.startedAt + t * 1000).toISOString()
  const span = (a, b) => (a >= 0 && b >= 0 && b >= a ? round(b - a) : -1)
  const entries = rec.network.map(n => {
    const tm = n.timing ?? {}
    let query = []
    try {
      query = [...new URL(n.url).searchParams].map(([name, value]) => ({ name, value }))
    } catch {}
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
        queryString: query,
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

// What an action was done to, in words: the page for goto, else the element
// Claude named, its selector, what was typed or chosen and the key.
function actionTarget(a) {
  if (a.kind === 'goto' || a.kind === 'waitForURL') return a.url ?? ''
  return [
    a.label ? `"${a.label}"` : null,
    a.selector ? `\`${a.selector}\`` : null,
    a.value != null ? `← "${a.value}"` : null,
    a.key ? `key ${a.key}` : null,
    a.text ? `text "${a.text}"` : null,
  ]
    .filter(Boolean)
    .join(' ')
}

export function actionsMarkdown(rec) {
  const { request, scenario } = rec.source
  const mark = { pass: '✓ pass', fail: '✗ fail', unclear: '? unclear' }[scenario.result] ?? scenario.result ?? '?'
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
    ...rec.actions.map(a => `| ${a.t.toFixed(2)} s | ${a.kind} | ${actionTarget(a).replace(/\|/g, '\\|')} | ${a.ok ? '✓' : `✗ ${a.error ?? ''}`} |`),
    '',
  ].join('\n')
}
