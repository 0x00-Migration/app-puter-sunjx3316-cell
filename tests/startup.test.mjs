import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const upstream = process.env.PUTER_UPSTREAM_DIR || path.join(root, 'upstream/puter')
const { chromium } = createRequire(path.join(upstream, 'package.json'))('playwright')

test('cold startup retries an unavailable or stalled response without a second navigation', async t => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage()
  // Exercise the browser's abort behavior without waiting for the production timeout.
  await page.addInitScript(() => {
    const timeout = AbortSignal.timeout.bind(AbortSignal)
    AbortSignal.timeout = milliseconds => timeout(Math.min(milliseconds, 500))
  })
  const launcher = await readFile(new URL('../launch.html', import.meta.url), 'utf8')
  const opened = []
  const startup = []
  const server = createServer((req, res) => {
    if (req.headers['sec-fetch-mode'] === 'navigate') opened.push(req.url)
    const url = new URL(req.url, 'http://localhost')
    if (url.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html' })
      return res.end(launcher.replace('</body>', [
        '<script>window.initialWindow = true</script>',
        '<img src="/pending-image" alt="" hidden>',
        '</body>',
      ].join('')))
    }
    if (url.pathname === '/pending-image') {
      res.writeHead(200, { 'content-type': 'image/png' })
      return res.write(Buffer.from([137, 80, 78, 71]))
    }
    if (url.pathname === '/version') return res.end('{"version":"26.07"}')
    if (url.pathname === '/_desktop/startup') {
      startup.push(url.search)
      if (startup.length === 1) return res.writeHead(503).end('Puter is starting')
      if (startup.length === 2) {
        res.writeHead(200, { 'content-type': 'text/html' })
        return res.write('<!doctype html><html>')
      }
      res.writeHead(200, { 'content-type': 'text/html' })
      return res.end(`<!doctype html><html><head><title>Original dashboard</title>
        <link rel="stylesheet" href="/gui.css">
        <script>window.originalHead = true</script>
        </head><body>
        <p id="result">Waiting for original scripts</p>
        <script>window.puter_gui_enabled = true;</script>
        <script src="/gui.js"></script>
        <script>
          window.addEventListener('load', () => {
            document.querySelector('#result').textContent = startOriginalGui()
          })
        </script>
        <script defer src="/adapter.js"></script>
      </body></html>`)
    }
    if (url.pathname === '/gui.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' })
      return res.end(`function startOriginalGui() {
        const styled = getComputedStyle(document.querySelector('#result')).color === 'rgb(1, 2, 3)'
        return initialWindow && window.originalHead && window.localAdapter && styled
          ? 'Original dashboard booted in place' : 'Bad startup'
      }`)
    }
    if (url.pathname === '/gui.css') {
      res.writeHead(200, { 'content-type': 'text/css' })
      return res.end('#result{color:rgb(1,2,3)}')
    }
    if (url.pathname === '/adapter.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' })
      return res.end('window.localAdapter = true')
    }
    if (req.headers['sec-fetch-mode'] === 'navigate') return res.writeHead(404).end('Unexpected navigation')
    res.writeHead(404).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => {
    server.close(resolve)
    server.closeAllConnections()
  }))
  await page.goto('http://127.0.0.1:' + server.address().port + '/?action=signup', { waitUntil: 'domcontentloaded' })
  const result = page.getByText('Original dashboard booted in place', { exact: true })
  await result.or(page.getByText('Unexpected navigation', { exact: true })).waitFor({ timeout: 6000 })
  assert.deepEqual(opened, ['/?action=signup'])
  assert.deepEqual(startup, ['?action=signup', '?action=signup', '?action=signup'])
  assert.equal(await result.count(), 1)
})
