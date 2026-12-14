// "About {label}" in words (docs/record-labels.md, section 3): the kind line
// under the name and At a glance, from MusicBrainz's facts.
import type { LabelAbout } from '../../shared/api/v1';
import { taggedDate } from './albumSummary';
import { getLinkLabel } from './linkLabels';

/** MusicBrainz's label types, as the card says them. */
const KINDS: Record<string, string> = {
    'original production': 'Record label',
    'bootleg production': 'Bootleg label',
    'reissue production': 'Reissue label',
    production: 'Production company',
    imprint: 'Imprint',
    holding: 'Holding company',
    distributor: 'Distributor',
    publisher: 'Publisher',
    'rights society': 'Rights society',
    manufacturer: 'Manufacturer',
};

/** "Imprint · United States"; "Record label" when MusicBrainz says nothing. */
export function labelKind(about: Pick<LabelAbout, 'type' | 'area'> | null): string {
    const kind = (about?.type && KINDS[about.type.toLowerCase()]) || 'Record label';
    return about?.area ? `${kind} · ${about.area}` : kind;
}

/** "LC 00392", as label codes are printed. */
export const labelCodeText = (code: number) => `LC ${String(code).padStart(5, '0')}`;

/** At a glance: when it was active, and its label code. [] when MusicBrainz knows neither. */
export function labelGlance(about: Pick<LabelAbout, 'founded' | 'dissolved' | 'labelCode'>): string[] {
    const sentences: string[] = [];
    const founded = about.founded ? taggedDate(about.founded) : null;
    const dissolved = about.dissolved ? taggedDate(about.dissolved) : null;
    if (founded && dissolved) sentences.push(`Active from ${founded} to ${dissolved}.`);
    else if (founded) sentences.push(`Founded in ${founded}.`);
    else if (dissolved) sentences.push(`Closed in ${dissolved}.`);
    if (about.labelCode) sentences.push(`Its label code is ${labelCodeText(about.labelCode)}.`);
    return sentences;
}

const isOwnSite = (type: string) => type === 'official site' || type === 'official homepage';

/** The label's links for the header's Links menu: one per site, its own site first. */
export function labelLinks(links: LabelAbout['links']): Array<{ url: string; label: string; secondary?: string }> {
    const seen = new Set<string>();
    const ordered = [...links].sort((a, b) => Number(isOwnSite(b.type)) - Number(isOwnSite(a.type)));
    const result: Array<{ url: string; label: string; secondary?: string }> = [];
    for (const link of ordered) {
        const label = isOwnSite(link.type) ? 'Official site' : getLinkLabel(link.url, link.type);
        if (seen.has(label)) continue;
        seen.add(label);
        result.push({ url: link.url, label, secondary: link.type || undefined });
    }
    return result;
}

/** Words a label's initials skip: "The Echo Label" is EL, "Sony Music Entertainment" SM. */
const INITIALS_SKIP = new Set(['the', 'a', 'an', 'and', '&', 'of']);

/**
 * What a label without a logo shows in place of a picture: the first letters
 * of its first two words ("Good Looking Records" → GL, "Anjunabeats" → A).
 */
export function labelInitials(name: string): string {
  const words = name.split(/[\s\-–—_/.]+/).filter(w => w && !INITIALS_SKIP.has(w.toLowerCase()));
  const letters = words.map(w => Array.from(w).find(ch => /[\p{L}\p{N}]/u.test(ch))).filter((ch): ch is string => !!ch);
  return (letters.slice(0, 2).join('') || name.trim().charAt(0) || '?').toUpperCase();
}
