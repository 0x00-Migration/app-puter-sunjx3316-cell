import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { lstat, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { checkManifest, chunkSize, readChunk, restoreInto, snapshot } from './profile-files.mjs'

const nativeWindow = /^\d+$/
const secret = /^[a-f0-9]{64}$/
const prefix = '/_desktop/private-profile/'
const manifestLimit = 16*1024*1024
const keyHash = token => createHash('sha256').update(token).digest()

async function requestBody(request,limit) {
  const chunks = []
  let length = 0
  for await (const part of request) {
    length += part.length
    if (length > limit) throw new Error('Puter profile message exceeds its limit')
    chunks.push(part)
  }
  return Buffer.concat(chunks,length)
}

export function profileChannel({data, enabled, start, stop}) {
  let key, active, staged, writer, saved
  let phase = 'locked'
  const liveFile=path.join(data,'puter-live-profile.json')
  const windows = new Set()
  let operations = Promise.resolve()
  // The December 3 host can replace the backend on page navigation while
  // retaining the same app sandbox. Its current DB is newer than the last
  // close checkpoint. A full app exit removes this marker with the tmpfs.
  async function reopenLive() {
    if(!enabled)return
    let stored
    try { stored=JSON.parse(await readFile(liveFile,'utf8')) }
    catch(error) { if(error.code==='ENOENT')return; throw error }
    if(stored.format!==1 || !/^profile-[a-zA-Z0-9]{6}$/.test(stored.directory) || !secret.test(stored.keyHash))
      throw Error('Invalid active Puter profile marker')
    const directory=path.join(data,stored.directory)
    if(!(await lstat(directory)).isDirectory())throw Error('Active Puter profile directory is unavailable')
    key=Buffer.from(stored.keyHash,'hex')
    await start(directory)
    active=directory;phase='active'
  }
  async function rememberLive(directory) {
    const scratch=liveFile+'.'+randomUUID()
    try {
      await writeFile(scratch,JSON.stringify({format:1,directory:path.basename(directory),keyHash:key.toString('hex')}),{flag:'wx',mode:0o600})
      await rename(scratch,liveFile)
    } finally { await rm(scratch,{force:true}) }
  }
  function answer(res,status,value) {
    res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff'})
    res.end(JSON.stringify(value))
  }
  async function dispatch(req,res,url,command) {
    if (command === 'mode' && req.method === 'GET') return answer(res,200,{enabled})
    if (!enabled) return answer(res,404,{})
    // The native host sets acde-window. The unguessable second credential is
    // stored only in this app's private filesystem. The first caller can claim
    // an empty sandbox, but cannot obtain any previous profile from it.
    const token = req.headers['x-puter-profile-key']
    const origin = req.headers.origin
    if (req.method !== 'POST' || !nativeWindow.test(req.headers['acde-window'] || '') ||
        (origin && !['http://localhost','http://acde.local'].includes(origin)) ||
        typeof token !== 'string' || !secret.test(token)) return answer(res,403,{})
    const supplied=keyHash(token)
    if (!key && command === 'connect') key = supplied
    if (!key || !timingSafeEqual(key,supplied)) return answer(res,403,{})
    const id = req.headers['acde-window']
    if (command === 'connect') {
      if(phase === 'frozen' && !windows.has(id))return answer(res,409,{error:'Puter is saving another window'})
      windows.add(id); return answer(res,200,{phase})
    }
    if (!windows.has(id)) return answer(res,403,{})
    if (command === 'leaving') {
      if (windows.size > 1) { windows.delete(id); return answer(res,200,{last:false}) }
      return answer(res,200,{last:true})
    }
    if (command === 'prepare' && ['locked','restoring'].includes(phase)) {
      const manifest = checkManifest(JSON.parse((await requestBody(req,manifestLimit)).toString()))
      if (writer) await writer.close()
      if (staged) await rm(staged,{recursive:true,force:true})
      staged = await mkdtemp(path.join(data,'profile-'))
      writer = await restoreInto(staged,manifest)
      phase = 'restoring'
    } else if (command === 'write' && phase === 'restoring') {
      await writer.write(Number(url.searchParams.get('file')),Number(url.searchParams.get('offset')),await requestBody(req,chunkSize))
    } else if (command === 'start' && phase === 'restoring') {
      if (!writer.complete()) throw new Error('Puter profile restore is incomplete')
      await writer.close()
      await rememberLive(staged)
      writer = undefined
      active = staged; staged = undefined
      await start(active)
      phase = 'active'
    } else if (command === 'freeze' && ['active','frozen'].includes(phase)) {
      if(windows.size !== 1)return answer(res,409,{error:'Another Puter window is still open'})
      if (phase === 'active') { await stop(); phase = 'frozen' }
      saved ||= await snapshot(active)
      if(Buffer.byteLength(JSON.stringify(saved))>manifestLimit)throw Error('Puter profile contains too many file records to save')
      return answer(res,200,saved)
    } else if (command === 'read' && phase === 'frozen' && saved) {
      const bytes = await readChunk(active,saved,Number(url.searchParams.get('file')),Number(url.searchParams.get('offset')))
      res.writeHead(200,{'content-type':'application/octet-stream','cache-control':'no-store','content-length':bytes.length})
      return res.end(bytes)
    } else if (command === 'resume' && phase === 'frozen') {
      await start(active)
      phase='active'; saved=undefined
    } else {
      return answer(res,409,{error:'Puter profile is '+phase})
    }
    return answer(res,200,{phase})
  }
  return {
    reopenLive,
    handle(req,res,url) {
      if (!url.pathname.startsWith(prefix)) return false
      const command = url.pathname.slice(prefix.length)
      operations = operations.then(() => dispatch(req,res,url,command)).catch(error => {
        if (!res.headersSent) answer(res,400,{error:error.message})
        else res.destroy()
      })
      return true
    }
  }
}
