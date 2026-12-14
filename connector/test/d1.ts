// The real migrations and the real SQL, on node's built-in SQLite.
import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import type { D1Like, StmtLike } from '../src/mirror.ts'

const dir = new URL('../migrations/', import.meta.url)

export function testDb(): D1Like & { raw: DatabaseSync } {
  const raw = new DatabaseSync(':memory:')
  for (const f of readdirSync(dir).sort()) raw.exec(readFileSync(new URL(f, dir), 'utf8'))
  const stmt = (sql: string, args: unknown[] = []): StmtLike => ({
    bind: (...v) => stmt(sql, v),
    first: async <T>() => (raw.prepare(sql).get(...(args as never[])) as T) ?? null,
    all: async <T>() => ({ results: raw.prepare(sql).all(...(args as never[])) as T[] }),
    run: async () => raw.prepare(sql).run(...(args as never[])),
  })
  return {
    raw,
    prepare: (sql) => stmt(sql),
    batch: async (stmts) => {
      raw.exec('BEGIN')
      try {
        for (const s of stmts) await s.run()
        raw.exec('COMMIT')
      } catch (e) {
        raw.exec('ROLLBACK')
        throw e
      }
    },
  }
}
