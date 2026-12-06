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
  let active,stopped=false,clock=100
  const channel=profileChannel({data:root,enabled:true,now:()=>clock,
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
  assert.deepEqual(await (await request('leaving','4')).json(),{wait:true})
  clock++
  assert.equal((await request('pulse','5')).status,200)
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

async function nativeRequests(t,channel,token) {
  const server=createServer((req,res)=>channel.handle(req,res,new URL(req.url,'http://localhost')))
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>new Promise(resolve=>server.close(resolve)))
  return async function request(command,id,body) {
    const r=await fetch('http://127.0.0.1:'+server.address().port+'/_desktop/private-profile/'+command,{
      method:'POST',headers:{'acde-window':id,'x-puter-profile-key':token},body})
    return {status:r.status,...await r.json()}
  }
}
test('both windows survive a gateway replacement and an unresponsive peer cannot skip the final save',async t=>{
  const data=await fixture(t),token=randomBytes(32).toString('hex')
  let clock=100,starts=0,stops=0
  const params={data,enabled:true,now:()=>clock,start(){starts++},stop(){stops++}}
  let channel=profileChannel(params),request=await nativeRequests(t,channel,token)
  await request('connect','1')
  await request('prepare','1',JSON.stringify(empty))
  await request('start','1')
  await request('connect','2')
  channel=profileChannel(params)
  await channel.reopenLive()
  request=await nativeRequests(t,channel,token)
  assert.equal((await request('connect','2')).phase,'active')
  assert.equal((await request('leaving','2')).wait,true)
  clock++
  assert.equal((await request('pulse','1')).status,200,'Old window hook remains authorized without reconnecting')
  assert.equal((await request('leaving','2')).last,false)
  assert.equal(stops,0)
  await request('connect','3')
  assert.equal((await request('leaving','1')).wait,true)
  clock+=12001
  assert.equal((await request('leaving','1')).last,true)
  assert.equal((await request('freeze','1')).format,1)
  assert.equal(stops,1)
  assert.equal((await request('committed','1')).phase,'active')
  assert.equal((await request('committed','1')).status,200)
  assert.equal(starts,3,'Service resumes for a peer that may have been suspended')
  assert.equal((await request('pulse','3')).phase,'active')
})

test('an abnormal shutdown blocks snapshot reads and retries the same working data after recovery',async t=>{
  const data=await fixture(t),token=randomBytes(32).toString('hex')
  let active,fail=true
  const started=[]
  const channel=profileChannel({data,enabled:true,start(dir){active=dir;started.push(dir)},stop(){
    if(fail)throw Error('Puter exited unexpectedly')
  }})
  const request=await nativeRequests(t,channel,token)
  await request('connect','7')
  await request('prepare','7',JSON.stringify(empty))
  await request('start','7')
  await writeFile(path.join(active,'recent'),'last working copy')
  await request('leaving','7')
  assert.equal((await request('freeze','7')).status,400)
  assert.equal((await request('read?file=0&offset=0','7')).status,409)
  assert.equal((await request('connect','7')).phase,'stopped')
  assert.equal((await request('resume','7')).phase,'active')
  assert.equal(await readFile(path.join(active,'recent'),'utf8'),'last working copy')
  await request('leaving','7')
  assert.equal((await request('freeze','7')).status,400)
  fail=false
  const saved=await request('freeze','7')
  assert.equal(saved.files[0].name,'recent')
  assert.deepEqual(started,[active,active,active])
})
