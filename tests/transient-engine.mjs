// Two actual packaged Bun gateways in independent Linux tmpfs sandboxes.
// The driver stands in for the app's verified private store and window header.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, rm, statfs } from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chunkSize } from '../desktop/runtime/profile-files.mjs'

const pkg=path.resolve(process.argv[2] || '.acde')
const root=await mkdtemp('/dev/shm/puter-e2e-')
const token=randomBytes(32).toString('hex')
const username='cold'+Date.now().toString(36), password='Q'+randomBytes(16).toString('hex')+'!'
const file='/'+username+'/Desktop/checkpoint.txt'
const content='Saved through the original Puter API.\r\n'
const objects=new Map()
let manifest={format:1,directories:[],files:[]},session

async function boot(round) {
  const data=path.join(root,'data'+round),sockets=await mkdtemp(path.join(root,'s'))
  await mkdir(data,{mode:0o700,recursive:true})
  assert.equal((await statfs(data)).type,0x01021994)
  const proc=spawn('bun',['--preload','./acde-listen.js','server.js'],{
    cwd:path.join(pkg,'backend'),env:{...process.env,ACDE_APP_ID:'puter',ACDE_APP_DATA:data,ACDE_APP_SOCKETS:sockets,
      ACDE_APP_CONTROL:'fd',PORT:'4195',NODE_ENV:'production'},stdio:['ignore','ignore','pipe','pipe']})
  let diagnostics=''
  proc.stderr.on('data',bytes=>{diagnostics=(diagnostics+bytes.toString()).slice(-6000)})
  const exited=once(proc,'exit')
  function request(port,route,body,headers={}) {
    return new Promise((resolve,reject)=>{
      const bytes=body===undefined ? null : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body))
      const req=http.request({socketPath:path.join(sockets,port+'.sock'),path:route,method:bytes?'POST':'GET',
        headers:{host:port===4195?'acde.local':'localhost:4196',origin:'http://localhost',...headers,
          ...(bytes?{'content-type':Buffer.isBuffer(body)?'application/octet-stream':'application/json','content-length':bytes.length}:{})}},res=>{
            const parts=[];res.on('data',p=>parts.push(p));res.on('end',()=>resolve({status:res.statusCode,bytes:Buffer.concat(parts)}))
          })
      req.on('error',reject);req.end(bytes)
    })
  }
  async function control(route,body=Buffer.alloc(0),binary=false){
    const reply=await request(4195,'/_desktop/private-profile/'+route,body,{'acde-window':'23','x-puter-profile-key':token})
    assert.equal(reply.status,200,route+': '+(reply.status===200?'':reply.bytes.toString()))
    return binary?reply.bytes:JSON.parse(reply.bytes)
  }
  async function wait(route){
    for(let i=0;i<240;i++) {
      if(proc.exitCode!==null)throw Error('Gateway exited '+proc.exitCode)
      try {if((await request(4195,route)).status===200)return}catch{}
      await delay(300)
    }
    const errors=diagnostics.split('\n').filter(l=>/Error|failed/i.test(l)&&!/token|secret|password/i.test(l))
    throw Error('Package startup timed out: '+errors.slice(-2).join(' ').slice(0,350))
  }
  async function close(){proc.kill('SIGTERM');await exited}
  async function crashTestWorker() {
    const task=path.join('/proc',String(proc.pid),'task')
    const pids=new Set()
    for(const thread of await readdir(task)){
      const children=await readFile(path.join(task,thread,'children'),'utf8').catch(()=> '')
      for(const pid of children.trim().split(/\s+/).filter(Boolean))pids.add(pid)
    }
    const workers=[]
    for(const pid of pids){
      const args=(await readFile('/proc/'+pid+'/cmdline','utf8').catch(()=> '')).split('\0')
      if(args.includes(path.join(pkg,'backend/puter-engine/desktop/runtime/main.cjs')))workers.push(Number(pid))
    }
    assert.equal(workers.length,1,'Only the disposable original Puter child may be terminated')
    process.kill(workers[0],'SIGKILL')
    for(let i=0;i<100;i++){
      if((await control('connect')).phase==='stopped')return
      await delay(50)
    }
    assert.fail('The gateway did not expose the recoverable stopped state')
  }
  try {
    await wait('/_desktop/private-profile/mode')
    assert.equal(JSON.parse((await request(4195,'/_desktop/private-profile/mode')).bytes).enabled,true)
    const {phase}=await control('connect')
    if(phase==='locked'){
      await control('prepare',manifest)
      for(const [i,entry] of manifest.files.entries()) {
        const bytes=objects.get(entry.sha256)
        for(let off=0;off<entry.size || (!off && !entry.size);off+=chunkSize)
          await control('write?file='+i+'&offset='+off,bytes.subarray(off,off+chunkSize))
      }
      await control('start')
    } else {
      assert.equal(phase,'active','The same sandbox should keep serving its live profile')
    }
    await wait('/version')
    return {request,control,close,wait,crashTestWorker}
  } catch(error){await close();throw error}
}
async function checkpoint(app) {
  assert.equal((await app.control('leaving')).last,true)
  const next=await app.control('freeze')
  for(const [i,entry] of next.files.entries()){
    const parts=[]
    for(let offset=0;offset<entry.size;offset+=chunkSize)parts.push(await app.control('read?file='+i+'&offset='+offset,Buffer.alloc(0),true))
    objects.set(entry.sha256,Buffer.concat(parts))
  }
  for(const required of ['puter.sqlite','session.key','file-signing.key'])
    assert.ok(next.files.some(e=>e.name===required),'Missing user state '+required)
  manifest=next
  await app.control('committed')
}
try {
  session=await boot(1)
  const registered=await session.request(4195,'/signup',{username,email:username+'@puter.test',password})
  assert.equal(registered.status,200)
  const firstSession=JSON.parse(registered.bytes).token
  assert.ok(firstSession,'Local registration returned no session')
  const auth={authorization:'Bearer '+firstSession}
  const write=await session.request(4196,'/fs/write',{fileMetadata:{path:file,size:Buffer.byteLength(content),contentType:'text/plain'},fileContent:content},auth)
  assert.equal(write.status,200,'Original file write')
  await session.close();session=undefined
  session=await boot(1)
  assert.equal((await session.request(4196,'/whoami',undefined,auth)).status,200,'Navigation retained the current live session before the first checkpoint')
  await checkpoint(session);await session.close();session=undefined
  session=await boot(2)
  assert.equal((await session.request(4196,'/whoami',undefined,auth)).status,200,'Original session signature survived')
  const login=await session.request(4195,'/login',{username,password})
  assert.equal(login.status,200,'Password login after restoring to a fresh tmpfs')
  const read=await session.request(4196,'/read?file='+encodeURIComponent(file),undefined,{authorization:'Bearer '+JSON.parse(login.bytes).token})
  assert.equal(read.status,200,'Original file download after restoring')
  assert.equal(read.bytes.toString(),content)
  await session.crashTestWorker()
  await session.control('resume')
  await session.wait('/version')
  assert.equal((await session.request(4196,'/whoami',undefined,auth)).status,200,'Previous Puter login survived child recovery')
  const recovered=await session.request(4196,'/read?file='+encodeURIComponent(file),undefined,auth)
  assert.equal(recovered.status,200)
  assert.equal(recovered.bytes.toString(),content)
  await checkpoint(session)
  console.log('Two fresh tmpfs sandboxes retained the original session, password login and uploaded file bytes.')
} finally {
  if(session)await session.close()
  await rm(root,{recursive:true,force:true})
}
