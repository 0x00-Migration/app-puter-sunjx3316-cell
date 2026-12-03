const { request } = require('node:http')

function relay(req, res, options) {
  const proxy = request(options, response => {
    res.writeHead(response.statusCode || 502, response.headers)
    response.pipe(res)
  })
  proxy.on('error', () => {
    if (!res.headersSent) res.writeHead(502)
    res.end()
  })
  req.on('aborted', () => proxy.destroy())
  res.on('close', () => {
    if (!res.writableEnded) proxy.destroy()
  })
  req.pipe(proxy)
}

function upgrade(req, socket, head, options) {
  const proxy = request(options)
  proxy.on('upgrade', (response, remote, prefix) => {
    const lines = ['HTTP/1.1 101 Switching Protocols']
    for (let index = 0; index < response.rawHeaders.length; index += 2)
      lines.push(response.rawHeaders[index] + ': ' + response.rawHeaders[index + 1])
    socket.write(lines.join('\r\n') + '\r\n\r\n')
    if (prefix.length) socket.write(prefix)
    if (head.length) remote.write(head)
    socket.on('error', () => remote.destroy())
    remote.on('error', () => socket.destroy())
    socket.pipe(remote).pipe(socket)
  })
  proxy.on('error', () => socket.destroy())
  proxy.on('response', () => socket.destroy())
  proxy.end()
}

module.exports = { relay, upgrade }
