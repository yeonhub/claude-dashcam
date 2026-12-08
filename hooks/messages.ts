// Locale tables for what the mod shows: the band, its buttons, toasts and
// command replies. English is the source of truth; the Korean table is the
// only place Korean text belongs in the mod. `{name}` marks a value filled in.
// The player has its own packs in player/i18n/.

const EN = {
  'band.rec': '● dashcam REC ',
  'band.paused': '⏸ dashcam paused ',
  // TEMP: placeholder numbers until the recorder reports real ones.
  'band.stats': '{time} · {clicks} clicks · {requests} requests',
  'band.errors': '{n} error',
  'button.pause': 'Pause',
  'button.resume': 'Resume',
  'button.player': 'Player',
  'button.off': 'Off',
  'toast.noServer': 'Could not start the player server (is Node installed?)',
  'toast.playerOpen': 'The player for this session is already open.',
  'toast.openByHand': 'Open {url} in your browser',
  'command.description': 'Show the dashcam band; /dashcam off, /dashcam pause, /dashcam resume',
  'command.off': 'dashcam is off for this session. Run /dashcam to turn it back on.',
  'command.on': 'dashcam is on for this session.',
  'command.paused': 'Recording is paused for this session. Run /dashcam resume to continue.',
  'command.resumed': 'Recording resumed.',
  'command.unknown': 'Unknown option "{arg}". Use /dashcam, /dashcam off, /dashcam pause or /dashcam resume.',
}

export type MessageKey = keyof typeof EN
export type Lang = 'en' | 'ko'

// Korean locale table.
const KO: Partial<Record<MessageKey, string>> = {
  'band.rec': '● dashcam 녹화 중 ',
  'band.paused': '⏸ dashcam 일시정지 ',
  'band.stats': '{time} · 클릭 {clicks} · 요청 {requests}',
  'band.errors': '오류 {n}',
  'button.pause': '일시정지',
  'button.resume': '다시 시작',
  'button.player': '플레이어',
  'button.off': '끄기',
  'toast.noServer': '플레이어 서버를 시작하지 못했어요 (Node가 설치돼 있나요?)',
  'toast.playerOpen': '이 세션의 플레이어가 이미 열려 있어요.',
  'toast.openByHand': '브라우저에서 {url} 을 열어주세요',
  'command.description': 'dashcam 밴드 보이기; /dashcam off, /dashcam pause, /dashcam resume',
  'command.off': '이 세션에서 dashcam을 껐어요. 다시 켜려면 /dashcam 을 실행하세요.',
  'command.on': '이 세션에서 dashcam을 켰어요.',
  'command.paused': '이 세션의 녹화를 일시정지했어요. 계속하려면 /dashcam resume 을 실행하세요.',
  'command.resumed': '녹화를 다시 시작했어요.',
  'command.unknown': '알 수 없는 옵션 "{arg}". /dashcam, /dashcam off, /dashcam pause, /dashcam resume 중에서 쓰세요.',
}

const TABLES: Record<Lang, Partial<Record<MessageKey, string>>> = { en: EN, ko: KO }

export function message(lang: Lang, key: MessageKey, vars?: Record<string, string | number>): string {
  const text = TABLES[lang][key] ?? EN[key]
  return vars ? text.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : text
}

// The `player.language` setting, or a locale such as "ko_KR.UTF-8", to a table.
export function toLang(value: string | undefined): Lang {
  return value?.toLowerCase().startsWith('ko') ? 'ko' : 'en'
}
