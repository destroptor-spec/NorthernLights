import React from 'react';

/**
 * A settings tab's header, as My Account, Scrobbling, API Keys, Live Music
 * and Library have it: a small label over the tab's title, an optional line
 * under it, and anything on the right (a role pill, a button).
 */
export const SettingsPageHeader: React.FC<{
  eyebrow: string;
  title: string;
  description?: React.ReactNode;
  children?: React.ReactNode;
}> = ({ eyebrow, title, description, children }) => (
  <header className="settings-page-header">
    <div>
      <p className="settings-page-header__eyebrow">{eyebrow}</p>
      <h3>{title}</h3>
      {description && <p className="settings-page-header__description">{description}</p>}
    </div>
    {children}
  </header>
);
