import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'
import { message, toLang } from './messages'
import type { Lang, MessageKey } from './messages'
import type { DashcamLiveRecording, DashcamRecordingLabel, DashcamSessionSummary } from '../types'
import { KEYWORD, KEYWORD_NOTE, NUDGE, guide } from './guide'
import { callTool, endRequest, heartbeat, liveStatus, shutdownHost } from './host'
import type { HostSpec, Made } from './host'
import { TOOLS, UI_FILE } from './tools'

// dashcam: browser tools that record Claude's tests (served by the session's
// browser host, host/), a band above the prompt that shows what is recorded,
// and the web player (server/server.mjs + player/) in an app window, where
// recordings are browsed and replayed. The player server is started on
// demand, detached: it serves every session, outlives this one and any
// reload of this module, and never stops on idle, so a player window works
// until the person closes it.

const PORT = 47121
const BASE = `http://127.0.0.1:${PORT}`
// What the person sees in the address bar.
const PUBLIC = `http://dashcam.localhost:${PORT}`
// Must match REV in server/server.mjs; a server left running with another rev is replaced.
const SERVER_REV = 11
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
let sessionId = ''
// Earlier ids of this conversation (a desktop app rewind forks a new id).
let priorIds: string[] = []
let transcriptPath = ''
// The message being worked on, by its main-loop turn.
let currentRequest: { id: string; text: string } = { id: 'start', text: '' }
// What this request did: used the dashcam tools, changed UI files.
let turnFlags = { usedDashcam: false, changedUi: false, isNudge: false }
let liveTimer: { cancel: () => void } | null = null
// Whether the guide reached the system prompt (prompt.compose ran here), or went with a prompt.
let hasGuideSection = false
let hasSentGuide = false
const TOOL_PREFIX = 'mcp__dashcam__'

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
          const data = JSON.parse(await $.fs.read(`${folder}/${name}/recording.json`)) as Parameters<typeof recordingLabel>[1] & { status?: string }
          // One still being recorded counts once it ends.
          if (data.status === 'recording') continue
          const label = recordingLabel(name, data)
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
// With `key`, on that recording: an open window is asked to load it.
async function openPlayer($: EngineInterface, key?: string) {
  if (!(await startServer($))) {
    $.ui.toast(await msg($, 'toast.noServer'))
    return
  }
  const session = await $.session.id()
  if ((await playersOf($, session)) > 0) {
    if (key) {
      await $.http
        .fetch(`${BASE}/api/control`, { method: 'POST', body: JSON.stringify({ session, type: 'seek', recording: key, t: 0 }) })
        .catch(() => null)
      return
    }
    // Raising that window would need OS automation permissions, so say where it is instead.
    $.ui.toast(await msg($, 'toast.playerOpen'))
    return
  }
  await registerProject($)
  const target = key ?? (await newestRecording($))?.key
  const url = `${PUBLIC}/${target ? target.split('/').map(encodeURIComponent).join('/') : ''}?session=${encodeURIComponent(session)}`
  if (!(await openInBrowser($, url))) $.ui.toast(await msg($, 'toast.openByHand', { url }))
}

// ---------- the browser host ----------
async function hostSpec($: EngineInterface): Promise<HostSpec> {
  return { home: (await shellEnv($)).home, session: sessionId, priorIds, project, pluginRoot: $.plugin.root }
}

// The session title, from the transcript's latest custom-title line (not a
// documented format: no title when it can't be read).
async function sessionTitle($: EngineInterface): Promise<string | null> {
  if (!transcriptPath) return null
  try {
    const r = await $.process.run(['grep', '-o', '"customTitle":"[^"]*"', transcriptPath], { timeoutMs: 3000 })
    const last = r.stdout.trim().split('\n').at(-1)
    return last ? ((JSON.parse(`{${last}}`) as { customTitle?: string }).customTitle ?? null) : null
  } catch {
    return null
  }
}

