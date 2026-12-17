// dashcam test app: the one app dashcam's samples are recorded from, and the
// target for trying dashcam's recording by hand. It has two parts:
//
// - The playground (/): one page of buttons that each make the browser do one
//   thing a recording should catch (console levels, errors, every kind of
//   request outcome, storage, DOM, navigation, performance), plus /page2.
// - Tern Notes (/notes): a small app with a sign-in flow and planted bugs.
//   Sign in as yeon@example.com / hunter2! (any other password gets 401),
//   open post #42, add a comment: the comment API answers 500 and the page
//   then throws a TypeError while rendering the error body. Log out from the
//   header.
//
//   node dev/test-app/server.mjs [port]     (default 5175)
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

// Tern Notes. Its API lives under /notes/api and its cookie under /notes, so
// it never mixes with the playground's own sign-in.
const NOTES_USER = { id: 7, name: 'Yeon', email: 'yeon@example.com' }
const NOTES_PASSWORD = 'hunter2!'
const NOTES_SESSION = 'session=demo-7f3a'
const POST = {
  id: 42,
  title: 'Shipping a mod in a weekend',
  body: 'Mods draw beside the conversation. This post collects notes from building one.',
  comments: [
    { id: 1, user: { name: 'Mina' }, text: 'Great write-up!' },
    { id: 2, user: { name: 'Jun' }, text: 'Does it work in the desktop app too?' },
  ],
}
const hasNotesSession = req => /(?:^|;\s*)session=demo-7f3a/.test(req.headers.cookie ?? '')

async function notesApi(req, res, path) {
  if (path === '/notes/api/login' && req.method === 'POST') {
    const body = JSON.parse((await readBody(req)) || '{}')
    await sleep(120)
    if (!body.email || !body.password) return json(res, 400, { error: 'missing_credentials' })
    if (body.email !== NOTES_USER.email || body.password !== NOTES_PASSWORD) return json(res, 401, { error: 'wrong_credentials' })
    return json(res, 200, { user: NOTES_USER }, { 'set-cookie': `${NOTES_SESSION}; Path=/notes; HttpOnly; SameSite=Lax` })
  }
  if (path === '/notes/api/logout' && req.method === 'POST') {
    await sleep(40)
    return json(res, 200, { ok: true }, { 'set-cookie': 'session=; Path=/notes; Max-Age=0' })
  }
  if (path === '/notes/api/me') {
    await sleep(30)
    return hasNotesSession(req) ? json(res, 200, { user: NOTES_USER }) : json(res, 401, { error: 'not_signed_in' })
  }
  if (path === '/notes/api/posts/42' && req.method === 'GET') {
    await sleep(60)
    return json(res, 200, { post: POST })
  }
  if (path === '/notes/api/posts/42/comments' && req.method === 'POST') {
    await readBody(req)
    await sleep(90)
    // The planted server bug: the comment service is down.
    return json(res, 500, { error: 'comment_service_unavailable', detail: 'upstream timed out after 80ms', requestId: 'req_9c1e' })
  }
  if (path === '/notes/api/analytics' && req.method === 'POST') {
    await readBody(req)
    res.writeHead(204).end()
    return
  }
  return json(res, 404, { error: 'not_found' })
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

  if (path.startsWith('/notes/api/')) return notesApi(req, res, path)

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

  // Static files. /page2 is a separate document, /notes/* is the Tern Notes
  // single-page app, and every other path is the playground's.
  const isNotes = path === '/notes' || path.startsWith('/notes/')
  const file = extname(path) ? path.slice(1) : isNotes ? 'notes/index.html' : path === '/page2' ? 'page2.html' : 'index.html'
  try {
    const data = await readFile(join(PUBLIC, file))
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' })
    res.end(data)
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('not found')
  }
}).listen(PORT, '127.0.0.1', () => console.log(`test app on http://127.0.0.1:${PORT} (Tern Notes: /notes)`))
