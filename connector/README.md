# Bounty's Claude connector

A Cloudflare Worker with a small D1 database that lets Claude read the gift
stash and ask for changes to it. Bounty's data lives on your devices and in an
end-to-end encrypted sync blob; this server has no access to either. Bounty
sends it a projection (`../src/shareProjection.ts`) and it refuses anything else.

## What it never sees

Any idea you mark **hidden** is dropped on the device, before the request is
built — there is no row here to leak and no flag to get wrong. Hiding a
category hides every option under it, whatever their own flag says. Hiding
something that was already shared removes it from the server on the next send,
because each push replaces the whole mirror rather than merging into it.

The tests enforce this: they build a payload with the app's real projection
file and assert the hidden idea's text appears nowhere in it. `npm test` runs
them and `npm run deploy` won't ship without them passing.

## Tools

| Tool | Does |
| --- | --- |
| `list_people()` | the roster, their notes, and open/bought counts |
| `get_ideas(person?, include_bought?)` | titles, prices, links, notes; options nested under their category |
| `add_idea(person, title, link?, price?, notes?, under?)` | files a new idea |
| `edit_idea(idea_id, title?, price?, notes?, add_link?)` | changes one; links are added, never replaced |
| `set_bought(idea_id, bought)` | moves it into (or out of) the bought history |
| `delete_idea(idea_id)` | removes it, and any options under it |

The four writes **do not change anything here**. Each parks an op in the `ops`
table; Bounty applies it the next time it opens, re-checking it against local
state first — so an op aimed at something now hidden, gone, or belonging to a
deleted person is dropped on the device rather than trusted. Deletes on the
device are soft (tombstones), so a mistaken one is recoverable.

Claude cannot create people: an unknown name is refused with the roster, which
keeps "Dad" and "dad" from becoming two rows. Nesting is one level — putting an
option under an option attaches it to the category instead.

## Tokens

Two secrets, each 32+ characters and different from each other:

- `BOUNTY_MCP_TOKEN` — Claude reads and parks changes with it. Accepted as a
  bearer header at `/mcp` or as `/mcp/<token>`, so treat that URL like a password.
- `BOUNTY_PUSH_TOKEN` — Bounty sends with it (Settings → claude connector), and
  collects parked ops. A push over 1 MB is refused, and each push replaces the
  last, so the store can't grow past one push.

Everything else is a plain 404, including a token of the wrong length, so the
routes are invisible to probing.

## Known edge

Two devices draining the same op at the same instant can both apply it. Each
device keeps a ledger of op ids it has applied, which covers redelivery after a
failed clear, but the ledger is per-device. The cost is one duplicate row you
delete with a tap, so it is not worth a shared lock.

## Run and deploy

```bash
npm install
npm test
npm run deploy
```

`npm run deploy` typechecks, runs the tests, applies migrations, then ships the
Worker. For local work put both tokens and `ALLOWED_ORIGINS` in `.dev.vars`,
then `npm run dev` and `npx wrangler d1 migrations apply bounty-stash --local`.

Logging is off in `wrangler.toml` and must stay off: URLs can carry the token
and payloads carry the stash. The connector's address and tokens are in
`CREDENTIALS.txt`, which is gitignored — this repo is public.
