// dashcam playground: one page of buttons that each make the browser do one
// thing a recording should catch (console levels, errors, every kind of
// request outcome, storage, DOM, navigation, performance).
//
//   node examples/playground/server.mjs [port]     (default 5175)
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const PORT = Number(process.argv[2] ?? 5175)
const PUBLIC = fileURLToPath(new URL('./public/', import.meta.url))
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' }

const sleep = ms => new Promise(r => setTimeout(r, ms))
const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers })
  res.end(JSON.stringify(body))
}
const readBody = req =>
  new Promise(resolve => {
    let data = ''
    req.on('data', c => (data += c))
    req.on('end', () => resolve(data))
  })

const STATUS_BODIES = {
  400: { error: 'bad_request', detail: 'field "title" is required' },
  401: { error: 'not_signed_in' },
  403: { error: 'forbidden', detail: 'role "viewer" cannot edit' },
  404: { error: 'not_found', detail: 'no item with id 9999' },
  409: { error: 'conflict', detail: 'item was changed by someone else' },
  422: { error: 'validation_failed', fields: { email: 'must contain @' } },
  429: { error: 'rate_limited', retryAfter: 30 },
  500: { error: 'internal_error', requestId: 'req_5a1f', detail: 'TypeError: cannot read properties of null' },
  502: { error: 'bad_gateway', detail: 'upstream closed the connection' },
  503: { error: 'service_unavailable', detail: 'down for maintenance' },
}

const ITEMS = Array.from({ length: 1500 }, (_, i) => ({
  id: i + 1,
  title: `Item ${i + 1}`,
  tags: ['alpha', 'beta', 'gamma'].slice(0, (i % 3) + 1),
  price: Math.round(((i * 37) % 1000) * 1.07) / 100,
  owner: { id: (i % 12) + 1, name: ['Mina', 'Jun', 'Ari', 'Sol'][i % 4] },
  updatedAt: new Date(Date.UTC(2026, 10, 1) + i * 3600_000).toISOString(),
}))

createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`)
  const path = url.pathname

  if (path === '/api/ok') {
    await sleep(40)
    return json(res, 200, { ok: true, items: ITEMS.slice(0, 3), at: Date.now() })
  }
  const status = /^\/api\/status\/(\d{3})$/.exec(path)
  if (status) {
    await sleep(60)
    const code = Number(status[1])
    return json(res, code, STATUS_BODIES[code] ?? { status: code }, code === 429 ? { 'retry-after': '30' } : {})
  }
  if (path === '/api/slow') {
    const ms = Math.min(Number(url.searchParams.get('ms') ?? 2000), 15000)
    await sleep(ms)
    return json(res, 200, { ok: true, waitedMs: ms })
  }
  if (path === '/api/echo') {
    const body = await readBody(req)
    await sleep(50)
    return json(res, 200, {
      method: req.method,
      query: Object.fromEntries(url.searchParams),
      headers: { 'content-type': req.headers['content-type'] ?? null, 'x-request-id': req.headers['x-request-id'] ?? null, authorization: req.headers.authorization ? '(sent)' : null },
      body: (() => {
        try {
          return JSON.parse(body)
        } catch {
          return body || null
        }
      })(),
    })
  }
  if (path === '/api/large') {
    await sleep(80)
    return json(res, 200, { count: ITEMS.length, items: ITEMS })
  }
  if (path === '/api/text') {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
    return res.end('plain text response\nline two\n')
  }
  if (path === '/api/html-instead-of-json') {
    // A classic: the client expects JSON and gets an HTML error page.
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    return res.end('<!doctype html><title>Login</title><h1>Please sign in</h1>')
  }
  if (path === '/api/redirect') {
    res.writeHead(302, { location: '/api/ok' })
    return res.end()
  }
  if (path === '/api/login' && req.method === 'POST') {
    await readBody(req)
    await sleep(90)
    return json(res, 200, { user: { id: 7, name: 'Tester' } }, { 'set-cookie': 'pg_session=abc123; Path=/; HttpOnly; SameSite=Lax' })
  }
  if (path === '/api/logout' && req.method === 'POST') {
    return json(res, 200, { ok: true }, { 'set-cookie': 'pg_session=; Path=/; Max-Age=0' })
  }
  if (path === '/api/me') {
    const isIn = /(?:^|;\s*)pg_session=abc123/.test(req.headers.cookie ?? '')
    return isIn ? json(res, 200, { user: { id: 7, name: 'Tester' } }) : json(res, 401, STATUS_BODIES[401])
  }
  if (path === '/api/beacon') {
    await readBody(req)
    res.writeHead(204).end()
    return
  }
  if (path === '/api/hang') {
    // Never answers; the client aborts it.
    req.on('close', () => {})
    return
  }

  // Static files; /page2 is a separate document, every other path is the SPA.
  const file = extname(path) ? path.slice(1) : path === '/page2' ? 'page2.html' : 'index.html'
  try {
    const data = await readFile(join(PUBLIC, file))
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' })
    res.end(data)
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('not found')
  }
}).listen(PORT, '127.0.0.1', () => console.log(`playground on http://127.0.0.1:${PORT}`))
