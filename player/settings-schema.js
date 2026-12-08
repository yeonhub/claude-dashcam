// The dashcam settings: one list shared by the player server (which validates
// and stores them in ~/.dashcam/settings.json) and the player (which draws the
// settings page from it). Every session and every player window reads the same
// file, so a change applies everywhere.
//
// `live: false` marks a setting that is stored now but only takes effect once
// recording ships; the page says so next to it. A text setting with `line`
// is a one-line field; `enabledWhen` greys a setting out unless another
// setting has the given value.

export const CATEGORIES = [
  { id: 'recording', label: 'Recording' },
  { id: 'after', label: 'After recording' },
  { id: 'privacy', label: 'Privacy' },
  { id: 'player', label: 'Player' },
  { id: 'storage', label: 'Storage' },
  { id: 'about', label: 'About' },
]

export const SETTINGS = [
  {
    key: 'recording.enabled',
    category: 'recording',
    label: 'Record when Claude uses the dashcam browser',
    help: 'Off works like Pause in every session: the browser still works, nothing is recorded.',
    type: 'boolean',
    default: true,
    live: false,
  },
  {
    key: 'recording.video',
    category: 'recording',
    label: 'Record video',
    help: 'Off keeps the logs, network and snapshots only.',
    type: 'boolean',
    default: true,
    live: false,
  },
  {
    key: 'recording.videoFormat',
    category: 'recording',
    label: 'Video format',
    help: 'MP4 opens in Finder preview, QuickTime and most players. The downloaded Chromium has no MP4 encoder, so it always records WebM.',
    type: 'choice',
    options: [
      { value: 'mp4', label: 'MP4 (H.264)' },
      { value: 'webm', label: 'WebM' },
    ],
    enabledWhen: { key: 'recording.video', value: true },
    default: 'mp4',
    live: false,
  },
  {
    key: 'recording.trigger',
    category: 'recording',
    label: 'When Claude uses dashcam',
    help: 'Asking means naming dashcam in a request, such as "test it with dashcam". Automatically means Claude also tests its own UI changes in the dashcam browser.',
    type: 'choice',
    options: [
      { value: 'asked', label: 'When asked' },
      { value: 'ui-changes', label: 'Also test UI changes automatically' },
    ],
    default: 'asked',
    live: false,
  },
  {
    key: 'recording.keepWithoutActions',
    category: 'recording',
    label: 'Keep recordings without clicks or typing',
    help: 'Off discards a recording that only opened pages or took screenshots.',
    type: 'boolean',
    default: false,
    live: false,
  },
  {
    key: 'browser.app',
    category: 'recording',
    label: 'Browser',
    help: 'Automatic uses Google Chrome, then Microsoft Edge, then a Chromium downloaded once with your consent. It always runs in its own profile, apart from your own browser.',
    type: 'choice',
    options: [
      { value: 'auto', label: 'Automatic' },
      { value: 'chrome', label: 'Google Chrome' },
      { value: 'edge', label: 'Microsoft Edge' },
      { value: 'chromium', label: 'Chromium' },
    ],
    default: 'auto',
    live: false,
  },
  {
    key: 'browser.show',
    category: 'recording',
    label: 'Browser window',
    help: 'Shown, you can watch Claude click and type. In the background, no window opens. The recording is the same either way.',
    type: 'choice',
    options: [
      { value: 'window', label: 'Show while Claude works' },
      { value: 'background', label: 'Run in the background' },
    ],
    default: 'window',
    live: false,
  },
  {
    key: 'browser.viewport',
    category: 'recording',
    label: 'Page size',
    help: 'The size of the page area in the dashcam browser, which is also the video size. Takes effect the next time the browser opens.',
    type: 'choice',
    options: [
      { value: '1024x768', label: '1024 × 768' },
      { value: '1280x800', label: '1280 × 800' },
      { value: '1440x900', label: '1440 × 900' },
      { value: '1920x1080', label: '1920 × 1080' },
    ],
    default: '1280x800',
    live: false,
  },
  {
    key: 'after.openPlayer',
    category: 'after',
    label: 'Open the player when a recording ends',
    type: 'choice',
    options: [
      { value: 'always', label: 'Always' },
      { value: 'problems', label: 'Only when there are problems' },
      { value: 'never', label: 'Never' },
    ],
    default: 'problems',
    live: false,
  },
  {
    key: 'after.summaryToClaude',
    category: 'after',
    label: 'Send a summary to Claude',
    help: 'Errors and failed requests from the recording go into the conversation.',
    type: 'boolean',
    default: true,
    live: false,
  },
  {
    key: 'privacy.maskPasswords',
    category: 'privacy',
    label: 'Mask password fields',
    help: 'Typed passwords are stored as •••.',
    type: 'boolean',
    default: true,
    live: false,
  },
  {
    key: 'privacy.maskSecrets',
    category: 'privacy',
    label: 'Mask tokens and cookies',
    help: 'Authorization headers, cookie values and token-like fields.',
    type: 'boolean',
    default: true,
    live: false,
  },
  {
    key: 'player.theme',
    category: 'player',
    label: 'Theme',
    type: 'choice',
    options: [
      { value: 'system', label: 'System' },
      { value: 'dark', label: 'Dark' },
      { value: 'light', label: 'Light' },
    ],
    default: 'system',
  },
  {
    key: 'player.language',
    category: 'player',
    label: 'Language',
    help: 'For the player and the dashcam band. System follows the language of your browser, and of your system for the band.',
    type: 'choice',
    options: [
      { value: 'system', label: 'System' },
      { value: 'en', label: 'English' },
      { value: 'ko', label: 'Korean' },
    ],
    default: 'system',
  },
  {
    key: 'player.speed',
    category: 'player',
    label: 'Default playback speed',
    type: 'choice',
    options: ['0.25', '0.5', '1', '1.5', '2'].map(value => ({ value, label: `${value}×` })),
    default: '1',
  },
  {
    key: 'player.follow',
    category: 'player',
    label: 'Follow the playhead',
    help: 'Lists scroll to the current moment while playing.',
    type: 'boolean',
    default: true,
  },
  {
    key: 'player.timeFormat',
    category: 'player',
    label: 'Time format',
    type: 'choice',
    options: [
      { value: 'seconds', label: 'Seconds (4.30s)' },
      { value: 'clock', label: 'Clock (0:04.30)' },
    ],
    default: 'seconds',
  },
  {
    key: 'storage.location',
    category: 'storage',
    label: 'Save recordings in',
    help: 'Changing this affects new recordings only. Existing ones stay where they are, and the player still lists them.',
    type: 'choice',
    options: [
      { value: 'project', label: 'Each project (.dashcam/recordings)' },
      { value: 'folder', label: 'One folder for all projects' },
    ],
    default: 'project',
    live: false,
  },
  {
    key: 'storage.folder',
    category: 'storage',
    label: 'Folder',
    help: 'Each project gets a subfolder named after it. If this folder cannot be written when recording, recordings go in the project and a message says so.',
    type: 'text',
    line: true,
    placeholder: '~/dashcam-recordings',
    enabledWhen: { key: 'storage.location', value: 'folder' },
    default: '',
    live: false,
  },
  {
    key: 'storage.retention',
    category: 'storage',
    label: 'Delete sessions whose newest recording is older than',
    help: 'Whole session folders go at once. Sessions marked Keep in the player, and sessions still recording, are never deleted.',
    type: 'choice',
    options: [
      { value: '7', label: '7 days' },
      { value: '30', label: '30 days' },
      { value: 'never', label: 'Never' },
    ],
    default: '30',
    live: false,
  },
  {
    key: 'storage.useTrash',
    category: 'storage',
    label: 'Move deleted sessions to the trash',
    help: 'Off deletes them for good.',
    type: 'boolean',
    default: true,
    live: false,
  },
  {
    key: 'storage.followTitle',
    category: 'storage',
    label: 'Rename session folders when the session is renamed',
    help: 'Off keeps the name a folder got at its first recording. The player always shows the current name.',
    type: 'boolean',
    default: true,
    live: false,
  },
  {
    key: 'storage.markFailed',
    category: 'storage',
    label: 'Add "_fail" to folders of failed scenarios',
    help: 'Based on the result Claude reports.',
    type: 'boolean',
    default: true,
    live: false,
  },
]

export const DEFAULTS = Object.fromEntries(SETTINGS.map(s => [s.key, s.default]))

// Keeps the known keys with valid values; anything else falls back to its default.
export function normalize(values) {
  const out = {}
  for (const s of SETTINGS) {
    const v = values?.[s.key]
    const isValid =
      s.type === 'boolean' ? typeof v === 'boolean' : s.type === 'text' ? typeof v === 'string' && v.length <= 4000 : s.options.some(o => o.value === v)
    out[s.key] = isValid ? v : s.default
  }
  return out
}
