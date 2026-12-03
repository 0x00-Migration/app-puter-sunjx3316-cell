import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { createServer } from 'node:http'
import { access, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import httpRelay from './desktop/runtime/http-relay.cjs'

const here=path.dirname(fileURLToPath(import.meta.url))
const archive=path.resolve(here,'../web/puter-runtime.tgz')
const data=process.env.ACDE_APP_DATA
const sockets=process.env.ACDE_APP_SOCKETS
if (!data || !sockets || process.platform!=='linux') throw new Error('The packaged Puter backend requires the Dopame Linux private backend channel.')
const launch=await readFile(path.resolve(here,'../web/launch.html'))
const guiSocket=path.join(sockets,'4200.sock')
let child
let ready=false
let stopping=false
const destination=req=>({socketPath:guiSocket,method:req.method,path:req.url,headers:req.headers})
async function guiReady(){
  if(child && !ready && await access(guiSocket).then(()=>true,()=>false))ready=true
  return ready
}
const gateway=createServer(async (req,res)=>{
  const route=req.url.split('?')[0]
  const method=req.method
  const readOnly=method==='GET' || method==='HEAD'
  const startup=route==='/_desktop/startup'
  const dashboard=['/', '/dashboard', '/dashboard/'].includes(route)
  if(startup && !readOnly)return res.writeHead(405,{'allow':'GET, HEAD'}).end()
  const wantsPage=readOnly && (dashboard || req.headers.accept?.includes('text/html'))
  const canShowLauncher=readOnly && dashboard
  const waitForDocument=wantsPage && !canShowLauncher && !startup
  const until=Date.now()+60000
  while(waitForDocument && !res.destroyed && !await guiReady() && Date.now()<until)await delay(200)
  if(res.destroyed)return
  await guiReady()
  if(ready){
    const target=destination(req)
    if(startup)target.path='/dashboard'+req.url.slice(route.length)
    return httpRelay.relay(req,res,target)
  }
  if(canShowLauncher){
    res.writeHead(200,{
      'content-type':'text/html; charset=utf-8',
      'cache-control':'no-store',
      'x-frame-options':'SAMEORIGIN'
    })
    return res.end(method==='HEAD' ? undefined : launch)
  }
  res.writeHead(503,{'cache-control':'no-store','retry-after':'1'})
  res.end('Puter is starting')
})
gateway.on('upgrade',(req,socket,head)=>{
  if(ready)httpRelay.upgrade(req,socket,head,destination(req))
  else socket.destroy()
})
// Keep the public app socket bound during decompression and after the handoff.
await new Promise((resolve,reject)=>gateway.once('error',reject).listen(4195,'127.0.0.1',resolve))
const stop=()=>{
  if(stopping)return
  stopping=true
  gateway.close()
  if(child)child.proc.kill('SIGTERM')
  else process.exit(0)
}
process.once('SIGTERM',stop)
process.once('SIGINT',stop)
process.once('exit',()=>child?.proc.kill('SIGTERM'))
const digest=createHash('sha256')
for await(const part of createReadStream(archive))digest.update(part)
const installs=path.join(data,'engines')
await mkdir(installs,{recursive:true,mode:0o700})
const dest=path.join(installs,digest.digest('hex'))
function run(file,args,options){
  const proc=spawn(file,args,options)
  const done=new Promise((resolve,reject)=>{
    proc.once('error',reject)
    proc.once('exit',(code,signal)=>{
      if(code===0 || (stopping && signal==='SIGTERM'))resolve()
      else reject(new Error(file+' exited '+(code??signal)))
    })
  })
  return {proc,done}
}
try{await access(path.join(dest,'desktop/runtime/main.cjs'))}catch(error){
  if(error.code!=='ENOENT')throw error
  const scratch=await mkdtemp(path.join(installs,'install-'))
  try{
    await run('tar',['-xzf',archive,'-C',scratch],{stdio:'inherit'}).done
    try{await rename(scratch,dest)}catch(e){if(!['EEXIST','ENOTEMPTY'].includes(e.code))throw e}
  }finally{await rm(scratch,{recursive:true,force:true})}
}
// The gateway owns the host control channel and sends SIGTERM to the worker.
const env={...process.env,PUTER_DESKTOP_BOOTSTRAP:'1',OTEL_SDK_DISABLED:'true'}
delete env.ACDE_APP_CONTROL
child=run(path.join(dest,'bin/node'),['--require',path.join(here,'acde-listen.js'),path.join(dest,'desktop/runtime/main.cjs')],{stdio:'inherit',env})
try{await child.done}finally{gateway.close()}
