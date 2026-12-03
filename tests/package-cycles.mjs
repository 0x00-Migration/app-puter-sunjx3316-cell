import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, open, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

// Exercise the packaged payload after it has been built. The native window
// startup test runs separately because this test drives a production Chromium.
if (process.platform !== 'linux') throw new Error('Use the Linux x86-64 release payload')
const archive = path.resolve(process.argv[2])
const scratch = await mkdtemp(path.join(tmpdir(), 'puter-packaged-test-'))
const unpacked = path.join(scratch, 'payload')
await mkdir(unpacked)
execFileSync('tar', ['-xzf', archive, '-C', unpacked], { stdio: 'inherit' })
const runtime = path.join(unpacked, 'bin/node')
const main = path.join(unpacked, 'desktop/runtime/main.cjs')
const browserTest = path.resolve('tests/files-browser.mjs')

async function withServer(state, action) {
  const log = await open(path.join(state, 'server.log'), 'a', 0o600)
  const service = spawn(runtime, [main], {
    cwd: unpacked,
    env: { ...process.env, PUTER_DESKTOP_DATA: state, OTEL_SDK_DISABLED: 'true' },
    stdio: ['ignore', log.fd, log.fd]
  })
  const exited = once(service, 'exit')
  try {
    let healthy = false
    for (let attempt = 0; attempt < 120; attempt++) {
      if (service.exitCode !== null)
        throw new Error('Packaged server exited with code ' + service.exitCode)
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
    const evidence = process.env.PUTER_EVIDENCE_DIR
    const browser = spawn(process.execPath, [browserTest, ...action], {
      env: {
        ...process.env,
        PUTER_TEST_IDENTITY: path.join(state, 'browser-account.json'),
        ...(evidence ? { PUTER_EVIDENCE_DIR: path.join(evidence, path.basename(state)) } : {})
      },
      stdio: 'inherit'
    })
    const [code] = await once(browser, 'exit')
    assert.equal(code, 0, 'Browser acceptance failed')
  } finally {
    service.kill('SIGTERM')
    const force = setTimeout(() => service.kill('SIGKILL'), 10000)
    try {
      await exited
    } finally {
      clearTimeout(force)
      await log.close()
    }
  }
}
try {
  for (let round = 1; round <= 2; round++) {
    const state = path.join(scratch, 'profile-' + round)
    await mkdir(state, { mode: 0o700 })
    console.log('Packaged Puter, clean profile, round ' + round)
    await withServer(state, [])
    await withServer(state, ['--check-restart'])
  }
} finally {
  await rm(scratch, { recursive: true, force: true })
}
