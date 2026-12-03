import { cp, mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const project=fileURLToPath(new URL('../',import.meta.url))
const source=path.resolve(process.env.PUTER_UPSTREAM_DIR || path.join(project,'upstream/puter'))
const staging=path.join(project,'.puter-stage')
const pin='47a7ccf10d7537eb0d79c0a21af04a7831d03ddb'
const preview=process.argv.includes('--preview')
if(execFileSync('git',['-C',source,'rev-parse','HEAD'],{encoding:'utf8'}).trim()!==pin)throw new Error('Puter source checkout does not match '+pin)
const target=path.join(staging,preview?'preview':'linux')
await mkdir(target,{recursive:true})
for(const name of ['node_modules','src','dist','config.default.json','package.json','LICENSE.txt']){
  const input=path.join(source,name),output=path.join(target,name)
  if(preview && ['node_modules','src'].includes(name)){
    try{await symlink(input,output,process.platform==='win32'?'junction':'dir')}catch(e){if(e.code!=='EEXIST')throw e}
  }else await cp(input,output,{recursive:true,verbatimSymlinks:true})
}
await cp(path.join(project,'desktop'),path.join(target,'desktop'),{recursive:true})
async function replace(name,from,to){
  const file=path.join(target,name)
  const source=await readFile(file,'utf8')
  if(source.split(from).length!==2)throw new Error('Expected exactly one upstream patch location in '+name)
  await writeFile(file,source.replace(from,()=>to))
}
// A local account's password protects its private workspace. The local edition
// never represents the email as verified, and does not require a delivery service.
await replace('dist/src/backend/services/user/SignupService.js','requires_email_confirmation: 1,','requires_email_confirmation: 0,')
await replace('dist/src/backend/clients/dynamodb/DDBClient.js',"dynaliteInstance.listen(0, '127.0.0.1')","dynaliteInstance.listen(4199, '127.0.0.1')")
if(!preview){
  if(process.platform!=='linux'||process.arch!=='x64'||process.versions.node.split('.')[0]!=='24')throw new Error('Build the Linux x64 artifact with Node.js 24')
  await mkdir(path.join(target,'bin'),{recursive:true})
  await cp(process.execPath,path.join(target,'bin/node'))
  const bundle=path.join(project,'bundle')
  await mkdir(bundle,{recursive:true})
  execFileSync('tar',['-czf',path.join(bundle,'puter-runtime.tgz'),'-C',target,'.'],{stdio:'inherit'})
}
console.log('Staged pinned Puter '+pin+' at '+target)
