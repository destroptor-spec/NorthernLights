// "About {label}" in words (docs/record-labels.md, section 3): the kind line
// under the name and At a glance, from MusicBrainz's facts.
import type { LabelAbout } from '../../shared/api/v1';
import { taggedDate } from './albumSummary';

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
