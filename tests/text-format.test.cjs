const { after, before, test } = require('node:test')
const assert = require('node:assert/strict')
const { readFile } = require('node:fs/promises')
const { createRequire } = require('node:module')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const upstream = process.env.PUTER_UPSTREAM_DIR || path.join(root, 'upstream/puter')
const { chromium } = createRequire(path.join(upstream, 'package.json'))('playwright')
let browser
const saveRoute = '**/_desktop/text/save'

before(async () => {
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH })
})
after(async () => { await browser?.close() })

// Run the actual editor. Capture the JSON it sends to the file service so that
// newlines invisible in the rendered textarea can be compared byte for byte.
async function openEditor(t, source) {
  const page = await browser.newPage()
  t.after(() => page.close())
  let saved = source
  let revision = 1
  const assets = path.join(root, 'desktop/editor')
  await page.route('https://editor.test/**', async route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/_desktop/text/open')
      return route.fulfill({ json: { content: saved, version: `v${revision}` } })
    if (url.pathname === '/_desktop/text/save') {
      const { content, version } = route.request().postDataJSON()
      if (version !== `v${revision}`) {
        return route.fulfill({ status: 409, json: { error: '文件已在其他窗口修改。' } })
      }
      saved = content
      revision++
      return route.fulfill({ json: { version: `v${revision}` } })
    }
    const filename = path.basename(url.pathname) || 'index.html'
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(filename)]
    return route.fulfill({ contentType: type, body: await readFile(path.join(assets, filename)) })
  })
  await page.goto('https://editor.test/index.html?puter.item.read_url=read&puter.item.write_url=write')
  const field = page.getByRole('textbox', {name:'文本内容'})
  await page.getByText('已载入 · UTF-8').waitFor()
  async function replace(start, end, text) {
    await field.evaluate((node, range) => { node.focus(); node.setSelectionRange(...range) }, [start, end])
    if (text) await page.keyboard.insertText(text)
    else await page.keyboard.press('Backspace')
  }
  async function save(expected) {
    await page.getByRole('button', {name:'保存', exact:true}).click()
    await page.getByText('已保存', {exact:true}).waitFor()
    assert.deepEqual(Buffer.from(saved), Buffer.from(expected))
  }
  return { replace, save, field, page }
}

async function pauseFirstSave(t, page, respond = route => route.fallback()) {
  const release = Promise.withResolvers()
  t.after(() => release.resolve())
  await page.route(saveRoute, async route => {
    await release.promise
    await respond(route)
  }, { times: 1 })
  return release.resolve
}

test('editing two lines independently preserves BOM and every existing delimiter', async t => {
  const editor = await openEditor(t, '\uFEFF甲\r\n乙\n丙\r丁\n')
  await editor.replace(0, 1, '壹')
  await editor.replace(6, 7, '肆')
  await editor.save('\uFEFF壹\r\n乙\n丙\r肆\n')
})

test('legacy CR files keep their convention for a new line and on the next save', async t => {
  const editor = await openEditor(t, 'ab\rcd\r')
  await editor.replace(1, 1, '\n')
  await editor.save('a\rb\rcd\r')
  await editor.replace(4, 6, 'CD')
  await editor.save('a\rb\rCD\r')
})

test('inserting and then removing a line keeps the surrounding mixed separators', async t => {
  const editor = await openEditor(t, 'a\r\nb\nc\rd')
  await editor.replace(2, 2, 'new\n')
  await editor.save('a\r\nnew\nb\nc\rd')
  await editor.replace(2, 6, '')
  await editor.save('a\r\nb\nc\rd')
})

test('replacing the contents of an LF file keeps its missing final newline', async t => {
  const editor = await openEditor(t, 'A\nB')
  await editor.field.fill('纸\n笔')
  await editor.save('纸\n笔')
})

test('backspace between adjacent mixed line endings removes the preceding separator', async t => {
  const editor = await openEditor(t, 'a\r\n\nb')
  await editor.replace(2, 2, '')
  assert.equal(await editor.field.inputValue(), 'a\nb')
  await editor.save('a\nb')
})

test('the last save shortcut during a pending write saves the requested draft only', async t => {
  const { field, page } = await openEditor(t, '原始内容')
  const release = await pauseFirstSave(t, page)

  await field.fill('第一稿')
  const firstRequest = page.waitForRequest(saveRoute)
  await field.press('Control+s')
  assert.equal((await firstRequest).postDataJSON().content, '第一稿')

  await field.fill('第二稿')
  await field.press('Control+s')
  await field.fill('原始内容')
  await field.press('Control+s')
  await field.fill('还没保存的编辑')

  const secondResponse = page.waitForResponse(response =>
    new URL(response.url()).pathname === '/_desktop/text/save' &&
    response.request().postDataJSON().content !== '第一稿', { timeout: 5000 })
  release()
  const response = await secondResponse
  assert.equal(response.request().postDataJSON().content, '原始内容')
  assert.equal(response.request().postDataJSON().version, 'v2')
  assert.ok(response.ok())
  await page.getByText('有未保存的更改', { exact: true }).waitFor()
  assert.equal(await field.inputValue(), '还没保存的编辑')
})

test('a conflict stops queued saves and leaves the latest draft available', async t => {
  const { field, page } = await openEditor(t, '原始内容')
  const release = await pauseFirstSave(t, page, route => route.fulfill({
    status: 409, json: { error: '文件已在其他窗口修改。' },
  }))
  const writes = []
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/_desktop/text/save') writes.push(request.postDataJSON().content)
  })
  const firstRequest = page.waitForRequest(saveRoute)
  await field.fill('第一稿')
  await field.press('Control+s')
  await firstRequest
  await field.fill('等待保存的新版草稿')
  await field.press('Control+s')
  release()

  await page.getByRole('button', { name: '重新载入' }).waitFor()
  assert.equal(await field.inputValue(), '等待保存的新版草稿')
  assert.ok(await page.getByRole('button', { name: '保存', exact: true }).isDisabled())
  assert.deepEqual(writes, ['第一稿'])
})
