import React from 'react';
import { Link } from 'react-router-dom';
import { Disc3 } from 'lucide-react';
import type { LabelAbout } from '../../../shared/api/v1';
import { AboutBlock, AboutCard, CollapsibleText } from './AboutCard';
import { labelPath } from '../../api/labels';
import { getLinkLabel } from '../../utils/linkLabels';
import { labelGlance, labelKind } from '../../utils/labelAbout';

type Logo = NonNullable<LabelAbout['logo']>;

/**
 * A label's logo, whole (aspect and transparency kept). One colour over
 * transparency (often white-only) is drawn as a mask in the text colour, so
 * it reads in both themes; any other is shown as it is. Decorative: the
 * label's name is always there as text.
 */
export const LabelLogo: React.FC<{ logo: Logo; className?: string }> = ({ logo, className = '' }) => {
    const ratio = `${logo.width} / ${logo.height}`;
    if (logo.monochrome) {
        const style = { aspectRatio: ratio, '--label-logo': `url("${logo.url.replace(/"/g, '%22')}")` } as React.CSSProperties;
        return <span aria-hidden="true" data-mono="" className={`label-logo ${className}`} style={style} />;
    }
    return <img src={logo.url} alt="" aria-hidden="true" className={`label-logo ${className}`} style={{ aspectRatio: ratio }} />;
};

/** A related label: its page when the library has it, else its name. */
const RelatedLabel: React.FC<{ name: string; labelId: string | null; backLabel: string }> = ({ name, labelId, backLabel }) => labelId
    ? <Link to={labelPath(labelId)} state={{ backLabel }} className="about-card__link">{name}</Link>
    : <>{name}</>;

/** "A, B and C"; with `rest` ("12 more") the last item takes a comma and "and 12 more" ends it. */
function joined<T>(items: T[], render: (item: T) => React.ReactNode, key: (item: T) => string, rest?: string) {
    const parts = items.map((item, i) => (
        <React.Fragment key={key(item)}>
            {i > 0 && (i === items.length - 1 && !rest ? ' and ' : ', ')}
            {render(item)}
        </React.Fragment>
    ));
    return rest ? [...parts, <React.Fragment key="rest">{` and ${rest}`}</React.Fragment>] : parts;
}

/** A big label can have many: the first ones by name, then how many more. */
const SIGNED_SHOWN = 12;

/** Links worth following, one per site, the label's own site first. */
function shownLinks(links: LabelAbout['links']) {
    const seen = new Set<string>();
    const ordered = [...links].sort((a, b) => Number(b.type === 'official site' || b.type === 'official homepage')
        - Number(a.type === 'official site' || a.type === 'official homepage'));
    const result: Array<{ url: string; text: string }> = [];
    for (const link of ordered) {
        const text = link.type === 'official site' || link.type === 'official homepage' ? 'Official site' : getLinkLabel(link.url, link.type);
        if (seen.has(text)) continue;
        seen.add(text);
        result.push({ url: link.url, text });
    }
    return result;
}

const SOURCE_NAMES = { wikipedia: 'Wikipedia', lastfm: 'Last.fm' } as const;

/**
 * "About {label}" on the label page, after Artists on these releases: what
 * MusicBrainz, Wikipedia or Last.fm say about it. Nothing when they say
 * nothing (no providers, or a label they don't know).
 */
export const LabelAboutSection: React.FC<{ name: string; about: LabelAbout | null; coverUrl?: string }> = ({ name, about, coverUrl }) => {
    if (!about) return null;
    const glance = labelGlance(about);
    const links = shownLinks(about.links);
    const backLabel = `Back to ${name}`;
    const hasRelations = about.partOf.length + about.formerly.length + about.renamedTo.length + about.founders.length + about.imprints.length + about.signedArtists.length > 0;
    if (!about.logo && !about.description && glance.length === 0 && !hasRelations && links.length === 0 && !about.type && !about.area) return null;

    return (
        <AboutCard
            title={`About ${name}`}
            name={name}
            kind={labelKind(about)}
            imageUrl={coverUrl}
            shape="square"
            picture={about.logo
                ? <span className="label-logo-frame"><LabelLogo logo={about.logo} /></span>
                : coverUrl
                    ? <img src={coverUrl} alt="" className="h-full w-full object-cover" />
                    : <Disc3 className="h-8 w-8 text-[var(--color-primary)] opacity-60" aria-hidden="true" />}
        >
            {glance.length > 0 && (
                <AboutBlock heading="At a glance">
                    <p className="about-card__summary">{glance.join(' ')}</p>
                </AboutBlock>
            )}

            {about.description && (
                <AboutBlock heading="About">
                    <CollapsibleText text={about.description.text} />
                    <p className="about-card__source">
                        Text from{' '}
                        <a href={about.description.url} target="_blank" rel="noopener noreferrer" className="about-card__link">
                            {SOURCE_NAMES[about.description.source]}
                        </a>
                    </p>
                </AboutBlock>
            )}

            {about.partOf.length > 0 && (
                <AboutBlock heading="Part of">
                    <p className="about-card__summary">
                        {joined(about.partOf, l => <RelatedLabel {...l} backLabel={backLabel} />, l => l.name)}
                    </p>
                </AboutBlock>
            )}

            {about.formerly.length > 0 && (
                <AboutBlock heading="Formerly">
                    <p className="about-card__summary">
                        {joined(about.formerly, l => <RelatedLabel {...l} backLabel={backLabel} />, l => l.name)}
                    </p>
                </AboutBlock>
            )}

            {about.renamedTo.length > 0 && (
                <AboutBlock heading="Now called">
                    <p className="about-card__summary">
                        {joined(about.renamedTo, l => <RelatedLabel {...l} backLabel={backLabel} />, l => l.name)}
                    </p>
                </AboutBlock>
            )}

            {about.founders.length > 0 && (
                <AboutBlock heading="Founded by">
                    <p className="about-card__summary">
                        {joined(about.founders, f => f.artistId
                            ? <Link to={`/library/artist/${f.artistId}`} state={{ backLabel }} className="about-card__link">{f.name}</Link>
                            : <>{f.name}</>, f => f.name)}
                    </p>
                </AboutBlock>
            )}

            {about.signedArtists.length > 0 && (
                <AboutBlock heading="Signed artists in your library">
                    <p className="about-card__summary">
                        {joined(about.signedArtists.slice(0, SIGNED_SHOWN), a => (
                            <Link to={`/library/artist/${a.artistId}`} state={{ backLabel }} className="about-card__link">{a.name}</Link>
                        ), a => a.artistId, about.signedArtists.length > SIGNED_SHOWN ? `${about.signedArtists.length - SIGNED_SHOWN} more` : undefined)}
                    </p>
                </AboutBlock>
            )}

            {about.imprints.length > 0 && (
                <AboutBlock heading="Its labels in your library">
                    <p className="about-card__summary">
                        {joined(about.imprints, l => <RelatedLabel {...l} backLabel={backLabel} />, l => l.labelId)}
                    </p>
                </AboutBlock>
            )}

            {links.length > 0 && (
                <AboutBlock heading="Links">
                    <ul className="flex flex-wrap gap-1.5" aria-label={`${name} on the web`}>
                        {links.map(link => (
                            <li key={link.url}>
                                <a href={link.url} target="_blank" rel="noopener noreferrer" className="about-card__tag about-card__tag--link">{link.text}</a>
                            </li>
                        ))}
                    </ul>
                </AboutBlock>
            )}
        </AboutCard>
    );
};
