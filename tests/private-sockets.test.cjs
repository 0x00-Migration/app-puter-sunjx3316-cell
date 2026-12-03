const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { once } = require('node:events')
const { mkdtemp, rmdir } = require('node:fs/promises')
const http = require('node:http')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { redirectInternalSockets } = require('../desktop/runtime/private-sockets.cjs')

test('reuses the HTTP agent connection to a private storage socket', { timeout: 8000 }, async () => {
  const port = 4199
  const directory = await mkdtemp(path.join(os.tmpdir(), 'puter-pool-'))
  const endpoint = process.platform === 'win32'
    ? '\\\\.\\pipe\\puter-pool-' + randomUUID()
    : path.join(directory, 'dynamo.sock')
  const server = http.createServer((request, response) => response.end(request.url))
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 })
  const connect = net.Socket.prototype.connect
  const read = (route, options) => new Promise((resolve, reject) => {
    const signal = AbortSignal.timeout(2000)
    signal.addEventListener('abort', () => reject(new Error('No response for ' + route)), { once: true })
    const request = http.get({ ...options, path: route, signal }, (response) => {
      const chunks = []
      response.setEncoding('utf8')
      response.on('data', (chunk) => chunks.push(chunk))
      response.on('end', () => resolve(chunks.join('')))
      response.on('error', reject)
    })
    request.on('error', reject)
  })
  try {
    const listening = once(server, 'listening')
    server.listen(endpoint)
    await listening
    assert.equal(await read('/direct', { socketPath: endpoint, agent: false }), '/direct')

    redirectInternalSockets(new Set([port]), () => endpoint)
    const options = { host: '127.0.0.1', port, agent }
    assert.equal(await read('/first', options), '/first')
    assert.equal(await read('/second', options), '/second')
  } finally {
    net.Socket.prototype.connect = connect
    agent.destroy()
    if (server.listening) await new Promise((resolve) => server.close(resolve))
    await rmdir(directory)
  }
})
