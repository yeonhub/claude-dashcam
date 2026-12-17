<p align="right"><b>English</b> · <a href="README.ko.md">🇰🇷 한국어</a></p>

<img src="player/icon-512.png" width="96" alt="dashcam icon: a play button above a scrubber with a red marker" />

# dashcam

> A dashcam for your agent's browser runs. Watch the replay with every action, console log and network request on one timeline.

dashcam is a [Claude Code](https://claude.com/claude-code) mod. Ask Claude to test something in the browser "with dashcam", and dashcam records the run: video, actions, console, network, DOM and storage. You replay it in a DevTools-style web player and click any event to jump the video to that moment.

<img src="docs/media/demo.gif" width="100%" alt="A recorded test replayed in the dashcam player: Claude signs in and adds a comment, the request fails with a 500, and the console errors and the failed request are shown" />

> **Status: early.** Recording works end to end: ask Claude to test something with dashcam, and each scenario lands in `.dashcam/recordings/` and in the player. Not done yet: the session list page, retention cleanup and Windows support for the browser host. The design is in [docs/recording-policy.md](docs/recording-policy.md).

## How it works

```
You: "Add a comment feature, then test it with dashcam"
        │
        ▼
Claude ── dashcam browser tools ──▶ dashcam browser (Chrome or Edge, its own profile)
        │                                   │
        │                           recorded per scenario
        ▼                                   ▼
"Tested 2 scenarios: 1 passed,      .dashcam/recordings/<session>/<recording>/
 1 failed (500 on POST /comments)"   video.mp4, recording.json, console.log, network.har
```

- **You decide what is recorded.** Ask for dashcam in plain words ("with dashcam", "test it with dashcam"). Or turn on *Also test UI changes automatically* in the settings, and Claude tests its own UI changes. Work in other browser tools is never recorded.
- **One scenario, one recording.** "Sign in and out, then try a wrong password" gives two recordings, each with Claude's pass or fail result.
- **Your browser stays yours.** dashcam drives its own Chrome or Edge window, with a separate profile. Your tabs, sign-ins and extensions are never touched.
- **Files you can open yourself.** Recordings live in the project, one folder per Claude session. The folder holds the video, plus a console log, a HAR file and a step list, readable without dashcam. The `.dashcam/` folder ignores itself in git.

The full rules are in [docs/recording-policy.md](docs/recording-policy.md): when dashcam is used, what is kept, folder names, retention and settings.

## Requirements

- **Claude Code** with mods: the CLI, the desktop app (local sessions) or an IDE extension (VS Code, Cursor, Windsurf). Cloud sessions and headless runs are not supported.
- **Node.js 18 or later**, for the local player server.
- **Google Chrome or Microsoft Edge**, for the dashcam browser and the player window. Without either, dashcam can't record, and the player opens in your default browser.
- **macOS** for now. The browser host's paths and the band's language detection are not ready for Windows yet.

## Try it

dashcam isn't published yet. To load it from a clone:

```bash
git clone https://github.com/yeonhub/claude-dashcam
claude --plugin-dir ./claude-dashcam
```

Then, in that session, ask for a test, for example *"Test the sign-in page with dashcam: the test account, then a wrong password"*. Claude uses the dashcam tools (`mcp__dashcam__*`): it opens the dashcam browser, records one scenario per flow and reports each result. The tools never ask for permission, since the dashcam browser has none of your sign-ins.

Also in the session:

- **The band above the prompt** shows dashcam's state, with three buttons. The state is one of:
  - *Ready*: how to start a recording, or, once there are some, the last recording with its result and how many failed.
  - *Recording*: the scenario, the time, and clicks, requests and errors so far.
  - *Paused*: nothing is recorded in this session.

  The buttons:
  - **Pause**: pause or resume recording for this session.
  - **Player**: open the player in its own window. There is one window per session. If it is already open, dashcam says so. The window stays until you close it, even after the session ends.
  - **Off**: hide dashcam for this session.
- **Commands:** `/dashcam` turns the band back on. `/dashcam off`, `/dashcam pause` and `/dashcam resume` do what the buttons do.

The player opens on the sample recordings until you have your own.

## The player

<img src="docs/media/player.png" width="100%" alt="The dashcam player: the recording video and scrubber on the left, the Network tab with the failed POST /comments request and its headers on the right" />

- **Recording list:** grouped by session, like the folders: number, title, Claude's result (✓ pass, ✗ fail, ? unclear) and length, for example `01-2 · Wrong password · ✓ · 0:03`. The result and Claude's note also show in the header.
- **Video and scrubber:** the scrubber has lanes for actions, network, console and page events. Click or drag anywhere to seek.
- **"At this moment" card:** the current page, the action and requests in progress, the latest log line, and any problems.
- **Tabs:** Timeline, Console, Network, Actions, Elements (the DOM at that moment), Application (storage and cookies at that moment, with changes), Performance, Environment.
- **Network details:** headers, payload, JSON preview, response and timing. Copy any request as cURL, as fetch, or as a summary to paste into Claude.
- **In sync with the video:** rows after the playhead are dimmed, the current row is highlighted, and the list follows the playhead. Click a row to jump there.
- **Show in Finder** (or Explorer): opens the current recording's folder.
- **Shareable addresses:** a link can open a given recording, moment, tab and row, for example `http://dashcam.localhost:47121/2026-12-08_tern-notes-tests_sample01/02-1_add-a-comment_fail?t=3.75&tab=network&sel=n86`.
- **Settings** (`S`): recording, privacy, player, storage and language. One settings file is shared by every session and window: `~/.dashcam/settings.json`.
- **Languages:** English and Korean. Pick one in Settings → Player → Language, or follow the system.
- **Keyboard:**

  | Key | Action |
  |---|---|
  | `Space` | Play or pause |
  | `←` `→` | Back or forward 0.5 s (`Shift`: 2 s) |
  | `,` `.` | Step one frame |
  | `J` `K` | Next or previous event in this tab |
  | `E` | Jump to the next error |
  | `1`–`8` | Switch tabs |
  | `/` | Search this tab |
  | `F` | Follow the playhead |
  | `S` | Settings |
  | `?` | Show all shortcuts |
  | `Esc` | Close details or settings |

## Recording format

Recordings are grouped by Claude session, one folder each:

```
2026-12-08_tern-notes-tests_sample01/      <date>_<session title>_<short session id>
  session.json                             session ids, title, project, start time
  01-1_sign-in-and-sign-out/               <request>-<scenario>_<scenario title>
  01-2_wrong-password/
  02-1_add-a-comment_fail/                 "_fail": Claude judged the scenario failed
    video.mp4                              H.264, opens in any video player
    recording.json                         everything, for the player
    console.log  network.har  actions.md   readable copies (HAR opens in Chrome DevTools)
```

`recording.json` holds the whole recording. Every entry has `t`, the number of seconds since its video started.

| Key | Contents |
|---|---|
| `source` | The Claude session, the request (number and text) and the scenario (number, title, result `pass` / `fail` / `unclear`, note) |
| `video` | File, MIME type, and `offset`, seconds added to every `t` to find the frame |
| `env` | Viewport, user agent, browser version, platform |
| `actions` | goto, click, fill (secrets masked), press, waitForURL: selector, start and end, success |
| `console` | Level, text, source location, arguments |
| `errors` | Uncaught errors: name, message, stack |
| `network` | Method, URL, status, request and response headers, request body, response body (text, up to 100 KB), timing, size, remote address, failure reason |
| `navigations`, `lifecycle` | Page changes, DOMContentLoaded, load |
| `snapshots` | After each action: DOM (HTML), localStorage, sessionStorage, cookies |
| `metrics` | About every 250 ms: JS heap, DOM nodes, listeners, layouts |
| `pageTimings` | For each page load: Navigation Timing and paint |

## Project layout

```
.claude-plugin/plugin.json   Mod manifest
hooks/register.tsx           The band, the /dashcam command, the tools' hooks, the request flow, starting the player server and opening its window
hooks/tools.ts, guide.ts     The dashcam tools Claude calls, and the guide and notes it is given
hooks/host.ts                Finds or starts the session's browser host and calls it
host/                        The browser host (one per session, detached): drives Chrome or Edge with playwright-core (vendored in host/vendor/) and records each scenario
hooks/messages.ts            The band's text in each UI language
types/index.d.ts             Per-session state contract ($.state)
server/server.mjs            Local player server (127.0.0.1, no dependencies): serves the player, recordings and settings
player/                      Web player (no build step, ES modules), with its language packs in player/i18n/
docs/recording-policy.md     What is recorded, when, and where it is stored
docs/media/                  The demo GIF and screenshot in this README
dev/test-app/                The app the samples are recorded from (development only): a playground of buttons, plus Tern Notes, a sign-in flow with planted bugs
dev/record/                  Scripts that record the test app into samples/ with the same capture as the host (development only)
samples/                     Sample recordings shown by the player: two sessions, four recordings
```

## Development

```bash
# Run the player on the samples
node server/server.mjs --port 47120 --dir samples
# → http://dashcam.localhost:47120/

# Re-record the samples (run npm install in dev/record/ once; needs Google Chrome)
rm -rf samples/*/
node dev/record/record-demo.mjs         # Tern Notes tests: 3 recordings
node dev/record/record-playground.mjs   # Playground tour: 1 recording

# Open the test app and click around
node dev/test-app/server.mjs   # → http://127.0.0.1:5175 (playground), /notes (Tern Notes)
# Tern Notes test account: yeon@example.com / hunter2!
```

Code, comments and docs are in English. Text shown to users comes from the language packs.

## License

MIT
