// Record labels as the files tag them (docs/record-labels.md, section 1).
//
// Every label value a file carries is kept. A value can hold several labels
// (co-releases joined by ";", "/", " - ", BOM or NUL characters, or run
// together with no separator at all when a tagger dropped the NULs:
// "Interscope RecordsCherrytree Records"), a publisher credit
// ("… obo itself and Negin Songs (BMI)", "Kobalt Music Services Ltd."), a ℗
// line ("℗ 2010 disco:wax") or a placeholder for no label ("[no label]",
// "Self-released"). parseLabelCredits turns the values into credits: each piece
// with what it is and the rule that decided it, so nothing from the file is
// lost and every call can be reviewed. Pure, no providers: labels work from the
// files alone.

/** Bump when the rules below change: every track's credits are rebuilt once. */
export const LABEL_PARSER_VERSION = 1;

export type LabelCreditOutcome = 'label' | 'publisher' | 'no-label';

export type LabelCreditRule =
  /** The value as tagged, one label. */
  | 'tag'
  /** One of several labels in a value. */
  | 'split'
  /** A label whose name looks like two run together ("Universal MotownIsland Records Group"): kept whole, for review. */
  | 'unsure-split'
  /** A publisher credit naming a performing-rights society, "obo" or "administered by": the whole value. */
  | 'rights-society'
  /** A piece naming a publisher (publishing, Chappell, Sony/ATV, Kobalt Music Services …). */
  | 'publisher-name'
  /** A placeholder for no label. */
  | 'no-label';

export interface LabelCredit {
  /** The tag value as the file has it. */
  raw: string;
  /** The piece of it this credit is about (the whole value unless it was split). */
  part: string;
  outcome: LabelCreditOutcome;
  rule: LabelCreditRule;
}

// MusicBrainz's placeholders for "no label", the blanks taggers write, and
// Discogs' "Not On Label (X Self-released)".
const NO_LABEL = new Set(['[no label]', '[none]', 'none', 'n/a', '-', 'unknown', 'no label', 'self-released', 'self released', 'selfreleased']);

/** A placeholder for no label rather than a label. */
export function isNoLabelValue(value: string): boolean {
  const text = value.trim().toLowerCase();
  return NO_LABEL.has(text) || /^not on label\b/.test(text);
}

// A performing-rights society in brackets marks a publisher credit
// ("Negin Songs (BMI)"), as do "obo" (on behalf of) and "administered by".
const RIGHTS_SOCIETY = /\((?:BMI|ASCAP|SESAC|GMR|PRS|SOCAN|GEMA|SACEM|KODA|STIM|APRA|AMCOS|TONO|TEOSTO|JASRAC|IMRO|BUMA|SABAM|SUISA|AKM|SIAE|SGAE|ZAIKS)\)/i;
const PUBLISHER_CREDIT = [RIGHTS_SOCIETY, /\bobo\b/i, /\badmin(?:istered)?\s+by\b/i];

// Names of publishers, not labels. Distributors and record clubs
// ("Universal Music A/S", "BMG Direct Marketing, Inc.") are labels in the
// files and stay.
const PUBLISHER_NAME = [
  /\bpublishing\b/i,
  /\bcopyright control\b/i,
  /\bchappell\b/i,
  /\bsony\s*\/?\s*atv\b/i,
  /\bemi blackwood\b/i,
  /\bkobalt music (?:publishing|services)\b/i,
  /\bsentric music\b/i,
  /^songs of\b/i,
];

// A ℗ / © line's symbol and year in front of the label ("℗ 2010 disco:wax").
const RIGHTS_PREFIX = /^(?:℗|©|\((?:p|c)\))\s*(?:(?:1[89]|20)\d{2}\b\s*)?/i;

// The words a label's name ends in, for telling run-together names apart and
// for " - " lists of labels.
const GLUED_AFTER = /(Records|Recordings|Entertainment|Group|Corporation|Inc\.|LLC|Ltd\.)(?=[A-Z0-9])/g;
const GLUED_LOWER = /(?<=\s(?:Records|Recordings))(?=[a-z])/g;
const LABEL_ENDING = /\b(?:Records|Recordings|Rec\.?|Entertainment|Music|Group|Inc\.?|LLC|Ltd\.?|Label|Labels|Corporation|Corp\.?|Productions?)$/i;
// A lowercase run straight into a capitalised word: two names run together
// that no ending tells apart ("MotownIsland"). Short runs are names ("LaFace", "MuZik").
const RUN_TOGETHER = /[a-z]{3,}[A-Z][a-z]{3,}/;
// Single letters around a slash are one name ("Universal Music A/S"), as are
// the publishers written with one ("Sony/ATV", "Warner/Chappell").
const SLASH_IN_NAME = /\b([A-Za-z])\/([A-Za-z])\b|\b(Sony)\s*\/\s*(ATV)\b|\b(Warner)\s*\/\s*(Chappell)\b/gi;
const KEEP_SLASH = '\u0001';
const BREAK = '\u0002';

