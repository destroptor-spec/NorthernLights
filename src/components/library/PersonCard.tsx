import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { User2 } from 'lucide-react';
import { CoverImg } from '../CoverImg';

/**
 * A person or act as a card: a square cover (their picture, or the radio
 * cover gradient with a person icon, as on the Hub), a small badge on it, the
 * name and a line or two below. The Rays page's credits and the artist page's
 * collaboration members use it.
 */
export const PersonCard: React.FC<{
  name: string;
  imageUrl?: string | null;
  /** The artist page it opens; without one the card is not a link. */
  to?: string | null;
  badge?: string;
  /** The accessible name; defaults to the name. */
  label?: string;
  /** 'rail' for a scrolling rail, 'compact' for a wrapping row inside a card. */
  size?: 'rail' | 'compact';
  children?: React.ReactNode;
}> = ({ name, imageUrl, to, badge, label, size = 'rail', children }) => {
  const [failed, setFailed] = useState(false);
  const width = size === 'rail' ? 'w-[min(52vw,200px)] snap-start sm:w-[190px] sm:gap-3' : 'w-[118px] sm:w-[132px]';
  const className = `person-card group ${width}`;
  const body = (
    <>
      <div className="person-card__cover" aria-hidden="true">
        {imageUrl && !failed ? (
          <CoverImg src={imageUrl} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} className="absolute inset-0 w-full h-full object-cover" />
        ) : (
          <>
            <div className="absolute inset-0" style={{ background: 'var(--gradient-cover-artist-radio)' }} />
            <User2 className={`absolute text-white/70 drop-shadow ${size === 'rail' ? 'right-4 bottom-4 w-12 h-12' : 'right-2.5 bottom-2.5 w-8 h-8'}`} strokeWidth={1.5} />
          </>
        )}
        {badge && <span className="person-card__badge">{badge}</span>}
      </div>
      <div className="px-0.5">
        <p className="person-card__name">{name}</p>
        {children}
      </div>
    </>
  );
  return to
    ? <Link to={to} className={`card-hover ${className}`} aria-label={label || name}>{body}</Link>
    : <div className={className} role="group" aria-label={label || name}>{body}</div>;
};
