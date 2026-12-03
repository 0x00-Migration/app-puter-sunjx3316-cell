const { createHash } = require('node:crypto')
const http = require('node:http')
const LIMIT = 1024 * 1024
const pending = new Map()

function problem(status, message) { return Object.assign(new Error(message), { status }) }
async function bytes(stream, limit) {
  const parts = []
  let length = 0
  for await (const part of stream) {
    length += part.length
    if (length > limit) throw problem(413, '文本超过编辑器的 1 MiB 限制。')
    parts.push(part)
  }
  return Buffer.concat(parts)
}
function signed(raw, expectedPath, apiOrigin) {
  let url
  try { url = new URL(raw) } catch { throw problem(400, '文件链接无效。') }
  const uid = url.searchParams.get('uid')
  if (url.origin !== apiOrigin || url.pathname !== expectedPath || !uid || !url.searchParams.has('signature') ||
      !url.searchParams.has('expires') || url.username || url.password ||
      [...url.searchParams.keys()].some(key => !['uid','signature','expires'].includes(key))) {
    throw problem(400, '文件链接无效。')
  }
  return { path: url.pathname + url.search, uid }
}
function version(data) { return createHash('sha256').update(data).digest('hex') }

async function runExclusive(uid, operation) {
  const previous = pending.get(uid) || Promise.resolve()
  const next = previous.then(operation)
  const tail = next.catch(() => {})
  pending.set(uid, tail)
  try { return await next } finally { if (pending.get(uid) === tail) pending.delete(uid) }
}

function upstream(options, method, target, headers, payload) {
  return new Promise((resolve,reject) => {
    const request = http.request({ ...options, method, path: target, headers }, resolve)
    request.once('error', reject)
    request.end(payload)
  })
}

exports.handler = function createTextHandler({ apiOrigin, guiOrigins, dial, apiHost }) {
  return async (req, res) => {
    try {
      if (req.method !== 'POST' || !guiOrigins.has(req.headers.origin) ||
          !String(req.headers['content-type']).startsWith('application/json')) {
        throw problem(403, '请从当前 Puter 窗口打开文件。')
      }
      const input = JSON.parse((await bytes(req, LIMIT * 6 + 16384)).toString('utf8'))
      const read = signed(input.readUrl, '/file', apiOrigin)
      const headers = { host: apiHost, ...(req.headers.cookie ? {cookie:req.headers.cookie} : {}),
        ...(req.headers.authorization ? {authorization:req.headers.authorization} : {}) }
      const ask = async (method, target, extra={}, payload) => {
        const response = await upstream(dial(), method, target, {...headers,...extra}, payload)
        const data = await bytes(response, LIMIT)
        if (response.statusCode < 200 || response.statusCode >= 300) {
          throw problem(response.statusCode || 502, 'Puter 未能读取或保存文件，请重新从 Files 打开。')
        }
        return data
      }
      const result = await runExclusive(read.uid, async () => {
        const data = await ask('GET', read.path)
        const current = version(data)
        if (req.url === '/_desktop/text/open') {
          let content
          try { content = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data) }
          catch { throw problem(415, '此文件不是有效的 UTF-8 文本。') }
          return { content, version: current }
        }
        if (req.url !== '/_desktop/text/save') throw problem(404, '未知操作。')
        const write = signed(input.writeUrl, '/writeFile', apiOrigin)
        if (write.uid !== read.uid || typeof input.content !== 'string') throw problem(400, '文件链接不匹配。')
        if (input.version !== current) throw problem(409, '文件已在其他窗口修改。你的草稿仍在此处，请复制需保留的文字再重新载入。')
        const body = Buffer.from(input.content, 'utf8')
        if (body.length > LIMIT) throw problem(413, '文本超过编辑器的 1 MiB 限制。')
        const form = new FormData()
        form.append('file', new Blob([body], {type:'text/plain;charset=utf-8'}), 'document.txt')
        const encoded = new Response(form)
        const payload = Buffer.from(await encoded.arrayBuffer())
        await ask('POST', write.path, {'content-type':encoded.headers.get('content-type'),'content-length':payload.length},payload)
        return { version: version(body) }
      })
      res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'})
      res.end(JSON.stringify(result))
    } catch (error) {
      res.writeHead(error.status || 500,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'})
      res.end(JSON.stringify({error:error.status ? error.message : '文本操作失败。'}))
    }
  }
}
