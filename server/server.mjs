// dashcam's local player server. Local only (127.0.0.1), no dependencies.
//
//   node server/server.mjs --port 47120 --dir <recordings dir> [--dir <another>] [--detach]
//
// One server serves every Claude Code session. It is not tied to the session
// that started it: with --detach it starts itself again in a new process
// group, detached from its parent, and the parent exits at once. It stays up
// until it is replaced by a newer rev, or the machine logs out or restarts.
// It never stops on idle, so a player window stays usable for as long as the
// person keeps it open.
//
// The recordings it lists are the --dir folders plus every recordings folder
// in ~/.dashcam/projects.json, read again on each request, so a session that
// registers its project (POST /api/projects) shows up without a restart.
//
// It serves the web player and the recordings, keeps the shared settings
// (~/.dashcam/settings.json), and relays to the open player windows:
//   mod    -> POST /api/control {type, ...}   -> player (Server-Sent Events)
//   player -> POST /api/state   {t, ...}      -> mod    (GET /api/state?session=)
//   player -> POST /api/settings {key: value} -> every player (`settings` event)
//   player -> POST /api/video?key=<recording>  -> video.mp4 in that recording (WebM -> MP4)
import { createServer } from 'node:http'
import { execFile, spawn } from 'node:child_process'
import { closeSync, createReadStream, createWriteStream, mkdirSync, openSync } from 'node:fs'
import { access, constants, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, extname, isAbsolute, join, resolve, sep } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'

import { CATEGORIES, DEFAULTS, normalize } from '../player/settings-schema.js'

const args = process.argv.slice(2)
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : fallback
}
const PORT = Number(flag('port', 47120))
const ROOTS = args.flatMap((a, i) => (a === '--dir' ? [resolve(args[i + 1])] : []))
const DASHCAM_HOME = join(homedir(), '.dashcam')

// --detach: start the real server in its own process group with no pipes back
// to the caller (output goes to ~/.dashcam/server.log), then exit. Whatever
// started this process, and whatever it kills on the way out, the server
// keeps running.
if (args.includes('--detach')) {
  mkdirSync(DASHCAM_HOME, { recursive: true })
  const log = openSync(join(DASHCAM_HOME, 'server.log'), 'a')
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), ...args.filter(a => a !== '--detach')], {
    detached: true,
    stdio: ['ignore', log, log],
    windowsHide: true,
  })
  child.unref()
  closeSync(log)
  console.log(`dashcam server started in the background (pid ${child.pid})`)
  process.exit(0)
}

const PLAYER = fileURLToPath(new URL('../player/', import.meta.url))
const VERSION = '0.1.0'
// Bumped when the routes change; the pane restarts a server with another rev.
const REV = 10
// The largest converted video the player may upload.
const MAX_VIDEO_BYTES = 2 * 1024 ** 3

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
  '.log': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.har': 'application/json; charset=utf-8',
}

// A root holds session folders (session.json: ids, title, project); each
// session folder holds recording folders (recording.json, the video and the
// readable copies). A recording's key, also its URL path, is
// "<session folder>/<recording folder>". A session folder name already taken
// by an earlier root gets "-<root number>" (hooks/register.tsx keys them the
// same way).
const isSafeName = name => !!name && !name.startsWith('.') && !/[/\\]/.test(name) && name !== '..'
const subfolders = async dir =>
  (await readdir(dir, { withFileTypes: true }).catch(() => []))
    .filter(d => d.isDirectory() && isSafeName(d.name))
    .map(d => d.name)
    .sort()
// ~/.dashcam/projects.json: { version: 1, projects: [{ path, folders: [<recordings folder>], addedAt }] }.
// Projects keep the order they were added in, so a root's number, and the
// keys that use it, stay the same while the list grows.
const PROJECTS_FILE = join(DASHCAM_HOME, 'projects.json')
async function readProjects() {
  try {
    const data = JSON.parse(await readFile(PROJECTS_FILE, 'utf8'))
    return Array.isArray(data?.projects)
      ? data.projects.filter(p => typeof p?.path === 'string' && Array.isArray(p.folders)).map(p => ({ ...p, folders: p.folders.filter(f => typeof f === 'string') }))
      : []
  } catch {
    return []
  }
}
// Adds a project and one of its recordings folders. Folders that are gone
// are dropped on the way, and then projects left with none; the folder being
// added stays even before it exists (the session hasn't recorded yet).
let projectsWrite = Promise.resolve()
function addProject(project, folder) {
  const run = async () => {
    const exists = path => stat(path).then(s => s.isDirectory(), () => false)
    const projects = []
    for (const p of await readProjects()) {
      const keep = []
      for (const f of p.folders) if ((p.path === project && f === folder) || (await exists(f))) keep.push(f)
      if (keep.length || p.path === project) projects.push({ ...p, folders: keep })
    }
    let entry = projects.find(p => p.path === project)
    if (!entry) projects.push((entry = { path: project, folders: [], addedAt: Date.now() }))
    if (!entry.folders.includes(folder)) entry.folders.push(folder)
    await mkdir(DASHCAM_HOME, { recursive: true })
    const tmp = `${PROJECTS_FILE}.${process.pid}.tmp`
    await writeFile(tmp, JSON.stringify({ version: 1, projects }, null, 2) + '\n')
    await rename(tmp, PROJECTS_FILE)
  }
  // One write at a time; a failed write doesn't block the next.
  projectsWrite = projectsWrite.then(run, run)
  return projectsWrite
}
// Every root to list, as { folder, project }: registered projects' folders
// first, then the --dir ones (project null).
async function roots() {
  const all = [
    ...(await readProjects()).flatMap(p => p.folders.map(f => ({ folder: resolve(f), project: p.path }))),
    ...ROOTS.map(folder => ({ folder, project: null })),
  ]
  return all.filter((r, i) => all.findIndex(o => o.folder === r.folder) === i)
}

