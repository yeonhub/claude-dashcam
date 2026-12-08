# Recording policy

This document answers three questions:

1. When does Claude use the dashcam browser?
2. When is a recording made?
3. What does one recording cover?

It is the reference for the recorder, the browser tools and the guide text Claude reads. When a behaviour is unclear, settle it here first, then change the code.

## Principle

**Claude judges. dashcam records.**

Some decisions depend on what the work means:

- Does this change need a browser test?
- Did the test move on to a new scenario?
- Did the test pass?

Only Claude, which reads the request and the code, can answer these. dashcam does not try to guess. It gives Claude a guide (below) and tools, and it handles everything that follows fixed rules: opening the browser, starting, cutting, keeping and discarding recordings.

Safety nets catch the cases where Claude skips a step. They never decide meaning on Claude's behalf.

## 1. When Claude uses the dashcam browser

The dashcam browser is the only browser dashcam records. Work in any other browser tool is not recorded and not intercepted. That includes the desktop app's built-in browser, Claude in Chrome and Playwright MCP.

Claude uses the dashcam browser in two cases:

| Trigger | Example | Who decides |
|---|---|---|
| **Per request** | "Test it with dashcam", "대시캠으로 로그인까지 해봐" | The person, by asking |
| **Standing instruction** | The "Test UI changes automatically" setting is on, or CLAUDE.md says "test your changes in the browser" | Claude, by following the guide |

