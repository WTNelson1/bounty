// What Claude can do: two reads over the mirror, and four changes that are
// parked for Bounty to apply (see ops.ts). Every query names its columns and
// every response is built field by field from them — never spread a row, never
// widen a SELECT.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { getState, type D1Like } from './mirror.ts'
import { addOp, countOps, MAX_NOTES, MAX_PRICE, MAX_TITLE, type NewOp } from './ops.ts'

const INSTRUCTIONS = `Bounty is the user's private stash of gift ideas, kept per person. Ideas nest one level: a category ("wireless headphones") can hold candidates under it.

- The user can mark any idea hidden, and a hidden idea is never sent here at all. So this is not necessarily the whole stash: say "nothing I can see for Dad", not "nothing for Dad", and never ask them to paste a hidden idea in.
- last_updated is when Bounty last sent anything. It only sends while the app is open, so a recent change may not show yet. Check it before telling the user something is missing.
- Changes do not take effect immediately. add_idea, edit_idea, set_bought and delete_idea park a change that Bounty applies the next time it opens, which then syncs to their other devices. Say that it will land next time they open Bounty, rather than implying it is already there. pending_changes counts what is still waiting.
- Before adding, read the stash for that person and say if something close is already there — avoiding duplicates is most of the point.
- price is free text, not a number: "$40-ish", "£25" and "free" are all fine. Record what the user or the page says; do not convert currencies or invent a figure.
- Put a candidate under a category with "under". There is no third level — nesting under a candidate attaches to its category instead.
- Do not create people. If a name is not on the list, say so and ask which of the existing people it belongs to.`

/** Safe to show: these messages never carry stored data the user didn't ask about. */
class ToolError extends Error {}

async function head(db: D1Like) {
  const s = await getState(db)
  if (!s) throw new ToolError('Sharing is turned off in Bounty, so there is nothing to read.')
  return {
    last_updated: s.last_updated ? new Date(s.last_updated).toISOString() : null,
    pending_changes: await countOps(db),
  }
}

interface PersonRow {
  id: string
  name: string
  notes: string | null
  sort_order: number
}

async function people(db: D1Like): Promise<PersonRow[]> {
  const { results } = await db
    .prepare('SELECT id, name, notes, sort_order FROM people ORDER BY sort_order, name')
    .all<PersonRow>()
  return results
}

/** Case-insensitive, and a unique partial match counts — but an ambiguous one
 * never does, because filing a gift under the wrong person is the one mistake
 * that is annoying to find later. */
async function resolvePerson(db: D1Like, raw: string): Promise<PersonRow> {
  const all = await people(db)
  if (!all.length) throw new ToolError('There are no people in the stash yet.')
  const want = raw.trim().toLowerCase()
  if (!want) throw new ToolError('Which person is this for?')
  const exact = all.filter((p) => p.name.toLowerCase() === want)
  const hits = exact.length ? exact : all.filter((p) => p.name.toLowerCase().includes(want))
  const names = all.map((p) => p.name).join(', ')
  if (!hits.length) throw new ToolError(`No one called "${raw}" in the stash. The people are: ${names}.`)
  if (hits.length > 1) {
    throw new ToolError(`"${raw}" matches more than one person: ${hits.map((p) => p.name).join(', ')}.`)
  }
  return hits[0]
}

interface IdeaRow {
  id: string
  person_id: string
  parent_id: string | null
  title: string
  notes: string | null
  links: string
  price: string | null
  bought: number
  bought_at: number | null
}

async function ideasFor(db: D1Like, personId: string | null): Promise<IdeaRow[]> {
  const sql = `SELECT id, person_id, parent_id, title, notes, links, price, bought, bought_at
               FROM ideas${personId ? ' WHERE person_id = ?' : ''}`
  const stmt = personId ? db.prepare(sql).bind(personId) : db.prepare(sql)
  const { results } = await stmt.all<IdeaRow>()
  return results
}

