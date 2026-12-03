// Boot the pinned upstream server and expose its GUI and API on Dopame's private app ports.
const fs = require('node:fs')
const path = require('node:path')
const net = require('node:net')
const http = require('node:http')
const { randomBytes } = require('node:crypto')
const { DatabaseSync } = require('node:sqlite')
const { handler: createTextHandler } = require('./text-service.cjs')

const root = path.resolve(__dirname,'../..')
const state = path.resolve(process.env.ACDE_APP_DATA || process.env.PUTER_DESKTOP_DATA || path.join(root,'.local-state'))
const native = Boolean(process.env.ACDE_APP_SOCKETS)
const mainPort=4195, apiPort=4196, upstreamPort=4197, storagePort=4198, databasePort=4199
const domain = native ? 'acde.local' : 'puter.localhost'
const guiOrigin = native ? 'http://acde.local' : 'http://puter.localhost:' + mainPort
const apiOrigin = native ? 'http://localhost:' + apiPort : 'http://api.puter.localhost:' + mainPort
const apiHost = 'api.' + domain
const internalPorts = new Set([upstreamPort,storagePort,databasePort])
const servicePorts = new WeakMap()
const listen = net.Server.prototype.listen
const address = net.Server.prototype.address
net.Server.prototype.listen = function (...args) {
  const options=args[0]
  const port=Number(typeof options==='object' && options!==null ? options.port : options)
  if(internalPorts.has(port)){
    servicePorts.set(this,port)
    // Fauxqs 2.x hardcodes 0.0.0.0 even when Puter requests loopback.
    // The host preload handles these same calls as private Unix sockets.
    if(!native){
      if(typeof options==='object') args[0]={...options,host:'127.0.0.1'}
      else if(typeof args[1]==='string') args[1]='127.0.0.1'
      else args.splice(1,0,'127.0.0.1')
    }
  }
  return listen.apply(this,args)
}
net.Server.prototype.address = function () {
  const actual=address.call(this)
  const port=servicePorts.get(this)
  // Fastify and Dynalite construct local HTTP client URLs from address().
  if(native && port && typeof actual==='string')return {family:'IPv4',address:'127.0.0.1',port}
  return actual
}
function dial(port) {
  return native ? {socketPath:path.join(process.env.ACDE_APP_SOCKETS,port+'.sock')} : {hostname:'127.0.0.1',port}
}
if(native){
  // The host preload turns listen(port) into a private Unix socket. Upstream's
  // AWS SDKs still dial loopback by port; translate only these private endpoints.
  const original = net.Socket.prototype.connect
  net.Socket.prototype.connect = function(...args){
    const options = Array.isArray(args[0]) ? args[0][0] : args[0]
    if(options && typeof options==='object' && internalPorts.has(Number(options.port)) &&
      ['127.0.0.1','localhost','::1'].includes(options.host || options.hostname || 'localhost')){
      options.path=path.join(process.env.ACDE_APP_SOCKETS, Number(options.port)+'.sock')
      delete options.port; delete options.host; delete options.hostname
    }
    return original.apply(this,args)
  }
}

function forward(source,upstreamHost) {
  const headers={...source.headers,host:upstreamHost}
  delete headers['x-forwarded-host']; delete headers['x-forwarded-proto']
  return { ...dial(upstreamPort), method:source.method, path:source.url, headers }
}
function relay(req,res,host){
  const proxy=http.request(forward(req,host), response=>{
    res.writeHead(response.statusCode || 502,response.headers); response.pipe(res)
  })
  proxy.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end()})
  req.on('aborted',()=>proxy.destroy()); req.pipe(proxy)
}
function upgrade(req,socket,head,host){
  const proxy=http.request(forward(req,host))
  proxy.on('upgrade',(response,remote,prefix)=>{
    const lines=['HTTP/1.1 101 Switching Protocols']
    for(let i=0;i<response.rawHeaders.length;i+=2)lines.push(response.rawHeaders[i]+': '+response.rawHeaders[i+1])
    socket.write(lines.join('\r\n')+'\r\n\r\n')
    if(prefix.length)socket.write(prefix)
    if(head.length)remote.write(head)
    socket.on('error',()=>remote.destroy());remote.on('error',()=>socket.destroy())
    socket.pipe(remote).pipe(socket)
  })
  proxy.on('error',()=>socket.destroy()); proxy.on('response',()=>socket.destroy());proxy.end()
}

function persistentSecret(name){
  const file=path.join(state,name)
  try {fs.writeFileSync(file,randomBytes(48).toString('hex'),{flag:'wx',mode:0o600})}
  catch(error){if(error.code!=='EEXIST') throw error}
  return fs.readFileSync(file,'utf8')
}
async function start(){
  fs.mkdirSync(state,{recursive:true,mode:0o700});process.chdir(state)
  const {loadConfig}=require(path.join(root,'dist/src/backend/config.js'))
  const {PuterServer}=require(path.join(root,'dist/src/backend/server.js'))
  const cfg=loadConfig()
  Object.assign(cfg,{
    domain,origin:guiOrigin,api_base_url:apiOrigin,pub_port:mainPort,
    port:native ? upstreamPort : {port:upstreamPort,host:'127.0.0.1'},
    no_browser_launch:true,no_devwatch:true,gui_puterjs_bundle:'/puter.js/v2',
    jwt_secret_v2:persistentSecret('session.key'),url_signature_secret:persistentSecret('file-signing.key'),
    database:{engine:'sqlite',path:path.join(state,'puter.sqlite')},
    s3:{localConfig:{port:storagePort,host:'127.0.0.1',dataDir:path.join(state,'object-state'),s3StorageDir:path.join(state,'objects')}},
    builtin_apps:{...cfg.builtin_apps,editor:path.join(root,'desktop/editor')},
  })
  const puter=new PuterServer(cfg)
  await puter.start()
  const signupModule=fs.readFileSync(path.join(__dirname,'offline-account.js'))
  puter.services.homepage.registerScript('/_desktop/offline-account.js')
  const db=new DatabaseSync(cfg.database.path)
  try{
    db.prepare(`INSERT INTO apps(uid,name,title,description,index_url,approved_for_listing,approved_for_opening_items)
    VALUES(?,?,?,?,?,1,1) ON CONFLICT(name) DO NOTHING`).run('app-8c66595a-4a62-4d0c-9e1a-90a0cc4ad8ad','editor','Text Editor','Local UTF-8 text editor','https://builtins.namespaces.puter.com/editor')
  }finally{db.close()}
  const text=createTextHandler({guiOrigin,apiOrigin,apiHost,dial:()=>dial(upstreamPort)})
  function startGateway(port,api){
    const target=req=>api || (!native && req.headers.host?.split(':')[0]===apiHost) ? apiHost : new URL(guiOrigin).host
    const server=http.createServer((req,res)=>{
      if(!api && req.url==='/_desktop/offline-account.js' && req.method==='GET'){
        res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8','X-Content-Type-Options':'nosniff'})
        res.end(signupModule)
        return
      }
      if(!api && req.url.startsWith('/_desktop/text/'))return void text(req,res)
      return relay(req,res,target(req))
    })
    server.on('upgrade',(req,stream,head)=>upgrade(req,stream,head,target(req)))
    return new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve)})
  }
  if(native)await startGateway(apiPort,true)
  await startGateway(mainPort,false)
  console.log('Puter desktop ready '+guiOrigin)
}
start().catch(error=>{console.error(error);process.exitCode=1;process.exit(1)})
