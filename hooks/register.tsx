import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'
import { message, toLang } from './messages'
import type { Lang, MessageKey } from './messages'
import type { DashcamLiveRecording, DashcamRecordingLabel, DashcamSessionSummary } from '../types'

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
// This session's recordings so far, read from disk at session start; the recorder updates it after each one.
const summaryAtom = atom({ plugin: 'dashcam', key: 'summary' } as const, null as DashcamSessionSummary)
// The recording in progress; set and updated by the recorder.
const liveAtom = atom({ plugin: 'dashcam', key: 'live' } as const, null as DashcamLiveRecording)

// Module-level state; a reload starts it over.
let project = ''
let isServerStarting = false

// ---------- shared settings ----------
// ~/.dashcam/settings.json, the file the player edits, read again at most
// every few seconds (or at once with `fresh`). The band reads the UI
// language ("system" follows the shell's locale) and the recording trigger.
const SETTINGS_TTL_MS = 3000
let shell: { home: string; locale: string } | null = null
let settings: { values: Record<string, unknown>; readAt: number } | null = null

async function shellEnv($: EngineInterface) {
  if (shell) return shell
  try {
    const r = await $.process.run(['sh', '-c', 'printf "%s\n%s" "$HOME" "${LC_ALL:-${LC_MESSAGES:-$LANG}}"'], { timeoutMs: 2000 })
    const [home = '', envLocale = ''] = r.stdout.split('\n')
    shell = { home, locale: envLocale || (await macLanguage($)) }
  } catch {
    // No POSIX shell (Windows): the settings file can't be found, so defaults.
    shell = { home: '', locale: '' }
  }
  return shell
}

