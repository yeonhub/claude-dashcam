import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'
import { message, toLang } from './messages'
import type { Lang, MessageKey } from './messages'

// dashcam: a band above the prompt whose Player button opens the web player
// (server/server.mjs + player/) in an app window; the player is where
// recordings are browsed and replayed. The player server is started on
// demand, detached: it serves every session, outlives this one and any
// reload of this module, and never stops on idle, so a player window works
// until the person closes it.

const PORT = 47121
const BASE = `http://127.0.0.1:${PORT}`
// What the person sees in the address bar.
const PUBLIC = `http://dashcam.localhost:${PORT}`
// Must match REV in server/server.mjs; a server left running with another rev is replaced.
const SERVER_REV = 10
const NODE_CANDIDATES = ['node', '/usr/local/bin/node', '/opt/homebrew/bin/node']
// Panes earlier versions opened; closed on load so none is left behind.
const RETIRED_PANES = ['dashcam', 'dashcam-mini']

type Recording = { key: string; startedAt: number; session: { project: string | null } }

// Turned off for this session only: no band (and, once it exists, no recording). Kept across a resume.
const isOffAtom = atom({ plugin: 'dashcam', key: 'isOff' } as const, false)
// Paused for this session: the band stays, recording holds until Resume. Kept across a resume.
const isPausedAtom = atom({ plugin: 'dashcam', key: 'isPaused' } as const, false)

// Module-level state; a reload starts it over.
let project = ''
let isServerStarting = false

// ---------- language ----------
// The UI language comes from the shared settings (`player.language`), the same
// file the player edits. "system" follows the shell's locale here.
const LANGUAGE_TTL_MS = 3000
let shell: { home: string; locale: string } | null = null
let language: { value: Lang; readAt: number } | null = null

async function shellEnv($: EngineInterface) {
  if (shell) return shell
  try {
    const r = await $.process.run(['sh', '-c', 'printf "%s\n%s" "$HOME" "${LC_ALL:-${LC_MESSAGES:-$LANG}}"'], { timeoutMs: 2000 })
    const [home = '', locale = ''] = r.stdout.split('\n')
    shell = { home, locale }
  } catch {
    // No POSIX shell (Windows): the settings file can't be found, so English.
    shell = { home: '', locale: '' }
  }
  return shell
}

// Read again at most every few seconds, or at once with `fresh`.
async function lang($: EngineInterface, fresh = false): Promise<Lang> {
  const now = await $.clock.now()
  if (!fresh && language && now - language.readAt < LANGUAGE_TTL_MS) return language.value
  const { home, locale } = await shellEnv($)
  let setting = 'system'
  try {
    const values = JSON.parse(await $.fs.read(`${home}/.dashcam/settings.json`)) as Record<string, unknown>
    if (typeof values['player.language'] === 'string') setting = values['player.language']
  } catch {}
  language = { value: setting === 'system' ? toLang(locale) : toLang(setting), readAt: now }
  return language.value
}

const msg = async ($: EngineInterface, key: MessageKey, vars?: Record<string, string | number>) => message(await lang($), key, vars)

// The recording a new player window opens on: the newest of this project,
// else the newest anywhere (the samples, before the first recording).
async function newestRecording($: EngineInterface): Promise<Recording | null> {
  try {
    const { recordings } = JSON.parse((await $.http.fetch(`${BASE}/api/recordings`)).text) as { recordings: Recording[] }
    const newest = (list: Recording[]) => list.reduce<Recording | null>((a, b) => (!a || b.startedAt > a.startedAt ? b : a), null)
    return newest(recordings.filter(r => r.session.project === project)) ?? newest(recordings)
  } catch {
    return null
  }
}

