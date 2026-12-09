// Boot the pinned upstream server and expose its GUI and API on Dopame's private app ports.
const fs = require('node:fs')
const path = require('node:path')
const net = require('node:net')
const http = require('node:http')
const { randomBytes } = require('node:crypto')
const { DatabaseSync } = require('node:sqlite')
const { handler: createTextHandler } = require('./text-service.cjs')
const { relay, upgrade } = require('./http-relay.cjs')
const { redirectInternalSockets } = require('./private-sockets.cjs')

const root = path.resolve(__dirname,'../..')
const state = path.resolve(process.env.ACDE_APP_DATA || process.env.PUTER_DESKTOP_DATA || path.join(root,'.local-state'))
const native = Boolean(process.env.ACDE_APP_SOCKETS)
const mainPort=4195, apiPort=4196, upstreamPort=4197, storagePort=4198, databasePort=4199
const guiPort = native && process.env.PUTER_DESKTOP_BOOTSTRAP === '1' ? 4200 : mainPort
const domain = native ? 'acde.local' : 'puter.localhost'
const guiOrigin = native ? 'http://acde.local' : 'http://puter.localhost:' + mainPort
// The native host reports this exact origin on its private socket.
const nativeGuiOrigin = 'http://localhost'
const guiOrigins = new Set(native ? [guiOrigin, nativeGuiOrigin] : [guiOrigin])
const apiOrigin = native ? 'http://localhost:' + apiPort : 'http://api.puter.localhost:' + mainPort
const apiHost = 'api.' + domain
const internalPorts = new Set([upstreamPort,storagePort,databasePort])
const listen = net.Server.prototype.listen
net.Server.prototype.listen = function (...args) {
  const options=args[0]
  const port=Number(typeof options==='object' && options!==null ? options.port : options)
  if(internalPorts.has(port)){
    // Fauxqs supplies 0.0.0.0 even when Puter requests loopback. The Dopame
    // preload maps this listener to a Unix socket and advertises this logical
    // address to Fastify and Dynalite when they build their internal URLs.
    if(typeof options==='object') args[0]={...options,host:'127.0.0.1'}
    else if(typeof args[1]==='string') args[1]='127.0.0.1'
    else args.splice(1,0,'127.0.0.1')
  }
  return listen.apply(this,args)
}
function privateSocketPath(port) {
  return path.join(process.env.ACDE_APP_SOCKETS, port+'.sock')
}
function dial(port) {
  return native ? {socketPath:privateSocketPath(port)} : {hostname:'127.0.0.1',port}
}
if(native){
  // The host preload turns listen(port) into a private Unix socket. Upstream's
  // AWS SDKs still dial loopback by port; translate only these private endpoints.
  redirectInternalSockets(internalPorts, privateSocketPath)
}

