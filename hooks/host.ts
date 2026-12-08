// The mod's side of the browser host (host/host.mjs): find this session's
// host, start it if there is none, and call it.
import type { EngineInterface } from 'claude-code'

// Must match REV in host/host.mjs; a host of another rev is replaced.
const HOST_REV = 1
const NODE_CANDIDATES = ['node', '/usr/local/bin/node', '/opt/homebrew/bin/node']

type HostInfo = { port: number; pid: number; token: string; rev: number }
export type Live = { number: string; title: string; startedAt: number; clicks: number; requests: number; errors: number } | null

let known: HostInfo | null = null
let starting: Promise<HostInfo> | null = null

const hostFile = (home: string, session: string) => `${home}/.dashcam/hosts/${session}.json`

async function readInfo($: EngineInterface, home: string, session: string): Promise<HostInfo | null> {
  try {
    return JSON.parse(await $.fs.read(hostFile(home, session))) as HostInfo
  } catch {
    return null
  }
}

async function request<T>($: EngineInterface, info: HostInfo, path: string, body?: unknown): Promise<T> {
  const r = await $.http.fetch(`http://127.0.0.1:${info.port}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'x-dashcam-token': info.token, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  if (!r.ok) throw new Error(`host answered ${r.status}`)
  return JSON.parse(r.text) as T
}

async function isAlive($: EngineInterface, info: HostInfo): Promise<boolean> {
  try {
    const h = await request<{ ok?: boolean; rev?: number }>($, info, '/health')
    return Boolean(h.ok) && h.rev === HOST_REV
  } catch {
    return false
  }
}

export type HostSpec = { home: string; session: string; priorIds: string[]; project: string; pluginRoot: string }

// The running host of this session, started (detached) when there is none.
export async function ensureHost($: EngineInterface, spec: HostSpec): Promise<HostInfo> {
  if (known && (await isAlive($, known))) return known
  starting ??= (async () => {
    const found = await readInfo($, spec.home, spec.session)
    if (found && (await isAlive($, found))) return (known = found)
    if (found) {
      // Another rev (an update): ask it to go, so the new one gets the profile.
      try {
        await request($, found, '/shutdown', {})
      } catch {}
      for (let i = 0; i < 30 && (await readInfo($, spec.home, spec.session))?.pid === found.pid; i++) await $.clock.sleep(100)
    }
    const argv = (node: string) => [
      node,
      `${spec.pluginRoot}/host/host.mjs`,
      '--session',
      spec.session,
      ...spec.priorIds.flatMap(id => ['--prior', id]),
      '--project',
      spec.project,
      '--detach',
    ]
    for (const node of NODE_CANDIDATES) {
      try {
        const r = await $.process.run(argv(node), { timeoutMs: 5000 })
        $.ui.log(`dashcam host: ${(r.stdout + r.stderr).trim()}`, { to: 'debug' })
        if (r.exitCode !== 0) continue
      } catch {
        continue
      }
      for (let i = 0; i < 50; i++) {
        const info = await readInfo($, spec.home, spec.session)
        if (info && info.pid !== found?.pid && (await isAlive($, info))) return (known = info)
        await $.clock.sleep(100)
      }
    }
    throw new Error('The dashcam browser host could not start. Is Node.js 18 or later installed?')
  })().finally(() => (starting = null))
  return starting
}

// The host if one is running for this session; never starts one.
export async function runningHost($: EngineInterface, home: string, session: string): Promise<HostInfo | null> {
  if (known && (await isAlive($, known))) return known
  const found = await readInfo($, home, session)
  if (found && (await isAlive($, found))) return (known = found)
  known = null
  return null
}

export type CallAnswer = { text?: string; image?: string; error?: string; code?: string | null; live: Live; notice?: { kind: string; path: string } | null }

export async function callTool(
  $: EngineInterface,
  spec: HostSpec,
  body: { tool: string; args: Record<string, unknown>; request: { id: string; text: string }; title: string | null; paused: boolean },
): Promise<CallAnswer> {
  const info = await ensureHost($, spec)
  return request<CallAnswer>($, info, '/call', body)
}

export type Made = { key: string; dir: string; number: string; title: string; result: string; note: string | null; errors: string[]; failed: string[] }
export type Summary = { count: number; failed: number; last: { number: string; title: string; result: 'pass' | 'fail' | 'unclear' | null } } | null

export async function endRequest($: EngineInterface, home: string, session: string, req: { id: string; text: string }) {
  const info = await runningHost($, home, session)
  if (!info) return null
  return request<{ made: Made[]; summary: Summary; live: Live }>($, info, '/request-end', { request: req })
}

export async function liveStatus($: EngineInterface): Promise<Live | undefined> {
  if (!known) return undefined
  try {
    return (await request<{ live: Live }>($, known, '/status')).live
  } catch {
    return undefined
  }
}

export async function heartbeat($: EngineInterface) {
  if (!known) return
  try {
    await request($, known, '/heartbeat')
  } catch {
    known = null
  }
}

export async function shutdownHost($: EngineInterface, home: string, session: string) {
  const info = await runningHost($, home, session)
  known = null
  if (!info) return
  try {
    await request($, info, '/shutdown', {})
  } catch {}
}
