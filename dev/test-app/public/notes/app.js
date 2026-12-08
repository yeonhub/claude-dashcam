// Tern Notes: a small single-page app under /notes with a planted client bug.
const app = document.querySelector('#app')
const who = document.querySelector('#who')
const logout = document.querySelector('#logout')

const track = event => navigator.sendBeacon?.('/notes/api/analytics', JSON.stringify({ event, at: Date.now() }))

function go(path) {
  history.pushState({}, '', path)
  route()
}

function route() {
  if (location.pathname.startsWith('/notes/posts/')) return renderPost()
  return renderLogin()
}

logout.addEventListener('click', async () => {
  await fetch('/notes/api/logout', { method: 'POST' })
  localStorage.removeItem('tern.user')
  sessionStorage.removeItem('tern.lastLogin')
  console.info('[auth] logged out')
  track('logout')
  go('/notes/login')
})

function renderLogin() {
  document.title = 'Log in · Tern Notes'
  who.textContent = ''
  logout.hidden = true
  app.innerHTML = `
    <form class="card" id="login">
      <h1>Log in</h1>
      <label for="email">Email</label>
      <input id="email" name="email" type="email" autocomplete="username" />
      <label for="password">Password</label>
      <input id="password" name="password" type="password" autocomplete="current-password" />
      <button type="submit">Log in</button>
      <p class="toast" id="login-error" hidden></p>
    </form>`
  document.querySelector('#login').addEventListener('submit', async e => {
    e.preventDefault()
    const email = document.querySelector('#email').value
    const password = document.querySelector('#password').value
    const res = await fetch('/notes/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    })
    if (!res.ok) {
      const error = document.querySelector('#login-error')
      error.textContent = res.status === 401 ? 'Wrong email or password' : 'Enter your email and password'
      error.hidden = false
      console.warn('[auth] login failed:', res.status)
      track('login_failed')
      return
    }
    const { user } = await res.json()
    localStorage.setItem('tern.user', JSON.stringify(user))
    sessionStorage.setItem('tern.lastLogin', new Date().toISOString())
    console.info('[auth] logged in as', user.name)
    track('login')
    go('/notes/posts/42')
  })
}

async function renderPost() {
  const user = JSON.parse(localStorage.getItem('tern.user') ?? 'null')
  who.textContent = user ? `Signed in as ${user.name}` : ''
  logout.hidden = false
  app.innerHTML = `<div class="card"><p>Loading…</p></div>`
  const { post } = await (await fetch('/notes/api/posts/42')).json()
  document.title = `${post.title} · Tern Notes`
  console.debug('[posts] loaded post', post.id, 'with', post.comments.length, 'comments')
  app.innerHTML = `
    <article class="card">
      <h1>${post.title}</h1>
      <p>${post.body}</p>
      <ul class="comments" id="comments">
        ${post.comments.map(c => `<li><b>${c.user.name}</b>${c.text}</li>`).join('')}
      </ul>
      <form id="comment-form">
        <label for="comment">Add a comment</label>
        <textarea id="comment" name="comment"></textarea>
        <button type="submit">Add comment</button>
      </form>
    </article>`
  document.querySelector('#comment-form').addEventListener('submit', e => {
    e.preventDefault()
    const text = document.querySelector('#comment').value
    console.warn('[comments] draft not saved locally before posting')
    track('comment_submit')
    fetch('/notes/api/posts/42/comments', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
    })
      .then(res => {
        if (!res.ok) console.error('[comments] failed to post comment:', res.status, res.statusText)
        return res.json()
      })
      .then(data => {
        // The planted client bug: an error body has no `comment`, and this
        // renders it anyway (in a timer, so it surfaces as an uncaught error).
        setTimeout(() => appendComment(data))
      })
  })
}

function appendComment(data) {
  const li = document.createElement('li')
  li.innerHTML = `<b>${data.comment.user.name}</b>${data.comment.text}`
  document.querySelector('#comments').append(li)
}

addEventListener('popstate', route)
route()
