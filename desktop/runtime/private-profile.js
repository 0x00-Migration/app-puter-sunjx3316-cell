// This file runs in the installed native top-level page. Puter child apps and
// ordinary preview browsers never receive the native private filesystem key.
;(() => {
  if (window.top !== window || window.puterPrivateProfile) return
  const root = 'private', folder = 'puter-profile', manifestPath = folder+'/manifest.json'
  const pendingPath = folder+'/pending.json', keyPath = folder+'/key'
  const base = '/_desktop/private-profile/', chunkSize = 256*1024
  const english = !(navigator.language || '').toLowerCase().startsWith('zh')
  const words = (en,zh) => english ? en : zh
  let fs, host, token, manifestVersion, closing, needsAck=false
  const empty = {format:1,directories:[],files:[]}
  let previous = empty
  const object = (hash,offset) => {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw Error('Invalid Puter profile object')
    return folder+'/objects/'+hash+'-'+offset
  }
  const missing = error => error?.code === 'ENOENT' || error?.status === 404
  async function optionalText(name) {
    try { return await fs.readText(root,name) } catch(error) { if (!missing(error)) throw error }
  }
  async function call(command,body,raw) {
    const reply = await fetch(base+command,{
      method:'POST',headers:{'x-puter-profile-key':token,'content-type':'application/octet-stream'},body,cache:'no-store'
    })
    if (!reply.ok) {
      const error = await reply.json().catch(()=>({}))
      throw Error(error.error || 'Puter profile request failed ('+reply.status+')')
    }
    return raw ? new Uint8Array(await reply.arrayBuffer()) : reply.json()
  }
  async function loadKey() {
    const existing = await optionalText(keyPath)
    if (existing) return existing.text
    const random = Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join('')
    try { await fs.writeFile(root,keyPath,random,{create:'new',mkdirs:true}); return random }
    catch(error) { if(error.code !== 'EEXIST') throw error; return (await fs.readText(root,keyPath)).text }
  }
  async function restore() {
    const mode = await fetch(base+'mode',{cache:'no-store'})
    if (!mode.ok || !(await mode.json()).enabled) return
    ;[{fs},{window:host}] = await Promise.all([import('acde:fs'),import('acde:window')])
    token=await loadKey()
    if (!/^[a-f0-9]{64}$/.test(token)) throw Error('Invalid native Puter profile key')
    await readManifest()
    const {phase}=await call('connect')
    if (phase === 'locked' || phase === 'restoring') {
      await call('prepare',JSON.stringify(previous))
      for (const [index,file] of previous.files.entries()) {
        let offset=0
        do {
          const bytes=file.size ? (await fs.readBytes(root,object(file.sha256,offset))).data : new Uint8Array()
          if (bytes.length!==Math.min(chunkSize,file.size-offset)) throw Error('Incomplete saved Puter file')
          await call('write?file='+index+'&offset='+offset,bytes)
          offset+=bytes.length
        } while(offset<file.size)
      }
      await call('start')
    } else if(phase==='stopped'||phase==='frozen') {
      await call('resume')
    }
    window.setInterval?.(()=>{if(!closing)void call('pulse').catch(()=>{})},3000)
    host.on('beforeclose',() => {
      closing ||= leave().finally(()=>{closing=undefined})
      return false
    })
  }
  async function readManifest() {
    const saved=await optionalText(manifestPath)
    previous=saved ? JSON.parse(saved.text) : empty
    manifestVersion=saved?.version
  }
  async function removeIfPresent(name) {
    try { await fs.delete(root,name) } catch(error) { if(!missing(error)) throw error }
  }
  async function discardUnused(files,manifest) {
    const used = new Set(manifest.files.map(file=>file.sha256))
    for(const file of files) {
      if(used.has(file.sha256)) continue
      for(let off=0;off<file.size;off+=chunkSize) await removeIfPresent(object(file.sha256,off))
      used.add(file.sha256)
    }
  }
  async function saveObject(file,index) {
    for(let offset=0;offset<file.size;offset+=chunkSize) {
      const bytes=await call('read?file='+index+'&offset='+offset,undefined,true)
      if(bytes.length!==Math.min(chunkSize,file.size-offset)) throw Error('Incomplete local Puter file')
      await fs.writeFile(root,object(file.sha256,offset),bytes,{mkdirs:true})
    }
  }
  function message(text) {
    let panel=document.getElementById('puter-profile-save')
    if(!panel) {
      panel=document.createElement('div'); panel.id='puter-profile-save'
      Object.assign(panel.style,{position:'fixed',inset:'0',zIndex:'2147483647',display:'grid',placeContent:'center',gap:'1em',padding:'2em',background:'Canvas',color:'CanvasText'})
      panel.setAttribute('role','status'); document.body.append(panel)
    }
    const label=document.createElement('p'); label.textContent=text; panel.replaceChildren(label)
    return panel
  }
  async function leave() {
    try {
      if(needsAck){await call('committed');needsAck=false;host.close();return}
      let leaving=await call('leaving')
      while(leaving.wait) {
        await new Promise(resolve=>setTimeout(resolve,500))
        leaving=await call('leaving')
      }
      const {last}=leaving
      if(!last) { host.close(); return }
      message(words('Saving your local Puter files…','正在保存本机 Puter 文件…'))
      const manifest=await call('freeze')
      // A previously suspended peer may have saved while this window was
      // asleep. Use its version as the starting point for this checkpoint.
      await readManifest()
      const pending=await optionalText(pendingPath)
      if(pending) await discardUnused(JSON.parse(pending.text),previous)
      const old=previous
      const savedHashes=new Set(old.files.map(file=>file.sha256))
      // A crash during a large save leaves the prior manifest untouched.
      // Pending hashes also let the next successful save clear abandoned bytes.
      await fs.writeFile(root,pendingPath,JSON.stringify([...manifest.files,...old.files].map(({sha256,size})=>({sha256,size}))),{mkdirs:true})
      for(const [index,file] of manifest.files.entries()) {
        if(savedHashes.has(file.sha256))continue
        await saveObject(file,index)
        savedHashes.add(file.sha256)
      }
      const committed=await fs.writeFile(root,manifestPath,JSON.stringify(manifest),manifestVersion ? {ifVersion:manifestVersion} : {create:'new',mkdirs:true})
      previous=manifest; manifestVersion=committed?.version
      needsAck=true
      try { await discardUnused(old.files,manifest); await removeIfPresent(pendingPath) } catch { /* Retried on the next save. */ }
      await call('committed')
      needsAck=false
      host.close()
    } catch(error) {
      const panel=message(words('Puter could not save your files. This window is still open. ','文件尚未保存，此窗口仍然打开。')+error.message)
      const retry=document.createElement('button'); retry.textContent=words('Retry save and close','重试保存并关闭')
      retry.onclick=()=>{closing ||= leave().finally(()=>{closing=undefined})}
      panel.append(retry)
      const back=document.createElement('button'); back.textContent=words('Return to Puter','返回 Puter')
      back.onclick=async()=>{
        try {
          const {phase}=await call('connect')
          if(phase==='frozen'||phase==='stopped')await call('resume')
          location.reload()
        } catch(problem){message(problem.message)}
      }
      panel.append(back)
    }
  }
  window.puterPrivateProfile=restore()
  // Original page navigations lack the splash's explicit restore error boundary.
  window.puterPrivateProfile.catch(error=>message(words('Puter could not restore this profile. ','无法恢复本机 Puter 资料。')+error.message))
})()
