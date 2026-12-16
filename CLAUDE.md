# Bounty — private gift stash

Local-first PWA: a just-for-me stash of gift ideas, three levels deep — people → ideas → sub-ideas. Capture-first (type an idea, tap a name, done), one status (bought), instant in-memory search. No reminders, no dates, no budgets, no sharing.

**Who it's for: one person, the repo owner.** This is an n=1 app. Optimise for how fast *he* can capture and find something, not for how legible it is to a stranger. That licenses a lot — terse microcopy, no onboarding, no empty-state tutorials — and it is a real constraint, not an excuse to skip polish.

## Stack
Vite + React 19 + TypeScript · Dexie (IndexedDB) · vite-plugin-pwa · HashRouter · encrypted sync to a private GitHub gist (AES-256-GCM, PBKDF2) · a Cloudflare Worker + D1 connector that Claude talks to over MCP. Third app in the personal OS suite, alongside Helm and Anchor; shares `@personal-os/kit`.

## Install, run, test

```bash
npm ci                      # app
npm ci --prefix connector   # connector (separate package, own lockfile)

npm run dev                 # app on http://localhost:5210
npm run build               # tsc -b && vite build — must pass before commit
npm run typecheck           # types only, no emit
npm run lint                # oxlint
npm test                    # the connector's privacy tests (see below)
```

`npm test` at the root runs `npm test --prefix connector`. **The app has no tests of its own; the connector's are the suite that matters** — they build a payload with the app's real `src/shareProjection.ts` and assert a hidden idea's text appears nowhere in it. A leak fails the build and blocks the deploy. If you add app-level tests, keep `npm test` running the connector ones too.

Working on the connector locally:

```bash
cd connector
cp .dev.vars.example .dev.vars        # then fill in; it is gitignored
npx wrangler d1 migrations apply bounty-stash --local
npm run dev                           # worker on http://localhost:8788
```

Point the app at it in Settings → claude connector, address `http://localhost:8788`. `ALLOWED_ORIGINS` must list `http://localhost:5210` or the browser blocks the push with a CORS error that looks like a token problem.

Node 22 (what CI uses). Requires `node:sqlite`, so the connector tests need Node 22+.

## Environment variables

Names only — **no value belongs in this repo**, which is public.

| Name | For | Where the value lives |
| --- | --- | --- |
| `BASE_PATH` | Build-time. Sub-path the app is served from (`/bounty/`). Unset = `/`, correct for local dev. | Set by `.github/workflows/deploy.yml` from the repo name. Never set by hand except to test a sub-path build. |
| `BOUNTY_MCP_TOKEN` | Worker secret. Claude reads and parks changes with it. | `wrangler secret put` in production; `connector/.dev.vars` locally; `connector/CREDENTIALS.txt` (gitignored) is the record. |
| `BOUNTY_PUSH_TOKEN` | Worker secret. Bounty pushes its projection and collects parked ops with it. | Same three places. |
| `ALLOWED_ORIGINS` | Worker var, not secret. Comma-separated origins allowed to call `/share` from a browser. | `connector/wrangler.toml` (committed) for production; `connector/.dev.vars` locally. |
| `CLOUDFLARE_API_TOKEN` | CI only. Lets the connector workflow deploy. | GitHub repo secret. |
| `CLOUDFLARE_ACCOUNT_ID` | CI only. | GitHub repo secret. |

The **app itself needs no secrets**. The GitHub gist token and sync passphrase are typed into Settings and kept in that device's `localStorage` under the `bounty.` prefix — they are per-device, never synced, and never in a file. See `.env.example` and `connector/.dev.vars.example`.

## The MCP connector

A Cloudflare Worker (`bounty-connector`) with a D1 database (`bounty-stash`). Claude connects to it as a custom connector in the Claude app.

**The address is deliberately not in this repo** — it embeds the Cloudflare subdomain, which also fronts other personal projects, and the repo is public. To get it on a new machine:

