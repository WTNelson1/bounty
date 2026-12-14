import { describe, expect, it } from 'vitest'
import { buildShare, isHidden } from '../../src/shareProjection.ts'
import type { Idea, Person } from '../../src/db.ts'
import { handle, type Env } from '../src/index.ts'
import { enable, getState, push, Payload } from '../src/mirror.ts'
import { addIdea, deleteIdea, editIdea, getIdeas, listPeople, setBought } from '../src/tools.ts'
import { countOps, listOps } from '../src/ops.ts'
import { testDb } from './d1.ts'

const MCP = 'm'.repeat(40)
const PUSH = 'p'.repeat(40)

let seq = 0
const person = (name: string, extra: Partial<Person> = {}): Person => ({
  id: `person-${name}`,
  createdAt: 1,
  updatedAt: 1,
  name,
  notes: '',
  order: seq++,
  ...extra,
})
const idea = (title: string, personId: string, extra: Partial<Idea> = {}): Idea => ({
  id: `idea-${title}`,
  createdAt: ++seq,
  updatedAt: seq,
  personId,
  title,
  notes: '',
  links: [],
  price: '',
  bought: 0,
  ...extra,
})

async function seeded() {
  const db = testDb()
  await enable(db, 1000)
  const people = [person('Dad'), person('Mom')]
  const ideas = [
    idea('chalk bag', 'person-Dad', { price: '$45', links: ['https://example.com/chalk'] }),
    idea('headphones', 'person-Mom'),
    idea('sony xm5', 'person-Mom', { parentId: 'idea-headphones', price: '$328' }),
  ]
  await push(db, buildShare(people, ideas), 1000)
  return { db, people, ideas }
}

// ---------------------------------------------------------------- the point

describe('a hidden idea never leaves the device', () => {
  it('is absent from the projection', () => {
    const out = buildShare([person('Dad')], [idea('secret ring', 'person-Dad', { hidden: 1, price: '$2000' })])
    expect(out.ideas).toEqual([])
    expect(JSON.stringify(out)).not.toContain('secret ring')
    expect(JSON.stringify(out)).not.toContain('2000')
  })

  it('takes its candidates with it, whatever their own flag says', () => {
    const ideas = [
      idea('the ring', 'person-Dad', { hidden: 1 }),
      idea('option a', 'person-Dad', { parentId: 'idea-the ring' }),
      idea('option b', 'person-Dad', { parentId: 'idea-the ring', hidden: 1 }),
      idea('chalk bag', 'person-Dad'),
    ]
    const out = buildShare([person('Dad')], ideas)
    expect(out.ideas.map((i) => i.title)).toEqual(['chalk bag'])
    const byId = new Map(ideas.map((i) => [i.id, i]))
    expect(isHidden(ideas[1], byId)).toBe(true)
  })

  it('is removed from the server by the next push once hidden', async () => {
    const db = testDb()
    await enable(db, 1000)
    const people = [person('Dad')]
    const open = idea('chalk bag', 'person-Dad')
    await push(db, buildShare(people, [open]), 1000)
    expect((await listPeople(db)).people[0].open_ideas).toBe(1)

    await push(db, buildShare(people, [{ ...open, hidden: 1 }]), 2000)
    const after = await getIdeas(db, {})
    expect(after.people[0].ideas).toEqual([])
    const { results } = await db.prepare('SELECT title FROM ideas').all<{ title: string }>()
    expect(results).toEqual([])
  })

  it('leaves no row behind when a person is deleted', () => {
    const out = buildShare([person('Dad', { deleted: 5 })], [idea('chalk bag', 'person-Dad')])
    expect(out).toEqual({ people: [], ideas: [] })
  })
})

describe('the projection carries only named fields', () => {
  it('round-trips through the strict server schema', () => {
    const out = buildShare([person('Dad')], [idea('chalk bag', 'person-Dad', { viaClaude: 1, hidden: 0 })])
    expect(Payload.safeParse(out).success).toBe(true)
    expect(Object.keys(out.ideas[0]).sort()).toEqual(
      ['bought', 'bought_at', 'id', 'links', 'notes', 'parent_id', 'person_id', 'price', 'title'].sort(),
    )
  })

  it('refuses a payload with a field the schema does not name', async () => {
    const db = testDb()
    await enable(db, 1000)
    const base = buildShare([person('Dad')], [])
    expect(await push(db, { ...base, extra: 1 }, 1)).toBe('invalid')
    expect(await push(db, { people: [{ ...base.people[0], hidden: 1 }], ideas: [] }, 1)).toBe('invalid')
  })

  it('refuses a push while sharing is off', async () => {
    const db = testDb()
    expect(await push(db, buildShare([], []), 1)).toBe('off')
  })
})

// ----------------------------------------------------------------- reading