- **Per request** is the default. A prompt that mentions `dashcam` or `대시캠` gets a hidden note telling Claude the request is for the dashcam browser. The person's text is not changed.
- **Standing instruction** is opt-in. With it on, Claude tests the result in the dashcam browser after finishing a change that affects what a page shows or does.
- **Off** (the band's Off button or `/dashcam off`) removes the dashcam tools for the session. Nothing is offered, so nothing is recorded.

### The browser itself

- **Which browser:** the installed Google Chrome first, then Microsoft Edge. If neither is installed, dashcam downloads nothing: the tool tells Claude, and the band tells the person, that Chrome or Edge is needed. (A one-time Chromium download, after the person agrees, may come after the MVP.)
- **Window:** a normal Chrome (or Edge) window, with the address bar and tabs, so the person sees where Claude is. It runs with a separate dashcam profile, so the person's own windows, sign-ins and extensions are never touched. (The player is the one that opens as an app window, without an address bar.)
- **How browsers are found:** through the registered app list, not fixed paths. Browsers can live outside `/Applications`.
- **Shown or in the background:** the "Browser window" setting (`browser.show`) is *Show while Claude works* (default) or *Run in the background*. Shown, the person watches Claude click and type. In the background, no window opens. The recording is the same either way.

### The browser host

The mod can't run Node or Playwright itself, so each session starts a small Node process, the **browser host**, that drives the dashcam browser and records.

- **One per session.** The host starts the first time Claude uses a dashcam browser tool in a session. Each host has its own browser and profile, so sessions never share a browser, and one crashing doesn't stop another.
- **Talking to it:** the mod sends each tool call to the host over HTTP on 127.0.0.1 and returns the host's answer to Claude. The host writes its port and a random token to `~/.dashcam/hosts/<session id>.json` (readable by the user only); every request carries the token. Its log is `~/.dashcam/hosts/<session id>.log`.
- **No permission prompts:** the dashcam tools run without asking. The dashcam browser has its own profile with none of the person's sign-ins or cookies, so a test runs without a prompt at every click. Off still removes the tools entirely.
- **Lifetime: as long as the session.** There is no idle timeout. The browser stays open between requests, with its page and sign-ins, until one of these:
  - the session ends;
  - the person turns dashcam Off for the session;
  - the person closes the browser window. The next dashcam tool call opens it again.
- **Started detached,** like the player server (see Player lifetime): a reload of the mod (an update, or editing it during development) must not close the browser in the middle of a test. The mod finds its session's host again by session id.
- **No orphans:** the mod checks in with the host every 30 seconds. If Claude Code quits without ending the session (a crash, a force quit), the check-ins stop and the host closes the browser and exits after 3 minutes. This is not an idle timeout: a session that is open but quiet keeps checking in, and the host's clock stops while the machine sleeps.
- **Two browsers:** the dashcam browser (shown or in the background) and a small headless one that encodes the video, so the encoder never shows as a tab or window.
- **Sign-ins survive a restart.** The profile is a folder kept per session (`~/.dashcam/profiles/<session id>`), so a reopened browser still has its cookies and storage. Only the open page is lost.
- **Playwright ships with the mod.** `playwright-core` (Apache-2.0, about 6.5 MB without its type files, no browsers) is included in the mod as `host/vendor/playwright-core`, with its license and notices, so dashcam works right after install, offline too. It drives the installed Chrome or Edge. Version 1.48 drives Chrome 158 correctly. Playwright is upgraded deliberately, not automatically.
- The capture pipeline (`host/video-capture.mjs`: screencast frames to fragmented MP4 in the browser, cut per scenario) is shared with the dev recorder in `dev/record`.

## 2. When a recording is made

A recording **starts** when the dashcam browser opens a page. Starting at the page open keeps the first load in the recording, with its network requests and console errors.

A recording is **kept** if at least one UI action happened during it. UI actions are:

- clicking
- typing
- choosing an option
- pressing a key
- dragging
- uploading a file

A recording that only opened pages, read them or took screenshots is **discarded**.

dashcam records nothing in these cases:

- **Paused** (the band's Pause button or `/dashcam pause`): the dashcam browser still works.
- **The "Record when Claude uses the browser" setting is off:** this works like Pause, for every session.

Everything dashcam can capture goes into a kept recording:

- video
- actions
- console
- network
- DOM snapshots
- storage
- performance

Passwords, tokens and cookies are masked by default (Privacy settings).

## 3. What one recording covers

**One scenario = one recording.**

A scenario is one test flow with its own goal, such as "sign in with the test account and sign out". Claude marks scenarios with the dashcam tools:

```
scenario_start({ title: "Sign in with the test account, then sign out" })
  ... actions ...
scenario_end({ result: "pass" })

scenario_start({ title: "Sign in with a wrong password", freshState: true })
  ... actions ...
scenario_end({ result: "pass", note: "Shows 'Wrong password'" })
```

- **Title:** the scenario's title names the recording in the player.
- **Result:** `result` (pass / fail / unclear) and `note` show next to the title in the player.
- **Fresh state:** `freshState: true` starts the scenario with cookies and storage cleared, so it does not inherit an earlier sign-in.

When Claude does not mark scenarios, one request (one message from the person) makes one recording. Its title is the start of the request text.

More rules:

- Actions outside any scenario, such as setup steps before the first one, form their own recording. Like any recording, it is kept only if it has a UI action.
- A recording is never cut by length. One scenario is one recording, however long it runs.
- Recordings are written to disk as they go, not only at the end. If the browser or Claude Code stops mid-recording, everything up to that moment is kept, and the recording is marked as interrupted.
- The browser stays open between scenarios and requests, so sign-ins and app state carry over unless `freshState` is set. Only the recording is cut.
- When the request ends, any open scenario is closed automatically.

## 4. Where recordings are stored

Recordings live **in the project**, grouped **by Claude session**, so a person can find the video and logs in their file manager without the player. A list of projects is kept in **one place in the home folder**, so the player can show every project's recordings, whichever session opened it.

### Layout

For a Claude session started in `/user/projects/foo`:

```
/user/projects/foo/.dashcam/
  .gitignore                                   ← contains "*": nothing here is ever committed
  recordings/
    2026-12-08_로그인-테스트_2cc1484c/          ← one Claude session
      session.json                             ← session ids, latest title, project, start time
      01-1_comment-feature-test/               ← request 1, its only recording
        video.mp4
        recording.json                         ← everything, for the player
        console.log                            ← readable copies (see below)
        network.har
        actions.md
      02-1_sign-in-test-account/               ← request 2, scenario 1
      02-2_wrong-password/                     ← request 2, scenario 2
      03-1_checkout_fail/                      ← a scenario Claude judged failed
    2026-12-09_checkout-bug_9f31ab07/
      ...

~/.dashcam/
  settings.json                                ← shared settings
  projects.json                                ← projects that have recordings
```

### Folder name rules

Both session and recording folder names turn a title into a safe name the same way:

- Letters of any language are kept, so Korean titles stay Korean. ASCII letters become lower case.
- Spaces and runs of punctuation become a single `-`.
- Characters a file system can't take, and emoji, are dropped (`/ \ : * ? " < > |` and the like).
- The result is cut to 40 characters.
- An empty result becomes `untitled`.

### Session folders

- **Name:** `<date>_<session title>_<short id>`. For example: `2026-12-08_로그인-테스트_2cc1484c`.
  - **Date:** the day of the session's first recording.
  - **Short id:** the first 8 characters of the Claude Code session id. It never changes. dashcam and the player find a session folder by this id, never by its full name. It also finds the session again with `claude --resume`.
- **Title source**, first one found:
  1. The session's title in its transcript. The transcript path comes from `$.session.info().transcriptPath`. Claude Code writes a `custom-title` line to the transcript whenever the title is set. In the desktop app, that covers both the automatic title and a renamed one. In the CLI, it covers names set with `/rename` or `claude -n`. The line format is not a documented API, so failing to read it is not an error.
  2. A summary of the first request that made a recording in this session.
- **The folder follows the session's title.** When the title changes, dashcam renames the folder to match, so the name in the file manager stays the name in Claude. The date and short id parts never change.
  - **When:** the title is checked when a recording starts and when the player lists recordings. A folder is never renamed while one of its recordings is being written.
  - **Downside:** paths copied before a rename stop working. When Claude reports where a recording was saved, it also says that renaming the session renames the folder.
- **Session ids:**
  - In the CLI, `--resume` and `--continue` keep the same session id. Only `--fork-session` makes a new one, and a fork gets its own folder.
  - In the desktop app, **rewinding a conversation changes its session id.** The app doesn't rewrite the transcript. It forks a new Claude Code session from the rewind point, with a new id and a new transcript file, and the sidebar still shows one session. The earlier transcripts stay on disk. This conversation went `ecba5721` → `2cc1484c` → `21203264`, one step per rewind.
  - The app's session record (`~/Library/Application Support/Claude/claude-code-sessions/…/local_<app session id>.json` on macOS) has the links:
    - `cliSessionId`: the current id.
    - `priorCliSessionIds`: the earlier ids.
    - `rewindEdges`: each fork's parent id, child id, time and fork point.

    dashcam finds the record whose current or earlier ids include its own, and keeps adding recordings to the folder the session started with.
  - That record is internal to the app. If it can't be read, a new id simply starts a new folder.
  - Whether `/rewind` in the CLI also changes the id is not checked yet.
  - `session.json` lists every id the folder has seen.

### Recording folders

- **Name:** `<request>-<scenario>_<title>[_fail]`. For example: `02-2_wrong-password`, `03-1_checkout_fail`.
  - **Request number:** counts only requests that produced at least one kept recording: 1, 2, 3, with no gaps. Recordings from one request sort next to each other, so no request-level folder is needed.
  - **Scenario number:** the scenario's order within its request. A request without scenarios has a single recording, numbered `1`.
  - **Title:** the scenario title Claude gave. Without one, it is a summary of the request.
  - **`_fail`:** added when Claude ends the scenario with result `fail`. The name is settled when the recording ends. Passed and unclear results add nothing. The result is Claude's judgement, so the folder name shows what Claude reported, which may not be the truth.
  - **No time:** the date is in the session folder. The exact start time is in `recording.json`, and file managers show it as the folder's date.
- **Files:**

  | File | What it holds | Opens with |
  |---|---|---|
  | `video.mp4` (or `video.webm`) | The video. See "Video format" | Finder preview, QuickTime, any video player |
  | `recording.json` | Everything: actions, console, network, DOM, storage, performance, plus the request text, scenario title, result and note | The dashcam player |
  | `console.log` | Console messages with time and level | Any text editor |
  | `network.har` | Network requests | Chrome DevTools: drop it on the Network tab |
  | `actions.md` | What Claude did, step by step, with the scenario result | A text editor or GitHub |

  The readable copies are written from `recording.json` when the recording ends, so they never disagree with it. Masking (Privacy settings) applies to them too.
- `recording.json` also has `status`: `recording` while it is written, `ended` once the scenario ends. A recording left at `recording` was interrupted. The player lists a recording only once it has ended (see "In the player").
- `recording.json` replaces the old samples' `session.json`. That name now belongs to the session folder.

### Choosing another folder

By default recordings go in each project. The "Save recordings in" setting can send them to **one folder for all projects** instead, such as `~/dashcam-recordings`. People might want this when:

- the project folder is synced by iCloud or Dropbox, which would upload the videos;
- they want no files in their projects at all;
- they want recordings on another disk.

In that folder, each project gets a subfolder, `<project folder name>_<short hash of its path>/`. Inside it, the session and recording layout is the same as in a project. There is no `.gitignore`, because the folder is outside every project.

- **Changing the setting** affects new recordings only. Existing recordings are not moved. The project list remembers every recordings folder a project has used, so the player still lists all of them.
- **Checking the folder:** the settings page checks the path as it is typed, and shows the problem under the field. The path must be a full path (`~` is allowed). The folder, or the nearest existing folder above it, must be writable. Nothing is created until the first recording.
- **When the folder can't be used** at recording time (removed, unplugged, not writable), recordings go in the project instead, and a toast says so.

### Video format

Videos are **MP4 (H.264)** by default, so they open wherever a person double-clicks them: Finder's preview, QuickTime, Windows' player, Slack, GitHub.

- **How:** dashcam captures the page's frames over the DevTools protocol (`Page.startScreencast`), draws them on a canvas in a hidden helper page of the same browser, and records that canvas with the browser's own H.264 encoder (MediaRecorder), so nothing has to be installed. The browser and page stay open; only the encoder is stopped and started at scenario boundaries. The code is `dev/record/video-capture.mjs`.
- **Written as it goes:** the encoder makes a keyframe every second and the MP4 is fragmented at keyframes, so a fragment reaches the file about every second. If recording stops early, even by a kill, the video up to about a second before plays.
- **Size:** the page's own area is captured at its CSS size (the window is sized so that area is exactly the viewport). The samples run at about 0.3–1 Mbit/s: a few seconds of a sign-in flow is 50–180 KB, the 16-second playground tour 1.9 MB.
- **Chromium has no H.264 encoder.** When the dashcam browser is the downloaded Chromium (no Chrome or Edge installed), videos are WebM (VP8 or VP9) whatever the setting says.
- **Setting:** "Video format" (`recording.videoFormat`) is *MP4* (default) or *WebM*. WebM is there for people who prefer an open format.
- **Converting in the player:** when a recording's video is WebM, the player offers **Convert to MP4**. The player plays the video once in the background and re-encodes it with the browser's H.264 encoder, so it takes about as long as the video. It saves `video.mp4` next to `video.webm`, points `recording.json` at the MP4, and keeps the WebM.
- The samples are recorded this way, as MP4, in the layout above (`dev/record/`).

### When the project folder can't be used

If `.dashcam/` can't be created or written in the project folder (read-only folder, no permission), recordings go to `~/.dashcam/recordings/<project folder name>_<short hash of its path>/`, the same layout as a chosen folder. The project list points there, so the player finds it the same way. A toast says where the recordings went.

When Claude is started in the home folder, the project is the home folder, so recordings land in `~/.dashcam/recordings/`. That is next to `settings.json` and `projects.json` and doesn't clash with them.

### Retention

Old recordings are deleted automatically, **a whole session folder at a time**:

- **Rule:** a session folder is deleted when its newest recording is older than the retention period. Deleting one recording at a time would leave sessions with holes in their numbering.
- **Period:** the "Delete recordings older than" setting. The default is **30 days**. The other choices are 7 days and never.
- **When:** when a session starts, and when the player server starts. No timer runs it in between.
- **How:** sessions are moved to the trash, so a mistake can be undone. On macOS and Linux this is a move into the trash folder and needs no OS permissions. Where moving to the trash isn't possible, the folder is deleted for good.
- **Kept:**
  - Sessions marked **Keep** in the player are never deleted. The mark is stored in `session.json`.
  - A session with a recording in progress is never deleted.
- **Scope:** only the recording folders of projects in `~/.dashcam/projects.json` are touched. Nothing else is.
- **Telling the person:** after deleting, dashcam says what it did in a toast, for example "Moved 3 old sessions (120 MB) to the trash."

A cap on total size, such as deleting the oldest sessions above 5 GB, is not part of the MVP.

### Commits

The first time dashcam creates `.dashcam/`, it writes `.dashcam/.gitignore` containing `*`. Git then ignores the whole folder:

- Recordings are never committed by `git add .`.
- The project's own `.gitignore` is not touched, so there is nothing to ask the person.
- To share one recording on purpose, `git add -f` still works.

`~/.dashcam/` is outside every project and never committed.

### The project list

`~/.dashcam/projects.json` lists the project folders that have recordings, and for each one every recordings folder it has used: the project's own, a chosen folder, the fallback. Recordings stay where they were written; the list only records where they are.

- A session adds its project the first time it records or opens the player. It asks the player server to add it (`POST /api/projects`), so the server is the only writer.
- The player server reads the list again on every request, so a player opened from any session sees every project, including ones added after the server started.
- When a project is added, recordings folders that no longer exist are dropped, and then projects with none left. The folder being added stays even before it exists, since its session may not have recorded yet.
- Writes go through a temporary file and a rename, one at a time, as with `settings.json`, so the file is never half written.
- Format: `{ "version": 1, "projects": [{ "path", "folders": [...], "addedAt" }] }`. Projects keep the order they were added in, which keeps recording keys stable.

### In the player

The recording list mirrors the folders on disk, **project → session → recording**, with the same names a file manager shows:

- The project and session the player was opened from are expanded at the top.
- Other sessions and projects are collapsed below, newest first.
- Each session and recording has a "Show in Finder" (or Explorer) action that opens its folder. This uses `open` / `explorer` / `xdg-open` and needs no OS permissions.
- While replaying, a folder button in the header opens the current recording's folder the same way. The server opens only folders of recordings it already lists, never a path sent by the page.
- **Finished recordings only.** A recording still being recorded (`status: "recording"`) is not listed and can't be opened. When a scenario ends, the browser host tells the player server, and open player windows read the list again, so it appears right away. An interrupted recording is finished too and is listed. The band's count follows the same rule.

### Player lifetime

**The player window closes only when the person closes it.** Nothing dashcam does closes it: not the session ending, not Off, not a reload or update of the mod, not time passing.

- **One shared server.** One player server (127.0.0.1, port 47121) serves every session and every player window. The first session that needs it starts it.
- **Not tied to any session.** The server starts itself detached (`--detach`: a new process group, no pipes back to Claude Code), so it keeps running when the session that started it ends, or when the mod is reloaded. Its output goes to `~/.dashcam/server.log`.
- **No idle shutdown.** The server keeps running while nothing uses it. It is small, and stopping it would leave open player windows dead. It goes away when the machine logs out or restarts, or when a newer dashcam replaces it.
- **Replaced, not lost.** When a session runs a newer dashcam (another server rev), it stops the old server and starts its own. Open player windows don't close: their event stream drops, they reconnect on their own, and they read the recording list and settings again, keeping the recording and moment they were on.
- **If the server is down,** an open window stays as it was and keeps trying to reconnect. The next Player button press, or the next recording, starts the server again.
- **Only its own pages.** Because the server stays up and its port is known, it answers only requests to its own address (`127.0.0.1`, `localhost` or `dashcam.localhost` on its port, which blocks DNS rebinding). It refuses requests another website's page makes (by `Origin` and `Sec-Fetch-Site`). Following a link to a player address from elsewhere still opens the player.

## Guide for Claude

This is the text dashcam gives Claude: in the tool descriptions, and as a system prompt section while dashcam is on. This document owns the wording. When the code changes it, update it here too.

The section is `hooks/guide.ts`. Where another mod answers the system prompt without passing it on (a security mod may), the guide goes with the prompt instead, unseen by the person: with every prompt that names dashcam, and, with "Test UI changes automatically" on, once with the session's first prompt. Its text:

> **Testing in the browser with dashcam**
>
> dashcam records browser tests. Its tools (`mcp__dashcam__*`) drive the dashcam browser, a Chrome or Edge window with its own profile, and record each test flow as a video with its console, network, DOM and storage.
>
> - Use the dashcam tools when the person asks for dashcam ("with dashcam", or the Korean "대시캠으로")*[standing]*. Don't use them for reading docs or other sites you aren't testing, and don't use another browser tool for that work.
> - Give each separate test flow its own scenario: `mcp__dashcam__scenario_start` with a short title of the goal, then the steps, then `mcp__dashcam__scenario_end` with the result. A request with two flows ("sign in and out, then try a wrong password") means two scenarios. Use `freshState: true` when a flow must not inherit an earlier sign-in or data.
> - Act with refs: navigate and snapshot return the page with a ref for each control (`[ref=e12]`); click, type, select and press take that ref.
> - Judge the result yourself: `pass` when the flow did what the request expected, `fail` when it didn't, `unclear` when you couldn't tell. Say why in `note`.
> - After testing, tell the person what you tested, the result of each scenario, any console errors or failed requests dashcam reported, and where the recordings were saved.

*[standing]*, only with "Test UI changes automatically" on: ", or when a standing instruction asks you to test your changes. The person turned on "Test UI changes automatically": after a change that affects what a page shows or does, open the app in the dashcam browser and exercise the change the way a user would. Changes that don't reach a page need no browser test (docs, build scripts, backend code with no visible effect). If you can't tell, test."

A prompt that names dashcam also gets this note, unseen by the person: "The person asked for dashcam in this request: do the browser work with the dashcam tools (mcp__dashcam__*), one scenario per test flow, so it is recorded."

### The tools

Listed as `mcp__dashcam__<name>`, served by the session's browser host (`host/session.mjs`). Descriptions in `hooks/tools.ts`.

| Tool | What it does |
|---|---|
| `scenario_start` | Starts one recording: `title`, `freshState` |
| `scenario_end` | Ends it with `result` and `note`; answers where it was saved, plus its console errors and failed requests (when "Send a summary to Claude" is on) |
| `navigate` | Opens a URL, or `back`, `forward`, `reload` |
| `snapshot` | The page as text: headings, landmarks, text, and each control with a ref (`[ref=e12]`). Refs stay on the elements between snapshots and are left out of the recorded DOM |
| `click`, `type`, `select`, `press` | UI actions on a ref. `type` masks password fields, and any value with `secret` |
| `wait` | For a text to appear or go, or for some seconds (at most 10) |
| `screenshot` | The page as an image |
| `tabs` | Lists, selects or closes tabs |
| `logs` | Console and network of the open recording so far |

Every action answers with the page afterwards (title, URL, the recording in progress, new console errors and failed requests, and the snapshot), so Claude rarely needs a separate snapshot.

### Safety nets

| If Claude… | dashcam… |
|---|---|
| starts acting without a scenario | opens one, titled with the request text. The tool result reminds Claude to use scenarios for the next flow |
| leaves a scenario open when the request ends | closes it with result `unclear` |
| was asked for dashcam but used another browser tool | does nothing. The hidden note on the prompt is the only nudge, and the other tool is not blocked |
| (standing instruction on) changed UI files but ran no dashcam test | asks Claude once, when the request ends (`turn.complete`), to test the change with dashcam. Only with the "Test UI changes automatically" setting on, and never twice for one request. UI files include `.tsx`, `.jsx`, `.vue`, `.svelte`, `.css`, `.html` and similar |

## Examples

| Request | Standing instruction | Browser | Recordings |
|---|---|---|---|
| Add a comment feature | off | none, or another tool | 0 |
| Add a comment feature and test it with dashcam | — | dashcam | 1 |
| Add a comment feature | **on** | dashcam (Claude tests) | 1 |
| Fix a typo in the README | on | none (nothing on a page changed) | 0 |
| With dashcam: sign in with the test account and sign out, then try the wrong-password account | — | dashcam | **2** (two scenarios) |
| With dashcam, open the home page and take a screenshot | — | dashcam | 0 (no UI action) |
| With dashcam, test sign-in (while **paused**) | — | dashcam | 0 |
| With dashcam, test sign-in (session is **off**) | — | none (tools not offered) | 0 |
| Read the React docs on Suspense | on | another tool | 0 |

## Edge cases

- **Follow-ups ("do it again", "now try on mobile size"):** Claude keeps using the dashcam browser for a follow-up to a dashcam request. Each follow-up request makes its own recordings.
- **Subagents:** dashcam tool calls from a subagent belong to the request that started it, and its scenarios count like any others.
- **Several tabs or popups:** the video follows the active tab. When a link or script opens a tab or popup, recording moves to it, and the switch is marked on the timeline (and back again when it closes). Console and network are collected from every tab in the recording, each entry tagged with its tab. The tools act on the active tab.
- **Several sessions at once:** each session gets its own browser profile, because one profile can be used by only one browser at a time.
- **The person interrupts (Esc):** the open recording ends and is kept if it has a UI action, with result `unclear`.
- **The browser crashes or is closed by the person:** the open recording ends the same way. The next dashcam tool call opens a new browser.
- **Staging and other remote sites:** nothing special. The trigger is the request, not the address.
- **Rewinding past a recording:** after a rewind, recordings made in the abandoned part of the conversation are still on disk. To the conversation they never happened. They are kept, never deleted, and stay in the session folder. `recording.json` stores the session id that made each recording and when. The player marks a recording as "Before a rewind" when it was made in an earlier id after that id's fork point (the time in `rewindEdges`). Recordings made before the fork point are still part of the conversation and are not marked. The next recordings continue the numbering, so nothing is overwritten.

## Settings

The choices a person may change are settings, in `player/settings-schema.js`, shown on the player's settings page. Everything else in this document is fixed behaviour.

| Setting | Default | Decision it changes |
|---|---|---|
| Record when Claude uses the dashcam browser (`recording.enabled`) | on | Off works like Pause in every session |
| Record video (`recording.video`) | on | Off keeps logs, network and snapshots only. The player then shows the timeline without a video |
| Video format (`recording.videoFormat`) | MP4 | WebM instead. The downloaded Chromium always records WebM |
| When Claude uses dashcam (`recording.trigger`) | When asked | *Also test UI changes automatically* turns on the standing instruction (section 1) |
| Keep recordings without clicks or typing (`recording.keepWithoutActions`) | off | The UI-action rule (section 2) |
| Browser (`browser.app`) | Automatic | Automatic means Chrome, then Edge. Or one of them. Chromium works only where a Playwright Chromium is already installed |
| Browser window (`browser.show`) | Show while Claude works | *Run in the background*: no window, same recording |
| Page size (`browser.viewport`) | 1280 × 800 | The page area of the dashcam browser, which is also the video size: 1024 × 768, 1280 × 800, 1440 × 900 or 1920 × 1080 |
| Open the player when a recording ends (`after.openPlayer`) | Only when there are problems | |
| Send a summary to Claude (`after.summaryToClaude`) | on | |
| Mask password fields / tokens and cookies (`privacy.*`) | on | |
| Save recordings in (`storage.location`) | Each project | *One folder for all projects* (see "Choosing another folder") |
| Folder (`storage.folder`) | empty | The folder used by the option above. Checked as it is typed |
| Delete sessions whose newest recording is older than (`storage.retention`) | 30 days | Retention period |
| Move deleted sessions to the trash (`storage.useTrash`) | on | Off deletes for good |
| Rename session folders when the session is renamed (`storage.followTitle`) | on | Off keeps the first folder name |
| Add "_fail" to folders of failed scenarios (`storage.markFailed`) | on | The `_fail` suffix |
| Player: theme, speed, follow, time format (`player.*`) | | |
| Language (`player.language`) | System | UI language of the player and the band. System follows the browser for the player and the system locale for the band |

Removed from earlier drafts: "Sites to record" and "Extra hosts" (the trigger is the request, not the address).

Not settings: the Keep mark on a session (set in the player), and Off and Pause (per session, from the band or `/dashcam`).

### UI language

Only the interface is translated; code, identifiers, logs and these documents stay English. The player's packs are `player/i18n/<lang>.js`, with English (`en.js`) as the source of truth and fallback for any missing key. Labels and help of settings come from the schema in English and are looked up in the pack by `settings.<key>.label` / `.help` / `.option.<value>`. The mod's band, toasts and command replies use the tables in `hooks/messages.ts`. Recorded data (console text, URLs, network, DOM) and the texts copied "For Claude" are never translated. Adding a language means a new pack file, a table in `messages.ts` and an option in `player.language`.

## Open questions

- **Video capture experiment (done, 2026-12-08):** Playwright records one video per page for its whole life, and only as WebM, so dashcam captures frames over the DevTools protocol instead and encodes MP4 itself. Measured with installed Chrome 158 on macOS, headless and headed:
  - **Encoder:** `video/mp4;codecs=avc1` is available to MediaRecorder in Chrome, headless and headed. Edge is not checked yet. Chromium falls back to WebM.
  - **Alignment:** a frame reaches the video within about 10 ms of the time the page drew it (median), at most about 150 ms, and up to about 0.8 s while the page's main thread is blocked. In the player a click and its effect line up within one or two frames, so the video offset stays 0.
  - **Page slowdown:** none measurable. The page's own frame rate was 58–62 fps without capture and 57–61 fps with it.
  - **Stopped mid-recording:** a run killed after 7 s left a 6.2 s MP4 that plays and seeks. Without a forced keyframe every second, a still page wrote nothing in 7 s, so the keyframe interval is required.
  - **Window size:** the screencast sends what the window shows, not Playwright's emulated viewport, so the window itself is sized to the viewport.
  - **Not solved:** a response the page never reads (the 401 of a wrong password) reports no "finished" event and its body can't be read afterwards; the request ends at its response time with no body. The last frame of a video can come up to about 0.2 s before the recording's own end, so the final snapshot may sit just past the video's end.
- **The end-of-request check (answered):** the mod API has `turn.complete`, so dashcam can close open scenarios and run the safety net when a request ends.
- **Profile lifetime:** a profile per session is simple. A profile per project would keep sign-ins across sessions but has to handle two sessions on one project.
- **Trash on Windows:** how to move a folder to the Recycle Bin without extra permissions needs checking. Until then, Windows falls back to deleting for good.
- **The Keep mark:** the player needs a way to mark a session Keep (see Retention).
- **Stopping the server by hand:** there is no button for it, since it never needs stopping. If one is wanted, it belongs in the player's settings ("Stop the player server"), not on a timer.
