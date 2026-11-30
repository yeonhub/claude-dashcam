// A tiny demo app with a planted bug, used to record a sample dashcam run.
// Flow: log in, open post #42, add a comment -> the comment API answers 500
// and the client then throws a TypeError while rendering the response.
//
//   node examples/demo-app/server.mjs [port]
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const PORT = Number(process.argv[2] ?? 5174)
const PUBLIC = fileURLToPath(new URL('./public/', import.meta.url))
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }

const USER = { id: 7, name: 'Yeon', email: 'yeon@example.com' }
const POST = {
  id: 42,
  title: 'Shipping a mod in a weekend',
  body: 'Mods draw beside the conversation. This post collects notes from building one.',
  comments: [
    { id: 1, user: { name: 'Mina' }, text: 'Great write-up!' },
    { id: 2, user: { name: 'Jun' }, text: 'Does it work in the desktop app too?' },
  ],
}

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
const hasSession = req => /(?:^|;\s*)session=demo-7f3a/.test(req.headers.cookie ?? '')

createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`)
  const path = url.pathname

  if (path === '/api/login' && req.method === 'POST') {
    const body = JSON.parse((await readBody(req)) || '{}')
    await sleep(120)
    if (!body.email || !body.password) return json(res, 400, { error: 'missing_credentials' })
    return json(res, 200, { user: USER }, { 'set-cookie': 'session=demo-7f3a; Path=/; HttpOnly; SameSite=Lax' })
  }
  if (path === '/api/me') {
    await sleep(30)
    return hasSession(req) ? json(res, 200, { user: USER }) : json(res, 401, { error: 'not_signed_in' })
  }
  if (path === '/api/posts/42' && req.method === 'GET') {
    await sleep(60)
    return json(res, 200, { post: POST })
  }
  if (path === '/api/posts/42/comments' && req.method === 'POST') {
    await readBody(req)
    await sleep(90)
    // The planted server bug: the comment service is down.
    return json(res, 500, { error: 'comment_service_unavailable', detail: 'upstream timed out after 80ms', requestId: 'req_9c1e' })
  }
  if (path === '/api/analytics' && req.method === 'POST') {
    await readBody(req)
    res.writeHead(204).end()
    return
  }

  // Static files; every other path is the single-page app.
  const file = extname(path) ? path.slice(1) : 'index.html'
  try {
    const data = await readFile(join(PUBLIC, file))
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' })
    res.end(data)
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('not found')
  }
}).listen(PORT, '127.0.0.1', () => console.log(`demo app on http://127.0.0.1:${PORT}`))