describe('reads', () => {
  it('lists people with open and bought counts', async () => {
    const { db } = await seeded()
    const out = await listPeople(db)
    expect(out.people.map((p) => [p.name, p.open_ideas])).toEqual([
      ['Dad', 1],
      ['Mom', 2],
    ])
    expect(out.last_updated).toBe(new Date(1000).toISOString())
    expect(out.pending_changes).toBe(0)
  })

  it('nests candidates under their category', async () => {
    const { db } = await seeded()
    const mom = (await getIdeas(db, { person: 'mom' })).people
    expect(mom).toHaveLength(1)
    expect(mom[0].ideas).toHaveLength(1)
    expect(mom[0].ideas[0].title).toBe('headphones')
    expect(mom[0].ideas[0].options?.[0]).toMatchObject({ title: 'sony xm5', price: '$328' })
  })

  it('hides bought ideas unless asked', async () => {
    const db = testDb()
    await enable(db, 1000)
    await push(
      db,
      buildShare([person('Dad')], [idea('socks', 'person-Dad', { bought: 1, boughtAt: 9 })]),
      1000,
    )
    expect((await getIdeas(db, {})).people[0].ideas).toEqual([])
    expect((await getIdeas(db, { include_bought: true })).people[0].ideas).toHaveLength(1)
  })

  it('refuses to read when sharing is off', async () => {
    await expect(listPeople(testDb())).rejects.toThrow(/turned off/)
  })
})

// ----------------------------------------------------------------- writing

describe('writes are parked, never applied here', () => {
  it('parks an add and leaves the mirror untouched', async () => {
    const { db } = await seeded()
    const out = await addIdea(db, { person: 'Dad', title: 'belay glasses', price: '$60' }, 2000)
    expect(out).toMatchObject({ ok: true })
    expect((await getIdeas(db, { person: 'Dad' })).people[0].ideas).toHaveLength(1)
    const ops = await listOps(db)
    expect(ops).toHaveLength(1)
    expect(ops[0]).toMatchObject({ kind: 'add', person_id: 'person-Dad', title: 'belay glasses', price: '$60' })
    expect((await listPeople(db)).pending_changes).toBe(1)
  })

  it('will not invent a person', async () => {
    const { db } = await seeded()
    await expect(addIdea(db, { person: 'Taylor', title: 'x' }, 1)).rejects.toThrow(/No one called/)
    expect(await countOps(db)).toBe(0)
  })

  it('refuses an ambiguous name rather than guessing', async () => {
    const db = testDb()
    await enable(db, 1000)
    await push(db, buildShare([person('Sam'), person('Samantha')], []), 1000)
    await expect(addIdea(db, { person: 'sa', title: 'x' }, 1)).rejects.toThrow(/more than one/)
    // an exact match wins over the longer name that contains it, case aside
    await addIdea(db, { person: 'sam', title: 'x' }, 1)
    expect((await listOps(db))[0].person_id).toBe('person-Sam')
  })

  it('attaches to the category rather than making a third level', async () => {
    const { db } = await seeded()
    await addIdea(db, { person: 'Mom', title: 'bose qc', under: 'sony xm5' }, 1)
    expect((await listOps(db))[0].parent_id).toBe('idea-headphones')
  })

  it('parks edits, bought and delete against a real idea only', async () => {
    const { db } = await seeded()
    await editIdea(db, { idea_id: 'idea-chalk bag', price: '$49' }, 1)
    await setBought(db, { idea_id: 'idea-chalk bag', bought: true }, 2)
    await deleteIdea(db, { idea_id: 'idea-sony xm5' }, 3)
    expect((await listOps(db)).map((o) => o.kind)).toEqual(['edit', 'bought', 'delete'])
    await expect(editIdea(db, { idea_id: 'nope', price: '$1' }, 4)).rejects.toThrow(/No idea with that id/)
    await expect(editIdea(db, { idea_id: 'idea-chalk bag' }, 5)).rejects.toThrow(/Nothing to change/)
  })

  it('drops a parked op whose idea has since gone', async () => {
    const { db, people } = await seeded()
    await deleteIdea(db, { idea_id: 'idea-chalk bag' }, 1)
    expect(await countOps(db)).toBe(1)
    await push(db, buildShare(people, []), 3000)
    expect(await countOps(db)).toBe(0)
  })

  it('cannot reach an idea the user has hidden', async () => {
    const db = testDb()
    await enable(db, 1000)
    const ring = idea('the ring', 'person-Dad', { hidden: 1 })
    await push(db, buildShare([person('Dad')], [ring]), 1000)
    await expect(deleteIdea(db, { idea_id: ring.id }, 1)).rejects.toThrow(/No idea with that id/)
    await expect(addIdea(db, { person: 'Dad', title: 'x', under: 'the ring' }, 1)).rejects.toThrow(/No idea called/)
  })
})