```bash
cd connector && npx wrangler deployments list     # prints the workers.dev url
```

or read `connector/CREDENTIALS.txt`, which is gitignored and must be copied across by hand. Shape: `https://bounty-connector.<your-workers-subdomain>.workers.dev`.

**Authentication — two tokens, two doors, neither opens the other:**

| Route | Token | Who uses it |
| --- | --- | --- |
| `POST /mcp` with `Authorization: Bearer <…>`, or `POST /mcp/<token>` | `BOUNTY_MCP_TOKEN` | Claude. The path form exists for clients that cannot send headers — treat that url like a password. |
| `/share`, `/share/enable`, `/share/ops` — header only | `BOUNTY_PUSH_TOKEN` | Bounty, from Settings. |

Everything else is a plain `404`, including a wrong token, a token under 32 characters, and the case where both secrets are set to the same value. That silence is deliberate: the routes are invisible to probing. **A crossed token looks exactly like a broken connector** — there is no error saying so.

Tools: `list_people`, `get_ideas` (reads) · `add_idea`, `edit_idea`, `set_bought`, `delete_idea` (writes). See `connector/README.md`.

## The model
- **Person** — a name, free-text notes, and a manual `order`. Lightweight containers, ~10 of them, a few heavily trafficked.
- **Idea** — a title, and *everything else optional*: notes, links, price. Capture must never require details.
- **Sub-ideas** — `parentId` nests candidates under a category ("wireless headphones" → three specific pairs). **One level only**; a sub-idea's detail page has no versions card.
- **`bought`** is the only status. Bought ideas drop into the collapsed history under their person. Marking a sub-idea bought does **not** bought its parent — the category stays live until you say otherwise.
- **`hidden`** keeps one idea back from the Claude connector. It is *not* a read-time filter: `shareProjection.ts` drops it before the request is built, so there is no row on the server to leak. Hiding a category hides its candidates whatever their own flag says, and hiding something already shared removes it on the next push, because a push replaces the whole mirror. The flag itself syncs, so hiding on one device hides everywhere before another can push. Default is shared — the toggle is opt-out, per idea.
- **`viaClaude`** marks an idea the connector added, shown as `✦`.
- Every record carries `createdAt`, `updatedAt` and an optional `deleted` tombstone. Deletes are **soft** — the record stays so the deletion syncs, which also means a mistaken delete is recoverable.
- Live counts on the home screen count **every** live idea for a person, candidates included.
- A category has no price of its own, so its row shows the **range across its live candidates** (`$249–328`, `.meta.price.rolled`), a shade dimmer than a real price.
- **One-field capture.** `parseCapture()` (`src/capture.ts`) lifts a pasted link and a currency-marked amount out of what you typed — `sony xm5 https://… $328` files all three. A bare number stays in the title (`200 piece puzzle`); only `$`/`£`/`€`/`¥` amounts count. The flash reports what was lifted, so it is never silent. Same helper backs the person page's add field.

## Where things live
- `src/db.ts` — schema, cascade helpers, link normalising
- `src/sync.ts` — gist sync + auto-sync hooks. **Bounty's own gist** (`bounty-data.enc.json`) — never shared storage with Anchor or Helm. A device with no gist ID calls `findGist()` to adopt the existing one before creating a new one. Only data syncs — token/passphrase/gist id are per-device and never ride in the blob
- `src/crypto.ts` — AES-256-GCM + PBKDF2, identical to Anchor's
- `src/shareProjection.ts` — the allowlist of what the connector may see (pure, no runtime imports)
- `src/share.ts` sends it · `src/ops.ts` applies what Claude parked
- `src/pages/` — Home (capture + people + search), PersonPage, IdeaPage, Settings
- `src/components/` — EditableText, EditableNotes, ConfirmDelete, IdeaRow, LinkGlyph, EyeGlyph
- `connector/` — Worker + D1 (see its README)
- `docs/` — Helm design language (the shared system), Bounty's own brief, and `decisions.md`
- `.claude/launch.json` — dev-server config, so the preview tooling works on any machine

