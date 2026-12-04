import { cp, mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { archiveDigest } from '../desktop/runtime/engine-install.mjs'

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
// The install owns this reserved local realm. Only an account's own username
// qualifies. Configured upstream email gates still apply to external addresses.
const signup='dist/src/backend/services/user/SignupService.js'
const localAlias="(String(body.email).toLowerCase() === String(body.username).toLowerCase() + '@puter.test')"
await replace(signup,'!isTemp || gate.requiresEmailConfirmation','(!isTemp && !'+localAlias+') || gate.requiresEmailConfirmation')
// The local adapters use no imports. Load them as classic scripts so the
// Dopame renderer can execute them directly from the private backend.
await replace('dist/src/backend/services/homepage/PuterHomepageService.js',
  "<script type=\"module\" src=\"${url}\"></script>",
  "<script ${url === '/_desktop/offline-account.js' || url === '/_desktop/native-editor.js' ? 'defer' : 'type=\"module\"'} src=\"${url}\"></script>")
// The original inline bootstrap only registers a load listener. Run it as
// a classic script so the launcher can deliver load after the local scripts.
await replace('dist/src/backend/services/homepage/PuterHomepageService.js',
  "<script type=\"module\">\n    window.addEventListener('load', function() {",
  "<script>\n    window.addEventListener('load', function() {")
// Puter.js recognises 501 for this optional route and uses the original,
// authenticated /batch uploader. The local object emulator stays behind Puter.
await replace('dist/src/backend/controllers/fs/FSController.js',
  'async startBatchWrites(req, res) {',
  "async startBatchWrites(req, res) {\n            if (process.env.PUTER_DESKTOP_PRIVATE_STORAGE === '1') return res.status(501).end();")
await replace('dist/src/backend/clients/dynamodb/DDBClient.js',"dynaliteInstance.listen(0, '127.0.0.1')","dynaliteInstance.listen(4199, '127.0.0.1')")
if(!preview){
  if(process.platform!=='linux'||process.arch!=='x64'||process.versions.node.split('.')[0]!=='24')throw new Error('Build the Linux x64 artifact with Node.js 24')
  await mkdir(path.join(target,'bin'),{recursive:true})
  await cp(process.execPath,path.join(target,'bin/node'))
  const nodeLicense=path.resolve(path.dirname(process.execPath),'../LICENSE')
  await cp(nodeLicense,path.join(target,'bin/LICENSE.node'))
  const bundle=path.join(project,'bundle')
  await mkdir(bundle,{recursive:true})
  await cp(path.join(project,'launch.html'),path.join(bundle,'launch.html'))
  const archive=path.join(bundle,'puter-runtime.tgz')
  execFileSync('tar',['-czf',archive,'-C',target,'.'],{stdio:'inherit'})
  await writeFile(`${archive}.sha256`,`${await archiveDigest(archive)}\n`)
}
console.log('Staged pinned Puter '+pin+' at '+target)
