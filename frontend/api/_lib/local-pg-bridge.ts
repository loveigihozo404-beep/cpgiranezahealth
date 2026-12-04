import type { Database, QueryRow } from './db.ts'

interface BridgeReply {
  rows?: QueryRow[]
  error?: string
}

export class LocalPgBridge implements Database {
  private readonly endpoint: string
  private readonly token: string

  constructor(env: NodeJS.ProcessEnv = process.env) {
    const dsn = env.CPGH_LOCAL_PG_DSN?.trim() ?? ''
    const parsed = /^pgsql:host=([^;]+);port=(\d+);dbname=([A-Za-z0-9_-]+)(?:;.*)?$/i.exec(dsn)
    const host = parsed?.[1].toLowerCase()
    const database = parsed?.[3].toLowerCase()
    if (!parsed || !env.CPGH_LOCAL_PG_USER?.trim()) throw new Error('Local isolated PostgreSQL bridge configuration is incomplete.')
    if (!['localhost', '127.0.0.1', '::1'].includes(host ?? '') || !/^cpgh_(?:local|test|preview)_[a-z0-9_]+$/.test(database ?? '')) {
      throw new Error('Local PostgreSQL bridge accepts only loopback isolated test databases.')
    }
    const endpoint = env.CPGH_LOCAL_PG_BRIDGE_URL?.trim() || 'http://127.0.0.1:4003/query'
    let parsedEndpoint: URL
    try { parsedEndpoint = new URL(endpoint) } catch { throw new Error('Local PostgreSQL bridge URL is invalid.') }
    if (parsedEndpoint.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(parsedEndpoint.hostname)) {
      throw new Error('Local PostgreSQL bridge must use loopback HTTP.')
    }
    const token = env.CPGH_LOCAL_PG_BRIDGE_TOKEN ?? ''
    if (Buffer.byteLength(token, 'utf8') < 32) throw new Error('Local PostgreSQL bridge token must contain at least 32 bytes.')
    this.endpoint = parsedEndpoint.href
    this.token = token
  }

  async query<Row extends QueryRow = QueryRow>(text: string, params: readonly unknown[] = []): Promise<Row[]> {
    if (!text.trim() || text.length > 100_000 || params.length > 500) throw new TypeError('Invalid internal SQL statement.')
    const response = await fetch(this.endpoint, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${this.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sql: text, params: params.map(value => value instanceof Uint8Array
        ? { __cpgh_binary_base64: Buffer.from(value).toString('base64') }
        : value) }),
      signal: AbortSignal.timeout(30_000),
    })
    if (!response.ok) throw new Error('Local PostgreSQL bridge request failed.')
    const reply = await response.json() as BridgeReply
    if (reply.error || !Array.isArray(reply.rows)) throw new Error('Local PostgreSQL bridge query failed.')
    return reply.rows as Row[]
  }
}
