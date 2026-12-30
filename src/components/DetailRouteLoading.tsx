import React from 'react';
import { Play } from 'lucide-react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { BackButton } from './library/BackButton';
import { CoverImg } from './CoverImg';

export function RaysLoading() {
  const { trackId } = useParams();
  const { state }: { state: { trackId?: string; title?: string; artist?: string; album?: string; year?: number; artUrl?: string } | null } = useLocation();
  const hero = state?.trackId === trackId ? state : undefined;
  const navigate = useNavigate();
  return <div className="genre-detail page-container browse rays relative">
    <div className="relative z-10">
      <BackButton onClick={() => navigate(-1)} />
      <header className="rays-hero">
        <div className="rays-hero__art">
          <div className="rays-hero__cover bg-[var(--color-surface-variant)]">
            {hero?.artUrl && <CoverImg src={hero.artUrl} alt="" className="h-full w-full object-cover" />}
          </div>
        </div>
        <div className="rays-hero__text">
          {hero?.title ? <h1 className="rays-title"><span className="rays-title__lead">Norsona rays from </span>{hero.title}</h1> : <div aria-hidden="true" className="h-16 w-56 max-w-full rounded bg-[var(--color-surface-variant)]" />}
          <p className="rays-hero__meta min-h-6">
            <span>{hero?.artist}</span>
            {hero?.album && <><span aria-hidden="true">·</span><span>{hero.album}</span></>}
            {hero?.year ? <><span aria-hidden="true">·</span><span>{hero.year}</span></> : null}
          </p>
          <div className="browse-hero__actions" aria-hidden="true"><span className="btn btn-primary invisible"><Play size={16} />Play</span></div>
        </div>
      </header>
    </div>
  </div>;
}
