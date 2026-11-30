// Records the sample run: log in, open post #42, add a comment.
//   node recorder/record-demo.mjs
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { record } from './dashcam-recorder.mjs'

const PORT = 5174
const BASE = `http://127.0.0.1:${PORT}`
const root = new URL('..', import.meta.url)
const out = fileURLToPath(new URL('samples/login-comment/', root))

const server = spawn(process.execPath, [fileURLToPath(new URL('examples/demo-app/server.mjs', root)), String(PORT)], {
  stdio: ['ignore', 'pipe', 'inherit'],
})
await new Promise(resolve => server.stdout.once('data', resolve))

try {
  const session = await record({
    out,
    title: 'Log in and add a comment',
    viewport: { width: 1024, height: 640 },
    scenario: async act => {
      await act.goto(`${BASE}/login`)
      await act.pause(400)
      await act.fill('#email', 'yeon@example.com')
      await act.fill('#password', 'hunter2!', { secret: true })
      await act.pause(250)
      await act.click('button[type=submit]', 'Log in')
      await act.waitForURL(`${BASE}/posts/42`)
      await act.page.waitForSelector('#comment')
      await act.pause(600)
      await act.click('#comment', 'Comment box')
      await act.fill('#comment', 'Nice post! Trying this in the desktop app.')
      await act.pause(250)
      await act.click('#comment-form button', 'Add comment')
      await act.pause(1500)
    },
  })
  const counts = ['actions', 'console', 'errors', 'network', 'navigations', 'snapshots', 'metrics']
    .map(k => `${k}=${session[k].length}`)
    .join(' ')
  console.log(`recorded ${session.duration}s to ${out}\n${counts}`)
} finally {
  server.kill()
}
