import { useEffect, useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { Home, ListMusic, LayoutGrid } from 'lucide-react';
import { prefetchForTabPath } from '../utils/routePrefetch';
import { BROWSE_PATHS, browseSectionOf, getActiveTab } from '../utils/tabRouting';
import { BrowseTabIcon } from './BrowseTabIcon';
import { GlobalSearchSlot } from './GlobalSearchSlot';
import { UserMenu } from './UserMenu';

interface MobileBottomTabsProps {
  onOpenSettings: () => void;
  isScannerVisible: boolean;
  onToggleScanner: () => void;
}

// The phone's only bar: Hub, Playlists, Browse (in the centre), Search and
// Profile (settings, sleep timer, scan progress, sign out). Browse opens
// Genres; Albums and Artists are a swipe away (BrowsePager). Browse's icon
// says which view you are in (BrowseTabIcon).
const TAB_CONFIG = [
  { path: '/library', label: 'Hub', icon: Home, end: true },
  { path: '/playlists', label: 'Playlists', icon: ListMusic },
  { path: BROWSE_PATHS.genres, label: 'Browse', icon: LayoutGrid },
];

const MobileBottomTabs: React.FC<MobileBottomTabsProps> = ({ onOpenSettings, isScannerVisible, onToggleScanner }) => {
  const location = useLocation();
  const activeTab = getActiveTab(location.pathname);

  // React Router v7 wraps navigation in startTransition, so `location` (and
  // thus `activeTab`) doesn't update until the destination route's render has
  // fully committed — 1-2s on mobile for the heavier library pages. That left
  // the tap with no visual acknowledgement ("did I hit the button?"). Track the
  // just-tapped tab locally and highlight it immediately, independent of the
  // lagging router location; drop the override once location catches up.
  const [pendingTab, setPendingTab] = useState<string | null>(null);
  const displayTab = pendingTab ?? activeTab;

  useEffect(() => {
    if (pendingTab && activeTab === pendingTab) setPendingTab(null);
  }, [activeTab, pendingTab]);

  return (
    <nav className="md:hidden fixed bottom-0 left-0 right-0 z-30 bg-[var(--glass-bg)] backdrop-blur-2xl border-t border-[var(--glass-border)] safe-area-bottom">
      <div className="flex items-stretch px-1 pt-1.5 pb-1">
        {TAB_CONFIG.map(tab => {
          const isActive = displayTab === tab.path;
          const Icon = tab.icon;
          return (
            <NavLink
              key={tab.path}
              to={tab.path}
              end={tab.end}
              onPointerEnter={() => prefetchForTabPath(tab.path)}
              onPointerDown={() => prefetchForTabPath(tab.path)}
              onClick={() => setPendingTab(tab.path)}
              onFocus={() => prefetchForTabPath(tab.path)}
              className="mobile-tab"
              data-active={isActive ? '' : undefined}
              aria-label={tab.label}
            >
              <span className="mobile-tab__pill">
                {tab.path === BROWSE_PATHS.genres
                  ? <BrowseTabIcon section={browseSectionOf(location.pathname) ?? 'genres'} active={isActive} />
                  : <Icon size={22} strokeWidth={isActive ? 2.2 : 1.8} aria-hidden="true" />}
              </span>
            </NavLink>
          );
        })}
        <GlobalSearchSlot variant="tab" />
        <UserMenu
          variant="tab"
          onOpenSettings={onOpenSettings}
          scanner={{ visible: isScannerVisible, onToggle: onToggleScanner }}
        />
      </div>
    </nav>
  );
};

export default MobileBottomTabs;
