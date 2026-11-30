import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

// dashcam: a band above the prompt whose Player button opens the web player
// (server/server.mjs + player/) in an app window; the player is where
// recordings are browsed and replayed. The player server is started on
// demand and lives while this module is loaded.

const PORT = 47121
const BASE = `http://127.0.0.1:${PORT}`
// What the person sees in the address bar.
const PUBLIC = `http://dashcam.localhost:${PORT}`
// Must match REV in server/server.mjs; a server left running with another rev is replaced.
const SERVER_REV = 4
const NODE_CANDIDATES = ['node', '/usr/local/bin/node', '/opt/homebrew/bin/node']
// Panes earlier versions opened; closed on load so none is left behind.
const RETIRED_PANES = ['dashcam', 'dashcam-mini']

type Recording = { key: string; startedAt: number }

// Turned off for this session only: no band (and, once it exists, no recording). Kept across a resume.
const isOffAtom = atom({ plugin: 'dashcam', key: 'isOff' } as const, false)
const OFF_HINT = 'dashcam is off for this session. Run /dashcam to turn it back on.'

// Module-level state; a reload starts it over.
let roots: string[] = []
let isServerStarting = false

// Newest first, keyed like server/server.mjs: the folder name, or
// "<name>-<root number>" when an earlier root already has that name.
async function loadRecordings($: EngineInterface): Promise<Recording[]> {
  const found: Recording[] = []
  const seen = new Set<string>()
  for (const [i, root] of roots.entries()) {
    if (!(await $.fs.exists(root))) continue
    const names = (await $.fs.list(root)).map(x => x.name).filter(n => !n.startsWith('.'))
    for (const name of names) {
      try {
        const session = JSON.parse(await $.fs.read(`${root}/${name}/session.json`)) as { startedAt?: number }
        found.push({ key: seen.has(name) ? `${name}-${i + 1}` : name, startedAt: session.startedAt ?? 0 })
      } catch {}
    }
    for (const name of names) seen.add(name)
  }
  return found.sort((a, b) => b.startedAt - a.startedAt)
}

// ---------- player server ----------
async function health($: EngineInterface): Promise<boolean> {
  try {
    const r = await $.http.fetch(`${BASE}/api/health`)
    return r.ok
  } catch {
    return false
  }
}

async function staleServerPid($: EngineInterface): Promise<number | null> {
  try {
    const r = await $.http.fetch(`${BASE}/api/health`)
    const h = JSON.parse(r.text) as { rev?: number; pid?: number }
    return h.rev === SERVER_REV ? null : (h.pid ?? null)
  } catch {
    return null
  }
}

async function startServer($: EngineInterface): Promise<boolean> {
  const stale = await staleServerPid($)
  if (stale) {
    try {
      await $.process.run(['kill', String(stale)], { timeoutMs: 3000 })
    } catch {}
    for (let i = 0; i < 20 && (await health($)); i++) await $.clock.sleep(100)
  }
  if (await health($)) return true
  if (isServerStarting) return false
  isServerStarting = true
  try {
    const argv = (node: string) => [node, `${$.plugin.root}/server/server.mjs`, '--port', String(PORT), ...roots.flatMap(r => ['--dir', r])]
    for (const node of NODE_CANDIDATES) {
      let started = false
      void (async () => {
        try {
          for await (const { text } of $.process.spawn({ argv: argv(node) })) {
            if (text.includes('dashcam player on')) started = true
            $.ui.log(`dashcam server: ${text.trim()}`, { to: 'debug' })
          }
        } catch {
          // This candidate could not start; the loop below tries the next.
        }
      })()
      for (let i = 0; i < 20 && !started; i++) {
        await $.clock.sleep(100)
        if (await health($)) started = true
      }
      if (started) return true
    }
    return false
  } finally {
    isServerStarting = false
  }
}

// The player opens as an app window (no address bar, no tabs) in the first
// Chromium browser found; without one, a normal browser tab.
const APP_BROWSERS_MAC = ['Google Chrome', 'Microsoft Edge', 'Brave Browser', 'Chromium']
const APP_BROWSERS_WIN = ['msedge', 'chrome']

