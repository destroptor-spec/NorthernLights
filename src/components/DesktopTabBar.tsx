import React, { useLayoutEffect, useRef } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { Settings as SettingsIcon } from 'lucide-react';
import { usePlayerStore } from '../store/index';
import { UserMenu } from './UserMenu';
import { GlobalSearchSlot } from './GlobalSearchSlot';
import { prefetchForTabPath } from '../utils/routePrefetch';
import { BROWSE_PATHS, browseSectionOf, type BrowseSection } from '../utils/tabRouting';

interface DesktopTabBarProps {
  onOpenSettings: () => void;
  isScannerVisible: boolean;
  onToggleScanner: () => void;
}

const TAB_CONFIG = [
  { path: '/library', label: 'Hub', end: true },
  { path: '/playlists', label: 'Playlists' },
];

/** Browse's segments: Browse itself opens Genres. */
const BROWSE_SEGMENTS: { section: BrowseSection; label: string }[] = [
  { section: 'genres', label: 'Browse' },
  { section: 'albums', label: 'Albums' },
  { section: 'artists', label: 'Artists' },
];

const warm = (path: string) => ({
  onPointerEnter: () => prefetchForTabPath(path),
  onPointerDown: () => prefetchForTabPath(path),
  onFocus: () => prefetchForTabPath(path),
});

/**
 * Browse: one pill that opens Genres and, while any Browse page is open,
 * widens to hold Albums and Artists too. The chosen one sits on a marker that
 * slides between them. Only the marker's place is measured, and only when the
 * chosen segment changes (or the pill's size does, e.g. as fonts load).
 */
const BrowseTab: React.FC = () => {
  const { pathname } = useLocation();
  const section = browseSectionOf(pathname);
  const pillRef = useRef<HTMLDivElement>(null);
  const markerRef = useRef<HTMLSpanElement>(null);
  const segmentRefs = useRef<Partial<Record<BrowseSection, HTMLAnchorElement | null>>>({});
  const shown = useRef<BrowseSection | null>(null);

  useLayoutEffect(() => {
    const pill = pillRef.current;
    const marker = markerRef.current;
    if (!pill || !marker) return;
    const place = () => {
      const segment = section ? segmentRefs.current[section] : null;
      if (!segment) return;
      marker.style.setProperty('--x', `${segment.offsetLeft + 3}px`);
      marker.style.setProperty('--w', `${segment.offsetWidth - 6}px`);
    };
    // Appearing, the marker fades in where it belongs; it slides only between segments.
    if (!shown.current && section) {
      marker.setAttribute('data-snap', '');
      place();
      void marker.offsetWidth; // apply the place before the slide comes back on
      marker.removeAttribute('data-snap');
    } else {
      place();
    }
    shown.current = section;
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    observer?.observe(pill);
    return () => observer?.disconnect();
  }, [section]);

  const segment = (item: (typeof BROWSE_SEGMENTS)[number]) => {
    const path = BROWSE_PATHS[item.section];
    return (
      <Link
        key={item.section}
        ref={el => { segmentRefs.current[item.section] = el; }}
        to={path}
        {...warm(path)}
        aria-current={section === item.section ? 'page' : undefined}
        className="nav-browse__segment"
      >
        {item.label}
      </Link>
    );
  };

  return (
    <div ref={pillRef} className="header-pill nav-browse" data-open={section ? '' : undefined}>
      <span ref={markerRef} className="nav-browse__marker" aria-hidden="true" />
      {segment(BROWSE_SEGMENTS[0])}
      <div className="nav-browse__more" inert={!section}>
        <div className="nav-browse__more-inner">
          {BROWSE_SEGMENTS.slice(1).map(segment)}
        </div>
      </div>
    </div>
  );
};

// Desktop top tab bar: Hub, Playlists and Browse. The NavLinks self-style via
// react-router's `({ isActive })` render-prop and subscribe to location
// internally, as does BrowseTab, so this component needs no `useLocation` of
// its own — and it's memoized so navigation re-renders only the tabs.
const DesktopTabBarInner: React.FC<DesktopTabBarProps> = ({ onOpenSettings, isScannerVisible, onToggleScanner }) => {
  const isAdmin = usePlayerStore(s => s.currentUser?.role === 'admin');
  const isScanningGlobal = usePlayerStore(s => s.isScanning);

  return (
    <div className="hidden md:flex items-center flex-none gap-3 overflow-x-auto hide-scrollbar z-20 w-full py-3 px-4 md:px-8 lg:px-12">
      {TAB_CONFIG.map(tab => (
        <NavLink
          key={tab.path}
          to={tab.path}
          end={tab.end}
          {...warm(tab.path)}
          className="header-pill nav-tab"
        >
          {tab.label}
        </NavLink>
      ))}
      <BrowseTab />
      <div className="flex items-center gap-2 ml-auto">
        <GlobalSearchSlot />
        <UserMenu onOpenSettings={onOpenSettings} />
        {isAdmin && isScanningGlobal && (
          <button
            onClick={onToggleScanner}
            className="scan-indicator-btn"
            title={isScannerVisible ? 'Hide scan progress' : 'Show scan progress'}
          >
            <div className="scan-indicator-dot" />
            <span>Scanning</span>
          </button>
        )}
        <button
          onClick={onOpenSettings}
          className="header-pill w-[2.375rem] justify-center"
          title="Settings"
        >
          <SettingsIcon className="w-5 h-5" />
        </button>
      </div>
    </div>
  );
};

export const DesktopTabBar = React.memo(DesktopTabBarInner);
export default DesktopTabBar;
