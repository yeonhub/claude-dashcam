// Values the dashcam mod keeps per session.
export type DashcamOff = boolean
export type DashcamPaused = boolean

// A recording as the band names it: "01-2 Wrong password ✓".
export type DashcamRecordingLabel = {
  number: string
  title: string
  result: 'pass' | 'fail' | 'unclear' | null
}

// This session's recordings so far; null before the first one.
export type DashcamSessionSummary = {
  count: number
  failed: number
  last: DashcamRecordingLabel
} | null

// The recording in progress, kept up to date by the recorder; null when none.
export type DashcamLiveRecording = {
  number: string
  title: string
  startedAt: number
  clicks: number
  requests: number
  errors: number
  // When the band last heard from the recorder; changes redraw the band.
  updatedAt?: number
} | null

declare module 'claude-code' {
  interface PluginState {
    dashcam: {
      isOff: DashcamOff
      isPaused: DashcamPaused
      summary: DashcamSessionSummary
      live: DashcamLiveRecording
    }
  }
}