// macOS: the name of the frontmost app, read from Launch Services (no permission needed).
async function frontApp($: EngineInterface): Promise<string | null> {
  try {
    const asn = (await $.process.run(['lsappinfo', 'front'], { timeoutMs: 2000 })).stdout.trim()
    const info = (await $.process.run(['lsappinfo', 'info', '-only', 'name', asn], { timeoutMs: 2000 })).stdout
    return /"LSDisplayName"="([^"]*)"|^"([^"]*)"/m.exec(info)?.slice(1).find(Boolean) ?? null
  } catch {
    return null
  }
}

async function openInBrowser($: EngineInterface, url: string) {
  const app = [`--app=${url}`, '--window-size=1440,900']
  // macOS: `open -n` hands the window to the running browser through a
  // short-lived second instance, which leaves the browser where it was: the
  // window opens behind. So the browser is brought forward first (`open -a`,
  // which also fails when it is not installed) and the window is opened once
  // it is in front, landing on top from the start.
  for (const name of APP_BROWSERS_MAC) {
    try {
      if ((await $.process.run(['open', '-a', name], { timeoutMs: 5000 })).exitCode !== 0) continue
      for (let i = 0; i < 30 && (await frontApp($)) !== name; i++) await $.clock.sleep(50)
      if ((await $.process.run(['open', '-na', name, '--args', ...app], { timeoutMs: 5000 })).exitCode === 0) return true
    } catch {}
  }
  const attempts = [
    ...APP_BROWSERS_WIN.map(exe => ['cmd', '/c', 'start', '', exe, ...app]),
    ['open', url],
    ['xdg-open', url],
    ['cmd', '/c', 'start', '', url],
  ]
  for (const argv of attempts) {
    try {
      const r = await $.process.run(argv, { timeoutMs: 5000 })
      if (r.exitCode === 0) return true
    } catch {}
  }
  return false
}

// How many player windows this session has open, as the server counts their event streams.
async function playersOf($: EngineInterface, session: string): Promise<number> {
  try {
    const r = await $.http.fetch(`${BASE}/api/state?session=${encodeURIComponent(session)}`)
    return (JSON.parse(r.text) as { players?: number }).players ?? 0
  } catch {
    return 0
  }
}

// One player window per session. None open: open one on the newest recording
// (or the start page when there is none) and bring it to the front. One open:
// leave it and say so.
async function openPlayer($: EngineInterface) {
  if (!(await startServer($))) {
    $.ui.toast('Could not start the player server (is Node installed?)')
    return
  }
  const session = await $.session.id()
  if ((await playersOf($, session)) > 0) {
    // Raising that window would need OS automation permissions, so say where it is instead.
    $.ui.toast('The player for this session is already open.')
    return
  }
  const [newest] = await loadRecordings($)
  const url = `${PUBLIC}/${newest ? encodeURIComponent(newest.key) : ''}?session=${encodeURIComponent(session)}`
  if (!(await openInBrowser($, url))) $.ui.toast(`Open ${url} in your browser`)
}

// ---------- hooks ----------
export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    roots = [`${e.cwd}/.dashcam/recordings`, `${$.plugin.root}/samples`]
    await $.command.register({ name: 'dashcam', description: 'Show the dashcam band in this session; /dashcam off hides it' })
    $.ui.status(undefined)
    for (const id of RETIRED_PANES) {
      try {
        await $.ui.close({ id })
      } catch {}
    }
    return next(e)
  })

  on('command.run', { command: 'dashcam' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    if (arg === 'off') {
      await update($, isOffAtom, () => true)
      return { text: OFF_HINT }
    }
    if (arg === '' || arg === 'on') {
      await update($, isOffAtom, () => false)
      return { text: 'dashcam is on for this session.' }
    }
    return { text: `Unknown option "${arg}". Use /dashcam or /dashcam off.` }
  })

  // TEMP demo: the band above the prompt. The numbers are placeholders until the recorder reports real ones.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || (await read($, isOffAtom))) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    return (
      <Box flexDirection="row" gap={1} flexWrap="wrap">
        <Text>
          <Text color="red" bold>● dashcam REC </Text>
          <Text dimColor>0:42 · 5 clicks · 12 requests · </Text>
          <Text color="red">1 error</Text>
        </Text>
        <Button key="player" hotkey="o" onPress={() => openPlayer($)}>
          Player
        </Button>
        <Button
          key="off"
          hotkey="x"
          onPress={async () => {
            await update($, isOffAtom, () => true)
            $.ui.toast(OFF_HINT)
          }}
        >
          Off
        </Button>
      </Box>
    )
  })
}
