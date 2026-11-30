// The dashcam settings: one list shared by the player server (which validates
// and stores them in ~/.dashcam/settings.json) and the player (which draws the
// settings page from it). Every session and every player window reads the same
// file, so a change applies everywhere.
//
// `live: false` marks a setting that is stored now but only takes effect once
// recording ships; the page says so next to it.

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
    label: 'Record when Claude uses the browser',
    help: 'Starts at the first click or typing on a page.',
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
    key: 'recording.sites',
    category: 'recording',
    label: 'Sites to record',
    help: 'Local dev servers are localhost, 127.0.0.1, *.localhost and *.test.',
    type: 'choice',
    options: [
      { value: 'local', label: 'Local dev servers' },
      { value: 'local+hosts', label: 'Local and extra hosts' },
      { value: 'all', label: 'All sites' },
    ],
    default: 'local',
    live: false,
  },
  {
    key: 'recording.extraHosts',
    category: 'recording',
    label: 'Extra hosts',
    help: 'One host per line, such as staging.example.com.',
    type: 'text',
    default: '',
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
    type: 'choice',
    options: [
      { value: 'project', label: 'The project (.dashcam/recordings)' },
      { value: 'user', label: 'Your home folder (~/.dashcam/recordings)' },
    ],
    default: 'project',
    live: false,
  },
  {
    key: 'storage.retention',
    category: 'storage',
    label: 'Delete recordings older than',
    type: 'choice',
    options: [
      { value: '7', label: '7 days' },
      { value: '30', label: '30 days' },
      { value: 'never', label: 'Never' },
    ],
    default: '30',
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
