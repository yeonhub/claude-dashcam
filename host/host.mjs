// dashcam's browser host: one per Claude Code session. It drives that
// session's dashcam browser and records it (host/session.mjs). The mod talks
// to it over HTTP on 127.0.0.1 (docs/recording-policy.md, "The browser host").
//
//   node host/host.mjs --session <id> [--prior <id> ...] --project <dir> [--detach]
//
// - Detached like the player server: --detach starts it again in its own
//   process group and exits, so a reload of the mod or the end of the call
//   that started it doesn't close the browser mid-test.
// - Found again by the mod through ~/.dashcam/hosts/<session id>.json
//   ({ port, pid, token, rev }). Every request carries the token.
// - No idle timeout: it lives as long as the session. The mod checks in every
//   30 s while it is loaded; with no check-in for 3 minutes (Claude Code quit
//   without ending the session) the host closes the browser and exits. The
//   clock it counts by stops while the machine sleeps.
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { closeSync, mkdirSync, openSync } from 'node:fs'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createSession } from './session.mjs'

// Must match HOST_REV in hooks/host.ts; a host of another rev is replaced.
const REV = 1
const ORPHAN_AFTER_MS = 3 * 60_000

const args = process.argv.slice(2)
const flag = name => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : undefined
}
const SESSION = flag('session')
const PRIOR = args.flatMap((a, i) => (a === '--prior' ? [args[i + 1]] : []))
const PROJECT = flag('project') ?? process.cwd()
if (!SESSION || !/^[\w-]+$/.test(SESSION)) {
  console.error('dashcam host: --session <id> is required')
  process.exit(2)
}
const HOME = join(homedir(), '.dashcam')
const HOST_FILE = join(HOME, 'hosts', `${SESSION}.json`)

if (args.includes('--detach')) {
  mkdirSync(join(HOME, 'hosts'), { recursive: true })
  const logFd = openSync(join(HOME, 'hosts', `${SESSION}.log`), 'a')
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), ...args.filter(a => a !== '--detach')], {
    detached: true,
    stdio: ['ignore', logFd, logFd],
    windowsHide: true,
  })
  child.unref()
  closeSync(logFd)
  console.log(`dashcam host started in the background (pid ${child.pid})`)
  process.exit(0)
}

const log = text => console.log(`${new Date().toISOString()} ${text}`)
const token = randomBytes(18).toString('hex')
const session = createSession({
  sessionIds: [SESSION, ...PRIOR],
  project: PROJECT,
  profileDir: join(HOME, 'profiles', SESSION),
  log,
})

// Monotonic, and paused while the machine sleeps, so a laptop lid doesn't count.
const now = () => Number(process.hrtime.bigint() / 1_000_000n)
let lastSeen = now()
let isClosing = false

async function shutdown(why) {
  if (isClosing) return
  isClosing = true
  log(`shutting down: ${why}`)
  await session.close().catch(err => log(`close failed: ${err.message}`))
  const mine = await readFile(HOST_FILE, 'utf8').then(JSON.parse, () => null)
  if (mine?.pid === process.pid) await rm(HOST_FILE, { force: true })
  process.exit(0)
}
setInterval(() => {
  if (now() - lastSeen > ORPHAN_AFTER_MS) void shutdown('no check-in from the session for 3 minutes')
}, 30_000).unref()
process.on('SIGTERM', () => void shutdown('SIGTERM'))
process.on('SIGINT', () => void shutdown('SIGINT'))
process.on('unhandledRejection', err => log(`unhandled: ${err?.stack ?? err}`))

const readBody = req =>
  new Promise((resolve, reject) => {
    let data = ''
    req.setEncoding('utf8')
    req.on('data', chunk => {
      data += chunk
      if (data.length > 1_000_000) reject(new Error('too large'))
    })
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {})
      } catch (err) {
        reject(err)
      }
    })
    req.on('error', reject)
  })
const send = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

const server = createServer(async (req, res) => {
  if (req.headers['x-dashcam-token'] !== token || req.headers.origin) return send(res, 403, { error: 'forbidden' })
  lastSeen = now()
  const path = new URL(req.url, 'http://127.0.0.1').pathname
  try {
    if (path === '/health') return send(res, 200, { ok: true, rev: REV, pid: process.pid, session: SESSION })
    if (path === '/heartbeat') return send(res, 200, { ok: true, live: session.live() })
    if (path === '/status') return send(res, 200, { live: session.live() })
    if (req.method !== 'POST') return send(res, 404, { error: 'not found' })
    const body = await readBody(req)
    if (body.title) session.setTitle(body.title)
    if (body.request) session.setRequest(body.request)
    if (path === '/call') {
      try {
        const out = await session.call(body.tool, body.args, { paused: Boolean(body.paused) })
        return send(res, 200, { ...out, live: session.live() })
      } catch (err) {
        log(`${body.tool} failed: ${err.stack ?? err}`)
        return send(res, 200, { error: String(err?.message ?? err), code: err?.code ?? null, live: session.live() })
      }
    }
    if (path === '/request-end') return send(res, 200, { ...(await session.endRequest()), live: session.live() })
    if (path === '/summary') return send(res, 200, { summary: await session.summary() })
    if (path === '/shutdown') {
      send(res, 200, { ok: true })
      return void shutdown('asked by the session')
    }
    return send(res, 404, { error: 'not found' })
  } catch (err) {
    log(`${path} failed: ${err.stack ?? err}`)
    return send(res, 500, { error: String(err?.message ?? err) })
  }
})

server.listen(0, '127.0.0.1', async () => {
  const { port } = server.address()
  mkdirSync(join(HOME, 'hosts'), { recursive: true })
  const tmp = `${HOST_FILE}.${process.pid}.tmp`
  // Only this user may read the token.
  await writeFile(tmp, JSON.stringify({ port, pid: process.pid, token, rev: REV, startedAt: Date.now() }), { mode: 0o600 })
  await rename(tmp, HOST_FILE)
  log(`dashcam host for ${SESSION} on 127.0.0.1:${port} (rev ${REV}, project ${PROJECT})`)
})
