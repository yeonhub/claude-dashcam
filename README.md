<img src="player/icon-512.png" width="96" alt="dashcam icon: a play button above a scrubber with a red marker" />

# dashcam

> A dashcam for your agent's browser runs. Watch the replay with every action, console log and network request on one timeline.

Claude Code mod. 에이전트에게 브라우저 작업(예: "로그인하고 댓글 달아봐")을 시키면, 그 한 사이클을 영상, 동작, 콘솔, 네트워크로 녹화해서 DevTools 스타일의 웹 플레이어에서 재생한다. Claude Code 패널에서 플레이어를 조작한다.

- 레포: `claude-dashcam`
- mod 이름 / 명령어: `dashcam` → `/dashcam`

## 구성

```
.claude-plugin/plugin.json   mod 매니페스트
hooks/register.tsx           입력창 위 띠: [Player]로 플레이어 열기, [Off]로 이 세션에서 끄기
types/index.d.ts             세션 상태 계약 ($.state)
server/server.mjs            로컬 플레이어 서버 (127.0.0.1, 의존성 없음): 플레이어/녹화 서빙, 패널 <-> 플레이어 중계
player/                      웹 플레이어 (빌드 없음, ES 모듈)
recorder/                    녹화기 (Playwright). 개발용, mod에는 포함되지 않음
examples/demo-app/           버그를 심은 데모 앱 ("로그인 후 댓글 추가" → 500 + TypeError)
examples/playground/         테스트 놀이터: 버튼 하나당 기능 하나 (콘솔, 에러, 네트워크 결과별, 스토리지, DOM, 이동, 성능)
samples/                     녹화 샘플: login-comment (데모 앱), playground-tour (놀이터 한 바퀴)
```

## 녹화 형식 (session.json v1)

모든 항목에 `t`(영상 시작 후 초)가 있다.

| 키 | 내용 |
|---|---|
| `env` | 뷰포트, User-Agent, 브라우저 버전, 플랫폼 |
| `actions` | goto, click, fill(비밀값 마스킹), press, waitForURL: 셀렉터, 시작/끝, 성공 여부 |
| `console` | 레벨, 텍스트, 소스 위치, 인자 |
| `errors` | 잡히지 않은 에러: 이름, 메시지, 스택 |
| `network` | 메서드, URL, 상태, 헤더(요청/응답), 요청 본문, 응답 본문(텍스트, 100KB까지), 타이밍, 크기, 원격 주소, 실패 사유 |
| `navigations`, `lifecycle` | 페이지 이동, DOMContentLoaded, load |
| `snapshots` | 동작마다: DOM(HTML), localStorage, sessionStorage, 쿠키 |
| `metrics` | 약 250ms마다: JS 힙, DOM 노드, 리스너, 레이아웃 수 |
| `pageTimings` | 페이지 로드마다 Navigation Timing, paint |

## 웹 플레이어

- 영상 + 레인별 마커 스크러버(동작, 네트워크, 콘솔, 페이지), 드래그/클릭으로 이동
- "At t" 카드: 그 순간의 페이지, 진행 중인 동작, 진행 중인 요청, 직전 로그, 문제
- 탭: Timeline, Console, Network, Actions, Elements(그 시점 DOM), Application(그 시점 스토리지/쿠키 + 이전 대비 변화), Performance(차트 + 페이지 로드 타이밍), Environment
- Network 상세: Headers, Payload, Preview(JSON 트리), Response, Timing. cURL / fetch / Claude용 요약 복사
- 시간 동기화: 이후 줄은 흐리게, 현재 줄 강조, 자동 스크롤, 클릭하면 이동
- 단축키: Space, ← →, , ., J/K, E, 1–8, /, F, Esc
- 주소로 특정 녹화/시점/항목 열기: `http://dashcam.localhost:47121/login-comment?t=4.30&tab=network&sel=n29`

## 개발

```bash
# 샘플 다시 녹화 (recorder/ 에서 한 번 npm install)
node recorder/record-demo.mjs
node recorder/record-playground.mjs

# 놀이터를 직접 띄워서 눌러보기
node examples/playground/server.mjs   # → http://127.0.0.1:5175

# 플레이어만 띄우기
node server/server.mjs --port 47120 --dir samples
# → http://dashcam.localhost:47120/  (녹화: /login-comment?t=4.30&tab=network&sel=n29)
```

mod로 쓰기: 입력창 위 띠의 **Player**를 누르면 플레이어 앱 창이 열린다. **Off**는 이 세션에서 띠를 끄고, `/dashcam`으로 다시 켠다.

## 다음 단계

- [ ] 실제 에이전트 작업과 연결: Playwright MCP의 trace/video를 dashcam 형식으로 변환, 또는 녹화기를 MCP 도구로 제공
- [ ] 녹화가 끝나면 문제 요약을 에이전트 컨텍스트에 넣기
- [ ] 녹화 위치: 프로젝트의 `.dashcam/recordings/`

## 경쟁 / 참고

- [claude-show-your-work](https://github.com/iamumeransari/claude-show-your-work): Playwright 테스트 녹화를 채팅에서 재생, before/after 비교. 시각 QA 중심이고 콘솔/네트워크는 없음. Ghostty, kitty 전용이고 데스크탑 앱에서는 영상을 꺼둠
- [Dashcam (dashcam.io)](https://www.producthunt.com/products/dashcam): 사람용 개발자 화면 녹화 (화면 + 로그 + 네트워크 동기화)
- Playwright Trace Viewer: 같은 종류의 데이터를 보여주는 뷰어

자세한 아이디에이션 과정은 [../IDEATION.md](../IDEATION.md) 참고.
