import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, readdir } from 'node:fs/promises'
import path from 'node:path'

// Only the stopped upstream service's private profile is traversed. No path
// from an HTTP request is ever used to read a file from the running device.
export const chunkSize = 256 * 1024
const digest = () => createHash('sha256')

function relativePath(name) {
  if (typeof name !== 'string' || !name || name.includes('\\') || name.includes('\0') ||
      name.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error('Invalid file name in saved Puter profile')
  }
  return name
}

export function checkManifest(value) {
  if (value?.format !== 1 || !Array.isArray(value.directories) || !Array.isArray(value.files))
    throw new Error('Unsupported Puter profile format')
  const seen = new Set([''])
  function record(name) {
    relativePath(name)
    if (seen.has(name)) throw new Error('Duplicate name in saved Puter profile')
    const parent = name.split('/').slice(0, -1).join('/')
    if (!seen.has(parent)) throw new Error('Missing directory in saved Puter profile')
    seen.add(name)
  }
  for (const name of value.directories) record(name)
  const directories = new Set(seen)
  for (const file of value.files) {
    record(file?.name)
    if (!directories.has(file.name.split('/').slice(0,-1).join('/')) ||
        !Number.isSafeInteger(file.size) || file.size < 0 || typeof file.sha256!=='string' || !/^[a-f0-9]{64}$/.test(file.sha256))
      throw new Error('Invalid file in saved Puter profile')
  }
  return value
}

export async function snapshot(root) {
  const directories = [], files = []
  async function visit(prefix) {
    const entries = await readdir(path.join(root,prefix), {withFileTypes:true})
    for (const entry of entries.sort((a,b) => a.name < b.name ? -1 : Number(a.name > b.name))) {
      const name = relativePath(prefix ? prefix+'/'+entry.name : entry.name)
      if (entry.isDirectory()) { directories.push(name); await visit(name); continue }
      if (!entry.isFile()) throw new Error('Unexpected special file in Puter profile')
      const hash = digest()
      let size = 0
      for await (const part of createReadStream(path.join(root,name))) { hash.update(part); size += part.length }
      files.push({name,size,sha256:hash.digest('hex')})
    }
  }
  await visit('')
  return {format:1,directories,files}
}

export async function readChunk(root,manifest,index,offset) {
  const file = manifest.files[index]
  if (!Number.isSafeInteger(index) || !file || !Number.isSafeInteger(offset) || offset < 0 || offset > file.size)
    throw new Error('Invalid profile file range')
  const handle = await open(path.join(root,file.name),'r')
  try {
    const bytes = Buffer.alloc(Math.min(chunkSize,file.size-offset))
    let filled = 0
    while (filled < bytes.length) {
      const {bytesRead} = await handle.read(bytes,filled,bytes.length-filled,offset+filled)
      if (!bytesRead) throw new Error('Incomplete saved profile file')
      filled += bytesRead
    }
    return bytes
  } finally { await handle.close() }
}

// Destination must be a newly created private directory. Nothing in it can
// be used by Puter until every file has the expected length and checksum.
export async function restoreInto(root,input) {
  const manifest = checkManifest(input)
  for (const name of manifest.directories) await mkdir(path.join(root,name),{mode:0o700})
  let index = 0, offset = 0, handle, hash
  return {
    complete: () => index === manifest.files.length,
    async close() { if (handle) await handle.close(); handle = undefined },
    async write(fileIndex,position,bytes) {
      const file = manifest.files[index]
      if (!file || fileIndex !== index || position !== offset || bytes.length > chunkSize ||
          offset+bytes.length > file.size || (!bytes.length && file.size)) throw new Error('Invalid profile restore range')
      if (!handle) { handle = await open(path.join(root,file.name),'wx',0o600); hash = digest() }
      let written = 0
      while (written < bytes.length) {
        const result = await handle.write(bytes,written,bytes.length-written)
        if (!result.bytesWritten) throw new Error('Incomplete profile restore')
        written += result.bytesWritten
      }
      hash.update(bytes)
      offset += bytes.length
      if (offset === file.size) {
        await handle.close(); handle = undefined
        if (hash.digest('hex') !== file.sha256) throw new Error('Saved Puter profile file checksum mismatch')
        index++; offset=0
      }
    }
  }
}
