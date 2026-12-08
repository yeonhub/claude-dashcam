// The dashcam browser tools Claude calls, listed as mcp__dashcam__<name>.
// Each is served by the session's browser host (host/session.mjs, `tools`).
// Their wording follows docs/recording-policy.md, "Guide for Claude".

type Schema = Record<string, unknown>
export type DashcamTool = { name: string; description: string; inputSchema: Schema; isReadOnly?: true }

const ref = { type: 'string', description: 'The element\'s ref from the latest snapshot, such as "e12".' }
const element = { type: 'string', description: 'A few words naming the element as a person would ("Log in button"). Shown in the recording.' }

export const TOOLS: readonly DashcamTool[] = [
  {
    name: 'scenario_start',
    description:
      'Start recording one test flow in the dashcam browser. Call it before each separate flow ("sign in and sign out", then "wrong password"): each scenario becomes its own recording with its own result. Opens the dashcam browser if needed.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'A short title of the goal, such as "Sign in with a wrong password". Names the recording.' },
        freshState: { type: 'boolean', description: 'Clear cookies and storage first, so the flow does not inherit an earlier sign-in or data.' },
      },
      required: ['title'],
    },
  },
  {
    name: 'scenario_end',
    description:
      'End the scenario being recorded, with your judgement: pass when the flow did what the request expected, fail when it did not, unclear when you could not tell. Returns where it was saved and the console errors and failed requests it caught.',
    inputSchema: {
      type: 'object',
      properties: {
        result: { type: 'string', enum: ['pass', 'fail', 'unclear'] },
        note: { type: 'string', description: 'Why, in a sentence: what you saw.' },
      },
      required: ['result'],
    },
  },
  {
    name: 'navigate',
    description:
      'Open a URL in the dashcam browser (its own Chrome or Edge window, recorded by dashcam), or go "back", "forward" or "reload". Returns the page as a snapshot with refs for the other tools.',
    inputSchema: {
      type: 'object',
      properties: { url: { type: 'string', description: 'A URL such as http://localhost:3000/login, or "back", "forward", "reload".' } },
      required: ['url'],
    },
  },
  {
    name: 'snapshot',
    description: 'Read the current page of the dashcam browser: headings, text and every control with a ref. Use it to find refs before acting.',
    inputSchema: { type: 'object', properties: {} },
    isReadOnly: true,
  },
  {
    name: 'click',
    description: 'Click an element in the dashcam browser by its ref. Returns the page afterwards.',
    inputSchema: {
      type: 'object',
      properties: { ref, element, double: { type: 'boolean', description: 'Double-click.' } },
      required: ['ref', 'element'],
    },
  },
  {
    name: 'type',
    description:
      'Type text into a field in the dashcam browser, replacing what is there. Password fields are masked in the recording; set secret for other secret values (tokens, codes).',
    inputSchema: {
      type: 'object',
      properties: {
        ref,
        element,
        text: { type: 'string' },
        submit: { type: 'boolean', description: 'Press Enter afterwards.' },
        secret: { type: 'boolean', description: 'Mask this value in the recording.' },
      },
      required: ['ref', 'element', 'text'],
    },
  },
  {
    name: 'select',
    description: 'Choose one or more options of a select element in the dashcam browser, by their visible text.',
    inputSchema: {
      type: 'object',
      properties: { ref, element, values: { type: 'array', items: { type: 'string' } } },
      required: ['ref', 'element', 'values'],
    },
  },
  {
    name: 'press',
    description: 'Press a key in the dashcam browser ("Enter", "Escape", "ArrowDown", "Control+a"), on an element when a ref is given.',
    inputSchema: {
      type: 'object',
      properties: { key: { type: 'string' }, ref, element },
      required: ['key'],
    },
  },
  {
    name: 'wait',
    description: 'Wait in the dashcam browser until a text appears or disappears (up to 10 s), or for a number of seconds.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Wait until this text is visible.' },
        gone: { type: 'string', description: 'Wait until this text is gone.' },
        seconds: { type: 'number', description: 'Wait this long (at most 10).' },
      },
    },
  },
  {
    name: 'screenshot',
    description: 'See the dashcam browser\'s page as an image. Use it when layout or visuals matter; the snapshot is enough for text and controls.',
    inputSchema: { type: 'object', properties: { fullPage: { type: 'boolean' } } },
    isReadOnly: true,
  },
  {
    name: 'tabs',
    description:
      'List the dashcam browser\'s tabs, or select or close one. When a link opens a new tab or popup, the tools and the video move to it on their own.',
    inputSchema: {
      type: 'object',
      properties: { action: { type: 'string', enum: ['list', 'select', 'close'] }, tab: { type: 'number' } },
    },
  },
  {
    name: 'logs',
    description: 'The console messages and network requests of the scenario being recorded so far.',
    inputSchema: { type: 'object', properties: {} },
    isReadOnly: true,
  },
]

// Files whose change affects what a page shows or does (the safety net for
// "Test UI changes automatically").
export const UI_FILE = /\.(tsx|jsx|vue|svelte|astro|css|scss|sass|less|html|htm|mdx)$/i