/**
 * The key two spellings of one label share: case, accents, punctuation and a
 * trailing Records / Recordings / Inc / LLC / Ltd / Limited aside
 * ("Columbia Records" → "columbia", "Mau5trap Recordings Ltd" → "mau5trap",
 * "Ultra Records, LLC" → "ultra"). Territory and company words stay: "Atlantic
 * Records UK" and "Warner Music" are other labels than "Atlantic" and "Warner".
 */
export function labelMatchKey(name: string): string {
  // Latin accents go; other scripts recompose (ジ stays ジ).
  const base = name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').normalize('NFC').toLowerCase()
    .replace(/[’'`´".,!?()[\]{}]/g, '')
    .replace(/[^\p{L}\p{N}&+]+/gu, ' ')
    .trim();
  let key = base;
  for (;;) {
    const next = key.replace(/\s+(?:records|recordings|inc|llc|ltd|limited)$/, '').trim();
    if (next === key) break;
    key = next;
  }
  return key || base;
}

const isPublisherCredit = (text: string) => PUBLISHER_CREDIT.some((pattern) => pattern.test(text));
const isPublisherName = (text: string) => PUBLISHER_NAME.some((pattern) => pattern.test(text));
const looksLikeLabel = (text: string, knownKeys?: ReadonlySet<string>) =>
  LABEL_ENDING.test(text) || !!knownKeys?.has(labelMatchKey(text));

/** The value without separator characters, quotes and a ℗ / © prefix. */
function cleanValue(value: string): string {
  return value.replace(/[\u0000\uFEFF]/g, ';').replace(/\s+/g, ' ').trim();
}

function cleanPart(part: string): string {
  return part.replace(RIGHTS_PREFIX, '').replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();
}

/** The labels a cleaned value holds, in order. */
function splitValue(value: string, knownKeys?: ReadonlySet<string>): string[] {
  const protectedValue = value.replace(SLASH_IN_NAME, (_match, ...groups: Array<string | undefined>) => {
    const [left, right] = groups.slice(0, 6).filter(Boolean) as string[];
    return `${left}${KEEP_SLASH}${right}`;
  });
  const pieces = protectedValue
    .split(/\s*[;/]\s*/)
    .flatMap((piece) => piece.replace(GLUED_AFTER, `$1${BREAK}`).replace(GLUED_LOWER, BREAK).split(BREAK))
    .flatMap((piece) => {
      const dashed = piece.split(/\s+[-–—]\s+/);
      return dashed.length > 1 && dashed.every((side) => looksLikeLabel(side.trim(), knownKeys)) ? dashed : [piece];
    })
    .map((piece) => cleanPart(piece.split(KEEP_SLASH).join('/')))
    .filter((piece) => piece.length >= 2);
  return [...new Set(pieces)];
}

// Where two names may have been run together: a capital after a lowercase
// letter or digit ("EpicSony", "disco:waxWarner"), or the last capital of an
// all-caps run before a lowercase letter ("BMGDirect").
function cutPoints(text: string): number[] {
  const cuts: number[] = [];
  for (let i = 1; i < text.length; i++) {
    if (!/[A-Z]/.test(text[i])) continue;
    const before = text[i - 1];
    if (/[\p{Ll}\p{N}]/u.test(before) || (/[A-Z]/.test(before) && /[a-z]/.test(text[i + 1] ?? ''))) cuts.push(i);
  }
  return cuts;
}

// A name of its own, as far as its words tell: at least two words, the last a
// label word ("Flamingo Records", "Island Records Group"; not "Music" alone).
// Only for pieces with no case change inside.
const NAMED_LABEL = /\S\s+(?:Records|Recordings|Rec\.?|Entertainment|Music|Group|Inc\.?|LLC|Ltd\.?|Label|Labels|Corporation|Corp\.?|Productions?)$/i;

/**
 * Names run together with no separator and no label word between them
 * ("AristaJive", "EpicSony Music", "IslandDef Jam Recordings"), told apart by
 * the labels the library already has: split at case changes so every piece is
 * a known label or a name ending in a label word, and at least one is known.
 * Null when no such split exists.
 */
function splitRunTogether(part: string, knownKeys: ReadonlySet<string>): string[] | null {
  const cuts = cutPoints(part);
  if (!cuts.length || cuts.length > 24) return null;
  const known = (piece: string) => knownKeys.has(labelMatchKey(piece));
  // An unknown piece counts only as a plain name: no case change of its own.
  const valid = (piece: string) => piece.length >= 2 && (known(piece) || (NAMED_LABEL.test(piece) && !cutPoints(piece).length));
  const ends = [...cuts, part.length];
  const walk = (start: number, anyKnown: boolean): string[] | null => {
    // Longest piece first: the fewest pieces win.
    for (let i = ends.length - 1; i >= 0; i--) {
      const end = ends[i];
      if (end <= start) break;
      const piece = part.slice(start, end).trim();
      if (!valid(piece)) continue;
      const nowKnown = anyKnown || known(piece);
      if (end === part.length) {
        if (start > 0 && nowKnown) return [piece];
        continue;
      }
      const rest = walk(end, nowKnown);
      if (rest) return [piece, ...rest];
    }
    return null;
  };
  return walk(0, false);
}

/**
 * The match keys of the labels a library's values name for sure, for
 * parseLabelCredits' `knownKeys`: names with no case change inside, then the
 * whole single-label values that don't split into those ("DreamWorks Records",
 * "LaFace Records" are names; "EpicSony Music" is two). From the files alone.
 */
export function labelDictionary(values: readonly string[]): Set<string> {
  const keys = new Set<string>();
  const wholeNames: string[] = [];
  for (const value of values) {
    const credits = parseLabelCredits([value]).filter((credit) => credit.outcome === 'label');
    for (const credit of credits) {
      if (!cutPoints(credit.part).length) keys.add(labelMatchKey(credit.part));
      else if (credits.length === 1) wholeNames.push(credit.part);
    }
  }
  const sure = new Set(keys);
  for (const name of wholeNames) {
    if (!splitRunTogether(name, sure)) keys.add(labelMatchKey(name));
  }
  return keys;
}

/**
 * The credits in a file's label values, in order. `knownKeys` (labelDictionary
 * of the library's values) lets names run together with no label word between
 * them split, and a " - " list split where its pieces don't end in a label word.
 */
export function parseLabelCredits(values: readonly string[], options: { knownKeys?: ReadonlySet<string> } = {}): LabelCredit[] {
  const credits: LabelCredit[] = [];
  const seen = new Set<string>();
  const add = (credit: LabelCredit) => {
    const key = `${credit.outcome}:${labelMatchKey(credit.part)}`;
    if (seen.has(key)) return;
    seen.add(key);
    credits.push(credit);
  };
  for (const original of values) {
    if (typeof original !== 'string') continue;
    const value = cleanValue(original);
    // As tagged, but Postgres text can't hold NUL.
    const raw = original.replace(/\u0000/g, ';').trim();
    if (!value || /^[;\s]+$/.test(value)) continue;
    if (isNoLabelValue(value)) {
      add({ raw, part: value, outcome: 'no-label', rule: 'no-label' });
      continue;
    }
    if (isPublisherCredit(value)) {
      add({ raw, part: value, outcome: 'publisher', rule: 'rights-society' });
      continue;
    }
    const knownKeys = options.knownKeys;
    const parts = splitValue(value, knownKeys).flatMap((part) =>
      (knownKeys?.size && !knownKeys.has(labelMatchKey(part)) && splitRunTogether(part, knownKeys)) || [part]);
    for (const part of parts) {
      if (isNoLabelValue(part)) add({ raw, part, outcome: 'no-label', rule: 'no-label' });
      else if (isPublisherName(part)) add({ raw, part, outcome: 'publisher', rule: 'publisher-name' });
      else if (RUN_TOGETHER.test(part) && !knownKeys?.has(labelMatchKey(part))) add({ raw, part, outcome: 'label', rule: 'unsure-split' });
      else add({ raw, part, outcome: 'label', rule: parts.length > 1 ? 'split' : 'tag' });
    }
  }
  return credits;
}