## Connector rules
- Bounty's data never leaves the device readable except through this one path, and only what `shareProjection.ts` names. Build the payload field by field; **never spread a record into it** — a field added to `Idea` later must be opted in deliberately.
- Claude's four writes change nothing on the server: each parks an op that Bounty applies on open, re-checking it against local state (`src/ops.ts`). An op aimed at a hidden, deleted or unknown target is dropped on the device. Claude cannot create people.
- Ops are applied then cleared, so redelivery is possible — `src/ops.ts` keeps a ledger of applied op ids and `drainOps()` holds an in-flight guard.
- Order matters on open: **gist sync first, then the connector exchange**, so a hide made on another device is local before this one pushes.
- Never add logging to `connector/`: urls can carry the token and payloads carry the stash. `[observability] enabled = false` must stay false.
- Keep the Settings privacy copy honest as features land. It already had to change once.

## Conventions
- **Design language is Helm** (see `docs/helm-design-language.md`); Bounty's palette is "ember" (chocolate-coffee neutrals + muted copper) — deliberately distinct from Helm's green/mint and Anchor's indigo/brass. Mono micro-labels, hairlines, glyphs not icons, lowercase microcopy, inline 2-step confirms, no modals/toasts.
- **Lists navigate, detail pages edit.** Tapping a title in a list opens it; tap-to-edit lives on the detail page. Never both on one element.
- **n=1: optimise for efficiency, not for legibility to a stranger.** No explanatory microcopy teaching the user what a feature does. Empty states are one short fragment.
- **No bottom nav** — one section, a three-level drill-down. `--nav-h: 0px`. Navigation is the wordmark (home), `←` crumbs, and `⚙`.
- The wordmark word links home; the `▾` beside it opens the AppSwitcher (`label=""` renders the trigger as caret-only).
- Price is **free text**, not a number — "$40-ish" and "£25" both have to capture. Stored verbatim; `displayPrice()` adds a `$` to a bare amount at render time only, so `£25` and `free` pass through untouched.
- Glyphs: `◇/◆` bought · `⌕` search · `＋` add · `×` remove · `↑↓` reorder · `▾` collapse · `⚙` settings · `↻` sync · `✦` added by claude. Two marks are inline hairline SVGs rather than codepoints, because no emoji inherits `currentColor` and would sit dead-grey while the row lights up: `LinkGlyph.tsx` and `EyeGlyph.tsx` (open = visible to Claude, struck = held back).

## Deploy and hosting

**The app** → GitHub Pages at `https://wtnelson1.github.io/bounty/`. Push to `main` runs `.github/workflows/deploy.yml`, which sets `BASE_PATH` from the repo name. Pages source is "GitHub Actions". The workflow waits for the uploaded artifact to be listable before deploying — see the gotcha about the race; it needs `actions: read`.

**The connector** → Cloudflare Workers. Push to `main` touching `connector/**`, `src/shareProjection.ts` or `src/db.ts` runs `.github/workflows/connector.yml`: typecheck, privacy tests, D1 migrations, deploy, then an unauthenticated probe that must come back `404`. Needs repo secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.

By hand, from a machine with `wrangler` logged in: `npm run deploy --prefix connector` (typecheck → test → migrate → deploy).

Rotating a token (`npx wrangler secret put BOUNTY_MCP_TOKEN`) takes effect immediately and locks out the old value; the deploy workflow never touches secrets, so a deploy keeps them.

Check either: `gh run list --limit 3`.

## Gotchas and dead ends

Things that cost real time. Don't rediscover them.

