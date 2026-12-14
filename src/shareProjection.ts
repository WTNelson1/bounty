// What Bounty's Claude connector is allowed to know, as a pure function.
//
// The rule this file exists to enforce: an idea marked `hidden` is never sent.
// It is not filtered out of Claude's view when it reads — it never reaches the
// server at all, because what cannot be stored cannot leak. Hiding a parent
// hides every candidate under it, whatever their own flag says.
//
// Every field is copied out by name. Never spread a record into the payload: a
// field added to `Idea` later must be opted in here deliberately, not inherited.
// Keep this file free of runtime imports — the connector's tests run it as-is.

import type { Idea, Person } from './db'

const MAX_TITLE = 500
const MAX_NOTES = 5000
const MAX_PRICE = 100
const MAX_LINK = 2000
const MAX_LINKS = 10
/** a runaway stash shouldn't be able to grow the payload without bound */
export const MAX_PEOPLE = 200
export const MAX_IDEAS = 2000

export interface SharedPerson {
  id: string
  name: string
  notes: string | null
  sort_order: number
}

export interface SharedIdea {
  id: string
  person_id: string
  parent_id: string | null
  title: string
  notes: string | null
  links: string[]
  price: string | null
  bought: boolean
  bought_at: number | null
}

export interface SharePayload {
  people: SharedPerson[]
  ideas: SharedIdea[]
}

const text = (s: string | undefined, max: number) => s?.trim().slice(0, max) || null

/**
 * `hidden` on the idea, or on its parent. A candidate under a hidden category
 * is hidden even when its own flag is clear — that is the whole point of the
 * toggle for a gift kept as several options.
 */
export function isHidden(idea: Idea, byId: Map<string, Idea>): boolean {
  if (idea.hidden) return true
  if (!idea.parentId) return false
  const parent = byId.get(idea.parentId)
  return !!parent?.hidden
}

export function buildShare(people: Person[], ideas: Idea[]): SharePayload {
  const livePeople = people
    .filter((p) => !p.deleted)
    .sort((a, b) => a.order - b.order || a.createdAt - b.createdAt)
    .slice(0, MAX_PEOPLE)
  const personIds = new Set(livePeople.map((p) => p.id))

  // the lookup covers deleted ideas too: a hidden parent that was deleted but
  // not yet purged must still hide its surviving children
  const byId = new Map(ideas.map((i) => [i.id, i]))

  const liveIdeas = ideas
    .filter((i) => !i.deleted && personIds.has(i.personId) && !isHidden(i, byId))
    // a candidate whose parent is gone would dangle; send it as top-level
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, MAX_IDEAS)
  const sentIds = new Set(liveIdeas.map((i) => i.id))

  return {
    people: livePeople.map((p) => ({
      id: p.id,
      name: p.name.trim().slice(0, 120),
      notes: text(p.notes, MAX_NOTES),
      sort_order: p.order,
    })),
    ideas: liveIdeas.map((i) => ({
      id: i.id,
      person_id: i.personId,
      parent_id: i.parentId && sentIds.has(i.parentId) ? i.parentId : null,
      title: i.title.trim().slice(0, MAX_TITLE) || '(untitled)',
      notes: text(i.notes, MAX_NOTES),
      links: i.links
        .filter((l) => !!l.trim())
        .slice(0, MAX_LINKS)
        .map((l) => l.trim().slice(0, MAX_LINK)),
      price: text(i.price, MAX_PRICE),
      bought: !!i.bought,
      bought_at: i.boughtAt ?? null,
    })),
  }
}
