// dashcam's local player server. Local only (127.0.0.1), no dependencies.
//
//   node server/server.mjs --port 47120 --dir <recordings dir> [--dir <another>]
//
// It serves the web player and the recordings, keeps the shared settings
// (~/.dashcam/settings.json), and relays to the open player windows:
//   mod    -> POST /api/control {type, ...}   -> player (Server-Sent Events)
//   player -> POST /api/state   {t, ...}      -> mod    (GET /api/state?session=)
//   player -> POST /api/settings {key: value} -> every player (`settings` event)
import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import { CATEGORIES, DEFAULTS, normalize } from '../player/settings-schema.js'

const args = process.argv.slice(2)
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : fallback
}
const PORT = Number(flag('port', 47120))
const ROOTS = args.flatMap((a, i) => (a === '--dir' ? [resolve(args[i + 1])] : []))
const PLAYER = fileURLToPath(new URL('../player/', import.meta.url))
const VERSION = '0.1.0'
// Bumped when the routes change; the pane restarts a server with another rev.
const REV = 4

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
}

// A recording is a folder holding session.json. Its key, which is also its URL
// path, is the folder name; a name already taken by an earlier root gets
// "-<root number>" (hooks/register.tsx keys them the same way).
const isSafeName = name => !!name && !name.startsWith('.') && !/[/\\]/.test(name) && name !== '..'
async function scanRecordings() {
  const byKey = new Map()
  const seen = new Set()
  for (const [i, root] of ROOTS.entries()) {
    const names = (await readdir(root).catch(() => [])).filter(isSafeName).sort()
    for (const name of names) {
      const key = seen.has(name) ? `${name}-${i + 1}` : name
      byKey.set(key, { folder: join(root, name), name })
    }
    for (const name of names) seen.add(name)
  }
  return byKey
}
const inside = (base, path) => resolve(path).startsWith(resolve(base) + sep)

async function listRecordings() {
  const found = []
  for (const [key, { folder, name }] of await scanRecordings()) {
    {
      try {
        const s = JSON.parse(await readFile(join(folder, 'session.json'), 'utf8'))
        found.push({
          key,
          title: s.title ?? name,
          startedAt: s.startedAt ?? 0,
          duration: s.duration ?? 0,
          errors: (s.errors?.length ?? 0) + (s.console?.filter(c => c.level === 'error').length ?? 0),
          failedRequests: s.network?.filter(n => n.failure || (n.status ?? 0) >= 400).length ?? 0,
        })
      } catch {}
    }
  }
  return found.sort((a, b) => b.startedAt - a.startedAt)
}

// Shared settings, one file for every session and window.
const SETTINGS_FILE = join(homedir(), '.dashcam', 'settings.json')
async function readSettings() {
  try {
    return normalize(JSON.parse(await readFile(SETTINGS_FILE, 'utf8')))
  } catch {
    return { ...DEFAULTS }
  }
}
async function writeSettings(values) {
  await mkdir(dirname(SETTINGS_FILE), { recursive: true })
  const tmp = `${SETTINGS_FILE}.${process.pid}.tmp`
  await writeFile(tmp, `${JSON.stringify(values, null, 2)}\n`)
  await rename(tmp, SETTINGS_FILE)
}

// Relay state. Each open player window holds one event stream, tagged with the
// Claude Code session it was opened for (null when opened by hand).
const players = new Map()
const countPlayers = session => (session ? [...players.values()].filter(p => p.session === session).length : players.size)
let state = { recording: null, t: 0, isPlaying: false, tab: null, selection: null, updatedAt: 0 }

const send = (res, status, body, headers = {}) => {
  const isText = typeof body === 'string'
  res.writeHead(status, {
    'content-type': isText ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...headers,
  })
  res.end(isText ? body : JSON.stringify(body))
}
const readJson = req =>
  new Promise(resolveBody => {
    let data = ''
    req.on('data', c => (data += c))
    req.on('end', () => {
      try {
        resolveBody(JSON.parse(data || '{}'))
      } catch {
        resolveBody({})
      }
    })
  })

