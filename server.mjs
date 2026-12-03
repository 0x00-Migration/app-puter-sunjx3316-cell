import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { access, mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here=path.dirname(fileURLToPath(import.meta.url))
const archive=path.resolve(here,'../web/puter-runtime.tgz')
const data=process.env.ACDE_APP_DATA
if (!data || !process.env.ACDE_APP_SOCKETS || process.platform!=='linux') throw new Error('The packaged Puter backend requires the Dopame Linux private backend channel.')
const digest=createHash('sha256')
for await(const part of createReadStream(archive))digest.update(part)
const installs=path.join(data,'engines')
await mkdir(installs,{recursive:true,mode:0o700})
const dest=path.join(installs,digest.digest('hex'))
function run(file,args,options){
  const proc=spawn(file,args,options)
  return {proc,done:new Promise((resolve,reject)=>{proc.once('error',reject);proc.once('exit',(code,signal)=>code===0?resolve():reject(new Error(file+' exited '+(code??signal))))})}
}
try{await access(path.join(dest,'desktop/runtime/main.cjs'))}catch(error){
  if(error.code!=='ENOENT')throw error
  const scratch=await mkdtemp(path.join(installs,'install-'))
  try{
    await run('tar',['-xzf',archive,'-C',scratch],{stdio:'inherit'}).done
    try{await rename(scratch,dest)}catch(e){if(!['EEXIST','ENOTEMPTY'].includes(e.code))throw e}
  }finally{await rm(scratch,{recursive:true,force:true})}
}
// The host delivers lifecycle frames on descriptor 3 to the process owning the
// listening sockets. Pass that same descriptor through the bootstrap process.
const stdio=process.env.ACDE_APP_CONTROL==='fd' ? ['inherit','inherit','inherit',3] : 'inherit'
const child=run(path.join(dest,'bin/node'),['--require',path.join(here,'acde-listen.js'),path.join(dest,'desktop/runtime/main.cjs')],{stdio,env:{...process.env,OTEL_SDK_DISABLED:'true'}})
process.once('SIGTERM',()=>child.proc.kill('SIGTERM'))
process.once('SIGINT',()=>child.proc.kill('SIGINT'))
await child.done
