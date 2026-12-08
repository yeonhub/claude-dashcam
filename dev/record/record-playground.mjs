// Records the playground sample session: one tour through console, errors,
// every request outcome, storage, DOM, navigation and performance.
//   node dev/record/record-playground.mjs
import { openSession } from './dashcam-recorder.mjs'
import { BASE, SAMPLES, describe, withTestApp } from './test-app.mjs'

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

await withTestApp(async () => {
  const session = await openSession({
    root: SAMPLES,
    title: 'Playground tour',
    claudeSession: 'sample02-3b8f-4d61-a2c7-5e9a0b4f7d13',
    project: '~/projects/playground',
    date: '2026-12-08',
    viewport: { width: 1280, height: 760 },
  })
  try {
    session.request('With dashcam, click through every button in the playground')
    const act = await session.startScenario({ title: 'Playground tour' })
    await act.goto(`${BASE}/`)
    await act.pause(400)
    for (const [selector, label, wait = 300] of STEPS) {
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
    console.log(describe(await session.endScenario({ result: 'pass' })))
  } finally {
    await session.close()
  }
})