// Adds this project to ~/.dashcam/projects.json through the server, so every
// player, whichever session opened it, lists its recordings.
async function registerProject($: EngineInterface) {
  try {
    await $.http.fetch(`${BASE}/api/projects`, {
      method: 'POST',
      body: JSON.stringify({ project, folder: `${project}/.dashcam/recordings` }),
    })
  } catch {}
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

// Starts the shared server if none answers, or replaces one of another rev.
// The server detaches itself (--detach), so `run` returns at once and the
// server is not this module's child: unloading the module or ending the
// session leaves it running. Open player windows reconnect to a replacement.
async function startServer($: EngineInterface): Promise<boolean> {
  const stale = await staleServerPid($)
  if (stale) {
    try {
      await $.process.run(['kill', String(stale)], { timeoutMs: 3000 })
    } catch {
      try {
        await $.process.run(['taskkill', '/PID', String(stale), '/F'], { timeoutMs: 3000 })
      } catch {}
    }
    for (let i = 0; i < 20 && (await health($)); i++) await $.clock.sleep(100)
  }
  if (await health($)) return true
  if (isServerStarting) return false
  isServerStarting = true
  try {
    for (const node of NODE_CANDIDATES) {
      try {
        const r = await $.process.run([node, `${$.plugin.root}/server/server.mjs`, '--port', String(PORT), '--dir', `${$.plugin.root}/samples`, '--detach'], {
          timeoutMs: 5000,
        })
        $.ui.log(`dashcam server: ${(r.stdout + r.stderr).trim()}`, { to: 'debug' })
        if (r.exitCode !== 0) continue
      } catch {
        // This node could not start; try the next.
        continue
      }
      for (let i = 0; i < 30; i++) {
        if (await health($)) return true
        await $.clock.sleep(100)
      }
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
    $.ui.toast(await msg($, 'toast.noServer'))
    return
  }
  const session = await $.session.id()
  if ((await playersOf($, session)) > 0) {
    // Raising that window would need OS automation permissions, so say where it is instead.
    $.ui.toast(await msg($, 'toast.playerOpen'))
    return
  }
  await registerProject($)
  const newest = await newestRecording($)
  const url = `${PUBLIC}/${newest ? newest.key.split('/').map(encodeURIComponent).join('/') : ''}?session=${encodeURIComponent(session)}`
  if (!(await openInBrowser($, url))) $.ui.toast(await msg($, 'toast.openByHand', { url }))
}

// ---------- hooks ----------
export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    project = e.cwd
    await lang($, true)
    await $.command.register({ name: 'dashcam', description: await msg($, 'command.description') })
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
      return { text: await msg($, 'command.off') }
    }
    if (arg === '' || arg === 'on') {
      await update($, isOffAtom, () => false)
      return { text: await msg($, 'command.on') }
    }
    if (arg === 'pause') {
      await update($, isPausedAtom, () => true)
      return { text: await msg($, 'command.paused') }
    }
    if (arg === 'resume') {
      await update($, isPausedAtom, () => false)
      return { text: await msg($, 'command.resumed') }
    }
    return { text: await msg($, 'command.unknown', { arg }) }
  })

  // The dashcam band above the prompt.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || (await read($, isOffAtom))) return next(e)
    const isPaused = await read($, isPausedAtom)
    const l = await lang($)
    const m = (key: MessageKey, vars?: Record<string, string | number>) => message(l, key, vars)
    // TEMP: placeholder numbers until the recorder reports real ones.
    const stats = m('band.stats', { time: '0:42', clicks: 5, requests: 12 })
    const { Box, Text, Button } = $.ui.resolve(e)
    return (
      <Box flexDirection="row" gap={1} flexWrap="wrap">
        {isPaused ? (
          <Text>
            <Text color="yellow" bold>{m('band.paused')}</Text>
            <Text dimColor>{stats}</Text>
          </Text>
        ) : (
          <Text>
            <Text color="red" bold>{m('band.rec')}</Text>
            <Text dimColor>{`${stats} · `}</Text>
            <Text color="red">{m('band.errors', { n: 1 })}</Text>
          </Text>
        )}
        <Button key="pause" onPress={() => update($, isPausedAtom, v => !v)}>
          {m(isPaused ? 'button.resume' : 'button.pause')}
        </Button>
        <Button key="player" onPress={() => openPlayer($)}>
          {m('button.player')}
        </Button>
        <Button
          key="off"
          onPress={async () => {
            await update($, isOffAtom, () => true)
            $.ui.toast(m('command.off'))
          }}
        >
          {m('button.off')}
        </Button>
      </Box>
    )
  })
}
