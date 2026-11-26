import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createApiHandler, type ApiRequest } from '../api/_lib/app.ts'
import { LocalPgBridge } from '../api/_lib/local-pg-bridge.ts'

const mode = process.env.CPGH_LOCAL_API_DATABASE?.trim().toLowerCase()
if (mode !== 'postgres') {
  throw new Error('Set CPGH_LOCAL_API_DATABASE=postgres to enable the isolated local PostgreSQL API. The legacy PHP/MariaDB API remains the fallback.')
}
const port = Number(process.env.CPGH_LOCAL_API_PORT || 4002)
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('CPGH_LOCAL_API_PORT must be a valid unprivileged port.')

const database = new LocalPgBridge()
const handler = createApiHandler({ getDatabase: () => database })
const maxBodyBytes = 12 * 1024 * 1024

async function onRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const chunks: Buffer[] = []
  let size = 0
  try {
    for await (const chunk of request) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += buffer.length
      if (size > maxBodyBytes) {
        response.writeHead(413, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        response.end(JSON.stringify({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large.' } }))
        return
      }
      chunks.push(buffer)
    }
    const rawBody = Buffer.concat(chunks)
    const apiRequest = request as ApiRequest & { rawBody?: Buffer }
    apiRequest.rawBody = rawBody
    apiRequest.ip = request.socket.remoteAddress ?? '127.0.0.1'
    const contentType = String(request.headers['content-type'] ?? '').toLowerCase()
    if (contentType.includes('application/json') && rawBody.length > 0) {
      try { apiRequest.body = JSON.parse(rawBody.toString('utf8')) as unknown } catch {
        response.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        response.end(JSON.stringify({ error: { code: 'INVALID_JSON', message: 'Request body must be valid JSON.' } }))
        return
      }
    } else if (rawBody.length > 0) {
      apiRequest.body = rawBody
    }
    await handler(apiRequest, response)
  } catch {
    if (!response.headersSent) response.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    if (!response.writableEnded) response.end(JSON.stringify({ error: { code: 'INVALID_REQUEST', message: 'The local API request could not be read.' } }))
  }
}

const server = createServer((request, response) => { void onRequest(request, response) })
server.on('error', () => {
  process.stderr.write('Local PostgreSQL API could not bind its loopback port.\n')
  process.exitCode = 1
})
server.listen(port, '127.0.0.1', () => process.stdout.write(`Local PostgreSQL API listening on 127.0.0.1:${port}/api\n`))

async function shutdown(): Promise<void> {
  await new Promise<void>(resolve => server.close(() => resolve()))
}
process.once('SIGINT', () => { void shutdown() })
process.once('SIGTERM', () => { void shutdown() })
