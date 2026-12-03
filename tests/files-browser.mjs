import { strict as assert } from 'node:assert'
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'

const upstream = process.env.PUTER_UPSTREAM_DIR || path.resolve('upstream/puter')
const { chromium } = createRequire(path.join(upstream, 'package.json'))('playwright')
const site = process.env.PUTER_TEST_URL || 'http://puter.localhost:4195'
const privateProxy = process.env.PUTER_TEST_PROXY ? new URL(process.env.PUTER_TEST_PROXY) : null
if (
  privateProxy &&
  (privateProxy.protocol !== 'http:' ||
    privateProxy.hostname !== '127.0.0.1' ||
    privateProxy.username ||
    privateProxy.password)
)
  throw new Error('The private browser fixture must use a loopback HTTP endpoint')
const browser = await chromium.launch({
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
  ...(privateProxy ? { proxy: { server: privateProxy.origin, bypass: '<-loopback>' } } : {}),
  headless: true
})
const restart = process.argv.includes('--check-restart')
const credentials = restart
  ? JSON.parse(await readFile(process.env.PUTER_TEST_IDENTITY, 'utf8'))
  : { username: 'desktop' + Date.now().toString(36), password: 'aA1!' + randomBytes(18).toString('hex') }
const { username, password } = credentials
const original = '\uFEFF第一行\r\n原始内容\r\n'
const filename = '中文 名称.txt'
const folder = '本机协作'
const changed = '第一行\n已保存的中文\n'
const homePath = '/' + username
const folderPath = homePath + '/' + folder
const filesRequests = new WeakMap()
const filesPreferences = new Set(['view_mode', 'sort_column', 'sort_direction', 'column_widths'])
const diagnosticDirectories = new Map([
  [homePath, 'Home'],
  [folderPath, 'test folder'],
  [homePath + '/templates', 'templates']
])
function trackFilesRequests(page) {
  const recent = []
  const active = new WeakMap()
  page.on('request', (request) => {
    if (request.method() !== 'POST') return
    const route = new URL(request.url()).pathname
    if (route !== '/fs/readdir' && route !== '/drivers/call') return
    let body
    try {
      body = request.postDataJSON()
    } catch {
      return
    }
    let operation
    if (route === '/fs/readdir') {
      operation = 'readdir ' + (diagnosticDirectories.get(body?.path) || 'other')
    } else if (
      body?.interface === 'puter-kvstore' &&
      body.method === 'get' &&
      filesPreferences.has(body.args?.key)
    ) {
      operation = 'kv.get ' + body.args.key
    }
    if (!operation) return
    const record = { operation, result: 'pending' }
    active.set(request, record)
    recent.push(record)
    if (recent.length > 20) recent.shift()
  })
  page.on('response', (response) => {
    const record = active.get(response.request())
    if (record) record.result = response.status()
  })
  page.on('requestfailed', (request) => {
    const record = active.get(request)
    if (record) record.result = request.failure()?.errorText || 'failed'
  })
  filesRequests.set(page, recent)
}
async function screenshot(page, name) {
  if (!process.env.PUTER_EVIDENCE_DIR) return
  await mkdir(process.env.PUTER_EVIDENCE_DIR, { recursive: true })
  await page.screenshot({ path: path.join(process.env.PUTER_EVIDENCE_DIR, name + '.png') })
}
async function account(page, route, payload) {
  return await page.evaluate(
    async ({ route, payload }) => {
      const r = await fetch(route, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload)
      })
      const data = await r.json()
      if (!data.token)
        throw new Error(
          route +
            ' returned HTTP ' +
            r.status +
            ': ' +
            (data.error?.message || data.message || 'no session')
        )
      return data.token
    },
    { route, payload }
  )
}
async function tab() {
  const ctx = await browser.newContext({ serviceWorkers: 'block', locale: 'en-US' })
  await ctx.route('**/*', (r) => {
    const u = new URL(r.request().url())
    if (
      !['127.0.0.1', '::1', '[::1]', 'localhost', 'acde.local'].includes(u.hostname) &&
      !u.hostname.endsWith('.localhost')
    )
      return r.abort()
    return r.continue()
  })
  const p = await ctx.newPage()
  trackFilesRequests(p)
  if (privateProxy) {
    p.on('requestfailed', (req) => {
      const u = new URL(req.url())
      console.log('Private request failed', req.method(), u.host, u.pathname, req.failure()?.errorText)
    })
    p.on('response', (res) => {
      if (res.status() < 400) return
      const u = new URL(res.url())
      console.log('Private response', res.status(), u.host, u.pathname)
    })
  }
  p.on('pageerror', (error) =>
    console.log(
      'Page script:',
      error.name,
      String(error.message)
        .slice(0, 160)
        .replace(/eyJ[\w.-]+/g, '[session]')
    )
  )
  await p.goto(site + '/version')
  return p
}
async function desktop(p, token) {
  await p.evaluate((t) => localStorage.setItem('auth_token_v2', t), token)
  await p.goto(site, { waitUntil: 'domcontentloaded' })
  try {
    await p.locator('.dashboard-sidebar-item[data-section="files"]').first().click({ timeout: 45000 })
    // The sidebar is interactive while Files still loads preferences and its
    // initial directory. Wait for that directory before using its controls.
    await currentDirectory(p, homePath).waitFor({ timeout: 45000 })
    await p.locator('.files-tab .files-loading-overlay').waitFor({ state: 'hidden' })
    assert.equal(
      await p.locator('.files-tab .files-notice:not(.files-empty-notice)').isVisible(),
      false,
      'Files could not read Home'
    )
  } catch (error) {
    console.log('Files Home requests:', filesRequests.get(p))
    throw error
  }
  const failedPreferences = filesRequests.get(p).filter(({ operation, result }) =>
    operation.startsWith('kv.get ') && typeof result === 'number' && result >= 400
  )
  if (failedPreferences.length) console.log('Files Home loaded with preference errors:', failedPreferences)
  console.log('Opened original Files dashboard and loaded Home')
}
const currentDirectory = (page, absPath) =>
  page.locator('.files-tab .path-breadcrumbs .dirname[aria-current="page"][data-path=' + JSON.stringify(absPath) + ']')