- **Enabling GitHub Pages.** The first two deploys failed with `Create Pages site failed. Error: Resource not accessible by integration`. The repo being private was *not* the cause — the Actions token simply could not create the Pages site. Fixed out of band with `gh api -X POST repos/WTNelson1/bounty/pages -f build_type=workflow`. Already done; only relevant if Pages is ever recreated.
- **Ops replay duplicates everything.** Ops are cleared only *after* they apply, so a reload mid-drain replays them — and React StrictMode's dev double-mount alone was enough to add every idea twice. Hence the ledger in `src/ops.ts` and the in-flight guard in `drainOps()`. Don't remove either. One edge remains: two devices draining the same instant can both apply an op. Documented, accepted; the cost is one duplicate row.
- **`useLiveQuery(...) ?? []` defeats every `useMemo`** below it — a new array each render. Keep the raw result in the deps and default inside the memo.
- **Emoji cannot inherit `currentColor`.** This killed 🔗 and 👁. Greyscaling tames the colour but leaves the glyph grey while its row goes copper. That is why two marks are drawn SVGs — and the reason is that, not legibility.
- **Bare domains need a scheme.** `amazon.com/dp/x` stored raw makes `<a href>` resolve relative to the app. Everything goes through `normaliseUrl()`.
- **The gist-forking bug.** A device with no gist id used to create its own, and two devices drifted apart silently. Anchor has three orphaned gists from exactly this. `findGist()` adopts the existing one first. **Anchor still has this bug** — if you touch its sync, backport it.
- **macOS Secure Input.** A focused password field in a hidden window can hold Secure Event Input system-wide, eating other apps' keystrokes. `SettingInput` blurs on `visibilitychange`, `pagehide` and window `blur`. The investigation that found this also ruled out a native cause: these apps are Safari web apps with no executable, and nothing in the tree calls the AppKit APIs.
- **Don't put `enable` inside the `/share` PUT.** It was a shortcut that defeated the `409` telling a device sharing had been wiped elsewhere. Enabling is its own explicit call.
- **A crossed token is silent.** Both tokens are 48 hex characters and the worker 404s a wrong one with no message. If the connector "doesn't work", check you haven't swapped them before anything else.
- **The Pages deploy fails at random, and the cause is a race.** `upload-pages-artifact` finalizes the artifact in blob storage *before* the Actions artifact index catches up. `deploy-pages` queries that index once, and on a miss dies with `No artifacts named "github-pages" were found`. The upload step is green when this happens and the log even prints the artifact id, which makes it read like a broken build — it isn't. **Bumping the action versions does not fix it** (v3→v5 was tried on 2026-12-16; the one green run afterwards was luck). The fix is the "Wait for the artifact to be listable" step in `deploy.yml`, which polls the artifacts API until it appears. Don't remove it, and don't trust a single green run as proof that something here is fixed — this failure is intermittent by nature, so re-run a suspect workflow before believing either result.
- **This repo is public, so its Actions logs are public.** `npx wrangler deploy` prints the worker's `workers.dev` url, which would publish the one thing deliberately kept out of the repo — and a log, like history, can't be retracted. Every wrangler invocation in `connector.yml` is piped through a `redact` function and the real url is kept in a file that is never echoed. A bare `npx wrangler deploy` added to CI undoes that silently.
- **The connector's CI job needs the *app's* dependencies too.** Its typecheck and tests import `src/shareProjection.ts`, whose types come from `src/db.ts`, which imports `dexie`. Install only `connector/` and `tsc` dies with `Cannot find module 'dexie'` before any test runs. This cannot be reproduced on a working machine — the app's `node_modules` is already there — so it only showed up in CI. `connector.yml` runs `npm ci` at the root *and* in `connector/`.
- **D1 migrations re-run on every push, and that is safe** *because* wrangler records what it has applied in a `d1_migrations` table in the database itself. The re-run is a genuine no-op, verified against the live database. Two consequences: **editing an existing migration file does nothing in production** — it stays marked applied, so your change ships to fresh local databases and never to the live one; always add `0002_…`. And a destructive migration would auto-apply to live data with no human gate, so anything beyond an additive `CREATE TABLE` wants a hand-run with a backup rather than a push.
