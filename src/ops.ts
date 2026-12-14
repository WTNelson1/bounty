// Applying what Claude asked for. The connector can't write to IndexedDB, so
// it parks each change as an op; Bounty drains them when it opens and turns
// them into real records, which then sync to every device like anything typed
// here.
//
// Every op is re-checked against local state before it lands: the connector's
// mirror can be stale, and a hidden idea must stay untouchable even if its id
// somehow reached the other side.

import { db, deleteIdeaTree, newRec, normaliseUrl, patch, type Idea } from './db'
import { getSetting, setSetting } from './settings'

export interface Op {
  id: string
  kind: 'add' | 'edit' | 'bought' | 'delete'
  target_id: string | null
  person_id: string | null
  parent_id: string | null
  title: string | null
  notes: string | null
  links: string[]
  price: string | null
  bought: number | null
}

export interface DrainResult {
  /** ops that landed, or that can never land — either way the server drops them */
  done: string[]
  added: number
  changed: number
  removed: number
}

/** A target Claude may act on: present, alive, and not held back from it. */
async function targetable(id: string | null): Promise<Idea | null> {
  if (!id) return null
  const idea = await db.ideas.get(id)
  if (!idea || idea.deleted || idea.hidden) return null
  if (idea.parentId) {
    const parent = await db.ideas.get(idea.parentId)
    if (parent?.hidden) return null
  }
  return idea
}

/**
 * One level only. If Claude nests under a candidate, attach to that
 * candidate's category instead of making a third level.
 */
async function resolveParent(parentId: string | null, personId: string): Promise<string | undefined> {
  const parent = await targetable(parentId)
  if (!parent || parent.personId !== personId) return undefined
  return parent.parentId ?? parent.id
}

async function applyOne(op: Op): Promise<'added' | 'changed' | 'removed' | 'skipped'> {
  if (op.kind === 'add') {
    const person = op.person_id ? await db.people.get(op.person_id) : null
    if (!person || person.deleted) return 'skipped'
    const title = (op.title ?? '').trim()
    if (!title) return 'skipped'
    await db.ideas.add({
      ...newRec(),
      personId: person.id,
      parentId: await resolveParent(op.parent_id, person.id),
      title,
      notes: (op.notes ?? '').trim(),
      links: op.links.map(normaliseUrl).filter(Boolean),
      price: (op.price ?? '').trim(),
      bought: 0,
      viaClaude: 1,
    })
    return 'added'
  }

  const idea = await targetable(op.target_id)
  if (!idea) return 'skipped'

  if (op.kind === 'delete') {
    await deleteIdeaTree(idea.id)
    return 'removed'
  }

  if (op.kind === 'bought') {
    const bought = op.bought ? 1 : 0
    if (bought === idea.bought) return 'skipped'
    await patch(
      db.ideas,
      idea.id,
      bought ? { bought: 1, boughtAt: Date.now() } : { bought: 0, boughtAt: undefined },
    )
    return 'changed'
  }

  // edit: only the fields it actually sent. Links append rather than replace,
  // so an added link can never drop the one already there.
  const changes: Partial<Idea> = {}
  if (op.title !== null && op.title.trim()) changes.title = op.title.trim()
  if (op.notes !== null) changes.notes = op.notes.trim()
  if (op.price !== null) changes.price = op.price.trim()
  const fresh = op.links.map(normaliseUrl).filter((l) => l && !idea.links.includes(l))
  if (fresh.length) changes.links = [...idea.links, ...fresh]
  if (!Object.keys(changes).length) return 'skipped'
  await patch(db.ideas, idea.id, changes)
  return 'changed'
}

/**
 * Ops already applied on this device. An op is cleared from the server only
 * after it lands, so a failed clear — or a reload mid-drain, or React
 * double-mounting the effect in dev — hands us the same op again. Without this
 * ledger each redelivery would add a second copy of the same gift.
 */
const LEDGER_MAX = 300

function ledger(): Set<string> {
  try {
    const raw: unknown = JSON.parse(getSetting('appliedOps') || '[]')
    return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [])
  } catch {
    return new Set()
  }
}

function remember(ids: string[]) {
  if (!ids.length) return
  // newest last, oldest trimmed: the server never holds an op for long, so a
  // few hundred is far more history than is ever needed
  const kept = [...ledger(), ...ids].slice(-LEDGER_MAX)
  setSetting('appliedOps', JSON.stringify(kept))
}

export async function applyOps(ops: Op[]): Promise<DrainResult> {
  const out: DrainResult = { done: [], added: 0, changed: 0, removed: 0 }
  const seen = ledger()
  const landed: string[] = []
  for (const op of ops) {
    if (seen.has(op.id)) {
      // applied already; it just hasn't been cleared from the server yet
      out.done.push(op.id)
      continue
    }
    try {
      const result = await applyOne(op)
      if (result === 'added') out.added++
      if (result === 'changed') out.changed++
      if (result === 'removed') out.removed++
      // a skipped op is dropped too: its target is gone or hidden, and
      // re-trying forever would wedge the queue
      out.done.push(op.id)
      landed.push(op.id)
    } catch {
      // leave it on the server and try again next time
    }
  }
  remember(landed)
  return out
}
