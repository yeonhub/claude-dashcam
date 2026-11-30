// Values the dashcam mod keeps per session.
export type DashcamOff = boolean

declare module 'claude-code' {
  interface PluginState {
    dashcam: {
      isOff: DashcamOff
    }
  }
}
