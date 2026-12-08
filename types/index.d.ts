// Values the dashcam mod keeps per session.
export type DashcamOff = boolean
export type DashcamPaused = boolean

declare module 'claude-code' {
  interface PluginState {
    dashcam: {
      isOff: DashcamOff
      isPaused: DashcamPaused
    }
  }
}
