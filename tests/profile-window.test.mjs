import assert from 'node:assert/strict'
import { randomBytes, webcrypto } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import vm from 'node:vm'
import { profileChannel } from '../desktop/runtime/profile-channel.mjs'
import { chunkSize } from '../desktop/runtime/profile-files.mjs'

// Drive the shipping classic script. Replace just the two native imports with
// a deterministic app-private store and beforeclose event in this Node test.
const source=(await readFile(new URL('../desktop/runtime/private-profile.js',import.meta.url),'utf8'))
  .replace("import('acde:fs')","Promise.resolve({fs:privateFs})")
  .replace("import('acde:window')","Promise.resolve({window:nativeWindow})")
function privateStore() {
  const files = new Map()
  let serial=0
  const absent=()=>Object.assign(new Error('Missing'),{code:'ENOENT'})
  return {
    files,
    async readBytes(root,name) {
      assert.equal(root,'private')
      const item=files.get(name); if(!item)throw absent()
      return item
    },
    async readText(root,name) {
      const item=await this.readBytes(root,name)
      return {...item,text:Buffer.from(item.data).toString('utf8')}
    },
    async writeFile(root,name,data,options={}) {
      assert.equal(root,'private')
      const old=files.get(name)
      if(options.create==='new'&&old)throw Object.assign(new Error('Exists'),{code:'EEXIST'})
      if(options.ifVersion && options.ifVersion!==old?.version)throw new Error('Version conflict')
      if(name==='puter-profile/manifest.json' && this.failCommit)throw new Error('Synthetic disk full')
      const bytes=typeof data==='string' ? Buffer.from(data) : Buffer.from(data)
      const item={data:bytes,version:String(++serial),size:bytes.length}
      files.set(name,item); return item
    },
    async delete(root,name) { assert.equal(root,'private'); if(!files.delete(name))throw absent() }
  }
}
async function launch(t,store) {
  const data=await mkdtemp(path.join(tmpdir(),'puter-native-window-test-'))
  t.after(()=>rm(data,{recursive:true,force:true}))
  let active,handler,closed=false
  const channel=profileChannel({data,enabled:true,start:dir=>{active=dir},stop:async()=>{}})
  const server=createServer((req,res)=>channel.handle(req,res,new URL(req.url,'http://localhost')))
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>new Promise(resolve=>server.close(resolve)))
  const origin='http://127.0.0.1:'+server.address().port
  const elements=[]
  const create=()=>({style:{},children:[],append(el){this.children.push(el);elements.push(el)},replaceChildren(...els){this.children=els},setAttribute(){}})
  const body=create(), window={}
  window.top=window
  vm.runInNewContext(source,{
    window,navigator:{language:'en'},crypto:webcrypto,Uint8Array,privateFs:store,
    document:{body,createElement:create,getElementById:id=>elements.find(el=>el.id===id)},
    nativeWindow:{on:eventRegistration,close(){closed=true}},
    fetch:(route,options={})=>fetch(origin+route,{...options,headers:{...options.headers,'acde-window':'42'}})
  })
  function eventRegistration(name,fn) { assert.equal(name,'beforeclose'); handler=fn }
  await window.puterPrivateProfile
  return {
    active,
    close:()=>handler(),
    async expectClosed(){
      for(let i=0;i<120 && !closed;i++)await new Promise(r=>setTimeout(r,10))
      assert.equal(closed,true)
    },
    async button(text){
      for(let i=0;i<120;i++){
        const el=elements.find(el=>el.textContent===text)
        if(el)return el
        await new Promise(r=>setTimeout(r,10))
      }
      assert.fail('Missing button '+text)
    }
  }
}
test('native window vetoes close until an atomic private checkpoint succeeds; a clean sandbox restores identical bytes',async t=>{
  const store=privateStore(),first=await launch(t,store)
  const bytes=randomBytes(chunkSize*2+11)
  await mkdir(path.join(first.active,'objects'))
  await writeFile(path.join(first.active,'objects','nested-file'),bytes)
  await writeFile(path.join(first.active,'file-signing.key'),'original key')
  assert.equal(first.close(),false)
  await first.expectClosed()
  const stored=store.files.get('puter-profile/manifest.json')
  const second=await launch(t,store)
  assert.notEqual(second.active,first.active)
  assert.deepEqual(await readFile(path.join(second.active,'objects/nested-file')),bytes)
  assert.equal(await readFile(path.join(second.active,'file-signing.key'),'utf8'),'original key')
  await writeFile(path.join(second.active,'objects/nested-file'),'new data')
  store.failCommit=true
  assert.equal(second.close(),false)
  const retry=await second.button('Retry save and close')
  assert.equal(store.files.get('puter-profile/manifest.json'),stored)
  store.failCommit=false
  retry.onclick()
  await second.expectClosed()
  const third=await launch(t,store)
  assert.equal(await readFile(path.join(third.active,'objects/nested-file'),'utf8'),'new data')
  assert.equal([...store.files.keys()].filter(key=>key.startsWith('puter-profile/objects/')).length,2)
})
