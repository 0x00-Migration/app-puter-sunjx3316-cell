import { test, expect } from 'acdev/test'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

function pageChanged(error: unknown) {
  return error instanceof Error && error.message.includes('the page went away')
}

async function navigation(action: () => Promise<unknown>) {
  try {
    await action()
  } catch (error) {
    if (!pageChanged(error)) throw error
  }
}

test('opens the original desktop and edits a UTF-8 file in the installed native window', async ({
  app,
  acde,
  home
}) => {
  async function evaluateWhenPresent(expression: string) {
    try {
      return await app!.evaluate(expression)
    } catch (error) {
      if (!pageChanged(error)) throw error
      return false
    }
  }
  async function openRoute(route: string, ready: string) {
    await navigation(() =>
      app!.evaluate(`setTimeout(() => location.assign(${JSON.stringify(route)}), 50); true`)
    )
    await expect.poll(() => evaluateWhenPresent(ready), { timeout: 45000 }).toBe(true)
  }
  await expect
    .poll(
      async () => {
        return evaluateWhenPresent(`fetch('/version').then(async response => {
      const value = await response.text()
      return response.ok && value.includes('26.07')
    }).catch(() => false)`)
      },
      { timeout: 180000 }
    )
    .toBe(true)
  try {
    await expect
      .poll(
        () => evaluateWhenPresent("Boolean(location.pathname === '/dashboard' && window.puter && document.body?.innerText.trim())"),
        { timeout: 60000 }
      )
      .toBe(true)
  } catch (error) {
    console.log('Puter initial window:', await app!.evaluate(`JSON.stringify({
      path: location.pathname,
      launcher: document.querySelector('#status')?.textContent,
      hasSdk: Boolean(window.puter),
    })`))
    throw error
  }
  console.log('Native window opened the original Puter GUI without a manual refresh')
  const evidence = path.resolve('.acde/native-evidence')
  await mkdir(evidence, { recursive: true })

  const username = 'native' + Date.now().toString(36)
  const password = 'Device1!' + crypto.randomUUID()
  const folder = '原生文件'
  const filename = '记录.txt'
  const row = (name: string) => app!.locator('.row[data-name=' + JSON.stringify(name) + ']').first()
  await openRoute(
    '/dashboard?action=signup',
    "new URLSearchParams(location.search).get('action') === 'signup' && Boolean(document.querySelector('form.signup-form [data-puter-offline-account]'))"
  )
  const signup = app!.locator('form.signup-form')
  await signup.locator('[data-puter-offline-account]').waitFor()
  await signup.locator('[data-puter-offline-account]').click()
  await signup.locator('[name="username"]').fill(username)
  await app!.screenshot({ path: path.join(evidence, 'native-signup.png') })
  await signup.locator('[name="password"]').fill(password)
  await signup.locator('[name="confirm_password"]').fill(password)
  await navigation(() => signup.locator('.signup-btn').click())
  const ready = "location.pathname === '/dashboard' && !new URLSearchParams(location.search).has('action') && Boolean(document.querySelector('.dashboard-sidebar-item[data-section=files]'))"
  await expect.poll(() => evaluateWhenPresent(ready), { timeout: 60000 }).toBe(true)
  // The pinned test host clears browser storage at a document navigation.
  // Verify the original form created a real account, then seed its real login
  // session into the test page using the driver's storage fixture.
  const credentials = JSON.stringify(JSON.stringify({ username, password }))
  const token = await app!.evaluate<string | null>(`(async () => {
    const response = await fetch('/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: ${credentials},
    });
    if (!response.ok) return null;
    const data = await response.json();
    return typeof data.token === 'string' ? data.token : null;
  })()`)
  if (!token) throw new Error('Local account could not sign in with the registered password')
  await navigation(() => app!.seedLocalStorage({ auth_token_v2: token }))
  try {
    await expect
      .poll(
        () => evaluateWhenPresent(`(
          window.user?.username === ${JSON.stringify(username)} &&
          !new URLSearchParams(location.search).has('action') &&
          Boolean(document.querySelector('.dashboard-sidebar-item[data-section=files]'))
        )`),
        { timeout: 60000 }
      )
      .toBe(true)
  } catch (error) {
    console.log('Puter after signup:', await evaluateWhenPresent(`JSON.stringify({
      path: location.pathname,
      isSignup: Boolean(document.querySelector('form.signup-form')),
      expectedAccount: window.user?.username === ${JSON.stringify(username)},
      hasAccount: Boolean(window.user?.username),
      hasStoredSession: Boolean(localStorage.getItem('auth_token_v2')),
      hasFiles: Boolean(document.querySelector('.dashboard-sidebar-item[data-section=files]')),
    })`))
    throw error
  }
  await app!.locator('.dashboard-sidebar-item[data-section="files"]').first().click({ timeout: 45000 })
  console.log('Native window signed in as the newly registered local account and opened original Files')
  await app!.locator('.files-tab .new-folder-btn').click()
  const input = app!.locator('.files-tab .item-name-editor-active')
  await input.waitFor()
  await input.fill(folder)
  await input.press('Enter')
  await row(folder).dblclick()
  await expect
    .poll(
      () =>
        app!.evaluate(
          `document.querySelector('.dirname[aria-current="page"]')?.textContent.includes(${JSON.stringify(folder)})`
        ),
      { timeout: 15000 }
    )
    .toBe(true)
  const fixture = path.join(home, filename)
  await writeFile(fixture, '第一行\n')
  await acde.chooseFiles([fixture])
  await app!.locator('.files-tab .upload-btn').click()
  await row(filename).waitFor({ timeout: 20000 })
  await row(filename).dblclick()
  const documentOfEditor = "document.querySelector('iframe[data-app=editor]')?.contentDocument"
  await expect
    .poll(
      () => app!.evaluate(`Boolean(${documentOfEditor}?.querySelector('#content:not(:disabled)'))`),
      { timeout: 20000 }
    )
    .toBe(true)
  await app!.evaluate(
    `(()=>{const d=${documentOfEditor},t=d.querySelector('#content');t.value='原生保存成功';t.dispatchEvent(new Event('input',{bubbles:true}));d.querySelector('#save').click();return true})()`
  )
  await expect
    .poll(() => app!.evaluate(`${documentOfEditor}?.querySelector('#status')?.textContent`), {
      timeout: 15000
    })
    .toBe('已保存')
  const filePath = '/' + username + '/' + folder + '/' + filename
  await expect
    .poll(
      () =>
        app!.evaluate(`(async()=>await (await puter.fs.read(${JSON.stringify(filePath)})).text())()`),
      { timeout: 15000 }
    )
    .toBe('原生保存成功')
  console.log('Native Files uploaded, opened and saved Chinese text through the actual installed editor')
  await app!.screenshot({ path: path.join(evidence, 'native-saved.png') })
})
