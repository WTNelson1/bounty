-- The only Bounty data that exists outside the user's devices in readable form.
-- It is a mirror of src/shareProjection.ts and nothing else: an idea the user
-- marked hidden is never sent here, so there is no row to leak and no flag to
-- get wrong. Every push replaces the whole mirror, which is what makes hiding
-- an idea after the fact remove it from here.

-- One row while sharing is on; no row means sharing is off.
CREATE TABLE share_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_updated INTEGER          -- ms epoch of the last accepted push
);

CREATE TABLE people (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  notes TEXT,
  sort_order INTEGER NOT NULL
);

CREATE TABLE ideas (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL,
  parent_id TEXT,               -- the category this is a candidate for
  title TEXT NOT NULL,
  notes TEXT,
  links TEXT NOT NULL,          -- JSON array of strings
  price TEXT,                   -- free text: "$40-ish", "£25", "free"
  bought INTEGER NOT NULL DEFAULT 0 CHECK (bought IN (0, 1)),
  bought_at INTEGER
);
CREATE INDEX ideas_person ON ideas (person_id);
CREATE INDEX ideas_parent ON ideas (parent_id);

-- Changes Claude asked for, waiting for Bounty to open. The only table Claude
-- can write to. Rows are deleted once Bounty has applied them, so an op lives
-- here for hours, not forever.
CREATE TABLE ops (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('add', 'edit', 'bought', 'delete')),
  target_id TEXT,               -- the idea acted on, for edit/bought/delete
  person_id TEXT,               -- for add
  parent_id TEXT,               -- for add
  title TEXT,
  notes TEXT,
  links TEXT NOT NULL DEFAULT '[]',
  price TEXT,
  bought INTEGER CHECK (bought IN (0, 1)),
  added_at INTEGER NOT NULL
);
