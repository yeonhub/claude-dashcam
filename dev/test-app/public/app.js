// dashcam playground. Every button does one thing a recording should catch;
// its id (e.g. #net-500) is what a scenario clicks.
const $ = s => document.querySelector(s)
const sleep = ms => new Promise(r => setTimeout(r, ms))

// ---------- activity log on the page ----------
function note(text, kind = '') {
  const li = document.createElement('li')
  li.className = kind
  li.textContent = `${(performance.now() / 1000).toFixed(2)}s  ${text}`
  $('#activity').prepend(li)
}
async function call(label, url, init) {
  const started = performance.now()
  try {
    const r = await fetch(url, init)
    const type = r.headers.get('content-type') ?? ''
    const body = type.includes('json') ? await r.json() : await r.text()
    note(`${label} → ${r.status} (${Math.round(performance.now() - started)}ms)`, r.ok ? 'ok' : 'err')
    return { r, body }
  } catch (err) {
    note(`${label} → ${err.name}: ${err.message}`, 'err')
    throw err
  }
}
const quiet = p => p.catch(() => {})

// ---------- the buttons ----------
class PaymentError extends Error {
  constructor(message, options) {
    super(message, options)
    this.name = 'PaymentError'
    this.code = 'card_declined'
  }
}
const leaks = []

