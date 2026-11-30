// Records a tour of the playground: console, errors, every request outcome,
// storage, DOM, navigation, performance.
//   node recorder/record-playground.mjs
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { record } from './dashcam-recorder.mjs'

const PORT = 5175
const BASE = `http://127.0.0.1:${PORT}`
const root = new URL('..', import.meta.url)
const out = fileURLToPath(new URL('samples/playground-tour/', root))

const server = spawn(process.execPath, [fileURLToPath(new URL('examples/playground/server.mjs', root)), String(PORT)], {
  stdio: ['ignore', 'pipe', 'inherit'],
})
await new Promise(resolve => server.stdout.once('data', resolve))

const STEPS = [
  ['#log-levels', 'All levels'],
  ['#log-object', 'Object'],
  ['#net-ok', 'GET 200'],
  ['#net-post-json', 'POST JSON'],
  ['#net-404', '404'],
  ['#net-500', '500'],
  ['#net-slow', 'Slow 2s', 2200],
  ['#net-abort', 'Abort after 500ms', 700],
  ['#net-refused', 'Connection refused'],
  ['#net-cors', 'CORS blocked'],
  ['#net-html', 'HTML instead of JSON'],
  ['#err-type', 'TypeError'],
  ['#err-promise', 'Unhandled rejection'],
  ['#err-img', 'Broken image'],
  ['#st-local', 'localStorage set'],
  ['#net-login', 'Log in (sets cookie)'],
  ['#dom-add-many', 'Add 300 items'],
  ['#perf-block', 'Block main thread 600ms', 800],
  ['#perf-memory', 'Allocate ~30MB', 800],
  ['#nav-settings', 'pushState /settings'],
]

try {
  const session = await record({
    out,
    title: 'Playground tour',
    viewport: { width: 1280, height: 760 },
    scenario: async act => {
      await act.goto(`${BASE}/`)
      await act.pause(400)
      for (const [selector, label, wait = 350] of STEPS) {
        await act.click(selector, label)
        await act.pause(wait)
      }
      await act.fill('#email', 'tester@example.com')
      await act.fill('#password', 'not-a-real-password', { secret: true })
      await act.click('#form-submit', 'Sign in')
      await act.pause(500)
      await act.click('#nav-page2', 'Full load /page2')
      await act.waitForURL(`${BASE}/page2`)
      await act.pause(800)
    },
  })
  const counts = ['actions', 'console', 'errors', 'network', 'navigations', 'snapshots', 'metrics']
    .map(k => `${k}=${session[k].length}`)
    .join(' ')
  console.log(`recorded ${session.duration}s to ${out}\n${counts}\nresult=${JSON.stringify(session.result)}`)
} finally {
  server.kill()
}
