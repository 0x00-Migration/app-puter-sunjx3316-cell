import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import assert from 'node:assert/strict'

// Only these two installed private sockets are accessible to the browser.
// Puter serves every route, authenticated file operation and live event.
export async function exercisePrivateWindows(sockets) {
  function destination(host) {
    if (host === 'acde.local' || host === 'acde.local:80') return path.join(sockets, '4195.sock')
    if (host === 'localhost:4196') return path.join(sockets, '4196.sock')
  }
  const server = http.createServer((req, res) => {
    let url
    try {
      url = new URL(req.url)
    } catch {
      res.writeHead(400).end()
      return
    }
    const socketPath = destination(url.host)
    if (!socketPath || url.protocol !== 'http:') {
      res.writeHead(403).end()
      return
    }
    const headers = { ...req.headers, host: url.host }
    delete headers['proxy-connection']
    delete headers['proxy-authorization']
    const backend = http.request(
      { socketPath, path: url.pathname + url.search, method: req.method, headers },
      (upstream) => {
        res.writeHead(upstream.statusCode, upstream.headers)
        upstream.pipe(res)
      }
    )
    backend.on('error', () => {
      if (!res.headersSent) res.writeHead(502)
      res.end()
    })
    req.pipe(backend)
  })
  server.on('connect', (req, client, head) => {
    const socketPath = destination(req.url)
    if (!socketPath) {
      client.end('HTTP/1.1 403 Forbidden\r\n\r\n')
      return
    }
    const target = net.connect({ path: socketPath }, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length) target.write(head)
      client.pipe(target).pipe(client)
    })
    client.on('error', () => target.destroy())
    target.on('error', () => client.destroy())
  })
  const connections = new Set()
  server.on('connection', (client) => {
    connections.add(client)
    client.on('error', () => client.destroy())
    client.on('close', () => connections.delete(client))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const runner = spawn(process.execPath, [path.resolve('tests/files-browser.mjs')], {
      stdio: 'inherit',
      env: {
        ...process.env,
        PUTER_TEST_URL: 'http://acde.local',
        PUTER_TEST_PROXY: 'http://127.0.0.1:' + server.address().port
      }
    })
    const [code] = await once(runner, 'exit')
    assert.equal(code, 0, 'Real Chromium windows over the private package transport failed')
  } finally {
    for (const client of connections) client.destroy()
    await new Promise((resolve) => server.close(resolve))
  }
}