const SECTIONS = [
  {
    title: 'Console',
    hint: 'Every level, objects, groups, tables, a burst.',
    items: [
      ['log-levels', 'All levels', () => {
        console.log('log: plain message', 42, true)
        console.info('info: user opened the playground')
        console.debug('debug: cache hit', { key: 'items:page1' })
        console.warn('warn: deprecated option "legacyMode"')
        console.error('error: could not save draft')
      }],
      ['log-object', 'Object', () => console.log('order', { id: 'ord_19', total: 42.5, lines: [{ sku: 'A1', qty: 2 }, { sku: 'B7', qty: 1 }], user: { id: 7, roles: ['admin'] } })],
      ['log-table', 'Table', () => console.table([{ name: 'Mina', score: 91 }, { name: 'Jun', score: 78 }, { name: 'Ari', score: 85 }])],
      ['log-group', 'Group', () => {
        console.group('checkout')
        console.log('validate cart')
        console.log('reserve stock')
        console.groupEnd()
      }],
      ['log-assert', 'Assert fails', () => console.assert(1 + 1 === 3, 'math is broken: 1 + 1 !== 3')],
      ['log-burst', '200 logs', () => {
        for (let i = 0; i < 200; i++) console.log(`tick ${i}`)
      }],
    ],
  },
  {
    title: 'Errors',
    hint: 'Uncaught, async, rejected promises, resource errors.',
    items: [
      ['err-throw', 'throw Error', () => {
        throw new Error('Something went wrong in a click handler')
      }, 'bad'],
      ['err-type', 'TypeError', () => {
        const user = null
        return user.profile.name
      }, 'bad'],
      ['err-reference', 'ReferenceError', () => notDefinedAnywhere(), 'bad'],
      ['err-timeout', 'Error in setTimeout', () => setTimeout(() => JSON.parse('{ broken json'), 100), 'bad'],
      ['err-promise', 'Unhandled rejection', () => Promise.reject(new Error('Promise rejected and nobody caught it')), 'bad'],
      ['err-cause', 'Error with cause', () => {
        throw new PaymentError('Payment failed', { cause: new Error('card declined by issuer') })
      }, 'bad'],
      ['err-caught', 'Caught + console.error', () => {
        try {
          JSON.parse('<html>')
        } catch (err) {
          console.error('Failed to parse config:', err)
        }
      }],
      ['err-img', 'Broken image', () => {
        $('#broken-img').src = `/img/missing.png?${Date.now()}`
      }, 'bad'],
    ],
  },
  {
    title: 'Network: outcomes',
    hint: 'Success, client and server errors, redirects.',
    items: [
      ['net-ok', 'GET 200', () => quiet(call('GET /api/ok', '/api/ok'))],
      ['net-redirect', '302 → 200', () => quiet(call('GET /api/redirect', '/api/redirect'))],
      ['net-400', '400', () => quiet(call('POST 400', '/api/status/400', { method: 'POST' })), 'bad'],
      ['net-401', '401', () => quiet(call('GET 401', '/api/status/401')), 'bad'],
      ['net-404', '404', () => quiet(call('GET 404', '/api/status/404')), 'bad'],
      ['net-422', '422', () => quiet(call('PUT 422', '/api/status/422', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'nope' }) })), 'bad'],
      ['net-429', '429', () => quiet(call('GET 429', '/api/status/429')), 'bad'],
      ['net-500', '500', () => quiet(call('POST 500', '/api/status/500', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'hello' }) })), 'bad'],
      ['net-503', '503', () => quiet(call('GET 503', '/api/status/503')), 'bad'],
    ],
  },
  {
    title: 'Network: failures & timing',
    hint: 'Slow, aborted, refused, CORS, wrong content type.',
    items: [
      ['net-slow', 'Slow 2s', () => quiet(call('GET slow 2s', '/api/slow?ms=2000')), 'slow'],
      ['net-abort', 'Abort after 500ms', () => {
        const c = new AbortController()
        setTimeout(() => c.abort(), 500)
        return quiet(call('GET /api/hang (aborted)', '/api/hang', { signal: c.signal }))
      }, 'bad'],
      ['net-refused', 'Connection refused', () => quiet(call('GET :65530 (refused)', 'http://127.0.0.1:65530/nothing')), 'bad'],
      ['net-cors', 'CORS blocked', () => quiet(call('GET cross-origin', `${location.protocol}//localhost:${location.port}/api/ok`.replace('localhost', location.hostname === 'localhost' ? '127.0.0.1' : 'localhost'))), 'bad'],
      ['net-html', 'HTML instead of JSON', async () => {
        const r = await fetch('/api/html-instead-of-json')
        note(`GET html-instead-of-json → ${r.status}`)
        await r.json() // throws: Unexpected token '<'
      }, 'bad'],
      ['net-parallel', '5 in parallel', () => Promise.all([1, 2, 3, 4, 5].map(i => quiet(call(`GET parallel ${i}`, `/api/slow?ms=${i * 150}`))))],
      ['net-large', 'Large JSON (1500 items)', () => quiet(call('GET /api/large', '/api/large'))],
    ],
  },
  {
    title: 'Network: request kinds',
    hint: 'Bodies, headers, XHR, beacon, cookies.',
    items: [
      ['net-post-json', 'POST JSON', () => quiet(call('POST echo json', '/api/echo?source=playground', { method: 'POST', headers: { 'content-type': 'application/json', 'x-request-id': crypto.randomUUID() }, body: JSON.stringify({ title: 'New item', tags: ['a', 'b'], draft: false }) }))],
      ['net-post-form', 'POST form', () => quiet(call('POST echo form', '/api/echo', { method: 'POST', body: new URLSearchParams({ q: 'dash cam', page: '2' }) }))],
      ['net-auth', 'Authorization header', () => quiet(call('GET echo auth', '/api/echo', { headers: { authorization: 'Bearer test-token-not-real' } }))],
      ['net-text', 'text/plain', () => quiet(call('GET /api/text', '/api/text'))],
      ['net-xhr', 'XMLHttpRequest', () => {
        const x = new XMLHttpRequest()
        x.open('GET', '/api/ok')
        x.onload = () => note(`XHR /api/ok → ${x.status}`, 'ok')
        x.send()
      }],
      ['net-beacon', 'sendBeacon', () => {
        navigator.sendBeacon('/api/beacon', JSON.stringify({ event: 'clicked_beacon', at: Date.now() }))
        note('beacon sent')
      }],
      ['net-login', 'Log in (sets cookie)', () => quiet(call('POST /api/login', '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'tester@example.com' }) }))],
      ['net-me', 'GET /api/me', () => quiet(call('GET /api/me', '/api/me'))],
      ['net-logout', 'Log out', () => quiet(call('POST /api/logout', '/api/logout', { method: 'POST' }))],
    ],
  },
  {
    title: 'Storage',
    hint: 'Shows up in Application, with changes per action.',
    items: [
      ['st-local', 'localStorage set', () => {
        localStorage.setItem('theme', ['dark', 'light'][Math.floor(Math.random() * 2)])
        localStorage.setItem('cart', JSON.stringify({ items: [{ sku: 'A1', qty: 2 }], updatedAt: Date.now() }))
        note('localStorage: theme, cart')
      }],
      ['st-session', 'sessionStorage set', () => {
        sessionStorage.setItem('wizardStep', String(Math.floor(Math.random() * 4) + 1))
        note('sessionStorage: wizardStep')
      }],
      ['st-cookie', 'document.cookie', () => {
        document.cookie = `consent=analytics; path=/; max-age=3600`
        note('cookie: consent')
      }],
      ['st-remove', 'Remove cart', () => {
        localStorage.removeItem('cart')
        note('localStorage: removed cart')
      }],
      ['st-clear', 'Clear all', () => {
        localStorage.clear()
        sessionStorage.clear()
        document.cookie = 'consent=; path=/; max-age=0'
        note('cleared storage')
      }],
    ],
  },
  {
    title: 'DOM',
    hint: 'Shows up in Elements at each moment.',
    items: [
      ['dom-add', 'Add list item', () => addItems(1)],
      ['dom-add-many', 'Add 300 items', () => addItems(300)],
      ['dom-remove', 'Remove last', () => {
        $('#list').lastElementChild?.remove()
        updateCount()
      }],
      ['dom-clear', 'Clear list', () => {
        $('#list').replaceChildren()
        updateCount()
      }],
      ['dom-modal', 'Open modal', () => {
        $('#modal-at').textContent = new Date().toLocaleTimeString()
        $('#modal').hidden = false
      }],
    ],
  },
  {
    title: 'Navigation',
    hint: 'SPA routes, hash, full page loads.',
    items: [
      ['nav-settings', 'pushState /settings', () => go('/settings')],
      ['nav-item', 'pushState /items/42', () => go('/items/42')],
      ['nav-hash', 'Hash #section-2', () => {
        location.hash = 'section-2'
      }],
      ['nav-back', 'history.back()', () => history.back()],
      ['nav-page2', 'Full load /page2', () => {
        location.href = '/page2'
      }],
      ['nav-reload', 'Reload', () => location.reload()],
    ],
  },
  {
    title: 'Performance',
    hint: 'Shows up in the Performance charts.',
    items: [
      ['perf-block', 'Block main thread 600ms', () => {
        const end = performance.now() + 600
        while (performance.now() < end) {}
        note('blocked the main thread for 600ms')
      }, 'slow'],
      ['perf-memory', 'Allocate ~30MB', () => {
        leaks.push(Array.from({ length: 1_000_000 }, (_, i) => ({ i, s: `v${i}` })))
        note(`kept ${leaks.length} big arrays alive`)
      }, 'slow'],
      ['perf-listeners', 'Leak 500 listeners', () => {
        for (let i = 0; i < 500; i++) window.addEventListener('resize', () => i)
        note('added 500 resize listeners')
      }],
      ['perf-thrash', 'Layout thrash', () => {
        const box = document.createElement('div')
        box.className = 'thrash'
        document.body.append(box)
        for (let i = 0; i < 400; i++) {
          box.style.height = `${i}px`
          void box.offsetHeight
        }
        box.remove()
        note('forced 400 layouts')
      }],
      ['perf-free', 'Free memory', () => {
        leaks.length = 0
        note('released the big arrays')
      }],
    ],
  },
]

// ---------- helpers for the cards ----------
function addItems(n) {
  const list = $('#list')
  const start = list.children.length
  const frag = document.createDocumentFragment()
  for (let i = 0; i < n; i++) {
    const li = document.createElement('li')
    li.textContent = `Item ${start + i + 1}`
    li.dataset.id = String(start + i + 1)
    frag.append(li)
  }
  list.append(frag)
  updateCount()
}
const updateCount = () => ($('#list-count').textContent = String($('#list').children.length))

function showRoute() {
  $('#route').textContent = location.pathname + location.search + location.hash
  for (const a of document.querySelectorAll('[data-route]')) a.classList.toggle('on', a.getAttribute('href') === location.pathname)
}
function go(path) {
  history.pushState({ path }, '', path)
  showRoute()
  note(`route ${path}`)
  console.info('[router] navigated to', path)
}

// ---------- render ----------
$('#cards').innerHTML = SECTIONS.map(
  s => `<div class="card"><h2>${s.title}</h2><p class="hint">${s.hint}</p><div class="btns">${s.items
    .map(([id, label, , cls]) => `<button id="${id}" class="${cls ?? ''}">${label}</button>`)
    .join('')}</div></div>`,
).join('')

const byId = new Map(SECTIONS.flatMap(s => s.items.map(([id, , run]) => [id, run])))
$('#cards').addEventListener('click', e => {
  const button = e.target.closest('button')
  if (!button) return
  button.classList.add('flash')
  setTimeout(() => button.classList.remove('flash'), 250)
  note(`clicked ${button.textContent}`)
  // Not caught on purpose: thrown errors and rejections stay uncaught.
  const result = byId.get(button.id)?.()
  if (result instanceof Promise) result.then(() => {})
})

document.querySelector('[data-route]')?.closest('nav')?.addEventListener('click', e => {
  const a = e.target.closest('a[data-route]')
  if (!a) return
  e.preventDefault()
  go(a.getAttribute('href'))
})
window.addEventListener('popstate', () => {
  showRoute()
  note(`popstate ${location.pathname}`)
})
window.addEventListener('hashchange', () => {
  showRoute()
  note(`hash ${location.hash}`)
})

$('#form').addEventListener('submit', async e => {
  e.preventDefault()
  const data = Object.fromEntries(new FormData(e.target))
  if (!String(data.email).includes('@')) {
    console.warn('[form] invalid email', data.email)
    note('form: invalid email', 'err')
    return
  }
  await quiet(call('POST /api/login (form)', '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: data.email, plan: data.plan, agree: !!data.agree }) }))
})
$('#modal-close').addEventListener('click', () => ($('#modal').hidden = true))
$('#broken-img').addEventListener('error', () => note('image failed to load', 'err'))

showRoute()
addItems(3)
console.info('[playground] ready', { buttons: byId.size, path: location.pathname })
