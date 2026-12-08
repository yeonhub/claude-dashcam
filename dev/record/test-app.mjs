// Starts dev/test-app for a recording script and stops it afterwards.
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const PORT = 5175
export const BASE = `http://127.0.0.1:${PORT}`
export const REPO = new URL('../../', import.meta.url)
export const SAMPLES = fileURLToPath(new URL('samples/', REPO))

export async function withTestApp(run) {
  const server = spawn(process.execPath, [fileURLToPath(new URL('dev/test-app/server.mjs', REPO)), String(PORT)], {
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  await new Promise(resolve => server.stdout.once('data', resolve))
  try {
    return await run()
  } finally {
    server.kill()
  }
}

// One line per recording, for the console.
export const describe = ({ dir, recording: r, video }) =>
  `${dir}\n  ${r.duration}s ${video.format} ${video.frames} frames, lag median ${video.lagMs.median} ms max ${video.lagMs.max} ms\n  ` +
  ['actions', 'console', 'errors', 'network', 'navigations', 'snapshots', 'metrics'].map(k => `${k}=${r[k].length}`).join(' ')
