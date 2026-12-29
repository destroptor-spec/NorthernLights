/**
 * The schema migrations after the baseline (database/migrations.ts explains
 * the ledger). Add a schema change here as the next number, with plain SQL;
 * never edit or renumber one that has shipped. Set `breaksOlderApps` when an
 * older Aurora can no longer run against the result (a dropped or renamed
 * column, a changed meaning); adding tables, columns or indexes doesn't.
 */
import type { Migration } from './migrations';

export const NUMBERED_MIGRATIONS: Migration[] = [
  {
    id: 2,
    name: 'record labels',
    sql: `
      -- Record labels (docs/record-labels.md). Version 6: every value of the
      -- label tag as tagged (tracks.label keeps the first); NULL until the
      -- file is read again, '{}' for none. label_credits_from: the values the
      -- track's credits were built from, label_credits_version: by which
      -- rules (services/labelCatalogue.service.ts rebuilds them when either
      -- differs).
      ALTER TABLE tracks ADD COLUMN IF NOT EXISTS labels TEXT[];
      ALTER TABLE tracks ADD COLUMN IF NOT EXISTS label_credits_from TEXT[];
      ALTER TABLE tracks ADD COLUMN IF NOT EXISTS label_credits_version SMALLINT;
      -- A label: every spelling with one match key (shared/labelCredits.ts)
      -- is one label; name is the spelling on most releases.
      CREATE TABLE IF NOT EXISTS labels (
        id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name       TEXT NOT NULL,
        match_key  TEXT NOT NULL UNIQUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      -- Calls on a label name that override the rules: a publisher after
      -- all, a label after all, or one label merged into another. Keyed by
      -- match key, so they hold across rescans. Written by review (and
      -- MusicBrainz merges) in later steps.
      CREATE TABLE IF NOT EXISTS label_name_decisions (
        match_key  TEXT PRIMARY KEY,
        outcome    TEXT NOT NULL CHECK (outcome IN ('label', 'publisher', 'no-label')),
        label_id   UUID REFERENCES labels(id) ON DELETE SET NULL,
        source     TEXT NOT NULL CHECK (source IN ('review', 'musicbrainz')),
        decided_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CHECK (label_id IS NULL OR outcome = 'label')
      );
      -- What each of a track's label values holds: every piece kept, with
      -- what it is and the rule that said so. Only outcome 'label' counts
      -- towards a label's catalogue. Keyed by track id, so moves keep it.
      CREATE TABLE IF NOT EXISTS track_label_credits (
        track_id       TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        position       SMALLINT NOT NULL,
        raw            TEXT NOT NULL,
        part           TEXT NOT NULL,
        outcome        TEXT NOT NULL CHECK (outcome IN ('label', 'publisher', 'no-label')),
        rule           TEXT NOT NULL,
        label_id       UUID REFERENCES labels(id),
        catalog_number TEXT,
        PRIMARY KEY (track_id, position),
        CHECK ((outcome = 'label') = (label_id IS NOT NULL))
      );
      CREATE INDEX IF NOT EXISTS track_label_credits_label_idx ON track_label_credits (label_id, track_id) WHERE label_id IS NOT NULL;
    `,
  },
  {
    id: 3,
    name: 'label identity',
    sql: `
      -- A label's MusicBrainz id and what the providers say about it
      -- (docs/record-labels.md, section 2). mbid_source: 'release' (an owned
      -- release names it), 'search' (one exact hit) or 'review'.
      -- mbid_checked_at: the last lookup, found or not. The rest is read
      -- when the label's page opens and kept 90 days (info_read_at,
      -- logo_read_at); NULL until then.
      ALTER TABLE labels ADD COLUMN IF NOT EXISTS mbid UUID;
      ALTER TABLE labels ADD COLUMN IF NOT EXISTS mbid_source TEXT CHECK (mbid_source IN ('release', 'search', 'review'));
      ALTER TABLE labels ADD COLUMN IF NOT EXISTS mbid_checked_at TIMESTAMPTZ;
      ALTER TABLE labels ADD COLUMN IF NOT EXISTS mb_type TEXT;
      ALTER TABLE labels ADD COLUMN IF NOT EXISTS area TEXT;
      ALTER TABLE labels ADD COLUMN IF NOT EXISTS begin_date TEXT;
      ALTER TABLE labels ADD COLUMN IF NOT EXISTS end_date TEXT;
      ALTER TABLE labels ADD COLUMN IF NOT EXISTS label_code INTEGER;
      ALTER TABLE labels ADD COLUMN IF NOT EXISTS wikidata_id TEXT;
      -- [{url, type}] from MusicBrainz; {text, source, url} for the description.
      ALTER TABLE labels ADD COLUMN IF NOT EXISTS links JSONB;
      ALTER TABLE labels ADD COLUMN IF NOT EXISTS description JSONB;
      ALTER TABLE labels ADD COLUMN IF NOT EXISTS info_read_at TIMESTAMPTZ;
      -- {url, provider, sourceId, monochrome, width, height}, or NULL for none.
      ALTER TABLE labels ADD COLUMN IF NOT EXISTS logo JSONB;
      ALTER TABLE labels ADD COLUMN IF NOT EXISTS logo_read_at TIMESTAMPTZ;
      CREATE INDEX IF NOT EXISTS labels_mbid_idx ON labels (mbid) WHERE mbid IS NOT NULL;
      -- MusicBrainz's relations of a label: owners and owned labels
      -- (ownership, imprints), renames, founders, personal labels and
      -- recording contracts. Targets by MBID, matched to library labels and
      -- artists when read. Staff positions are left out.
      CREATE TABLE IF NOT EXISTS label_relations (
        label_id    UUID NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
        kind        TEXT NOT NULL CHECK (kind IN ('owns', 'owned-by', 'renamed-to', 'renamed-from', 'founder', 'personal-label-of', 'contract')),
        target_mbid UUID NOT NULL,
        target_name TEXT NOT NULL,
        begin_date  TEXT,
        end_date    TEXT,
        PRIMARY KEY (label_id, kind, target_mbid)
      );
    `,
  },
  {
    id: 4,
    name: 'artist labels',
    sql: `
      -- An artist's labels as the providers know them (docs/record-labels.md,
      -- section 4): MusicBrainz's artist label relations (founder, personal
      -- label, recording contract) and Wikidata's record label (P264, kind
      -- 'signed'). Labels by MBID, matched to library labels when read; the
      -- labels of the artist's own releases come from the files and aren't
      -- stored. A Wikidata label with several MBIDs has a row for each.
      CREATE TABLE IF NOT EXISTS artist_labels (
        artist_id  UUID NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
        source     TEXT NOT NULL CHECK (source IN ('musicbrainz', 'wikidata')),
        kind       TEXT NOT NULL CHECK (kind IN ('founder', 'personal', 'contract', 'signed')),
        label_mbid UUID NOT NULL,
        label_name TEXT NOT NULL,
        begin_date TEXT,
        end_date   TEXT,
        PRIMARY KEY (artist_id, source, kind, label_mbid)
      );
      CREATE INDEX IF NOT EXISTS artist_labels_label_idx ON artist_labels (label_mbid);
      -- When each source was last read for the artist; NULL until then.
      ALTER TABLE artists ADD COLUMN IF NOT EXISTS labels_mb_read_at TIMESTAMPTZ;
      ALTER TABLE artists ADD COLUMN IF NOT EXISTS labels_wikidata_read_at TIMESTAMPTZ;
    `,
  },
  {
    id: 5,
    name: 'label review',
    sql: `
      -- Reviewing labels (docs/record-labels.md, step 6). A name decision
      -- can split a name into several labels ("Columbia,Legacy" → Columbia
      -- and Legacy): parts, applied by the label sync like the other calls.
      ALTER TABLE label_name_decisions ADD COLUMN IF NOT EXISTS parts TEXT[];
      ALTER TABLE label_name_decisions ADD CONSTRAINT label_name_decisions_parts_check
        CHECK (parts IS NULL OR (outcome = 'label' AND label_id IS NULL AND cardinality(parts) >= 2));
      -- The label MusicBrainz lists one of this label's releases under, when
      -- its name differs from the files' ("Atlantic Records UK" in the files,
      -- Atlantic on MusicBrainz): {mbid, name, releaseMbid}. Never applied on
      -- its own; review asks whether they are one label.
      ALTER TABLE labels ADD COLUMN IF NOT EXISTS mb_suggestion JSONB;
      -- Every review answer: what it changed (the name decisions before and
      -- after, a MusicBrainz id given), so it can be undone for 30 days, and
      -- so a question answered is not asked again.
      CREATE TABLE IF NOT EXISTS label_review_decisions (
        id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        entry_key  TEXT NOT NULL,
        kind       TEXT NOT NULL,
        decision   TEXT NOT NULL,
        signature  TEXT NOT NULL,
        names      TEXT[] NOT NULL,
        changes    JSONB NOT NULL DEFAULT '{}'::jsonb,
        decided_by UUID REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS label_review_decisions_key_idx ON label_review_decisions (entry_key);
    `,
  },
  {
    id: 6,
    name: 'artist popularity',
    sql: `
      -- ListenBrainz's counts for whole artists (all users), kept 30 days
      -- like recording_popularity: the audience a track's listeners are a
      -- share of in "Popular in your library" (shared/popularity.ts).
      CREATE TABLE IF NOT EXISTS artist_popularity (
        artist_mbid TEXT PRIMARY KEY,
        listens     BIGINT,
        listeners   INTEGER,
        fetched_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `,
  },
  {
    id: 7,
    name: 'artist collaborations',
    sql: `
      -- A collaboration ("Macklemore & Ryan Lewis") is an artist of its own
      -- whose members are artists too: its releases also show on each
      -- member's page (database/artistCollabs.ts). Linked by the review
      -- (source 'review') or by MusicBrainz's collaboration relation when
      -- every member is in the library ('musicbrainz').
      CREATE TABLE IF NOT EXISTS artist_collab_members (
        collab_id  UUID NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
        member_id  UUID NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
        position   SMALLINT NOT NULL DEFAULT 0,
        source     TEXT NOT NULL CHECK (source IN ('review', 'musicbrainz')),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (collab_id, member_id),
        CHECK (collab_id <> member_id)
      );
      CREATE INDEX IF NOT EXISTS artist_collab_members_member_idx ON artist_collab_members (member_id);
      -- The review's answer "Collaboration of A and B".
      ALTER TABLE artist_duplicate_reviews DROP CONSTRAINT IF EXISTS artist_duplicate_reviews_decision_check;
      ALTER TABLE artist_duplicate_reviews ADD CONSTRAINT artist_duplicate_reviews_decision_check
        CHECK (decision IN ('dismissed', 'merged', 'kept', 'split', 'collab'));
    `,
  },
  {
    id: 8,
    name: 'library folder names',
    sql: `
      -- The name the admin gives a mapped folder (Settings → Library). NULL
      -- shows the folder's own name, the path's last part.
      ALTER TABLE directories ADD COLUMN IF NOT EXISTS name TEXT;
    `,
  },
  {
    id: 9,
    name: 'track waveforms',
    sql: `
      -- The player bar's waveform (services/waveform.service.ts), one byte a
      -- point. A row without peaks: that file can't be read, don't try again
      -- until it changes (file_mtime) or the version does.
      CREATE TABLE IF NOT EXISTS track_waveforms (
        track_id   TEXT PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
        peaks      BYTEA,
        levels     BYTEA,
        file_mtime BIGINT,
        version    SMALLINT NOT NULL,
        made_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `,
  },
];

/** The baseline's number (database/index.ts runs it as migration 1). */
export const BASELINE_MIGRATION_ID = 1;

/** The newest schema migration this build knows: what an import compares an export's schema with. */
export const KNOWN_SCHEMA_VERSION = BASELINE_MIGRATION_ID + NUMBERED_MIGRATIONS.length;
