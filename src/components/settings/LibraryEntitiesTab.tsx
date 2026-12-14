import React, { useState } from 'react';
import { ArtistEntitiesTab } from './ArtistEntitiesTab';
import { GenreEntitiesTab } from './GenreEntitiesTab';
import { LabelEntitiesTab } from './LabelEntitiesTab';

type EntitySection = 'artists' | 'genres' | 'labels';

const SECTIONS: Array<{ id: EntitySection; label: string }> = [
  { id: 'artists', label: 'Artists' },
  { id: 'genres', label: 'Genres' },
  { id: 'labels', label: 'Labels' },
];

export const LibraryEntitiesTab: React.FC = () => {
  const [section, setSection] = useState<EntitySection>('artists');

  return (
    <div className="settings-section mb-8">
      <div className="settings-section-header mb-4">
        <h3 className="text-xl font-bold text-[var(--color-text-primary)]">Library Entities</h3>
      </div>

      <div className="flex flex-wrap gap-2 mb-6" role="tablist" aria-label="Library entity type">
        {SECTIONS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`library-entities-${id}-tab`}
            aria-controls={`library-entities-${id}-panel`}
            aria-selected={section === id}
            className={`btn-tab ${section === id ? 'active' : ''}`}
            onClick={() => setSection(id)}
          >
            {label}
          </button>
        ))}
      </div>

      <div
        role="tabpanel"
        id={`library-entities-${section}-panel`}
        aria-labelledby={`library-entities-${section}-tab`}
      >
        {section === 'artists' ? <ArtistEntitiesTab /> : section === 'genres' ? <GenreEntitiesTab /> : <LabelEntitiesTab />}
      </div>
    </div>
  );
};