// Apps started from the Dock or Finder get no LANG, so on macOS the first of
// the person's preferred languages stands in (read only, e.g. "ko-KR").
async function macLanguage($: EngineInterface): Promise<string> {
  try {
    const r = await $.process.run(['defaults', 'read', '-g', 'AppleLanguages'], { timeoutMs: 2000 })
    return /"?([A-Za-z]{2,3}(?:[-_][A-Za-z0-9]+)*)"?/.exec(r.stdout.replace(/^\s*\(/, ''))?.[1] ?? ''
  } catch {
    return ''
  }
}

async function readSettings($: EngineInterface, fresh = false): Promise<Record<string, unknown>> {
  const now = await $.clock.now()
  if (!fresh && settings && now - settings.readAt < SETTINGS_TTL_MS) return settings.values
  const { home } = await shellEnv($)
  let values: Record<string, unknown> = {}
  try {
    values = JSON.parse(await $.fs.read(`${home}/.dashcam/settings.json`)) as Record<string, unknown>
  } catch {}
  settings = { values, readAt: now }
  return values
}

async function lang($: EngineInterface, fresh = false): Promise<Lang> {
  const setting = (await readSettings($, fresh))['player.language']
  return typeof setting === 'string' && setting !== 'system' ? toLang(setting) : toLang((await shellEnv($)).locale)
}

const msg = async ($: EngineInterface, key: MessageKey, vars?: Record<string, string | number>) => message(await lang($), key, vars)

// ---------- this session's recordings ----------
// "01-2" from the request and scenario numbers, else the folder's own prefix.
function recordingLabel(folder: string, r: { title?: string; source?: { request?: { index?: number }; scenario?: { index?: number; title?: string; result?: string } } }): DashcamRecordingLabel {
  const request = r.source?.request?.index
  const scenario = r.source?.scenario?.index
  const result = r.source?.scenario?.result
  return {
    number: request && scenario ? `${String(request).padStart(2, '0')}-${scenario}` : (folder.split('_')[0] ?? folder),
    title: r.source?.scenario?.title ?? r.title ?? folder,
    result: result === 'pass' || result === 'fail' || result === 'unclear' ? result : null,
  }
}

// Finds this session's folder in the project's recordings (session.json
// lists every id the session has had) and sums up its recordings. Recordings
// in a folder chosen in the settings are counted by the recorder as they are
// made; this scan covers a resumed session's earlier ones in the project.
async function scanSummary($: EngineInterface, sessionId: string): Promise<DashcamSessionSummary> {
  const root = `${project}/.dashcam/recordings`
  try {
    if (!(await $.fs.exists(root))) return null
    for (const entry of await $.fs.list(root)) {
      if (entry.kind !== 'dir' || entry.name.startsWith('.')) continue
      const folder = `${root}/${entry.name}`
      let ids: unknown
      try {
        ids = (JSON.parse(await $.fs.read(`${folder}/session.json`)) as { ids?: unknown }).ids
      } catch {
        continue
      }
      if (!Array.isArray(ids) || !ids.includes(sessionId)) continue
      const names = (await $.fs.list(folder)).filter(x => x.kind === 'dir' && !x.name.startsWith('.')).map(x => x.name).sort()
      let count = 0
      let failed = 0
      let last: DashcamRecordingLabel | null = null
      for (const name of names) {
        try {
          const label = recordingLabel(name, JSON.parse(await $.fs.read(`${folder}/${name}/recording.json`)))
          count++
          if (label.result === 'fail') failed++
          last = label
        } catch {}
      }
      return last ? { count, failed, last } : null
    }
  } catch {}
  return null
}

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
    await update($, summaryAtom, () => null)
    await update($, liveAtom, () => null)
    void scanSummary($, await $.session.id()).then(summary => update($, summaryAtom, () => summary))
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
    const live = await read($, liveAtom)
    const summary = await read($, summaryAtom)
    const l = await lang($)
    const m = (key: MessageKey, vars?: Record<string, string | number>) => message(l, key, vars)
    const plural = (key: 'band.count' | 'band.errors', n: number) => m(n === 1 ? `${key}.one` : `${key}.other`, { n })
    const { Box, Text, Button } = $.ui.resolve(e)
    const mark = (result: DashcamRecordingLabel['result']) =>
      result === 'pass' ? <Text color="green">✓</Text> : result === 'fail' ? <Text color="red">✗</Text> : <Text dimColor>?</Text>

    let status
    if (isPaused) {
      // Paused wins: nothing is recorded, whatever Claude does.
      status = (
        <Text>
          <Text color="yellow" bold>{`⏸ ${m('band.paused')}`}</Text>
          <Text dimColor>{` · ${m('band.pausedNote')}`}</Text>
        </Text>
      )
    } else if (live) {
      const seconds = Math.max(0, Math.floor(((await $.clock.now()) - live.startedAt) / 1000))
      const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
      status = (
        <Text>
          <Text color="red" bold>{`● ${m('band.rec')}`}</Text>
          <Text dimColor>{` · ${m('band.live', { number: live.number, title: live.title, time, clicks: live.clicks, requests: live.requests })}`}</Text>
          {live.errors > 0 ? <Text color="red">{` · ${plural('band.errors', live.errors)}`}</Text> : null}
        </Text>
      )
    } else if (summary) {
      status = (
        <Text>
          <Text color="green">● </Text>
          <Text bold>{m('band.ready')}</Text>
          <Text dimColor>{` · ${m('band.last', { number: summary.last.number, title: summary.last.title })} `}</Text>
          {mark(summary.last.result)}
          <Text dimColor>{` · ${plural('band.count', summary.count)}`}</Text>
          {summary.failed > 0 ? <Text color="red">{` ${m('band.failed', { n: summary.failed })}`}</Text> : null}
        </Text>
      )
    } else {
      // Before the first recording: how to start one.
      const isAuto = (await readSettings($))['recording.trigger'] === 'ui-changes'
      status = (
        <Text>
          <Text color="green">● </Text>
          <Text bold>{m('band.ready')}</Text>
          <Text dimColor>{` · ${m(isAuto ? 'band.hint.auto' : 'band.hint.asked')}`}</Text>
        </Text>
      )
    }

    return (
      <Box flexDirection="row" gap={1} flexWrap="wrap">
        {status}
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
