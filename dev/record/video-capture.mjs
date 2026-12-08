// Captures a page's video without Playwright's recorder, so the browser and
// page can stay open while the video is cut into one file per scenario.
//
//   page under test ──CDP Page.startScreencast──▶ Node ──▶ helper page
//                                                          canvas → MediaRecorder → MP4 chunks ──▶ file
//
// - Frames come from the DevTools screencast (JPEG, sent only when the page
//   changes, each acknowledged so the next one is sent).
// - A helper page in its own browser context draws each frame on a canvas and
//   records the canvas with MediaRecorder. Chrome and Edge encode H.264 into
//   MP4. Where MP4 isn't available (Chromium), it falls back to WebM.
// - The encoder makes a keyframe every second and the recorder is asked for
//   its data every second. Chrome's MP4 is fragmented at keyframes, and each
//   chunk is appended to the file at once, so a run killed mid-way still
//   leaves a playable video up to about a second before the kill. (Without
//   the keyframe interval a still page wrote nothing in 7 s.)
// - Frames reach the canvas a little after the page drew them. That lag is
//   measured per frame and reported, so the recording can set its video offset.
import { open } from 'node:fs/promises'

const MIME_TYPES = [
  ['video/mp4;codecs=avc1', 'mp4'],
  ['video/mp4', 'mp4'],
  ['video/webm;codecs=vp9', 'webm'],
  ['video/webm', 'webm'],
]

const HELPER_HTML = `<!doctype html><title>dashcam capture</title><canvas id="c"></canvas><script>
const canvas = document.getElementById('c')
const ctx = canvas.getContext('2d')
let track = null
let recorder = null
let latest = null
const toBase64 = blob =>
  new Promise(resolve => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
    reader.readAsDataURL(blob)
  })
window.dashcam = {
  // Draws one JPEG frame; returns the wall time it reached the canvas.
  async draw(base64) {
    const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0))
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }))
    if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
      canvas.width = bitmap.width
      canvas.height = bitmap.height
    }
    ctx.drawImage(bitmap, 0, 0)
    latest?.close?.()
    latest = bitmap
    track?.requestFrame()
    return Date.now()
  },
  // Repeats the last frame, so a still page still moves the video's clock.
  hold() {
    if (latest) ctx.drawImage(latest, 0, 0)
    track?.requestFrame()
  },
  start(mimeTypes, bitsPerSecond) {
    const mimeType = mimeTypes.find(t => MediaRecorder.isTypeSupported(t))
    if (!mimeType) throw new Error('MediaRecorder supports none of ' + mimeTypes.join(', '))
    const stream = canvas.captureStream(0)
    track = stream.getVideoTracks()[0]
    recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: bitsPerSecond, videoKeyFrameIntervalDuration: 1000 })
    recorder.ondataavailable = async e => {
      if (e.data.size) await window.dashcamChunk(await toBase64(e.data))
    }
    return new Promise(resolve => {
      recorder.onstart = () => {
        if (latest) ctx.drawImage(latest, 0, 0)
        track.requestFrame()
        resolve({ mimeType, startedAt: Date.now() })
      }
      recorder.start(1000)
    })
  },
  // Asks for the data recorded so far.
  flush() {
    if (recorder?.state === 'recording') recorder.requestData()
  },
  stop() {
    return new Promise(resolve => {
      if (!recorder || recorder.state === 'inactive') return resolve(Date.now())
      this.hold()
      recorder.onstop = () => setTimeout(() => resolve(Date.now()), 50)
      recorder.stop()
      track = null
    })
  },
}
</script>`

export async function startVideoCapture({ browser, page, size, bitsPerSecond = 3_000_000, holdEveryMs = 250 }) {
  const helperContext = await browser.newContext({ viewport: { width: 320, height: 200 } })
  const helper = await helperContext.newPage()
  let file = null
  let writes = Promise.resolve()
  await helper.exposeFunction('dashcamChunk', base64 => {
    const target = file
    writes = writes.then(() => target?.write(Buffer.from(base64, 'base64')))
    return writes
  })
  await helper.setContent(HELPER_HTML)

  const cdp = await page.context().newCDPSession(page)
  let latestFrame = null
  let drawing = Promise.resolve()
  let segment = null

  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {})
    latestFrame = data
    drawing = drawing.then(async () => {
      const drawnAt = await helper.evaluate(b64 => window.dashcam.draw(b64), data).catch(() => null)
      if (segment && drawnAt) {
        segment.frames++
        segment.lags.push(drawnAt - metadata.timestamp * 1000)
      }
    })
  })
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 80, maxWidth: size.width, maxHeight: size.height, everyNthFrame: 1 })

  // A still page sends no frames; repeating the last one keeps the video's
  // length true to the wall clock.
  const holder = setInterval(() => {
    if (segment) drawing = drawing.then(() => helper.evaluate(() => window.dashcam.hold()).catch(() => {}))
  }, holdEveryMs)
  // Writes the video to disk as it goes, about once a second.
  const flusher = setInterval(() => {
    if (segment) helper.evaluate(() => window.dashcam.flush()).catch(() => {})
  }, 1000)

  return {
    // Starts a new video file. `startedAt` is the wall time of its first frame.
    async startSegment(path) {
      if (segment) throw new Error('a segment is already recording')
      await drawing
      if (latestFrame) await helper.evaluate(b64 => window.dashcam.draw(b64), latestFrame)
      file = await open(path, 'w')
      segment = { path, frames: 0, lags: [] }
      const { mimeType, startedAt } = await helper.evaluate(
        ([types, bps]) => window.dashcam.start(types, bps),
        [MIME_TYPES.map(([t]) => t), bitsPerSecond],
      )
      segment.mimeType = mimeType
      segment.format = MIME_TYPES.find(([t]) => t === mimeType)[1]
      segment.startedAt = startedAt
      return { format: segment.format, mimeType, startedAt }
    },
    // Ends the current video file and says how it went.
    async stopSegment() {
      if (!segment) return null
      await drawing
      const stoppedAt = await helper.evaluate(() => window.dashcam.stop())
      await writes
      await file.close()
      file = null
      const done = segment
      segment = null
      const lags = done.lags.slice().sort((a, b) => a - b)
      const median = lags.length ? lags[Math.floor(lags.length / 2)] : 0
      return {
        path: done.path,
        format: done.format,
        mimeType: done.mimeType,
        startedAt: done.startedAt,
        duration: (stoppedAt - done.startedAt) / 1000,
        frames: done.frames,
        lagMs: { median: Math.round(median), max: Math.round(lags.at(-1) ?? 0) },
      }
    },
    async close() {
      clearInterval(holder)
      clearInterval(flusher)
      await cdp.send('Page.stopScreencast').catch(() => {})
      await helperContext.close().catch(() => {})
    },
  }
}