function links(raw: string): string[] {
  try {
    const v: unknown = JSON.parse(raw)
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

interface ShapedIdea {
  id: string
  title: string
  price: string | null
  links: string[]
  notes: string | null
  bought: boolean
  options?: ShapedIdea[]
}

function shape(r: IdeaRow, kids: IdeaRow[]): ShapedIdea {
  return {
    id: r.id,
    title: r.title,
    price: r.price,
    links: links(r.links),
    notes: r.notes,
    bought: !!r.bought,
    ...(kids.length ? { options: kids.map((k) => shape(k, [])) } : {}),
  }
}

export async function listPeople(db: D1Like) {
  const base = await head(db)
  const all = await people(db)
  const ideas = await ideasFor(db, null)
  return {
    ...base,
    people: all.map((p) => {
      const mine = ideas.filter((i) => i.person_id === p.id)
      return {
        name: p.name,
        notes: p.notes,
        open_ideas: mine.filter((i) => !i.bought).length,
        bought_ideas: mine.filter((i) => i.bought).length,
      }
    }),
  }
}

export async function getIdeas(db: D1Like, args: { person?: string; include_bought?: boolean }) {
  const base = await head(db)
  const target = args.person ? await resolvePerson(db, args.person) : null
  const all = await people(db)
  const rows = await ideasFor(db, target?.id ?? null)
  const wanted = args.include_bought ? rows : rows.filter((r) => !r.bought)
  const byId = new Map(rows.map((r) => [r.id, r]))

  const forPerson = (personId: string) => {
    const mine = wanted.filter((r) => r.person_id === personId)
    // a candidate whose category was filtered out is listed on its own rather
    // than dropped, so nothing is invisible just because the parent is bought
    const tops = mine.filter((r) => !r.parent_id || !byId.has(r.parent_id) || !mine.some((m) => m.id === r.parent_id))
    return tops.map((t) => shape(t, mine.filter((m) => m.parent_id === t.id)))
  }

  const scope = target ? all.filter((p) => p.id === target.id) : all
  return {
    ...base,
    people: scope.map((p) => ({ name: p.name, notes: p.notes, ideas: forPerson(p.id) })),
  }
}

async function requireIdea(db: D1Like, id: string): Promise<IdeaRow> {
  const row = await db
    .prepare(
      `SELECT id, person_id, parent_id, title, notes, links, price, bought, bought_at
       FROM ideas WHERE id = ?`,
    )
    .bind(id.trim())
    .first<IdeaRow>()
  if (!row) throw new ToolError('No idea with that id. Read the stash again — it may have changed on the device.')
  return row
}

async function park(db: D1Like, op: NewOp, now: number, said: string) {
  const result = await addOp(db, op, now)
  if (!result.ok) {
    throw new ToolError(
      result.reason === 'full'
        ? 'Too many changes are already waiting for Bounty to pick up. Ask the user to open Bounty first.'
        : 'Sharing is turned off in Bounty.',
    )
  }
  return { ok: true, waiting: said, applies: 'the next time the user opens Bounty' }
}

export async function addIdea(
  db: D1Like,
  args: { person: string; title: string; link?: string; price?: string; notes?: string; under?: string },
  now: number,
) {
  await head(db)
  const person = await resolvePerson(db, args.person)
  const title = args.title.trim()
  if (!title) throw new ToolError('An idea needs a title.')

  let parentId: string | null = null
  if (args.under?.trim()) {
    const mine = (await ideasFor(db, person.id)).filter((r) => !r.bought)
    const want = args.under.trim().toLowerCase()
    const hits = mine.filter((r) => r.id === args.under?.trim() || r.title.toLowerCase().includes(want))
    if (!hits.length) throw new ToolError(`No idea called "${args.under}" for ${person.name} to put this under.`)
    if (hits.length > 1) {
      throw new ToolError(`"${args.under}" matches more than one: ${hits.map((h) => h.title).join(', ')}.`)
    }
    // one level only: nesting under a candidate attaches to its category
    parentId = hits[0].parent_id ?? hits[0].id
  }

  return park(
    db,
    {
      kind: 'add',
      person_id: person.id,
      parent_id: parentId,
      title,
      notes: args.notes?.trim() ?? null,
      links: args.link?.trim() ? [args.link.trim()] : [],
      price: args.price?.trim() ?? null,
    },
    now,
    `"${title}" for ${person.name}`,
  )
}

export async function editIdea(
  db: D1Like,
  args: { idea_id: string; title?: string; price?: string; notes?: string; add_link?: string },
  now: number,
) {
  await head(db)
  const idea = await requireIdea(db, args.idea_id)
  const touched = ['title', 'price', 'notes', 'add_link'].filter(
    (k) => args[k as keyof typeof args] !== undefined,
  )
  if (!touched.length) throw new ToolError('Nothing to change — pass a title, price, notes or add_link.')
  return park(
    db,
    {
      kind: 'edit',
      target_id: idea.id,
      title: args.title?.trim() ?? null,
      notes: args.notes === undefined ? null : args.notes.trim(),
      price: args.price === undefined ? null : args.price.trim(),
      links: args.add_link?.trim() ? [args.add_link.trim()] : [],
    },
    now,
    `${touched.join(', ')} on "${idea.title}"`,
  )
}

export async function setBought(db: D1Like, args: { idea_id: string; bought: boolean }, now: number) {
  await head(db)
  const idea = await requireIdea(db, args.idea_id)
  return park(
    db,
    { kind: 'bought', target_id: idea.id, bought: args.bought },
    now,
    `"${idea.title}" marked ${args.bought ? 'bought' : 'not bought'}`,
  )
}

export async function deleteIdea(db: D1Like, args: { idea_id: string }, now: number) {
  await head(db)
  const idea = await requireIdea(db, args.idea_id)
  return park(
    db,
    { kind: 'delete', target_id: idea.id },
    now,
    `"${idea.title}" removed${idea.parent_id ? '' : ', with any options under it'}`,
  )
}

async function respond(run: () => Promise<unknown>) {
  try {
    return { content: [{ type: 'text' as const, text: JSON.stringify(await run()) }] }
  } catch (e) {
    const text = e instanceof ToolError ? e.message : 'Something went wrong reaching the stash.'
    return { content: [{ type: 'text' as const, text }], isError: true }
  }
}

const READ = { readOnlyHint: true, openWorldHint: false } as const
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const
const ID = z.string().max(64).describe('The idea id, from get_ideas.')

export function buildServer(db: D1Like, now: number): McpServer {
  const server = new McpServer({ name: 'bounty', version: '1.0.0' }, { instructions: INSTRUCTIONS })

  server.registerTool(
    'list_people',
    {
      title: 'People in the stash',
      description:
        'Everyone the user keeps gift ideas for, with their notes (sizes, tastes, things they already own) and how many ideas are open vs already bought. Ideas the user marked hidden are not counted.',
      inputSchema: {},
      annotations: READ,
    },
    () => respond(() => listPeople(db)),
  )

  server.registerTool(
    'get_ideas',
    {
      title: 'Gift ideas',
      description:
        'The gift ideas in the stash, with titles, prices, links and notes. Candidates sit under their category as "options". Give a person to narrow it to them. Ideas the user marked hidden never appear here, so treat the list as possibly incomplete.',
      inputSchema: {
        person: z.string().max(120).optional().describe("A person's name. Default: everyone."),
        include_bought: z
          .boolean()
          .optional()
          .describe('Include ideas already bought. Default: false, open ideas only.'),
      },
      annotations: READ,
    },
    (args) => respond(() => getIdeas(db, args)),
  )

  server.registerTool(
    'add_idea',
    {
      title: 'Add a gift idea',
      description:
        'Add an idea for someone. Only the person and a title are required; a link, price and notes are all optional. Check get_ideas for that person first and mention anything similar instead of adding a duplicate. Applies the next time the user opens Bounty.',
      inputSchema: {
        person: z.string().max(120).describe('Must match a person already in the stash.'),
        title: z.string().max(MAX_TITLE).describe('What the gift is, short — "chalk bag", not a product listing.'),
        link: z.string().max(2000).optional().describe('A url for the thing itself.'),
        price: z
          .string()
          .max(MAX_PRICE)
          .optional()
          .describe('Free text as written: "$45", "£25", "free". Never invent or convert one.'),
        notes: z.string().max(MAX_NOTES).optional().describe('Only what the user said — size, colour, which variant.'),
        under: z
          .string()
          .max(MAX_TITLE)
          .optional()
          .describe('An existing idea for that person to file this under as one option of several.'),
      },
      annotations: WRITE,
    },
    (args) => respond(() => addIdea(db, args, now)),
  )

  server.registerTool(
    'edit_idea',
    {
      title: 'Change a gift idea',
      description:
        'Change the title, price or notes of an idea, or add a link to it. Links are added, never replaced. Pass only what should change. Applies the next time the user opens Bounty.',
      inputSchema: {
        idea_id: ID,
        title: z.string().max(MAX_TITLE).optional(),
        price: z.string().max(MAX_PRICE).optional().describe('Free text. Pass "" to clear it.'),
        notes: z.string().max(MAX_NOTES).optional().describe('Replaces the existing notes. Pass "" to clear them.'),
        add_link: z.string().max(2000).optional(),
      },
      annotations: WRITE,
    },
    (args) => respond(() => editIdea(db, args, now)),
  )

  server.registerTool(
    'set_bought',
    {
      title: 'Mark an idea bought',
      description:
        'Mark an idea bought, or put it back. Bought ideas move into the collapsed history under that person. Marking a candidate bought leaves its category open. Applies the next time the user opens Bounty.',
      inputSchema: { idea_id: ID, bought: z.boolean().describe('true to mark bought, false to undo.') },
      annotations: WRITE,
    },
    (args) => respond(() => setBought(db, args, now)),
  )

  server.registerTool(
    'delete_idea',
    {
      title: 'Remove a gift idea',
      description:
        'Remove an idea from the stash. Removing a category removes the options under it too. Only do this when the user clearly asked for it — if they just bought the thing, use set_bought instead so it stays in their history. Applies the next time the user opens Bounty.',
      inputSchema: { idea_id: ID },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    (args) => respond(() => deleteIdea(db, args, now)),
  )

  return server
}
