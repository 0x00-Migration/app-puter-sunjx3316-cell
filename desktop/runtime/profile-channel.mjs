import { timingSafeEqual } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { checkManifest, chunkSize, readChunk, restoreInto, snapshot } from './profile-files.mjs'

const nativeWindow = /^\d+$/
const secret = /^[a-f0-9]{64}$/
const prefix = '/_desktop/private-profile/'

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
  const windows = new Set()
  let operations = Promise.resolve()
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
    if (!key && command === 'connect') key = Buffer.from(token,'hex')
    if (!key || !timingSafeEqual(key,Buffer.from(token,'hex'))) return answer(res,403,{})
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
      const manifest = checkManifest(JSON.parse((await requestBody(req,16*1024*1024)).toString()))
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
      writer = undefined
      active = staged; staged = undefined
      await start(active)
      phase = 'active'
    } else if (command === 'freeze' && ['active','frozen'].includes(phase)) {
      if(windows.size !== 1)return answer(res,409,{error:'Another Puter window is still open'})
      if (phase === 'active') { await stop(); phase = 'frozen' }
      saved ||= await snapshot(active)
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
