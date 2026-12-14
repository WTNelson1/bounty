// Talks to Bounty's Claude connector: sends the shareable projection (see
// shareProjection.ts) and collects the changes Claude parked for us.
//
// Off until its address and send token are pasted into Settings. Each push
// replaces the whole projection, so hiding an idea or deleting one removes it
// from the server on the next send rather than leaving a stale copy behind.

import { db } from './db'
import { applyOps, type DrainResult, type Op } from './ops'
import { getSetting, setSetting, shareOn } from './settings'
import { buildShare } from './shareProjection'

export { shareOn }

/** Just the origin, so pasting a longer link still works. */
function cleanUrl(input: string): string {
  let u: URL
  try {
    u = new URL(input.trim())
  } catch {
    throw new Error('that address should look like https://….workers.dev')
  }
  if (u.protocol !== 'https:' && u.hostname !== 'localhost') {
    throw new Error('the connector address must start with https://')
  }
  return u.origin
}

async function call(method: string, path: string, body?: unknown): Promise<Response> {
  const url = getSetting('shareUrl')
  const token = getSetting('shareToken')
  let res: Response
  try {
    res = await fetch(`${url}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
  } catch {
    throw new Error("couldn't reach the connector — are you online?")
  }
  if (res.status === 404) throw new Error("the connector didn't accept that token.")
  if (res.status === 409) throw new Error('sharing was turned off from another device.')
  if (res.status === 413) throw new Error('too much to send — the stash is over the limit.')
  if (!res.ok) throw new Error(`the connector refused the update (${res.status}).`)
  return res
}

/** Verifies the address and token by sending once before storing them. */
export async function enableShare(address: string, token: string) {
  const url = cleanUrl(address)
  const was = [getSetting('shareUrl'), getSetting('shareToken')] as const
  setSetting('shareUrl', url)
  setSetting('shareToken', token.trim())
  try {
    // turns sharing on first: a push on its own is refused with 409, which is
    // how a device learns sharing was wiped from somewhere else
    await call('POST', '/share/enable')
    await pushShare({ rethrow: true })
  } catch (e) {
    setSetting('shareUrl', was[0])
    setSetting('shareToken', was[1])
    throw e
  }
}

/** Wipes the server first: if that fails, sharing stays on and says so, rather
 * than looking off while the projection is still sitting out there. */
export async function disableShare() {
  await call('DELETE', '/share')
  setSetting('shareUrl', '')
  setSetting('shareToken', '')
  setSetting('shareError', '')
  setSetting('shareLastAt', '')
}

/** Never throws unless asked to: the outcome lands in settings for the
 * Settings page to show. */
export async function pushShare({ rethrow = false } = {}): Promise<boolean> {
  if (!shareOn()) return false
  try {
    const [people, ideas] = await Promise.all([db.people.toArray(), db.ideas.toArray()])
    await call('PUT', '/share', buildShare(people, ideas))
    setSetting('shareLastAt', String(Date.now()))
    setSetting('shareError', '')
    return true
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'sending failed'
    setSetting('shareError', msg)
    if (rethrow) throw e
    return false
  }
}

/** Applies what Claude parked, then clears those ops. Clearing comes last so a
 * change is never in neither place — a repeat is harmless, a loss isn't. */
/** One drain at a time. Two overlapping drains would each fetch the same ops
 * and, before the ledger existed, each apply them. */
let inFlight: Promise<DrainResult | null> | null = null

export function drainOps(): Promise<DrainResult | null> {
  inFlight ??= runDrain().finally(() => {
    inFlight = null
  })
  return inFlight
}

async function runDrain(): Promise<DrainResult | null> {
  if (!shareOn()) return null
  let result: DrainResult
  try {
    const res = await call('GET', '/share/ops')
    const { ops } = (await res.json()) as { ops: Op[] }
    if (!ops.length) return null
    result = await applyOps(ops)
  } catch {
    return null
  }
  if (result.done.length) {
    try {
      await call('DELETE', '/share/ops', { ops: result.done })
    } catch {
      // they arrive again next time; applying is idempotent enough that a
      // repeat costs at most a duplicate row the user can delete
    }
  }
  return result
}

/**
 * A full exchange. Drain before pushing, so changes Claude made are in the
 * projection it reads back, and so the push reflects local state afterwards.
 * The caller syncs the gist first, so a hide made on another device is already
 * here before anything leaves.
 */
export async function shareNow(): Promise<DrainResult | null> {
  if (!shareOn()) return null
  const drained = await drainOps()
  await pushShare()
  return drained
}