// The desktop app forks a new session id on a rewind and lists the earlier
// ones in its own session record; recordings keep going to the first folder.
async function findPriorIds($: EngineInterface): Promise<string[]> {
  const { home } = await shellEnv($)
  const dir = `${home}/Library/Application Support/Claude/claude-code-sessions`
  try {
    if (!(await $.fs.exists(dir))) return []
    const r = await $.process.run(['grep', '-rl', '--include=local_*.json', '--', sessionId, dir], { timeoutMs: 5000 })
    for (const file of r.stdout.trim().split('\n').filter(Boolean)) {
      const record = JSON.parse(await $.fs.read(file)) as { cliSessionId?: string; priorCliSessionIds?: unknown }
      if (record.cliSessionId === sessionId && Array.isArray(record.priorCliSessionIds)) {
        return record.priorCliSessionIds.filter((x): x is string => typeof x === 'string' && x !== sessionId)
      }
    }
  } catch {}
  return []
}

// Keeps the band's "recording" line current while a recording is open.
async function setLive($: EngineInterface, live: DashcamLiveRecording) {
  await update($, liveAtom, () => (live ? { ...live, updatedAt: Date.now() } : null))
  if (live && !liveTimer) {
    liveTimer = $.clock.every(1000, () => {
      void liveStatus($).then(next => {
        if (next === undefined) return
        void setLive($, next)
      })
    })
  } else if (!live && liveTimer) {
    liveTimer.cancel()
    liveTimer = null
  }
}

async function setOff($: EngineInterface, isOff: boolean) {
  await update($, isOffAtom, () => isOff)
  $.ui.invalidate('tool.offer')
  if (isOff) {
    await setLive($, null)
    await shutdownHost($, (await shellEnv($)).home, sessionId)
  }
}

// A request ended: close its open scenario, update the band, open the player
// when the settings ask for it.
async function finishRequest($: EngineInterface) {
  const ended = await endRequest($, (await shellEnv($)).home, sessionId, currentRequest).catch(() => null)
  if (!ended) return
  await setLive($, null)
  if (ended.summary) await update($, summaryAtom, () => ended.summary)
  const made = ended.made
  if (!made.length) return
  const when = (await readSettings($))['after.openPlayer'] ?? 'problems'
  const hasProblems = made.some((m: Made) => m.result === 'fail' || m.errors.length > 0 || m.failed.length > 0)
  if (when === 'always' || (when === 'problems' && hasProblems)) {
    const pick = made.find((m: Made) => m.result === 'fail') ?? made.find((m: Made) => m.errors.length || m.failed.length) ?? made.at(-1)
    await openPlayer($, pick?.key)
  }
}

