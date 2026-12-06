import { spawn } from 'node:child_process'
import { createServer, get } from 'node:http'
import { readFile, statfs } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import httpRelay from './desktop/runtime/http-relay.cjs'
import { profileChannel } from './desktop/runtime/profile-channel.mjs'

const here=path.dirname(fileURLToPath(import.meta.url))
const engine=path.join(here,'puter-engine')
const data=process.env.ACDE_APP_DATA
const sockets=process.env.ACDE_APP_SOCKETS
if (!data || !sockets || process.platform!=='linux') throw new Error('The packaged Puter backend requires the Dopame Linux private backend channel.')
const transient=(await statfs(data)).type===0x01021994
const scriptPath='/_desktop/private-profile.js'
const profileClient=transient ? await readFile(path.join(engine,'desktop/runtime/private-profile.js')) : null
const launch=(await readFile(path.join(here,'launch.html'),'utf8')).replace('<!-- installed-profile -->',
  transient ? '<script src="'+scriptPath+'"></script>' : '')
const guiSocket=path.join(sockets,'4200.sock')
let child
let ready=false
let stopping=false
let freezing=false
const profiles=profileChannel({data,enabled:transient,start:startWorker,stop:freezeWorker})
const destination=req=>({socketPath:guiSocket,method:req.method,path:req.url,headers:req.headers})
async function guiReady(){
  const current=child
  if(current && !freezing && !ready){
    // An abnormal exit can leave a socket pathname before the replacement is
    // listening. Only the working GUI can confirm that graceful shutdown is ready.
    const available=await new Promise(resolve=>{
      const probe=get({socketPath:guiSocket,path:'/version',timeout:1500},res=>{
        res.resume();resolve(res.statusCode===200)
      })
      probe.on('error',()=>resolve(false))
      probe.on('timeout',()=>probe.destroy())
    })
    if(child===current && !freezing && available)ready=true
  }
  return ready
}
const gateway=createServer(async (req,res)=>{
  if(profiles.handle(req,res,new URL(req.url,'http://localhost')))return
  const route=req.url.split('?')[0]
  const method=req.method
  const readOnly=method==='GET' || method==='HEAD'
  if(route===scriptPath && profileClient && readOnly){
    res.writeHead(200,{'content-type':'text/javascript; charset=utf-8','cache-control':'no-store'})
    return res.end(method==='HEAD' ? undefined : profileClient)
  }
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
// Keep the public app socket bound while the upstream service starts.
if(transient)await profiles.reopenLive()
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
// The gateway owns the host control channel and sends SIGTERM to the worker.
function startWorker(profile){
  if(stopping)throw Error('Puter service is closing')
  if(child){
    if(child.profile===profile)return
    throw Error('Puter service is already running another profile')
  }
  const env={...process.env,ACDE_APP_DATA:profile,PUTER_DESKTOP_BOOTSTRAP:'1',OTEL_SDK_DISABLED:'true'}
  if(transient)env.PUTER_DESKTOP_PROFILE='1'
  delete env.ACDE_APP_CONTROL
  const current=run(path.join(engine,'bin/node'),['--require',path.join(here,'acde-listen.js'),path.join(engine,'desktop/runtime/main.cjs')],{stdio:'inherit',env})
  current.profile=profile
  child=current
  function ended(error){
    if(current!==child)return
    child=undefined;ready=false
    if(error)console.error(error.message)
    if(freezing || stopping)return
    if(transient)profiles.workerStopped()
    else {gateway.close();process.exitCode=1}
  }
  current.done.then(()=>ended(),ended)
}
async function freezeWorker(){
  const current=child
  if(!current)throw Error('The Puter service is unavailable')
  const until=Date.now()+90000
  while(current===child && !await guiReady() && Date.now()<until)await delay(100)
  if(current!==child || !ready)throw Error('Puter has not finished opening this profile')
  ready=false; freezing=true
  try {
    current.proc.kill('SIGTERM')
    await current.done
  } finally { freezing=false }
}
if(!transient)startWorker(data)