function forward(source,upstreamHost) {
  const headers={...source.headers,host:upstreamHost}
  delete headers['x-forwarded-host']; delete headers['x-forwarded-proto']
  return { ...dial(upstreamPort), method:source.method, path:source.url, headers }
}
function persistentSecret(name){
  const file=path.join(state,name)
  try {fs.writeFileSync(file,randomBytes(48).toString('hex'),{flag:'wx',mode:0o600})}
  catch(error){if(error.code!=='EEXIST') throw error}
  return fs.readFileSync(file,'utf8')
}
async function start(){
  fs.mkdirSync(state,{recursive:true,mode:0o700});process.chdir(state)
  process.env.PUTER_DESKTOP_PRIVATE_STORAGE='1'
  const {loadConfig}=require(path.join(root,'dist/src/backend/config.js'))
  const {PuterServer}=require(path.join(root,'dist/src/backend/server.js'))
  const {createGracefulShutdown}=require(path.join(root,'dist/src/backend/util/gracefulShutdown.js'))
  const cfg=loadConfig()
  Object.assign(cfg,{
    domain,origin:guiOrigin,api_base_url:apiOrigin,pub_port:mainPort,
    // Dopame delivers its own GUI origin as http://localhost on the private
    // socket. Keep the upstream origin gate with this exact native alias.
    ...(native ? {
      allow_gui_origins:[...(cfg.allow_gui_origins ?? []),nativeGuiOrigin],
      // Account actions use the upstream optional-signal fallback in Dopame,
      // whose embedded document cannot run Thumbmark's iframe font probe.
      gui_params:{...cfg.gui_params,thumbmarkEnabled:false},
    } : {}),
    port:native ? upstreamPort : {port:upstreamPort,host:'127.0.0.1'},
    no_browser_launch:true,no_devwatch:true,gui_puterjs_bundle:'/puter.js/v2',
    jwt_secret_v2:persistentSecret('session.key'),url_signature_secret:persistentSecret('file-signing.key'),
    database:{engine:'sqlite',path:path.join(state,'puter.sqlite')},
    s3:{localConfig:{port:storagePort,host:'127.0.0.1',dataDir:path.join(state,'object-state'),s3StorageDir:path.join(state,'objects')}},
    builtin_apps:{...cfg.builtin_apps,editor:path.join(root,'desktop/editor')},
  })
  const puter=new PuterServer(cfg)
  // The adapter starts PuterServer directly. Use the same flush hooks as the
  // upstream executable so SQLite and the local object store finish together.
  const shutDown=createGracefulShutdown(puter,{drainMs:0})
  for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>void shutDown(signal))
  await puter.start()
  const scripts=new Map([
    ['/_desktop/offline-account.js',fs.readFileSync(path.join(__dirname,'offline-account.js'),'utf8')],
  ])
  if(native){
    const editorSources=['desktop/editor/text-format.js','desktop/editor/editor.js','desktop/runtime/native-editor.js']
    scripts.set('/_desktop/native-editor.js',
      editorSources.map(file=>fs.readFileSync(path.join(root,file),'utf8')).join('\n;\n'))
  }
  for(const route of scripts.keys())puter.services.homepage.registerScript(route)
  if(native)scripts.set('/_desktop/app-actions.mjs',fs.readFileSync(path.join(__dirname,'app-actions.mjs'),'utf8'))
  if(process.env.PUTER_DESKTOP_PROFILE==='1')puter.services.homepage.registerScript('/_desktop/private-profile.js')
  const db=new DatabaseSync(cfg.database.path)
  try{
    db.prepare(`INSERT INTO apps(uid,name,title,description,index_url,approved_for_listing,approved_for_opening_items)
    VALUES(?,?,?,?,?,1,1) ON CONFLICT(name) DO NOTHING`).run('app-8c66595a-4a62-4d0c-9e1a-90a0cc4ad8ad','editor','Text Editor','Local UTF-8 text editor','https://builtins.namespaces.puter.com/editor')
  }finally{db.close()}
  const text=createTextHandler({guiOrigins,apiOrigin,apiHost,dial:()=>dial(upstreamPort)})
  function startGateway(port,api){
    const target=req=>api || (!native && req.headers.host?.split(':')[0]===apiHost) ? apiHost : new URL(guiOrigin).host
    const server=http.createServer((req,res)=>{
      const script=!api && req.method==='GET' ? scripts.get(req.url) : undefined
      if(script){
        res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8','X-Content-Type-Options':'nosniff'})
        res.end(script)
        return
      }
      if(!api && req.url.startsWith('/_desktop/text/'))return void text(req,res)
      return relay(req,res,forward(req,target(req)))
    })
    server.on('upgrade',(req,stream,head)=>upgrade(req,stream,head,forward(req,target(req))))
    return new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve)})
  }
  if(native)await startGateway(apiPort,true)
  await startGateway(guiPort,false)
  console.log('Puter desktop ready '+guiOrigin)
}
start().catch(error=>{console.error(error);process.exitCode=1;process.exit(1)})