// ------------------------------------------------------------------- doors

describe('the two doors', () => {
  const env = (over: Partial<Env> = {}): Env => ({
    DB: testDb(),
    BOUNTY_MCP_TOKEN: MCP,
    BOUNTY_PUSH_TOKEN: PUSH,
    ...over,
  })
  const req = (path: string, init: RequestInit = {}) => new Request(`https://x.dev${path}`, init)
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` })

  it('404s an unknown path, a wrong token and a missing one', async () => {
    const e = env()
    expect((await handle(req('/'), e)).status).toBe(404)
    expect((await handle(req('/mcp', { method: 'POST' }), e)).status).toBe(404)
    expect((await handle(req(`/mcp/${'x'.repeat(40)}`, { method: 'POST' }), e)).status).toBe(404)
    expect((await handle(req('/share', { method: 'PUT', headers: auth(MCP) }), e)).status).toBe(404)
  })

  it('refuses a short token even when it matches', async () => {
    const e = env({ BOUNTY_PUSH_TOKEN: 'short', BOUNTY_MCP_TOKEN: MCP })
    expect((await handle(req('/share/enable', { method: 'POST', headers: auth('short') }), e)).status).toBe(404)
  })

  it('refuses everything when both tokens are the same', async () => {
    const e = env({ BOUNTY_MCP_TOKEN: MCP, BOUNTY_PUSH_TOKEN: MCP })
    expect((await handle(req('/share/enable', { method: 'POST', headers: auth(MCP) }), e)).status).toBe(404)
  })

  it('refuses a push until sharing is enabled', async () => {
    const e = env()
    const res = await handle(
      req('/share', {
        method: 'PUT',
        headers: { ...auth(PUSH), 'Content-Type': 'application/json' },
        body: JSON.stringify(buildShare([], [])),
      }),
      e,
    )
    expect(res.status).toBe(409)
  })

  it('accepts a push and wipes on delete', async () => {
    const e = env()
    await handle(req('/share/enable', { method: 'POST', headers: auth(PUSH) }), e)
    const body = JSON.stringify(buildShare([person('Dad')], [idea('chalk bag', 'person-Dad')]))
    const put = await handle(
      req('/share', { method: 'PUT', headers: { ...auth(PUSH), 'Content-Type': 'application/json' }, body }),
      e,
      1000,
    )
    expect(put.status).toBe(200)
    expect((await listPeople(e.DB)).people[0].open_ideas).toBe(1)

    expect((await handle(req('/share', { method: 'DELETE', headers: auth(PUSH) }), e)).status).toBe(200)
    expect(await getState(e.DB)).toBe(null)
    const { results } = await e.DB.prepare('SELECT id FROM ideas').all()
    expect(results).toEqual([])
  })

  it('refuses a body over the cap by its header alone', async () => {
    const e = env()
    const res = await handle(
      req('/share', {
        method: 'PUT',
        headers: { ...auth(PUSH), 'Content-Length': String(99 * 1024 * 1024) },
        body: '{}',
      }),
      e,
    )
    expect(res.status).toBe(413)
  })

  it('hands ops to Bounty and clears the ones it applied', async () => {
    const e = env()
    await handle(req('/share/enable', { method: 'POST', headers: auth(PUSH) }), e)
    await handle(
      req('/share', {
        method: 'PUT',
        headers: { ...auth(PUSH), 'Content-Type': 'application/json' },
        body: JSON.stringify(buildShare([person('Dad')], [])),
      }),
      e,
      1000,
    )
    await addIdea(e.DB, { person: 'Dad', title: 'belay glasses' }, 2000)

    const got = await handle(req('/share/ops', { method: 'GET', headers: auth(PUSH) }), e)
    const { ops } = (await got.json()) as { ops: { id: string; title: string }[] }
    expect(ops.map((o) => o.title)).toEqual(['belay glasses'])

    const cleared = await handle(
      req('/share/ops', {
        method: 'DELETE',
        headers: { ...auth(PUSH), 'Content-Type': 'application/json' },
        body: JSON.stringify({ ops: ops.map((o) => o.id) }),
      }),
      e,
    )
    expect(cleared.status).toBe(200)
    expect(await countOps(e.DB)).toBe(0)
  })

  it('sends CORS only to an allowed origin', async () => {
    const e = env({ ALLOWED_ORIGINS: 'https://wtnelson1.github.io' })
    const ok = await handle(
      req('/share', { method: 'OPTIONS', headers: { Origin: 'https://wtnelson1.github.io' } }),
      e,
    )
    expect(ok.headers.get('Access-Control-Allow-Origin')).toBe('https://wtnelson1.github.io')
    const no = await handle(req('/share', { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } }), e)
    expect(no.headers.get('Access-Control-Allow-Origin')).toBe(null)
  })
})
