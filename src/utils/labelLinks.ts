// Links to an artist's labels inside its bio (docs/record-labels.md, section
// 4). The relations decide which labels may be linked; the text only says
// where. A name that belongs to more than one of them stays plain, and a name
// inside a longer proper name ("Ultra Music Festival", "Anjunabeats Volume
// One") is not the label. Each label is linked once, where it first appears.

export interface LinkableLabel { labelId: string; names: string[] }

export type TextPart = { text: string; labelId?: undefined } | { text: string; labelId: string };

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const LETTER = /[\p{L}\p{N}]/u;
const CAPITALISED = /^\p{Lu}/u;

/** The word next to [start, end), skipping one space, if it starts with a capital: the name runs on. */
function runsOn(text: string, start: number, end: number): boolean {
  const after = /^ ([\p{L}\p{N}][\p{L}\p{N}'’.-]*)/u.exec(text.slice(end));
  if (after && CAPITALISED.test(after[1])) return true;
  const before = /([\p{L}\p{N}][\p{L}\p{N}'’.-]*) $/u.exec(text.slice(0, start));
  // A capital after a sentence's end is just the next sentence.
  return !!before && CAPITALISED.test(before[1]) && !/[.!?:;]$/.test(before[1]) && !isSentenceStart(text, start - before[0].length);
}

/** Whether position `index` begins a sentence (start of text, or after . ! ? and a space). */
function isSentenceStart(text: string, index: number): boolean {
  const head = text.slice(0, index).trimEnd();
  return head === '' || /[.!?]["'’”)]?$/.test(head) || /\n$/.test(text.slice(0, index));
}

export function linkLabelsInText(text: string, labels: LinkableLabel[]): TextPart[] {
  if (!text || labels.length === 0) return [{ text }];
  // Name → the labels it may mean (case aside); only names with one label link.
  const owners = new Map<string, Set<string>>();
  for (const label of labels) {
    for (const name of label.names) {
      const key = name.toLowerCase();
      owners.set(key, (owners.get(key) ?? new Set()).add(label.labelId));
    }
  }
  const candidates = [...owners.entries()]
    .filter(([, ids]) => ids.size === 1)
    .map(([key]) => key)
    .sort((a, b) => b.length - a.length);
  if (candidates.length === 0) return [{ text }];
  const nameFor = new Map<string, string>();
  for (const label of labels) for (const name of label.names) nameFor.set(name.toLowerCase(), name);

  const hits: Array<{ start: number; end: number; labelId: string }> = [];
  const linked = new Set<string>();
  for (const key of candidates) {
    const labelId = [...owners.get(key)!][0];
    if (linked.has(labelId)) continue;
    // Case as the label writes it: "Island" is a label, "island" is not.
    const pattern = new RegExp(escape(nameFor.get(key)!), 'gu');
    for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
      const start = match.index;
      const end = start + match[0].length;
      // Part of a word, or hyphenated to one ("Pre-Columbia").
      const joinedBefore = start > 0 && (LETTER.test(text[start - 1]) || (/[-‐]/.test(text[start - 1]) && LETTER.test(text[start - 2] ?? '')));
      const joinedAfter = end < text.length && (LETTER.test(text[end]) || (/[-‐]/.test(text[end]) && LETTER.test(text[end + 1] ?? '')));
      if (joinedBefore || joinedAfter) continue;
      if (hits.some(h => start < h.end && end > h.start)) continue;
      if (runsOn(text, start, end)) continue;
      hits.push({ start, end, labelId });
      linked.add(labelId);
      break;
    }
  }
  if (hits.length === 0) return [{ text }];
  hits.sort((a, b) => a.start - b.start);
  const parts: TextPart[] = [];
  let at = 0;
  for (const hit of hits) {
    if (hit.start > at) parts.push({ text: text.slice(at, hit.start) });
    parts.push({ text: text.slice(hit.start, hit.end), labelId: hit.labelId });
    at = hit.end;
  }
  if (at < text.length) parts.push({ text: text.slice(at) });
  return parts;
}

/**
 * What ties the artist to a label, said after its name in the About card's
 * Labels list: "founder", "own label", "signed 1992–2004", or nothing when the
 * label is simply on its releases.
 */
export function labelRelationNote(label: { releases: number; relations: Array<{ kind: 'founder' | 'own' | 'signed'; from: string | null; to: string | null }> }): string | null {
  const year = (value: string | null) => value?.slice(0, 4) ?? null;
  const relation = label.relations[0];
  if (!relation) return null;
  if (relation.kind === 'founder') return 'founder';
  if (relation.kind === 'own') return 'own label';
  const from = year(relation.from);
  const to = year(relation.to);
  const span = from && to ? (from === to ? from : `${from}–${to}`) : from ? `since ${from}` : to ? `until ${to}` : null;
  if (span) return `signed ${span}`;
  // Signed with no years adds nothing to a label on its releases, but explains one that isn't.
  return label.releases > 0 ? null : 'signed';
}
