<p align="right"><a href="README.md">English</a> · <b>🇰🇷 한국어</b></p>

<img src="player/icon-512.png" width="96" alt="dashcam 아이콘: 빨간 표시가 있는 탐색 막대 위의 재생 버튼" />

# dashcam

> 에이전트의 브라우저 작업을 위한 블랙박스. 모든 동작, 콘솔 로그, 네트워크 요청을 하나의 타임라인에서 영상과 함께 다시 봅니다.

dashcam은 [Claude Code](https://claude.com/claude-code) mod입니다. Claude에게 "대시캠으로" 브라우저에서 테스트해 달라고 하면 그 과정을 녹화합니다. 영상, 동작, 콘솔, 네트워크, DOM, 스토리지가 모두 담깁니다. 녹화는 DevTools 스타일의 웹 플레이어에서 다시 보고, 이벤트를 누르면 영상이 그 순간으로 이동합니다.

<img src="docs/media/demo.gif" width="100%" alt="dashcam 플레이어에서 다시 보는 녹화된 테스트: Claude가 로그인해 댓글을 달고, 요청이 500으로 실패하며, 콘솔 에러와 실패한 요청이 표시됨" />

> **상태: 초기 단계.** 녹화가 처음부터 끝까지 동작합니다. Claude에게 대시캠으로 테스트해 달라고 하면 시나리오마다 `.dashcam/recordings/`와 플레이어에 쌓입니다. 아직 안 된 것: 세션 목록 페이지, 보관 기간 정리, 브라우저 호스트의 Windows 지원. 설계는 [docs/recording-policy.md](docs/recording-policy.md)(영어)에 있습니다.

## 동작 방식

```
나: "댓글 기능 추가하고 대시캠으로 테스트해봐"
        │
        ▼
Claude ── dashcam 브라우저 도구 ──▶ dashcam 브라우저 (Chrome 또는 Edge, 전용 프로필)
        │                                   │
        │                            시나리오별로 녹화
        ▼                                   ▼
"시나리오 2개 테스트: 1개 성공,        .dashcam/recordings/<세션>/<녹화>/
 1개 실패 (POST /comments 500)"        video.mp4, recording.json, console.log, network.har
```

- **녹화 대상은 내가 정합니다.** 요청에 "대시캠으로", "dashcam으로 테스트해봐"처럼 말하면 됩니다. 설정에서 *화면 변경도 자동으로 테스트*를 켜면 Claude가 자기가 바꾼 화면을 알아서 테스트합니다. 다른 브라우저 도구로 한 작업은 녹화하지 않습니다.
- **시나리오 하나 = 녹화 하나.** "로그인했다가 로그아웃하고, 그다음 틀린 비밀번호로 시도해봐"는 녹화 두 개가 되고, 각각 Claude가 판단한 성공/실패 결과가 붙습니다.
- **내 브라우저는 그대로.** dashcam은 별도 프로필로 자기 Chrome이나 Edge 창을 띄웁니다. 내 탭, 로그인, 확장 프로그램은 건드리지 않습니다.
- **파일을 직접 열어볼 수 있습니다.** 녹화는 프로젝트 안에 Claude 세션별 폴더로 저장됩니다. 폴더에는 영상과 함께 콘솔 로그, HAR 파일, 단계 목록이 있어서 dashcam 없이도 읽을 수 있습니다. `.dashcam/` 폴더는 스스로 git에서 제외됩니다.

dashcam을 언제 쓰는지, 무엇을 남기는지, 폴더 이름, 보관 기간, 설정 같은 전체 규칙은 [docs/recording-policy.md](docs/recording-policy.md)에 있습니다.

## 필요한 것

- **Claude Code**: mod를 지원하는 CLI, 데스크톱 앱(로컬 세션), IDE 확장(VS Code, Cursor, Windsurf). 클라우드 세션과 헤드리스 실행은 지원하지 않습니다.
- **Node.js 18 이상**: 로컬 플레이어 서버에 필요합니다.
- **Google Chrome 또는 Microsoft Edge**: dashcam 브라우저와 플레이어 창에 쓰입니다. 둘 다 없으면 녹화할 수 없고, 플레이어는 기본 브라우저에서 열립니다.
- **macOS**: 지금은 macOS만 됩니다. 브라우저 호스트의 경로와 밴드의 언어 감지가 아직 Windows를 지원하지 않습니다.

## 사용해 보기

dashcam은 아직 배포 전입니다. 클론해서 불러오세요.

```bash
git clone https://github.com/yeonhub/claude-dashcam
claude --plugin-dir ./claude-dashcam
```

그 세션에서 테스트를 요청하면 됩니다. 예: *"대시캠으로 로그인 페이지 테스트해봐. 테스트 계정으로 한 번, 틀린 비밀번호로 한 번"*. Claude는 dashcam 도구(`mcp__dashcam__*`)로 dashcam 브라우저를 열고, 흐름마다 시나리오 하나씩 녹화하고, 각 결과를 알려줍니다. dashcam 브라우저에는 내 로그인 정보가 없어서 도구는 권한을 묻지 않습니다.

그 밖에 세션에서 쓸 수 있는 것:

- **입력창 위 밴드**는 dashcam 상태와 버튼 세 개를 보여줍니다. 상태는 다음 중 하나입니다.
  - *대기 중*: 녹화를 시작하는 방법을 보여줍니다. 녹화가 생기면 마지막 녹화와 결과, 실패 개수를 보여줍니다.
  - *녹화 중*: 시나리오, 경과 시간, 지금까지의 클릭, 요청, 오류 수
  - *일시정지*: 이 세션은 녹화하지 않습니다.

  버튼은 이렇습니다.
  - **Pause**: 이 세션의 녹화를 일시 정지하거나 다시 시작합니다.
  - **Player**: 플레이어를 별도 창으로 엽니다. 세션마다 창 하나이고, 이미 열려 있으면 그렇다고 알려줍니다. 창은 세션이 끝나도 내가 닫기 전까지 남아 있습니다.
  - **Off**: 이 세션에서 dashcam을 숨깁니다.
- **명령어**: `/dashcam`으로 밴드를 다시 켭니다. `/dashcam off`, `/dashcam pause`, `/dashcam resume`은 버튼과 같은 일을 합니다.

내 녹화가 생기기 전까지 플레이어는 샘플 녹화를 보여줍니다.

## 플레이어

<img src="docs/media/player.png" width="100%" alt="dashcam 플레이어: 왼쪽에 녹화 영상과 탐색 막대, 오른쪽에 실패한 POST /comments 요청과 헤더가 열린 네트워크 탭" />

- **녹화 목록**: 폴더처럼 세션별로 묶여 있고 번호, 제목, Claude가 판단한 결과(✓ 성공, ✗ 실패, ? 불확실), 길이를 보여줍니다. 예: `01-2 · Wrong password · ✓ · 0:03`. 결과와 Claude의 메모는 상단에도 표시됩니다.
- **영상과 탐색 막대**: 동작, 네트워크, 콘솔, 페이지 이벤트 레인이 있습니다. 아무 곳이나 누르거나 끌어서 이동합니다.
- **"이 순간" 카드**: 현재 페이지, 진행 중인 동작과 요청, 마지막 로그, 문제를 보여줍니다.
- **탭**: 타임라인, 콘솔, 네트워크, 동작, 요소(그 순간의 DOM), 애플리케이션(그 순간의 스토리지와 쿠키, 변경 내역), 성능, 환경
- **네트워크 상세**: 헤더, 페이로드, JSON 미리보기, 응답, 타이밍. 요청을 cURL, fetch, Claude에게 붙여넣을 요약으로 복사할 수 있습니다.
- **영상과 동기화**: 재생 위치 이후의 줄은 흐리게, 현재 줄은 강조되고, 목록이 재생 위치를 따라갑니다. 줄을 누르면 그 순간으로 이동합니다.
- **Finder에서 보기**(Windows는 탐색기): 현재 녹화 폴더를 엽니다.
- **공유 가능한 주소**: 링크로 특정 녹화, 시점, 탭, 줄을 열 수 있습니다. 예: `http://dashcam.localhost:47121/2026-12-08_tern-notes-tests_sample01/02-1_add-a-comment_fail?t=3.75&tab=network&sel=n86`
- **설정** (`S`): 녹화, 개인정보, 플레이어, 저장, 언어. 설정 파일 하나(`~/.dashcam/settings.json`)를 모든 세션과 창이 함께 씁니다.
- **언어**: 영어와 한국어. 설정 → 플레이어 → 언어에서 고르거나 시스템을 따르게 할 수 있습니다.
- **단축키**:

  | 키 | 동작 |
  |---|---|
  | `Space` | 재생 / 일시 정지 |
  | `←` `→` | 0.5초 뒤로 / 앞으로 (`Shift`: 2초) |
  | `,` `.` | 한 프레임씩 이동 |
  | `J` `K` | 이 탭의 다음 / 이전 이벤트 |
  | `E` | 다음 에러로 이동 |
  | `1`–`8` | 탭 전환 |
  | `/` | 이 탭에서 검색 |
  | `F` | 재생 위치 따라가기 |
  | `S` | 설정 |
  | `?` | 단축키 전체 보기 |
  | `Esc` | 상세나 설정 닫기 |

## 녹화 형식

녹화는 Claude 세션별 폴더로 묶입니다.

```
2026-12-08_tern-notes-tests_sample01/      <날짜>_<세션 제목>_<짧은 세션 id>
  session.json                             세션 id, 제목, 프로젝트, 시작 시각
  01-1_sign-in-and-sign-out/               <요청>-<시나리오>_<시나리오 제목>
  01-2_wrong-password/
  02-1_add-a-comment_fail/                 "_fail": Claude가 실패로 판단한 시나리오
    video.mp4                              H.264, 어떤 동영상 플레이어로도 열림
    recording.json                         플레이어용 전체 데이터
    console.log  network.har  actions.md   읽기용 사본 (HAR은 Chrome DevTools에서 열림)
```

`recording.json`에 녹화 전체가 담깁니다. 모든 항목에는 그 영상 시작 후 초 단위 시간 `t`가 있습니다.

| 키 | 내용 |
|---|---|
| `source` | Claude 세션, 요청(번호와 텍스트), 시나리오(번호, 제목, 결과 `pass` / `fail` / `unclear`, 메모) |
| `video` | 파일, MIME 타입, 그리고 `offset`: 프레임을 찾을 때 모든 `t`에 더하는 초 |
| `env` | 뷰포트, User-Agent, 브라우저 버전, 플랫폼 |
| `actions` | goto, click, fill(비밀값 마스킹), press, waitForURL: 셀렉터, 시작과 끝, 성공 여부 |
| `console` | 레벨, 텍스트, 소스 위치, 인자 |
| `errors` | 잡히지 않은 에러: 이름, 메시지, 스택 |
| `network` | 메서드, URL, 상태, 요청과 응답 헤더, 요청 본문, 응답 본문(텍스트, 100KB까지), 타이밍, 크기, 원격 주소, 실패 사유 |
| `navigations`, `lifecycle` | 페이지 이동, DOMContentLoaded, load |
| `snapshots` | 동작마다: DOM(HTML), localStorage, sessionStorage, 쿠키 |
| `metrics` | 약 250ms마다: JS 힙, DOM 노드, 리스너, 레이아웃 수 |
| `pageTimings` | 페이지 로드마다 Navigation Timing과 paint |

## 프로젝트 구조

```
.claude-plugin/plugin.json   mod 매니페스트
hooks/register.tsx           밴드, /dashcam 명령어, 도구 훅, 요청 흐름, 플레이어 서버 시작과 창 열기
hooks/tools.ts, guide.ts     Claude가 쓰는 dashcam 도구, Claude에게 주는 가이드와 메모
hooks/host.ts                세션의 브라우저 호스트를 찾거나 시작하고 호출
host/                        브라우저 호스트 (세션당 하나, 분리 실행): playwright-core(host/vendor/에 포함)로 Chrome이나 Edge를 움직이고 시나리오마다 녹화
hooks/messages.ts            밴드 문구 (UI 언어별)
types/index.d.ts             세션 상태 계약 ($.state)
server/server.mjs            로컬 플레이어 서버 (127.0.0.1, 의존성 없음): 플레이어, 녹화, 설정 제공
player/                      웹 플레이어 (빌드 없음, ES 모듈). 언어팩은 player/i18n/
docs/recording-policy.md     무엇을, 언제 녹화하고 어디에 저장하는지
docs/media/                  이 README의 데모 GIF와 스크린샷
dev/test-app/                샘플을 녹화하는 테스트 앱 (개발용): 버튼 놀이터와, 버그를 심은 로그인 흐름 Tern Notes
dev/record/                  호스트와 같은 캡처로 테스트 앱을 녹화해 samples/에 저장하는 스크립트 (개발용)
samples/                     플레이어가 보여주는 샘플 녹화: 세션 2개, 녹화 4개
```

## 개발

```bash
# 샘플로 플레이어 띄우기
node server/server.mjs --port 47120 --dir samples
# → http://dashcam.localhost:47120/

# 샘플 다시 녹화하기 (dev/record/에서 npm install 한 번, Google Chrome 필요)
rm -rf samples/*/
node dev/record/record-demo.mjs         # Tern Notes tests: 녹화 3개
node dev/record/record-playground.mjs   # Playground tour: 녹화 1개

# 테스트 앱을 띄워서 직접 눌러보기
node dev/test-app/server.mjs   # → http://127.0.0.1:5175 (놀이터), /notes (Tern Notes)
# Tern Notes 테스트 계정: yeon@example.com / hunter2!
```

코드, 주석, 문서는 영어로 씁니다. 사용자에게 보이는 문구는 언어팩에서 가져옵니다.

## 라이선스

MIT