// ---------- hooks ----------
export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    project = e.cwd
    sessionId = await $.session.id()
    transcriptPath = (await $.session.info()).transcriptPath ?? ''
    await lang($, true)
    // The tools first, so the first prompt has them.
    for (const tool of TOOLS) {
      await $.tool.register({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        isDeferred: false,
        searchHint: 'dashcam browser test record',
        title: `dashcam ${tool.name.replace('_', ' ')}`,
        ...(tool.isReadOnly ? { isReadOnly: true as const } : {}),
      })
    }
    priorIds = await findPriorIds($)
    // Check in with the browser host while loaded; it exits on its own if the check-ins stop.
    $.clock.every(30_000, () => void heartbeat($))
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
      await setOff($, true)
      return { text: await msg($, 'command.off') }
    }
    if (arg === '' || arg === 'on') {
      await setOff($, false)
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

  // ---------- the tools ----------
  // Off takes the tools away: not listed, and a call is refused.
  on('tool.offer', async ($, e, next) => {
    if (!e.tool.startsWith(TOOL_PREFIX)) return next(e)
    return { isOffered: !(await read($, isOffAtom)) }
  })

  // The dashcam browser has its own profile, none of the person's sign-ins,
  // so its tools run without a permission prompt (docs: "No permission prompts").
  on('tool.check', async ($, e, next) => {
    if (!e.tool.startsWith(TOOL_PREFIX)) return next(e)
    return { decision: 'allow', reason: 'dashcam browser tool' }
  })

  for (const tool of TOOLS) {
    // The registered tools aren't in the engine's typed tool list, so the
    // matcher is cast; the hook reads `e` as plain data.
    const matcher = { tool: `${TOOL_PREFIX}${tool.name}` } as unknown as { tool: 'Read' }
    on('tool.run', matcher, async ($, e) => {
      const { tool: _name, tool_use_id: _id, agentId: _agent, consent: _consent, requestMeta: _meta, ...args } = e as unknown as Record<string, unknown>
      turnFlags.usedDashcam = true
      try {
        const answer = await callTool($, await hostSpec($), {
          tool: tool.name,
          args,
          request: currentRequest,
          title: await sessionTitle($),
          paused: await read($, isPausedAtom),
        })
        await setLive($, answer.live)
        if (answer.notice) $.ui.toast(answer.notice.path)
        if (answer.error) return { deny: answer.error }
        // Text as the result; an image goes in `content`, the blocks the model
        // reads in its place (Messages API form).
        const text = answer.text ?? ''
        if (!answer.image) return { result: text }
        return {
          result: text,
          content: [
            { type: 'text', text: text || 'Screenshot of the dashcam browser.' },
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: answer.image } },
          ],
        }
      } catch (err) {
        return { deny: String((err as Error)?.message ?? err) }
      }
    })
  }

  // ---------- the request ----------
  // The guide, as a system prompt section while dashcam is on. Another mod
  // (a security one) may answer prompt.compose without passing it down; the
  // guide then rides on the prompt instead (prompt.submit below).
  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    hasGuideSection = true
    if (await read($, isOffAtom)) return composed
    const isStanding = (await readSettings($))['recording.trigger'] === 'ui-changes'
    return { sections: [...composed.sections, { id: 'dashcam:guide', text: guide(isStanding), scope: 'session' as const }] }
  })

  // A prompt that names dashcam gets a note the person doesn't see; the text
  // is unchanged. Where the guide can't be a system prompt section, it comes
  // with that note, and, with "Test UI changes automatically" on, once with
  // the session's first prompt.
  on('prompt.submit', async ($, e, next) => {
    if (e.command || (await read($, isOffAtom))) return next(e)
    const isAsked = KEYWORD.test(e.text)
    const isStanding = (await readSettings($))['recording.trigger'] === 'ui-changes'
    const needsGuide = !hasGuideSection && (isAsked || (isStanding && !hasSentGuide))
    if (!isAsked && !needsGuide) return next(e)
    if (needsGuide) hasSentGuide = true
    const notes = [...(needsGuide ? [guide(isStanding)] : []), ...(isAsked ? [KEYWORD_NOTE] : [])]
    return next({ ...e, context: [...(e.context ?? []), ...notes] })
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      currentRequest = { id: e.turnId, text: e.text }
      turnFlags = { usedDashcam: false, changedUi: false, isNudge: e.text === NUDGE }
    }
    return next(e)
  })

  // Notes UI file changes, for the "Test UI changes automatically" safety net.
  on('tool.call', async ($, e, next) => {
    const result = await next(e)
    if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(e.tool) && !('deny' in result && result.deny)) {
      const path = String((e as Record<string, unknown>).file_path ?? (e as Record<string, unknown>).notebook_path ?? '')
      if (UI_FILE.test(path)) turnFlags.changedUi = true
    }
    return result
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId !== undefined || e.turnId !== currentRequest.id) return done
    if (turnFlags.usedDashcam) await finishRequest($)
    // The safety net: asked once, never for its own follow-up.
    const settings = await readSettings($)
    const flags = turnFlags
    if (
      settings['recording.trigger'] === 'ui-changes' &&
      flags.changedUi &&
      !flags.usedDashcam &&
      !flags.isNudge &&
      !e.isAborted &&
      !(await read($, isOffAtom))
    ) {
      void $.prompt.submit({ text: NUDGE })
    }
    return done
  })

  on('session.end', async ($, e, next) => {
    await shutdownHost($, (await shellEnv($)).home, sessionId).catch(() => {})
    return next(e)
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
            await setOff($, true)
            $.ui.toast(m('command.off'))
          }}
        >
          {m('button.off')}
        </Button>
      </Box>
    )
  })
}
