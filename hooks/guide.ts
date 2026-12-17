// What dashcam tells Claude. docs/recording-policy.md ("Guide for Claude")
// owns the wording; keep the two in step.

// The Korean word for dashcam and "with", spelled as escapes so the source
// stays ASCII (Korean text otherwise lives only in the locale tables).
const KO_DASHCAM = '\uB300\uC2DC\uCEA0'
const KO_WITH = '\uC73C\uB85C'

const BASE = `# Testing in the browser with dashcam

dashcam records browser tests. Its tools (mcp__dashcam__*) drive the dashcam browser, a Chrome or Edge window with its own profile, and record each test flow as a video with its console, network, DOM and storage.

- Use the dashcam tools when the person asks for dashcam ("with dashcam", or the Korean "${KO_DASHCAM}${KO_WITH}"){standing}. Don't use them for reading docs or other sites you aren't testing, and don't use another browser tool for that work.
- Give each separate test flow its own scenario: mcp__dashcam__scenario_start with a short title of the goal, then the steps, then mcp__dashcam__scenario_end with the result. A request with two flows ("sign in and out, then try a wrong password") means two scenarios. Use freshState: true when a flow must not inherit an earlier sign-in or data.
- Act with refs: navigate and snapshot return the page with a ref for each control ([ref=e12]); click, type, select and press take that ref.
- Judge the result yourself: pass when the flow did what the request expected, fail when it didn't, unclear when you couldn't tell. Say why in note.
- After testing, tell the person what you tested, the result of each scenario, any console errors or failed requests dashcam reported, and where the recordings were saved.`

const STANDING = `, or when a standing instruction asks you to test your changes. The person turned on "Test UI changes automatically": after a change that affects what a page shows or does, open the app in the dashcam browser and exercise the change the way a user would. Changes that don't reach a page need no browser test (docs, build scripts, backend code with no visible effect). If you can't tell, test`

export function guide(isStanding: boolean): string {
  return BASE.replace('{standing}', isStanding ? STANDING : '')
}

// Attached, unseen by the person, to a prompt that names dashcam.
export const KEYWORD_NOTE =
  'The person asked for dashcam in this request: do the browser work with the dashcam tools (mcp__dashcam__*), one scenario per test flow, so it is recorded.'

// Sent once when a request changed UI files with "Test UI changes
// automatically" on but ran no dashcam test.
export const NUDGE =
  'dashcam: this request changed UI files but did not test them in the dashcam browser. Test the change now with the dashcam tools (one scenario per flow), then report the results.'

// Matches a prompt that asks for dashcam.
export const KEYWORD = new RegExp(`dashcam|${KO_DASHCAM}`, 'i')
