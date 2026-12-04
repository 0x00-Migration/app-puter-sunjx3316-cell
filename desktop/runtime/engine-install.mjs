import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { access, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises'
import path from 'node:path'

const entry = path.join('desktop', 'runtime', 'main.cjs')

export async function archiveDigest(archive) {
  const digest = createHash('sha256')
  for await (const chunk of createReadStream(archive)) digest.update(chunk)
  return digest.digest('hex')
}

export async function prepareEngine(archive, data, unpack) {
  // The package checksum identifies an engine already verified at install time.
  // Old packages did not include a checksum and still derive it from the archive.
  let expected
  try {
    expected = (await readFile(`${archive}.sha256`, 'utf8')).trim()
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  if (expected !== undefined && !/^[0-9a-f]{64}$/.test(expected)) {
    throw new Error('Invalid Puter engine checksum')
  }
  if (expected !== undefined) await access(archive)
  const digest = expected ?? await archiveDigest(archive)
  const installs = path.join(data, 'engines')
  await mkdir(installs, { recursive: true, mode: 0o700 })
  const destination = path.join(installs, digest)
  try {
    await access(path.join(destination, entry))
    return destination
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }

  if (expected !== undefined && await archiveDigest(archive) !== expected) {
    throw new Error('Puter engine checksum does not match the package')
  }
  const scratch = await mkdtemp(path.join(installs, 'install-'))
  try {
    await unpack(archive, scratch)
    await access(path.join(scratch, entry))
    try {
      await rename(scratch, destination)
    } catch (error) {
      if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error
      await access(path.join(destination, entry))
    }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
  return destination
}