async function scanRecordings() {
  const byKey = new Map()
  const seen = new Set()
  for (const [i, { folder: root, project }] of (await roots()).entries()) {
    const sessions = await subfolders(root)
    for (const name of sessions) {
      const sessionKey = seen.has(name) ? `${name}-${i + 1}` : name
      const session = { key: sessionKey, name, folder: join(root, name), project }
      for (const rec of await subfolders(session.folder)) {
        byKey.set(`${sessionKey}/${rec}`, { folder: join(session.folder, rec), name: rec, session })
      }
    }
    for (const name of sessions) seen.add(name)
  }
  return byKey
}
const inside = (base, path) => resolve(path).startsWith(resolve(base) + sep)
const readJsonFile = async path => JSON.parse(await readFile(path, 'utf8'))

// Every recording, grouped by session: sessions newest first, recordings in
// folder order (request, then scenario) within a session.
async function listRecordings() {
  const sessions = new Map()
  const found = []
  for (const [key, { folder, name, session }] of await scanRecordings()) {
    if (!sessions.has(session.key)) {
      const info = await readJsonFile(join(session.folder, 'session.json')).catch(() => ({}))
      sessions.set(session.key, {
        key: session.key,
        folder: session.name,
        project: session.project,
        title: info.title ?? session.name,
        shortId: info.shortId ?? (info.ids?.[0] ?? '').slice(0, 8),
        startedAt: info.startedAt ?? 0,
      })
    }
    try {
      const r = await readJsonFile(join(folder, 'recording.json'))
      found.push({
        key,
        folder: name,
        title: r.title ?? name,
        startedAt: r.startedAt ?? 0,
        duration: r.duration ?? 0,
        status: r.status ?? 'ended',
        video: r.video?.file ?? null,
        errors: (r.errors?.length ?? 0) + (r.console?.filter(c => c.level === 'error').length ?? 0),
        failedRequests: r.network?.filter(n => n.failure || (n.status ?? 0) >= 400).length ?? 0,
        session: sessions.get(session.key),
        source: r.source ?? null,
      })
    } catch {}
  }
  const newest = new Map()
  for (const r of found) newest.set(r.session.key, Math.max(newest.get(r.session.key) ?? 0, r.startedAt))
  return found.sort((a, b) => newest.get(b.session.key) - newest.get(a.session.key) || a.session.key.localeCompare(b.session.key) || a.folder.localeCompare(b.folder))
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
// Problems with settings that name a place on disk, as { key: { code, path? } }.
// The player words them in its own language. Nothing is created here: the
// field saves as the person types.
async function checkSettings(values) {
  const problems = {}
  if (values['storage.location'] === 'folder') {
    const raw = values['storage.folder'].trim()
    const path = raw.startsWith('~') ? join(homedir(), raw.slice(1)) : raw
    if (!raw) problems['storage.folder'] = { code: 'empty' }
    else if (!path.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(path)) problems['storage.folder'] = { code: 'relative' }
    else {
      // The folder itself, or the nearest folder above it that exists, must be writable.
      let dir = resolve(path)
      for (;;) {
        try {
          if (!(await stat(dir)).isDirectory()) problems['storage.folder'] = { code: 'notFolder', path: dir }
          else await access(dir, constants.W_OK)
          break
        } catch (e) {
          if (!['ENOENT', 'ENOTDIR'].includes(e.code) || dirname(dir) === dir) {
            problems['storage.folder'] = { code: 'notWritable', path: dir }
            break
          }
          dir = dirname(dir)
        }
      }
    }
  }
  return problems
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

// The server is long-lived and listens on a well-known port, so it answers
// only its own pages and local tools: the Host must be this server (no DNS
// rebinding), and a request another site's page makes (Origin or
// Sec-Fetch-Site says so) is refused. Following a link from elsewhere to a
// player address is a plain navigation and is let through.
const OWN_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`, `dashcam.localhost:${PORT}`])
function isOwnRequest(req) {
  if (!OWN_HOSTS.has(req.headers.host ?? '')) return false
  const site = req.headers['sec-fetch-site']
  const isNavigation = req.method === 'GET' && req.headers['sec-fetch-mode'] === 'navigate'
  if (site && site !== 'same-origin' && site !== 'none' && !isNavigation) return false
  const origin = req.headers.origin
  if (origin && origin !== 'null' && !isNavigation) {
    try {
      if (!OWN_HOSTS.has(new URL(origin).host)) return false
    } catch {
      return false
    }
  }
  return true
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`)
  const path = decodeURIComponent(url.pathname)

  if (path === '/player' || path === '/player/') return send(res, 302, '', { location: '/' })
  if (!isOwnRequest(req)) return send(res, 403, 'forbidden')
  if (path === '/api/health') return send(res, 200, { ok: true, version: VERSION, rev: REV, pid: process.pid, roots: (await roots()).length })
  if (path === '/api/projects' && req.method === 'POST') {
    // A session registers its project and recordings folder (absolute paths).
    const { project, folder } = await readJson(req)
    if (typeof project !== 'string' || typeof folder !== 'string' || !isAbsolute(project) || !isAbsolute(folder)) {
      return send(res, 400, { error: 'project and folder must be absolute paths' })
    }
    await addProject(resolve(project), resolve(folder))
    return send(res, 200, { ok: true })
  }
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
  if (path === '/api/reveal' && req.method === 'POST') {
    // Opens a recording's folder in the file manager. Only known recordings, never a path from the request.
    const { key } = await readJson(req)
    const entry = (await scanRecordings()).get(key)
    if (!entry) return send(res, 404, { error: 'unknown recording' })
    const [cmd, ...argv] =
      process.platform === 'darwin' ? ['open', entry.folder] : process.platform === 'win32' ? ['explorer', entry.folder] : ['xdg-open', entry.folder]
    execFile(cmd, argv, () => {})
    return send(res, 200, { ok: true })
  }
  if (path === '/api/video' && req.method === 'POST') {
    // Stores an MP4 the player converted from a recording's WebM. Only known recordings.
    const entry = (await scanRecordings()).get(url.searchParams.get('key'))
    if (!entry) return send(res, 404, { error: 'unknown recording' })
    const file = 'video.mp4'
    const tmp = join(entry.folder, `.${file}.${process.pid}.tmp`)
    let size = 0
    const limit = new Transform({
      transform(chunk, _enc, done) {
        size += chunk.length
        done(size > MAX_VIDEO_BYTES ? new Error('too large') : null, chunk)
      },
    })
    try {
      await pipeline(req, limit, createWriteStream(tmp))
      if (!size) throw new Error('empty')
      await rename(tmp, join(entry.folder, file))
    } catch (e) {
      await rm(tmp, { force: true })
      return send(res, e.message === 'too large' ? 413 : 400, { error: e.message })
    }
    // Point the recording at the MP4; the WebM stays next to it.
    const jsonPath = join(entry.folder, 'recording.json')
    try {
      const data = await readJsonFile(jsonPath)
      data.video = { ...data.video, file }
      const jsonTmp = `${jsonPath}.${process.pid}.tmp`
      await writeFile(jsonTmp, `${JSON.stringify(data, null, 2)}\n`)
      await rename(jsonTmp, jsonPath)
    } catch {}
    return send(res, 200, { file })
  }
  if (path === '/api/settings' && req.method === 'POST') {
    // A body of {key: value, ...} changes those keys; {reset: "<category>"} restores a category's defaults.
    const body = await readJson(req)
    const current = await readSettings()
    const prefix = typeof body.reset === 'string' && CATEGORIES.some(c => c.id === body.reset) ? `${body.reset}.` : null
    const patch = prefix ? Object.fromEntries(Object.entries(DEFAULTS).filter(([k]) => k.startsWith(prefix))) : body
    const values = normalize({ ...current, ...patch })
    await writeSettings(values)
    for (const p of players.keys()) p.write(`event: settings\ndata: ${JSON.stringify(values)}\n\n`)
    return send(res, 200, { values, problems: await checkSettings(values) })
  }
  if (path === '/api/settings') {
    const values = await readSettings()
    return send(res, 200, { values, problems: await checkSettings(values), file: SETTINGS_FILE, version: VERSION })
  }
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

  const rec = /^\/rec\/([^/]+\/[^/]+)\/(recording\.json|video\.(?:webm|mp4)|console\.log|network\.har|actions\.md)$/.exec(path)
  if (rec) {
    const found = (await scanRecordings()).get(rec[1])
    if (!found) return send(res, 404, 'unknown recording')
    return sendFile(req, res, join(found.folder, rec[2]))
  }

  if (path === '/favicon.ico') return sendFile(req, res, join(PLAYER, 'icon-32.png'))

  // The player itself: "/" or "/<session>/<recording>", with ?t=&tab=&sel= for the moment.
  if (req.method === 'GET' && /^\/(?:[^/]+\/[^/]+)?$/.test(path)) return sendFile(req, res, join(PLAYER, 'index.html'))

  send(res, 404, 'not found')
})

server.on('error', err => {
  console.error(`dashcam server: ${err.code === 'EADDRINUSE' ? `port ${PORT} is in use` : err.message}`)
  process.exit(1)
})
server.listen(PORT, '127.0.0.1', () => {
  console.log(`dashcam player on http://dashcam.localhost:${PORT}/ (pid ${process.pid}, rev ${REV})`)
})
