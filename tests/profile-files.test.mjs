import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { checkManifest, chunkSize, readChunk, restoreInto, snapshot } from '../desktop/runtime/profile-files.mjs'
import { profileChannel } from '../desktop/runtime/profile-channel.mjs'

const empty={format:1,directories:[],files:[]}
async function fixture(t) {
  const root=await mkdtemp(path.join(tmpdir(),'puter-profile-test-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  return root
}
test('a cold snapshot restores empty and multi-chunk files exactly and refuses unsupported paths or damaged bytes',async t=>{
  const root=await fixture(t),objects=path.join(root,'objects'),target=await fixture(t)
  await mkdir(objects)
  await writeFile(path.join(objects,'empty'),new Uint8Array(0))
  const contents=randomBytes(chunkSize*2+17)
  await writeFile(path.join(objects,'file'),contents)
  const manifest=await snapshot(root),writer=await restoreInto(target,manifest)
  for(const [i,file] of manifest.files.entries()) {
    let offset=0
    do { const part=await readChunk(root,manifest,i,offset); await writer.write(i,offset,part); offset+=part.length }
    while(offset<file.size)
  }
  assert.equal(writer.complete(),true)
  assert.deepEqual(await readFile(path.join(target,'objects/file')),contents)
  assert.deepEqual(await snapshot(target),manifest)
  for(const name of ['../state','/root','objects/../../state','objects//inner','objects\\inner'])
    assert.throws(()=>checkManifest({...empty,directories:[name]}))
  const broken={...empty,files:[{name:'db',size:1,sha256:'0'.repeat(64)}]}
  const rejected=await restoreInto(await fixture(t),broken)
  await assert.rejects(rejected.write(0,0,Buffer.from('x')),/checksum/)
  assert.equal(rejected.complete(),false)
})

test('only authenticated native windows can checkpoint, the last one drains Puter before reading files',async t=>{
  const root=await fixture(t),key=randomBytes(32).toString('hex')
  let active,stopped=false
  const channel=profileChannel({data:root,enabled:true,
    async start(folder){active=folder;await writeFile(path.join(folder,'session.key'),'secret')},
    async stop(){await writeFile(path.join(active,'final-write'),'committed');stopped=true}
  })
  const server=createServer((req,res)=>channel.handle(req,res,new URL(req.url,'http://localhost')))
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>new Promise(resolve=>server.close(resolve)))
  function request(route,win,credential=key,body,origin='http://localhost') {
    return fetch('http://127.0.0.1:'+server.address().port+'/_desktop/private-profile/'+route,{
      method:'POST',headers:{'acde-window':win,'x-puter-profile-key':credential,origin},body})
  }
  assert.equal((await request('connect','',key)).status,403)
  assert.equal((await request('connect','4',key,undefined,'https://other.invalid')).status,403)
  assert.equal((await request('connect','4')).status,200)
  assert.equal((await request('prepare','4',key,JSON.stringify(empty))).status,200)
  assert.equal((await request('start','4')).status,200)
  assert.equal((await request('connect','5')).status,200)
  assert.deepEqual(await (await request('leaving','4')).json(),{last:false})
  assert.equal((await request('freeze','4')).status,403)
  assert.equal((await request('freeze','5','0'.repeat(64))).status,403)
  assert.equal(stopped,false)
  assert.deepEqual(await (await request('leaving','5')).json(),{last:true})
  const manifest=await (await request('freeze','5')).json()
  assert.equal(stopped,true)
  const index=manifest.files.findIndex(file=>file.name==='final-write')
  assert.equal(await (await request('read?file='+index+'&offset=0','5')).text(),'committed')
  // A different backend process in the same sandbox must reuse the current
  // directory without opening it for a caller who knows only the window ID.
  let reopened
  const replacement=profileChannel({data:root,enabled:true,start:dir=>{reopened=dir},stop:async()=>{}})
  await replacement.reopenLive()
  assert.equal(reopened,active)
  const next=createServer((req,res)=>replacement.handle(req,res,new URL(req.url,'http://localhost')))
  await new Promise(resolve=>next.listen(0,'127.0.0.1',resolve))
  t.after(()=>new Promise(resolve=>next.close(resolve)))
  const connect=credential=>fetch('http://127.0.0.1:'+next.address().port+'/_desktop/private-profile/connect',{
    method:'POST',headers:{'acde-window':'5','x-puter-profile-key':credential}})
  assert.equal((await connect('0'.repeat(64))).status,403)
  assert.deepEqual(await (await connect(key)).json(),{phase:'active'})
})
