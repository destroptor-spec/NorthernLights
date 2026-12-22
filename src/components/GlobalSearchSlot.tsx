import React from 'react';
import { Search } from 'lucide-react';

const GlobalSearch = React.lazy(() => import('./GlobalSearch').then(module => ({ default: module.GlobalSearch })));

const SearchFallback: React.FC = () => (
  <div className="header-pill w-[104px] max-md:w-[2.375rem] pointer-events-none" aria-hidden="true" />
);

const SearchTabFallback: React.FC = () => (
  <div className="global-search-root global-search-root--tab pointer-events-none" aria-hidden="true">
    <span className="mobile-tab"><Search size={20} strokeWidth={1.8} /><span className="mobile-tab__label">Search</span></span>
  </div>
);

// The global search entry point, wrapped in its own Suspense boundary so the
// search chunk loads lazily. The desktop tab bar shows it as a pill, the
// phone's bottom bar as a tab.
export const GlobalSearchSlot: React.FC<{ variant?: 'header' | 'tab' }> = ({ variant = 'header' }) => (
  <React.Suspense fallback={variant === 'tab' ? <SearchTabFallback /> : <SearchFallback />}>
    <GlobalSearch variant={variant} />
  </React.Suspense>
);

export default GlobalSearchSlot;
