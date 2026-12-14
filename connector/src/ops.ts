// The changes Claude parks for Bounty to apply. This is the only table Claude
// can write to, and nothing here touches the mirror: an op is a request, not a
// change. Bounty re-checks every one against local state before it lands, so a
// stale or impossible op is dropped on the device rather than trusted here.

import { z } from 'zod'
import type { D1Like } from './mirror.ts'

const MAX_PENDING = 100
export const MAX_TITLE = 500
export const MAX_NOTES = 5000
export const MAX_PRICE = 100

export type OpKind = 'add' | 'edit' | 'bought' | 'delete'

export interface OpRow {
  id: string
  kind: OpKind
  target_id: string | null
  person_id: string | null
  parent_id: string | null
  title: string | null
  notes: string | null
  links: string[]
  price: string | null
  bought: number | null
}

export interface NewOp {
  kind: OpKind
  target_id?: string | null
  person_id?: string | null
  parent_id?: string | null
  title?: string | null
  notes?: string | null
  links?: string[]
  price?: string | null
  bought?: boolean | null
}

export async function countOps(db: D1Like): Promise<number> {
  const r = await db.prepare('SELECT COUNT(*) AS n FROM ops').first<{ n: number }>()
  return r?.n ?? 0
}

export type AddOpResult = { ok: true; id: string } | { ok: false; reason: 'full' | 'off' }

export async function addOp(db: D1Like, op: NewOp, now: number): Promise<AddOpResult> {
  if ((await countOps(db)) >= MAX_PENDING) return { ok: false, reason: 'full' }
  const id = crypto.randomUUID()
  // the EXISTS guard: an op racing a wipe leaves nothing behind
  await db
    .prepare(
      `INSERT INTO ops (id, kind, target_id, person_id, parent_id, title, notes, links, price, bought, added_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM share_state)`,
    )
    .bind(
      id,
      op.kind,
      op.target_id ?? null,
      op.person_id ?? null,
      op.parent_id ?? null,
      op.title ?? null,
      op.notes ?? null,
      JSON.stringify(op.links ?? []),
      op.price ?? null,
      op.bought === null || op.bought === undefined ? null : op.bought ? 1 : 0,
      now,
    )
    .run()
  const landed = await db.prepare('SELECT id FROM ops WHERE id = ?').bind(id).first<{ id: string }>()
  return landed ? { ok: true, id } : { ok: false, reason: 'off' }
}

interface RawOp extends Omit<OpRow, 'links'> {
  links: string
}

export async function listOps(db: D1Like): Promise<OpRow[]> {
  const { results } = await db
    .prepare(
      `SELECT id, kind, target_id, person_id, parent_id, title, notes, links, price, bought
       FROM ops ORDER BY added_at, id`,
    )
    .all<RawOp>()
  return results.map((r) => ({
    id: r.id,
    kind: r.kind,
    target_id: r.target_id,
    person_id: r.person_id,
    parent_id: r.parent_id,
    title: r.title,
    notes: r.notes,
    links: parseLinks(r.links),
    price: r.price,
    bought: r.bought,
  }))
}

function parseLinks(raw: string): string[] {
  try {
    const v: unknown = JSON.parse(raw)
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

const Cleared = z.strictObject({ ops: z.array(z.string().max(64)).max(MAX_PENDING) })

export async function clearOps(db: D1Like, body: unknown): Promise<boolean> {
  const parsed = Cleared.safeParse(body)
  if (!parsed.success) return false
  if (parsed.data.ops.length) {
    await db
      .prepare('DELETE FROM ops WHERE id IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(parsed.data.ops))
      .run()
  }
  return true
}

/** A short description of what is waiting, for the reads to carry. */
export async function pendingSummary(db: D1Like): Promise<{ pending_changes: number }> {
  return { pending_changes: await countOps(db) }
}
