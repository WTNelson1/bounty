# Decisions

Why things are the way they are. Newest first. Dates are the day the decision
landed in the repo, taken from git history.

---

## 2026-12-16 — CI logs are treated as public, and the Pages race is waited out

Two things surfaced while making the project deploy from CI rather than from
this laptop, both found by running the workflows rather than reading them.

**Wrangler output is redacted in CI.** The repo is public, so its Actions logs
are public, and `npx wrangler deploy` prints the worker's `workers.dev` url on
every deploy. That would have published, permanently and retroactively, the one
thing the decision below deliberately keeps out of the repo. Every wrangler call
in `connector.yml` now pipes through a `redact` function, and the url the probe
needs is written to a file in `$RUNNER_TEMP` that is never echoed.

**Considered and rejected:** putting the url in a GitHub Actions secret so
GitHub would mask it automatically. Cleaner in principle, but it makes the
workflow depend on a secret that has to be recreated on every fork or restore,
to hide something that is not a credential. Reading it out of the deploy's own
output keeps the workflow self-contained.

**The Pages deploy's intermittent failure is a race, not a version problem.**
`upload-pages-artifact` finalizes the artifact in blob storage before the
Actions artifact index catches up; `deploy-pages` asks the index once, 0.5s
later, and on a miss fails with `No artifacts named "github-pages" were found`.
Bumping both actions from v3 to v5 was tried first and did **not** fix it — the
green run that followed was luck, and the next dispatch failed identically on
the same commit. `deploy.yml` now polls the artifacts API until the artifact is
listable (up to 60s) before deploying, which required adding `actions: read`.

The wider lesson, written down because it was nearly missed: **a single green
run is not evidence for an intermittent failure.** Re-run before concluding.

## 2026-12-16 — Applying D1 migrations on every push is left as it is

**Decision.** `connector.yml` runs `wrangler d1 migrations apply --remote` on
every deploy, unguarded, and that stays.

**Why it is safe.** Wrangler records applied migrations in a `d1_migrations`
table inside the database, so the command is a no-op once a migration has run —
confirmed against the live database, which reports `No migrations to apply!`
with `0001` already recorded. The step also runs *after* typecheck and the
privacy tests, so a migration cannot reach live data from a build that fails
them.

**What is not safe, and is documented instead of fixed:** editing an existing
migration file in place. It stays marked applied, so the edit reaches fresh
local databases and never production — a silent divergence. New migrations get
a new number. And a future destructive migration would auto-apply to live data
with no human gate; that wants a hand-run with a backup, not a push. Both are
in `CLAUDE.md` under Gotchas. Adding machinery for a hazard that does not exist
yet would be guessing at the shape of it.

## 2026-12-16 — The connector's address stays out of this repo

**Decision.** `CLAUDE.md` documents the worker name, the auth scheme and the
variable names, but not the url. A new machine gets it from
`npx wrangler deployments list` or from `connector/CREDENTIALS.txt`, which is
gitignored and copied across by hand.

**Why.** The repo is public. The url embeds the Cloudflare workers subdomain,
which also fronts other personal projects, so publishing it links them together
permanently in git history and hands anyone a live endpoint to probe. It is not
a credential — it 404s without a token — but there is no upside to publishing
it, and git history is not retractable.

**Considered and rejected:** flipping the repo private so the url could go in
freely. GitHub Pages on a private repo needs a paid plan, and that would have
taken the live app offline.

## 2026-12-16 — `npm test` at the root runs the connector's tests

The app has no tests of its own. Rather than leave `npm test` undefined on a
fresh clone, the root script delegates to the connector's suite — the one that
actually guards something, since it asserts a hidden idea never reaches the
payload. A missing `npm test` on a new machine reads as "no tests exist";
this reads as "here is the suite that matters".

## 2026-12-16 — The connector deploys from CI too

`.github/workflows/connector.yml` runs typecheck, the privacy tests, D1
migrations and `wrangler deploy` when `connector/**` or the files its tests
import change. Previously the connector only shipped from a laptop with
`wrangler` logged in, which is exactly the thing that stops the project being
portable. The workflow ends by probing `/mcp` unauthenticated and failing
unless it gets a `404`.

Secrets are deliberately out of scope for CI: `wrangler secret put` stays a
manual act, and a deploy preserves existing secrets.

---

## 2026-12-14 — Claude gets full read/write, not add-only

**Decision.** Six tools: `list_people`, `get_ideas`, `add_idea`, `edit_idea`,
`set_bought`, `delete_idea`.

