// Bounty's Claude connector. Two doors, two tokens, neither opens the other:
//   /mcp, /mcp/<token>      Claude reads, and parks changes  (BOUNTY_MCP_TOKEN)
//   /share, /share/enable   Bounty sends the projection      (BOUNTY_PUSH_TOKEN, header only)
//   /share/ops              Bounty collects those changes    (BOUNTY_PUSH_TOKEN, header only)
// Same shape as Anchor's connector: one long random token, also accepted as the
// last path segment for clients that can't send headers, and a plain 404 for
// anything wrong so the routes are invisible to probing.
//
// This file and everything it imports must never log. Payloads hold the user's
// gift stash and URLs can hold the token.

import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { enable, push, wipe, MAX_BODY_BYTES, type D1Like } from './mirror.ts'
import { clearOps, listOps } from './ops.ts'
import { buildServer } from './tools.ts'

export interface Env {
  DB: D1Like
  BOUNTY_MCP_TOKEN?: string
  BOUNTY_PUSH_TOKEN?: string
  ALLOWED_ORIGINS?: string
}

const MAX_OPS_BYTES = 16 * 1024

const notFound = () => new Response('Not found', { status: 404 })

async function sameToken(got: string | null, expected: string | undefined): Promise<boolean> {
  const want = expected?.trim() ?? ''
  if (!got || want.length < 32) return false
  const enc = new TextEncoder()
  const [a, b] = await Promise.all(
    [got.trim(), want].map(async (s) => new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)))),
  )
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i]
  return diff === 0
}

function bearer(req: Request): string | null {
  const m = /^Bearer\s+(.+)$/i.exec(req.headers.get('authorization') ?? '')
  return m ? m[1] : null
}

/** Reads at most `max` bytes; null means the body was bigger than that,
 * whatever its content-length claimed. */
async function readCapped(req: Request, max: number): Promise<string | null> {
  if (Number(req.headers.get('content-length') ?? 0) > max) return null
  if (!req.body) return ''
  const reader = req.body.getReader()
  const decoder = new TextDecoder()
  let size = 0
  let out = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return out + decoder.decode()
    size += value.byteLength
    if (size > max) {
      await reader.cancel()
      return null
    }
    out += decoder.decode(value, { stream: true })
  }
}

async function readJson(req: Request, max: number): Promise<{ body?: unknown; refused?: Response }> {
  const raw = await readCapped(req, max)
  if (raw === null) return { refused: Response.json({ error: 'too large' }, { status: 413 }) }
  try {
    return { body: JSON.parse(raw) }
  } catch {
    return { refused: Response.json({ error: 'invalid' }, { status: 400 }) }
  }
}

async function handleMcp(req: Request, env: Env, token: string | null, now: number): Promise<Response> {
  if (!(await sameToken(token, env.BOUNTY_MCP_TOKEN))) return notFound()
  // stateless: there is no stream to open or session to end
  if (req.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } })
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  await buildServer(env.DB, now).connect(transport)
  return transport.handleRequest(req)
}

async function handleShare(req: Request, env: Env, path: string, now: number): Promise<Response> {
  if (!(await sameToken(bearer(req), env.BOUNTY_PUSH_TOKEN))) return notFound()

  if (path === '/share/enable' && req.method === 'POST') {
    await enable(env.DB, now)
    return Response.json({ ok: true })
  }
  if (path === '/share' && req.method === 'DELETE') {
    await wipe(env.DB)
    return Response.json({ ok: true })
  }
  if (path === '/share' && req.method === 'PUT') {
    const { body, refused } = await readJson(req, MAX_BODY_BYTES)
    if (refused) return refused
    const result = await push(env.DB, body, now)
    if (result === 'off') return Response.json({ error: 'sharing is off' }, { status: 409 })
    if (result === 'invalid') return Response.json({ error: 'invalid' }, { status: 400 })
    return Response.json({ ok: true })
  }
  if (path === '/share/ops' && req.method === 'GET') {
    return Response.json({ ops: await listOps(env.DB) })
  }
  if (path === '/share/ops' && req.method === 'DELETE') {
    const { body, refused } = await readJson(req, MAX_OPS_BYTES)
    if (refused) return refused
    if (!(await clearOps(env.DB, body))) return Response.json({ error: 'invalid' }, { status: 400 })
    return Response.json({ ok: true })
  }
  return notFound()
}

function corsHeaders(req: Request, env: Env): Record<string, string> {
  const origin = req.headers.get('origin')
  const allowed = (env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim())
  if (!origin || !allowed.includes(origin)) return {}
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  }
}

export async function handle(req: Request, env: Env, now = Date.now()): Promise<Response> {
  const path = new URL(req.url).pathname
  // One token in both slots would let Claude replace the whole projection.
  if (env.BOUNTY_MCP_TOKEN?.trim() === env.BOUNTY_PUSH_TOKEN?.trim()) return notFound()

  try {
    if (path === '/mcp') return await handleMcp(req, env, bearer(req), now)
    const seg = /^\/mcp\/([^/]+)$/.exec(path)
    if (seg) return await handleMcp(req, env, seg[1], now)

    if (path === '/share' || path === '/share/enable' || path === '/share/ops') {
      const cors = corsHeaders(req, env)
      if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
      const res = await handleShare(req, env, path, now)
      for (const [k, v] of Object.entries(cors)) res.headers.set(k, v)
      return res
    }
  } catch {
    // no detail: an uncaught error would land in Cloudflare's logs
    return new Response('Something went wrong', { status: 500 })
  }
  return notFound()
}

export default {
  fetch: (req: Request, env: Env) => handle(req, env),
}
