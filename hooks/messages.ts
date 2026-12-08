// Locale tables for what the mod shows: the band, its buttons, toasts and
// command replies. English is the source of truth; the Korean table is the
// only place Korean text belongs in the mod. `{name}` marks a value filled in.
// The player has its own packs in player/i18n/.

const EN = {
  // Waiting: no recording in progress.
  'band.ready': 'dashcam ready',
  'band.hint.asked': 'Say "with dashcam" in a request to record it',
  'band.hint.auto': 'Claude tests its UI changes automatically',
  'band.last': 'Last: {number} {title}',
  'band.count.one': '{n} recording',
  'band.count.other': '{n} recordings',
  'band.failed': '({n} failed)',
  // Recording.
  'band.rec': 'dashcam recording',
  'band.live': '{number} {title} · {time} · {clicks} clicks · {requests} requests',
  'band.errors.one': '{n} error',
  'band.errors.other': '{n} errors',
  // Paused.
  'band.paused': 'dashcam paused',
  'band.pausedNote': 'Not recording in this session',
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
  'band.ready': 'dashcam 대기 중',
  'band.hint.asked': '"대시캠으로 ~ 해봐"라고 하면 녹화해요',
  'band.hint.auto': '화면을 바꾸면 자동으로 테스트해요',
  'band.last': '마지막: {number} {title}',
  'band.count.one': '녹화 {n}개',
  'band.count.other': '녹화 {n}개',
  'band.failed': '(실패 {n})',
  'band.rec': 'dashcam 녹화 중',
  'band.live': '{number} {title} · {time} · 클릭 {clicks} · 요청 {requests}',
  'band.errors.one': '오류 {n}',
  'band.errors.other': '오류 {n}',
  'band.paused': 'dashcam 일시정지',
  'band.pausedNote': '이 세션은 녹화하지 않아요',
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