**Why.** Offered add-only (safest, matching Anchor's connector), add + mark
bought, or full read/write. He chose full read/write after being told plainly
that a misunderstanding can destroy real entries and the app has no undo.

**What makes that survivable:** deletes are soft. The tombstone already existed
for sync, so a bad delete leaves the record in place and recoverable rather
than gone.

## 2026-12-14 — Writes are parked, not applied

**Decision.** Claude's writes change nothing on the server. Each parks an op in
a `ops` table; Bounty drains it on next open and re-checks it against local
state before it lands.

**Why.** The alternative was giving the Worker the gist token and passphrase so
it could write directly, making changes appear without opening the app. That
would put the entire stash in plaintext on Cloudflare and defeat the
end-to-end encryption. The cost of parking is a delay, which is close to free:
the only moment the list is needed is when the app is open.

Same pattern as Anchor's `add_therapy_session`, which was the model for this.

## 2026-12-14 — A per-idea `hidden` flag, dropped at projection time

**Decision.** Any idea can be marked hidden. Hidden ideas are excluded by
`src/shareProjection.ts` *before the request is built* — never filtered at read
time. Hiding a category cascades to its candidates regardless of their own
flag. Default is shared; the toggle is opt-out.

**Why.** He wanted Claude to have the whole stash so it could check for
duplicates, except one gift kept as several options that he did not want
exposed. Filtering at read time would still put the row in a database on
Cloudflare; what cannot be stored cannot leak.

**Consequences that fall out of this:** because each push replaces the whole
mirror rather than merging, hiding something already shared removes it on the
next send with no special code path. And because the flag rides on the record,
it syncs — so hiding on one device hides everywhere before another device can
push. Both were verified against a real database, not just unit tests.

The connector's tests build a payload with the real projection file and assert
the hidden idea's text appears nowhere in it, so a regression blocks the deploy.

## 2026-12-14 — Claude's additions land straight in the list

**Decision.** No approval queue. An idea Claude adds appears as a normal idea
under that person, marked `✦`.

**Why.** A holding pen means a second step on every single add, against an app
whose whole premise is two-tap capture. The main failure it would catch —
filing under the wrong person — is designed out instead: Claude cannot create
people, and an unknown or ambiguous name is refused with the roster rather than
guessed at.

## 2026-12-14 — An op ledger and an in-flight guard

**Decision.** `src/ops.ts` records the ids of ops it has applied; `drainOps()`
holds a module-level in-flight promise.

**Why.** Found in testing, not in review: the first end-to-end run added "belay
glasses" twice. Ops are cleared only after they apply, so anything that replays
a drain duplicates everything — and React StrictMode's dev double-mount was
enough on its own.

**Rejected:** claiming ops by deleting them *before* applying. That trades a
duplicate for a silent loss, and a lost gift idea is worse than a duplicate row
you delete with one tap.

**Accepted edge:** two devices draining at the same instant can both apply an
op, since the ledger is per-device. Documented in the connector README rather
than solved with a shared lock.

## 2026-12-14 — The eye is a drawn SVG

Same reasoning as the chain link four months earlier: 👁 is an emoji and cannot
inherit `currentColor`, so it would sit grey while its row goes copper. Two
drawn marks is the whole exception list; the no-icon-library rule stands.

Related: `✦` marks a Claude-added idea, matching Anchor's use of it. Bounty
still has no AI *in the app* — nothing is generated or suggested, and it makes
no model calls. The `✦` is provenance, not a feature.

## 2026-12-14 — The Settings privacy copy has to track reality

It read "nothing leaves the device except through your own encrypted gist. no
ai, no analytics, no sharing." The connector made that false. It now names both
paths and what the connector is not given, and changes with `shareOn()`.

Any feature that moves data has to update this line. It is the only place the
app makes a promise to its user.

---

## 2026-08-21 — Adopt an existing gist instead of forking one

A device with no gist id used to create its own, so two devices drifted apart
silently. Anchor has three orphaned gists from exactly this. `findGist()` now
looks for the existing one first.

**Anchor still has this bug.** It was offered and not yet done.

## 2026-08-21 — No experiences-vs-products distinction

Recommended against twice, the second time with his real list as evidence: 8 of
88 items were experiences, concentrated in two people, and obvious from their
titles. A type axis would be a field to fill on every capture to solve a
problem reading the title already solves. Revisit only if he wants to filter or
count by kind.

## 2026-08-21 — Price is free text, not a number

"$40-ish", "£25" and "free" all have to capture. A number field would reject
the most common thing he actually knows. `displayPrice()` adds a `$` to a bare
amount at render time only, so stored values stay verbatim.

## 2026-08-21 — One level of nesting, not arbitrary depth

A category holds candidates; a candidate holds nothing. His real list had one
three-level case (a book series → a game → three options), resolved by
promoting the middle level. Nesting under a candidate attaches to its category
instead, enforced on both the server and the device.

## 2026-08-17 — Ember palette, and the suite's shape

Two swatch options were shown as a realistic screen rather than chips; he chose
"A · ember" — chocolate-coffee neutrals and a muted copper, deliberately
distinct from Helm's green/mint and Anchor's indigo/brass.

Flagged at the time: the suite's shared salmon danger colour sits close to a
copper accent. The mitigation is a rule in the design brief — never put an
accent-coloured control next to a danger control at rest.

Bounty consumes `@personal-os/kit` rather than reimplementing its CSS,
background or AppSwitcher, pinned to a commit so the shared kit can move
without breaking this app.