async function sendFile(req, res, file) {
  let info
  try {
    info = await stat(file)
    if (!info.isFile()) throw new Error('not a file')
  } catch {
    return send(res, 404, 'not found')
  }
  const type = TYPES[extname(file)] ?? 'application/octet-stream'
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '')
  if (range) {
    const start = range[1] ? Number(range[1]) : 0
    const end = range[2] ? Math.min(Number(range[2]), info.size - 1) : info.size - 1
    if (start > end || start >= info.size) {
      res.writeHead(416, { 'content-range': `bytes */${info.size}` })
      return res.end()
    }
    res.writeHead(206, {
      'content-type': type,
      'content-length': end - start + 1,
      'content-range': `bytes ${start}-${end}/${info.size}`,
      'accept-ranges': 'bytes',
      'cache-control': 'no-store',
    })
    return createReadStream(file, { start, end }).pipe(res)
  }
  res.writeHead(200, { 'content-type': type, 'content-length': info.size, 'accept-ranges': 'bytes', 'cache-control': 'no-store' })
  createReadStream(file).pipe(res)
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`)
  const path = decodeURIComponent(url.pathname)

  if (path === '/player' || path === '/player/') return send(res, 302, '', { location: '/' })
  if (path === '/api/health') return send(res, 200, { ok: true, version: VERSION, rev: REV, pid: process.pid, roots: ROOTS.length })
  if (path === '/api/recordings') return send(res, 200, { recordings: await listRecordings() })

  if (path === '/api/control/stream') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' })
    res.write(`event: hello\ndata: ${JSON.stringify({ version: VERSION })}\n\n`)
    players.set(res, { session: url.searchParams.get('session') || null })
    // The ping also finds dead connections (e.g. after the machine slept): a
    // failed write closes the stream, which drops the player.
    const ping = setInterval(() => res.write(': ping\n\n'), 15000)
    const drop = () => {
      clearInterval(ping)
      players.delete(res)
    }
    req.on('close', drop)
    res.on('error', drop)
    return
  }
  if (path === '/api/control' && req.method === 'POST') {
    const command = await readJson(req)
    // A command naming a session reaches only that session's players.
    let delivered = 0
    for (const [p, info] of players) {
      if (command.session && info.session !== command.session) continue
      p.write(`event: control\ndata: ${JSON.stringify(command)}\n\n`)
      delivered++
    }
    return send(res, 200, { delivered })
  }
  if (path === '/api/state' && req.method === 'POST') {
    state = { ...state, ...(await readJson(req)), updatedAt: Date.now() }
    return send(res, 200, { ok: true })
  }
  if (path === '/api/state') return send(res, 200, { ...state, players: countPlayers(url.searchParams.get('session')) })
  if (path === '/api/settings' && req.method === 'POST') {
    // A body of {key: value, ...} changes those keys; {reset: "<category>"} restores a category's defaults.
    const body = await readJson(req)
    const current = await readSettings()
    const prefix = typeof body.reset === 'string' && CATEGORIES.some(c => c.id === body.reset) ? `${body.reset}.` : null
    const patch = prefix ? Object.fromEntries(Object.entries(DEFAULTS).filter(([k]) => k.startsWith(prefix))) : body
    const values = normalize({ ...current, ...patch })
    await writeSettings(values)
    for (const p of players.keys()) p.write(`event: settings\ndata: ${JSON.stringify(values)}\n\n`)
    return send(res, 200, { values })
  }
  if (path === '/api/settings') return send(res, 200, { values: await readSettings(), file: SETTINGS_FILE, version: VERSION })
  if (path === '/api/players') {
    const bySession = {}
    for (const { session } of players.values()) bySession[session ?? ''] = (bySession[session ?? ''] ?? 0) + 1
    return send(res, 200, { total: players.size, bySession })
  }

  if (path.startsWith('/player/')) {
    const file = join(PLAYER, path.slice('/player/'.length) || 'index.html')
    if (!inside(PLAYER, file) && file !== join(PLAYER, 'index.html')) return send(res, 403, 'forbidden')
    return sendFile(req, res, path.endsWith('/') ? join(PLAYER, 'index.html') : file)
  }

  const rec = /^\/rec\/([^/]+)\/(session\.json|video\.(?:webm|mp4))$/.exec(path)
  if (rec) {
    const found = (await scanRecordings()).get(rec[1])
    if (!found) return send(res, 404, 'unknown recording')
    return sendFile(req, res, join(found.folder, rec[2]))
  }

  if (path === '/favicon.ico') return sendFile(req, res, join(PLAYER, 'icon-32.png'))

  // The player itself: "/" or "/<recording>", with ?t=&tab=&sel= for the moment.
  if (req.method === 'GET' && /^\/[^/]*$/.test(path)) return sendFile(req, res, join(PLAYER, 'index.html'))

  send(res, 404, 'not found')
})

server.on('error', err => {
  console.error(`dashcam server: ${err.code === 'EADDRINUSE' ? `port ${PORT} is in use` : err.message}`)
  process.exit(1)
})
server.listen(PORT, '127.0.0.1', () => {
  console.log(`dashcam player on http://dashcam.localhost:${PORT}/ (${ROOTS.length} recording folder${ROOTS.length === 1 ? '' : 's'})`)
})
