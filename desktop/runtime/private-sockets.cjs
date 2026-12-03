const net = require('node:net')

function redirectInternalSockets(ports, socketPath) {
  const connect = net.Socket.prototype.connect
  net.Socket.prototype.connect = function (...args) {
    const [options, onConnect] = Array.isArray(args[0]) ? args[0] : args
    if (options && typeof options === 'object' && ports.has(Number(options.port)) &&
        ['127.0.0.1', 'localhost', '::1'].includes(options.host || options.hostname || 'localhost')) {
      // The HTTP agent reuses the original host and port to release this
      // connection back to its pool. Only change the socket's own arguments.
      const connection = { ...options, path: socketPath(Number(options.port)) }
      delete connection.port
      delete connection.host
      delete connection.hostname
      return connect.call(this, connection, onConnect)
    }
    return connect.apply(this, args)
  }
}

module.exports = { redirectInternalSockets }