const fileRow = (p, name) => p.locator('.row[data-name=' + JSON.stringify(name) + ']').first()
async function enterFolder(page) {
  try {
    await fileRow(page, folder).dblclick()
    await currentDirectory(page, folderPath).waitFor()
  } catch (error) {
    console.log('Files requests before opening the test folder:', filesRequests.get(page))
    throw error
  }
}
async function uploadText(page, name, text) {
  const picker = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Upload', exact: true }).press('Enter')
  await (await picker).setFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(text) })
}
const postedTo = (route) => (response) =>
  response.request().method() === 'POST' && new URL(response.url()).pathname === route

async function downloadText(page, name) {
  await fileRow(page, name).click({ button: 'right' })
  const downloadItem = page.locator('.context-menu-active .context-menu-item').filter({
    has: page.locator('.contextmenu-label').filter({ hasText: /^Download$/ })
  })
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    downloadItem.click()
  ])
  assert.equal(new URL(download.url()).origin, new URL(site).origin)
  assert.equal(new URL(download.url()).pathname, '/down')
  assert.equal(download.suggestedFilename(), name)
  return readFile(await download.path())
}
async function editorFrom(files) {
  const pages = files.context()
  const item = fileRow(files, filename)
  await item.dblclick({ timeout: 20000 })
  const limit = Date.now() + 15000
  while (Date.now() < limit) {
    for (const pg of pages.pages()) {
      for (const frame of pg.frames()) {
        if (frame.url().includes('/builtin/editor') && (await frame.locator('#content').count())) {
          await frame
            .locator('#content:not(:disabled)')
            .waitFor({ timeout: 10000 })
            .catch(async (e) => {
              throw new Error('Editor not ready: ' + (await frame.locator('#status').innerText()))
            })
          return frame
        }
      }
    }
    await new Promise((r) => setTimeout(r, 150))
  }
  console.log(
    'launch diagnostics',
    await files
      .locator('body')
      .innerText()
      .then((s) => s.slice(-450)),
    pages.pages().flatMap((p) => p.frames().map((f) => new URL(f.url() || 'about:blank').pathname))
  )
  throw new Error('Files did not open the installed text editor')
}
try {
  if (restart) {
    const p = await tab()
    await desktop(p, await account(p, '/login', { username, password }))
    await p.locator('.files-tab .files.files-grid-view').waitFor()
    await enterFolder(p)
    await fileRow(p, '重启留存.txt').waitFor()
    assert.equal(await fileRow(p, '已更名.txt').count(), 0)
    const text = await p.evaluate(
      async ({ username, folder }) =>
        (await puter.fs.read('/' + username + '/' + folder + '/重启留存.txt')).text(),
      { username, folder }
    )
    assert.equal(text, changed)
    console.log(
      'PASS fresh browser and backend process preserve account, Files view, folder, saved file, and previous deletion'
    )
  } else {
    let a = await tab()
    await a.goto(site + '/?action=signup', { waitUntil: 'domcontentloaded' })
    const signup = a.locator('form.signup-form:visible')
    await signup.locator('[data-puter-offline-account]').check()
    await signup.locator('[name="username"]').fill(username)
    assert.equal(await signup.locator('[name="email"]').inputValue(), username + '@puter.test')
    await signup.locator('[name="password"]').fill(password)
    await signup.locator('[name="confirm_password"]').fill(password)
    const registered = a.waitForResponse(
      (res) => new URL(res.url()).pathname === '/signup' && res.request().method() === 'POST'
    )
    await signup.locator('.signup-btn').click()
    assert.ok((await registered).ok(), 'Original signup form rejected the device-local account')
    const namedDashboard = (name) => window.user?.username === name &&
      !new URLSearchParams(location.search).has('action') &&
      Boolean(document.querySelector('.dashboard-sidebar-item[data-section=files]'))
    await a.waitForFunction(namedDashboard, username, { timeout: 45000 })
    await a.context().clearCookies()
    await a.reload({ waitUntil: 'domcontentloaded' })
    await a.waitForFunction(namedDashboard, username, { timeout: 45000 })
    console.log('PASS original signup opens the new account and restores it after a cookie-free reload')

    // Exercise password login in a new independent session after signup.
    await a.context().close()
    a = await tab()
    const tok = await account(a, '/login', { username, password })
    const checksPage = await tab()
    const accountChecks = await checksPage.evaluate(
      async ({ username, password }) => {
        async function post(endpoint, data) {
          const response = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data)
          })
          return response.json()
        }
        const external = username + 'mail'
        const ordinary = await post('/signup', {
          username: external,
          password,
          email: external + '@example.test'
        })
        const wrong = await post('/login', { username, password: password + '-wrong' })
        return {
          externalNeedsConfirmation: Boolean(ordinary.user?.requires_email_confirmation),
          wrongPasswordAccepted: Boolean(wrong.token)
        }
      },
      { username, password }
    )
    await checksPage.context().close()
    assert.deepEqual(accountChecks, { externalNeedsConfirmation: true, wrongPasswordAccepted: false })
    console.log('PASS account registration and password login')
    await desktop(a, tok)
    await a.getByRole('button', { name: 'New folder', exact: true }).press('Enter')
    await a.locator('.row .item-name-editor:visible').first().fill(folder)
    await a.keyboard.press('Enter')
    await enterFolder(a)
    if (privateProxy) {
      const [direct, fallback] = await Promise.all([
        a.waitForResponse(postedTo('/fs/startBatchWrite')),
        a.waitForResponse(postedTo('/batch')),
        uploadText(a, filename, original)
      ])
      assert.equal(direct.status(), 501, 'Private storage must decline direct uploads')
      assert.ok(fallback.ok(), 'The original batch upload did not succeed')
      assert.ok(
        (await fallback.request().headerValue('authorization'))?.startsWith('Bearer '),
        'The original batch upload must use the signed-in account'
      )
      console.log('PASS browser upload falls back from HTTP 501 to the authenticated batch route')
    } else {
      await uploadText(a, filename, original)
    }
    try {
      await fileRow(a, filename).waitFor()
    } catch (error) {
      const surface = (await a.locator('body').innerText()).replace(
        /eyJ[\w.-]+|https?:\/\/\S+/g,
        '[resource]'
      )
      console.log('Upload surface:', surface.slice(-500))
      throw error
    }
    const b = await tab()
    await desktop(b, await account(b, '/login', { username, password }))
    await enterFolder(b)
    await fileRow(b, filename).waitFor()
    console.log('PASS File Manager folder and UTF-8 upload in two sessions')
    assert.deepEqual(await downloadText(b, filename), Buffer.from(original))
    console.log('PASS File Manager downloads the original filename and bytes in a separate session')
    const editorA = await editorFrom(a)
    const editorB = await editorFrom(b)
    const documentA = editorA.getByRole('region', { name: filename, exact: true })
    const textA = documentA.getByRole('textbox', { name: '文本内容', exact: true })
    await textA.waitFor({ timeout: 5000 })
    assert.equal(await textA.inputValue(), '第一行\n原始内容\n')
    await textA.fill(changed)
    await documentA.getByRole('button', { name: '保存', exact: true }).press('Enter')
    await documentA.getByRole('status').filter({ hasText: /^已保存$/ }).waitFor()
    console.log('PASS keyboard activates named Files controls and saves inside the named editor region')
    await screenshot(a, 'editor-saved')
    await editorB.locator('#content').fill('旧版本的草稿')
    await editorB.locator('#save').click()
    await editorB.getByText(/文件已在其他窗口修改/).waitFor()
    assert.equal(await editorB.locator('#content').inputValue(), '旧版本的草稿')
    await screenshot(b, 'editor-conflict-draft')
    console.log('PASS Files opens real editor, save succeeds, stale save retains draft')
    const reader = await tab()
    await desktop(reader, await account(reader, '/login', { username, password }))
    await enterFolder(reader)
    const reopened = await editorFrom(reader)
    assert.equal(await reopened.locator('#content').inputValue(), changed)
    const data = await reader.evaluate(
      async ({ username, folder, filename }) => {
        return Array.from(
          new Uint8Array(
            await (await puter.fs.read('/' + username + '/' + folder + '/' + filename)).arrayBuffer()
          )
        )
      },
      { username, folder, filename }
    )
    assert.deepEqual(Buffer.from(data), Buffer.from('\uFEFF' + changed.replace(/\n/g, '\r\n')))
    console.log('PASS re-login/reopen, original UTF-8 BOM and CRLF retained')
    const reload = editorB.locator('#reload')
    await reload.click()
    await editorB.getByRole('button', { name: '放弃草稿并载入' }).click()
    await editorB.getByText('已载入 · UTF-8', { exact: true }).waitFor()
    assert.equal(await editorB.locator('#content').inputValue(), changed)
    const editors = [editorA, editorB]
    const drafts = ['并发编辑甲', '并发编辑乙']
    await Promise.all(editors.map((editor, i) => editor.locator('#content').fill(drafts[i])))
    const waiting = []
    async function releaseTogether(route) {
      waiting.push(route)
      if (waiting.length === 2) await Promise.all(waiting.map((request) => request.continue()))
    }
    const saveRoute = '**/_desktop/text/save'
    await Promise.all([a.route(saveRoute, releaseTogether), b.route(saveRoute, releaseTogether)])
    await Promise.all(editors.map((editor) => editor.locator('#save').click()))
    await Promise.all(
      editors.map((editor) =>
        editor
          .locator('#status')
          .filter({ hasText: /已保存|文件已在其他窗口修改/ })
          .waitFor()
      )
    )
    const outcomes = await Promise.all(editors.map((editor) => editor.locator('#status').innerText()))
    const winner = outcomes.indexOf('已保存')
    assert.ok(winner >= 0 && outcomes[1 - winner].includes('文件已在其他窗口修改'))
    assert.equal(await editors[1 - winner].locator('#content').inputValue(), drafts[1 - winner])
    const stored = await reader.evaluate(
      async (file) => (await puter.fs.read(file)).text(),
      '/' + username + '/' + folder + '/' + filename
    )
    assert.equal(stored, drafts[winner])
    await Promise.all([a.unroute(saveRoute, releaseTogether), b.unroute(saveRoute, releaseTogether)])
    console.log('PASS simultaneous saves commit exactly one version and preserve the losing draft')
    // Close the actual editor windows, returning focus to the original Files views.
    for (const [files, edit] of [
      [a, editorA],
      [b, editorB]
    ]) {
      await edit.getByRole('button', { name: '返回文件' }).click()
      if (
        await edit
          .getByRole('button', { name: '放弃更改并关闭' })
          .isVisible()
          .catch(() => false)
      )
        await edit.getByRole('button', { name: '放弃更改并关闭' }).click()
      if (edit.page() === files)
        await files.locator('iframe[data-app="editor"]').waitFor({ state: 'hidden' })
    }
    await fileRow(a, filename).click()
    await a.keyboard.press('F2')
    await fileRow(a, filename).locator('.item-name-editor').fill('已更名.txt')
    await a.keyboard.press('Enter')
    await fileRow(b, '已更名.txt').waitFor({ timeout: 12000 })
    await screenshot(b, 'second-window-renamed')
    await fileRow(a, '已更名.txt').click()
    await a.keyboard.press('Delete')
    await fileRow(b, '已更名.txt').waitFor({ state: 'hidden', timeout: 12000 })
    console.log('PASS live rename and trash in second isolated Files session')
    if (process.env.PUTER_TEST_IDENTITY) {
      await uploadText(a, '重启留存.txt', changed)
      await fileRow(b, '重启留存.txt').waitFor()
      await a.locator('.files-tab .view-toggle-btn').click()
      await a.locator('.context-menu-active .contextmenu-label').getByText('Grid', { exact: true }).click()
      await a.locator('.files-tab .files.files-grid-view').waitFor()
      await a.waitForFunction(async () => (await puter.kv.get('view_mode')) === 'grid')
      await writeFile(process.env.PUTER_TEST_IDENTITY, JSON.stringify(credentials), { mode: 0o600 })
    }
  }
} finally {
  await browser.close()
}
