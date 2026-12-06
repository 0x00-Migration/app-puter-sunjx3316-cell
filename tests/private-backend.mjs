import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, open, readFile, readdir, rm } from 'node:fs/promises'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { exercisePrivateWindows } from './private-browser.mjs'

// Use the CLI's documented direct backend entry, its actual preload and Unix
// sockets. This isolates package/bootstrap failures from renderer failures.
const project = process.cwd()
const root = await mkdtemp(path.join(tmpdir(), 'pt-sock-'))
const sockets = path.join(root, 's'),
  data = path.join(root, 'd')
await mkdir(sockets, { mode: 0o700 })
await mkdir(data, { mode: 0o700 })
const logPath = path.join(root, 'backend.log')
const log = await open(logPath, 'w', 0o600)
const backend = spawn('bun', ['--preload', './acde-listen.js', 'server.js'], {
  cwd: path.join(project, '.acde/backend'),
  env: {
    ...process.env,
    ACDE_APP_ID: 'puter',
    ACDE_APP_DATA: data,
    ACDE_APP_SOCKETS: sockets,
    ACDE_APP_CONTROL: 'fd',
    PORT: '4195',
    NODE_ENV: 'production'
  },
  stdio: ['ignore', log.fd, log.fd, 'pipe']
})
const exited = once(backend, 'exit')
let shutdown
function exchange(port, host, route, { method = 'GET', origin, body } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { host }
    if (origin !== undefined) headers.origin = origin
    if (body !== undefined) {
      headers['content-type'] = 'application/json'
      headers['content-length'] = Buffer.byteLength(body)
    }
    const req = http.request(
      { socketPath: path.join(sockets, port + '.sock'), path: route, method, headers },
      (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () =>
          resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') })
        )
      }
    )
    req.setTimeout(4000, () => req.destroy(new Error('private request timed out')))
    req.on('error', reject)
    req.end(body)
  })
}
try {
  let ready = false
  for (let attempt = 0; attempt < 150; attempt++) {
    if (backend.exitCode !== null || backend.signalCode) break
    try {
      const response = await exchange(4195, 'acde.local', '/version')
      if (response.status === 200 && JSON.parse(response.body).version === '26.07') {
        ready = true
        break
      }
    } catch {}
    await delay(1000)
  }
  assert.ok(ready, 'Private packaged GUI did not start')
  const profile = await readdir(data)
  assert.ok(!profile.includes('engines') && !profile.includes('node_modules'), 'Starting the installed app must not unpack a second runtime in the profile')
  const gui = await exchange(4195, 'acde.local', '/')
  assert.equal(gui.status, 200)
  assert.ok(gui.body.includes('/dist/bundle.min.js'), 'Real Puter GUI bundle missing')
  assert.match(gui.body, /<script defer src="\/_desktop\/offline-account\.js"><\/script>/,
    'The bundled local signup controls must load as a classic script in Dopame')
  assert.match(gui.body, /<script defer src="\/_desktop\/native-editor\.js"><\/script>/,
    'The bundled native editor must load as a classic script in Dopame')
  const api = await exchange(4196, 'localhost:4196', '/version')
  assert.equal(api.status, 200)
  assert.equal(JSON.parse(api.body).version, '26.07')
  console.log(
    'PASS installed package starts its real GUI and API on separate private Dopame socket routes'
  )
  const body = JSON.stringify({ username: 'missing' + Date.now(), password: 'DopameTest!100' })
  async function loginFrom(origin) {
    return (await exchange(4195, 'localhost', '/login', { method: 'POST', origin, body })).status
  }
  const canonicalStatus = await loginFrom('http://acde.local')
  assert.equal(canonicalStatus, 404, 'The normal login handler reports the account is missing')
  assert.equal(await loginFrom('http://localhost'), canonicalStatus, 'Native GUI reached the same login handler')
  assert.equal(await loginFrom('https://example.invalid'), 403, 'Foreign origin must still be rejected')
  assert.equal(await loginFrom('null'), 403, 'Opaque origin must still be rejected')
  console.log('PASS native origin reaches authentication while foreign and opaque origins are rejected')
  async function openTextFrom(origin) {
    return exchange(4195, 'localhost', '/_desktop/text/open', { method: 'POST', origin, body: '{}' })
  }
  const canonicalText = await openTextFrom('http://acde.local')
  assert.equal(canonicalText.status, 400, 'The canonical editor origin reaches signed file validation')
  assert.deepEqual(await openTextFrom('http://localhost'), canonicalText)
  assert.equal((await openTextFrom('https://example.invalid')).status, 403)
  assert.equal((await openTextFrom('null')).status, 403)
  console.log('PASS native editor origin reaches signed file validation while other origins are rejected')
  await exercisePrivateWindows(sockets)
} catch (error) {
  const lines = (await readFile(logPath, 'utf8')).split(/\r?\n/)
  const relevant = lines.filter(
    (line) =>
      /ECONN|ENOENT|EACCES|ERR_INVALID_URL|Cannot find module|Error:|exited|No such file/i.test(line) &&
      !/token|secret|password|authorization|cookie|signature|\bkey\b|https?:\/\//i.test(line)
  )
  console.error(
    relevant
      .slice(-16)
      .map((line) => line.slice(0, 260))
      .join('\n')
  )
  throw error
} finally {
  backend.kill('SIGTERM')
  const force = setTimeout(() => backend.kill('SIGKILL'), 5000)
  try {
    shutdown = await exited
  } finally {
    clearTimeout(force)
    await log.close()
    await rm(root, { recursive: true, force: true })
  }
}
assert.deepEqual(shutdown, [0, null], 'The packaged backend should exit cleanly after SIGTERM')
console.log('PASS installed backend exits cleanly when the host requests shutdown')
