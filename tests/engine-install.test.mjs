import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { prepareEngine } from '../desktop/runtime/engine-install.mjs'

const payload = Buffer.from('the packaged release payload for the offline engine')
const sha = createHash('sha256').update(payload).digest('hex')
const entry = path.join('desktop', 'runtime', 'main.cjs')

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'puter-engine-test-'))
  assert.equal(path.dirname(path.resolve(root)), path.resolve(tmpdir()))
  t.after(() => rm(root, { recursive: true, force: true }))
  const archive = path.join(root, 'puter-runtime.tgz')
  const data = path.join(root, 'profile')
  await writeFile(archive, payload)
  return { archive, data }
}

async function unpackEntry(archive, destination) {
  const target = path.join(destination, entry)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, await readFile(archive))
}

async function unpack(archive, destination) {
  await unpackEntry(archive, destination)
  for (const file of ['bin/node', 'dist/src/backend/config.js', 'dist/src/backend/server.js']) {
    const target = path.join(destination, file)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, payload, { mode: 0o700 })
  }
}

test('reopens the verified installed engine without reading or unpacking the release payload', async t => {
  const { archive, data } = await fixture(t)
  await writeFile(`${archive}.sha256`, `${sha}\n`)
  const ready = await prepareEngine(archive, data, unpack)
  await writeFile(archive, Buffer.alloc(payload.length))
  const reopened = await prepareEngine(archive, data, () => assert.fail('Reopen should not unpack the payload'))
  assert.equal(reopened, ready)
  assert.deepEqual(await readFile(path.join(reopened, entry)), payload)
})

test('a new profile rejects payload bytes that disagree with the package digest', async t => {
  const { archive, data } = await fixture(t)
  await writeFile(`${archive}.sha256`, `${'0'.repeat(64)}\n`)
  await assert.rejects(prepareEngine(archive, data, unpack), /checksum does not match/i)
  assert.deepEqual(await readdir(path.join(data, 'engines')), [])
})

test('an invalid package digest cannot select an engine path', async t => {
  const { archive, data } = await fixture(t)
  await writeFile(`${archive}.sha256`, '../profile\n')
  await assert.rejects(prepareEngine(archive, data, unpack), /invalid.*checksum/i)
})

test('an unpack failure leaves no partial engine and a later attempt can retry', async t => {
  const { archive, data } = await fixture(t)
  await writeFile(`${archive}.sha256`, `${sha}\n`)
  await assert.rejects(prepareEngine(archive, data, async (file, target) => {
    await unpack(file, target)
    throw new Error('archive truncated during extraction')
  }), /archive truncated/)
  assert.deepEqual(await readdir(path.join(data, 'engines')), [])
  assert.equal(await prepareEngine(archive, data, unpack), path.join(data, 'engines', sha))
})

test('an extracted entry without its Node runtime and backend is not published', async t => {
  const { archive, data } = await fixture(t)
  await writeFile(`${archive}.sha256`, `${sha}\n`)
  await assert.rejects(prepareEngine(archive, data, unpackEntry), { code: 'ENOENT' })
  assert.deepEqual(await readdir(path.join(data, 'engines')), [])
})

test('older packages without a digest still use the content-addressed cache', async t => {
  const { archive, data } = await fixture(t)
  const original = await prepareEngine(archive, data, unpack)
  assert.equal(original, path.join(data, 'engines', sha))
  assert.equal(await prepareEngine(archive, data, () => assert.fail('Engine already installed')), original)
})
