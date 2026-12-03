import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, open, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

// Exercise the packaged payload after it has been built. The native window
// startup test runs separately because this test drives a production Chromium.
if (process.platform !== 'linux') throw new Error('Use the Linux x86-64 release payload')
const archive = path.resolve(process.argv[2])
const scratch = await mkdtemp(path.join(tmpdir(), 'puter-packaged-test-'))
const unpacked = path.join(scratch, 'payload')
const state = path.join(scratch, 'profile')
const runtime = path.join(unpacked, 'bin/node')
const main = path.join(unpacked, 'desktop/runtime/main.cjs')
const browserTest = path.resolve('tests/files-browser.mjs')
const evidence = process.env.PUTER_EVIDENCE_DIR

async function withServer(name, ...args) {
  const logPath = path.join(scratch, name + '.log')
  const log = await open(logPath, 'w', 0o600)
  const service = spawn(runtime, [main], {
    cwd: unpacked,
    env: { ...process.env, PUTER_DESKTOP_DATA: state, OTEL_SDK_DISABLED: 'true' },
    stdio: ['ignore', log.fd, log.fd]
  })
  const exited = once(service, 'exit').catch((error) => [null, null, error])
  let termination
  try {
    assert.ok(service.pid, 'Unable to start the packaged server')
    let healthy = false
    for (let attempt = 0; attempt < 120; attempt++) {
      if (service.exitCode !== null || service.signalCode !== null)
        throw new Error('Packaged server exited with ' + (service.exitCode ?? service.signalCode))
      try {
        const res = await fetch('http://127.0.0.1:4195/version', { signal: AbortSignal.timeout(1500) })
        if (res.ok && (await res.json()).version === '26.07') {
          healthy = true
          break
        }
      } catch {}
      await delay(1000)
    }
    assert.ok(healthy, 'Packaged server did not become ready')
    const browser = spawn(process.execPath, [browserTest, ...args], {
      env: {
        ...process.env,
        PUTER_TEST_IDENTITY: path.join(scratch, 'browser-account.json'),
        ...(evidence ? { PUTER_EVIDENCE_DIR: path.join(evidence, name) } : {})
      },
      stdio: 'inherit',
      timeout: 300000
    })
    const [code, signal] = await once(browser, 'exit')
    assert.equal(code, 0, 'Browser acceptance failed (' + (code ?? signal) + ')')
    assert.ok(service.exitCode === null && service.signalCode === null, 'Packaged server stopped during acceptance')
  } finally {
    const requested = service.kill('SIGTERM')
    const force = setTimeout(() => service.kill('SIGKILL'), 10000)
    try {
      const [code, signal, error] = await exited
      termination = { requested, code, signal, error }
    } finally {
      clearTimeout(force)
      await log.close()
    }
  }
  assert.ok(
    termination.requested && !termination.error && (termination.code === 0 || termination.signal === 'SIGTERM'),
    'Packaged server did not stop within the shutdown timeout'
  )
  const serverLog = await readFile(logPath, 'utf8')
  assert.ok(!/\b(?:uncaughtException|unhandledRejection)\b/.test(serverLog), 'Packaged server recorded an unhandled fault')
}
try {
  await mkdir(unpacked)
  await mkdir(state, { mode: 0o700 })
  execFileSync('tar', ['-xzf', archive, '-C', unpacked], { stdio: 'inherit' })
  console.log('Packaged Puter: first full pass on a clean profile')
  await withServer('round-1')
  console.log('Packaged Puter: second full pass after restart on the same profile')
  await withServer('round-2', '--check-restart')
  console.log('Packaged Puter: final restart verifies the results of both rounds')
  await withServer('final-restart', '--check-final-state')
} finally {
  await rm(scratch, { recursive: true, force: true })
}
