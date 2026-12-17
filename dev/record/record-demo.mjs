// Records the Tern Notes sample session: two requests, three scenarios.
//   node dev/record/record-demo.mjs
import { openSession } from './dashcam-recorder.mjs'
import { BASE, SAMPLES, describe, withTestApp } from './test-app.mjs'

await withTestApp(async () => {
  const session = await openSession({
    root: SAMPLES,
    title: 'Tern Notes tests',
    claudeSession: 'sample01-7e1d-4c2a-9b55-0d3f6a1c8e42',
    project: '~/projects/tern-notes',
    date: '2026-12-08',
    viewport: { width: 1024, height: 640 },
  })
  const signIn = async (act, password) => {
    await act.goto(`${BASE}/notes/login`)
    await act.pause(300)
    await act.fill('#email', 'yeon@example.com')
    await act.fill('#password', password, { secret: true })
    await act.click('button[type=submit]', 'Log in')
  }
  try {
    session.request('With dashcam: sign in with the test account and sign out, then try signing in with a wrong password')

    let act = await session.startScenario({ title: 'Sign in and sign out' })
    await signIn(act, 'hunter2!')
    await act.waitForURL(`${BASE}/notes/posts/42`)
    await act.page.waitForSelector('#comment')
    await act.pause(700)
    await act.click('#logout', 'Log out')
    await act.waitForURL(`${BASE}/notes/login`)
    await act.pause(600)
    console.log(describe(await session.endScenario({ result: 'pass' })))

    act = await session.startScenario({ title: 'Wrong password', freshState: true })
    await signIn(act, 'hunter3?')
    await act.page.waitForSelector('#login-error:not([hidden])')
    await act.pause(900)
    console.log(describe(await session.endScenario({ result: 'pass', note: "Shows 'Wrong email or password'" })))

    session.request('With dashcam, add a comment to post 42')

    act = await session.startScenario({ title: 'Add a comment' })
    await signIn(act, 'hunter2!')
    await act.waitForURL(`${BASE}/notes/posts/42`)
    await act.page.waitForSelector('#comment')
    await act.pause(400)
    await act.click('#comment', 'Comment box')
    await act.fill('#comment', 'Nice post! Trying this in the desktop app.')
    await act.pause(200)
    await act.click('#comment-form button', 'Add comment')
    await act.pause(1200)
    console.log(
      describe(
        await session.endScenario({
          result: 'fail',
          note: 'POST /notes/api/posts/42/comments answers 500, then the page throws TypeError: Cannot read properties of undefined (reading \'user\'). The comment never appears.',
        }),
      ),
    )
  } finally {
    await session.close()
  }
})
