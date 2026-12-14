import React from 'react';
import { Link } from 'react-router-dom';
import { AlbumArt } from '../AlbumArt';
import { AboutBlock, AboutCard, CollapsibleText, TagPills } from './AboutCard';
import { AboutCarousel, type CarouselImage } from './AboutCarousel';
import { albumSummaryParts } from '../../utils/albumSummary';
import { labelPath } from '../../api/labels';

/**
 * "About {album}" at the foot of the album page, below Genres and styles: a
 * card like the artist page's, with the cover as its picture (square), At a
 * glance (written from the release its files are tagged with), the
 * description (Last.fm), and the genres in the files with Last.fm's tags.
 * Nothing without any of them.
 */
export const AlbumAboutSection: React.FC<{
    title: string;
    artist: string;
    releaseType: string;
    year?: number | string;
    artUrl?: string;
    description?: string;
    /** Genres from the files' tags. */
    genres: string[];
    /** Last.fm's tags for the album. */
    tags?: string[];
    /** The release as its files tag it (the album endpoint's details.release). */
    release?: {
        label: string | null; labels?: Array<{ id: string; name: string }>;
        releaseDate: string | null; originalDate: string | null; media: string | null;
        catalogNumber?: string | null; barcode?: string | null; releaseStatus?: string | null;
    } | null;
    /** Where it was recorded (GET /albums/:id/recording-places). */
    recordedAt?: Array<{ name: string; area: string | null }> | null;
    /** Artwork beyond the front cover, for the card's carousel (GET /albums/:id/artwork-images). */
    artworkImages?: CarouselImage[] | null;
    className?: string;
}> = ({ title, artist, releaseType, year, artUrl, description, genres, tags = [], release, recordedAt, artworkImages, className }) => {
    const glance = albumSummaryParts({ title, artist, releaseType, ...release, recordedAt });
    // The files' genres first, then Last.fm's tags (its top five), each once.
    const seen = new Set<string>();
    const pills: Array<{ name: string; title?: string }> = [];
    for (const name of genres) {
        if (seen.has(name.toLowerCase())) continue;
        seen.add(name.toLowerCase());
        pills.push({ name, title: 'From your files' });
    }
    for (const name of tags.slice(0, 5)) {
        if (seen.has(name.toLowerCase())) continue;
        seen.add(name.toLowerCase());
        pills.push({ name, title: 'From Last.fm' });
    }
    if (glance.length === 0 && !description && pills.length === 0) return null;

    return (
        <AboutCard
            title={`About ${title}`}
            name={title}
            kind={[releaseType, artist, year].filter(Boolean).join(' · ')}
            imageUrl={artUrl}
            gallery={artworkImages?.length
                ? <AboutCarousel images={artworkImages} label={`Artwork of ${title}`} shape="square" />
                : undefined}
            shape="square"
            picture={<AlbumArt artUrl={artUrl} album={title} artist={artist} size={160} className="h-full w-full object-cover" />}
            className={className}
        >
            {glance.length > 0 && (
                <AboutBlock heading="At a glance">
                    <p className="about-card__summary">
                        {glance.map((sentence, i) => (
                            <React.Fragment key={i}>
                                {i > 0 && ' '}
                                {sentence.map((part, j) => typeof part === 'string' ? part : (
                                    <Link key={j} to={labelPath(part.labelId)} state={{ backLabel: `Back to ${title}` }} className="about-card__link">
                                        {part.name}
                                    </Link>
                                ))}
                            </React.Fragment>
                        ))}
                    </p>
                </AboutBlock>
            )}
            {description && (
                <AboutBlock heading="Description">
                    <CollapsibleText text={description} />
                </AboutBlock>
            )}
            {pills.length > 0 && (
                <AboutBlock heading="Tags">
                    <TagPills tags={pills} />
                </AboutBlock>
            )}
        </AboutCard>
    );
};
