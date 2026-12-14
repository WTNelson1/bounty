// The write side: what Bounty may send, and nothing else. Every object is
// strict, so a payload carrying a field not listed here is refused whole — a
// bug in the app cannot quietly widen what this database holds.
//
// This schema is the mirror of ../../src/shareProjection.ts. The two are kept
// in step by the tests, which build a payload with that exact file and parse it
// with this one.

import { z } from 'zod'

/** Largest push accepted. A push replaces the last one, so this also caps
 * everything the store can ever hold. */
export const MAX_BODY_BYTES = 1024 * 1024

export const Payload = z.strictObject({
  people: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(64),
        name: z.string().max(120),
        notes: z.string().max(5000).nullable(),
        sort_order: z.number().int(),
      }),
    )
    .max(200)
    .refine((p) => new Set(p.map((x) => x.id)).size === p.length, 'duplicate person'),
  ideas: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(64),
        person_id: z.string().min(1).max(64),
        parent_id: z.string().min(1).max(64).nullable(),
        title: z.string().max(500),
        notes: z.string().max(5000).nullable(),
        links: z.array(z.string().max(2000)).max(10),
        price: z.string().max(100).nullable(),
        bought: z.boolean(),
        bought_at: z.number().int().nullable(),
      }),
    )
    .max(2000)
    .refine((i) => new Set(i.map((x) => x.id)).size === i.length, 'duplicate idea'),
})
export type Payload = z.infer<typeof Payload>

export interface StmtLike {
  bind: (...values: unknown[]) => StmtLike
  first: <T>() => Promise<T | null>
  all: <T>() => Promise<{ results: T[] }>
  run: () => Promise<unknown>
}
export interface D1Like {
  prepare: (sql: string) => StmtLike
  batch: (stmts: StmtLike[]) => Promise<unknown>
}

export async function getState(db: D1Like) {
  return db.prepare('SELECT last_updated FROM share_state WHERE id = 1').first<{ last_updated: number | null }>()
}

export async function enable(db: D1Like, now: number): Promise<void> {
  await db.prepare('INSERT OR IGNORE INTO share_state (id, last_updated) VALUES (1, ?)').bind(now).run()
}

/** Sharing off takes the mirror and the queue with it — nothing of the stash
 * is left behind, including changes Claude had parked. */
export async function wipe(db: D1Like): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM ideas'),
    db.prepare('DELETE FROM people'),
    db.prepare('DELETE FROM ops'),
    db.prepare('DELETE FROM share_state'),
  ])
}

export type PushResult = 'ok' | 'off' | 'invalid'

/** Replaces the whole mirror. Hiding or deleting an idea in Bounty removes it
 * from here on the next push precisely because this is a replacement, not a
 * merge — there is no path that leaves a stale row behind. */
export async function push(db: D1Like, body: unknown, now: number): Promise<PushResult> {
  const parsed = Payload.safeParse(body)
  if (!parsed.success) return 'invalid'
  if (!(await getState(db))) return 'off'
  const { people, ideas } = parsed.data

  const stmts = [db.prepare('DELETE FROM ideas'), db.prepare('DELETE FROM people')]
  for (const p of people) {
    stmts.push(
      db
        .prepare('INSERT INTO people (id, name, notes, sort_order) VALUES (?, ?, ?, ?)')
        .bind(p.id, p.name, p.notes, p.sort_order),
    )
  }
  for (const i of ideas) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO ideas (id, person_id, parent_id, title, notes, links, price, bought, bought_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          i.id,
          i.person_id,
          i.parent_id,
          i.title,
          i.notes,
          JSON.stringify(i.links),
          i.price,
          i.bought ? 1 : 0,
          i.bought_at,
        ),
    )
  }
  stmts.push(db.prepare('UPDATE share_state SET last_updated = ? WHERE id = 1').bind(now))
  // an op whose target is no longer in the mirror can never be applied
  stmts.push(
    db.prepare(
      `DELETE FROM ops WHERE target_id IS NOT NULL
       AND target_id NOT IN (SELECT id FROM ideas)`,
    ),
  )
  await db.batch(stmts)
  return 'ok'
}
