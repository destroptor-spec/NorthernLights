import React, { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { FilterBar } from './FilterBar';
import { ALBUM_DEFAULT_FILTER_STATE, ALBUM_FACETS, type FilterState } from '../../utils/filterState';

const Bar: React.FC<{ start: FilterState }> = ({ start }) => {
  const [state, setState] = useState(start);
  return <FilterBar view="albums" filterState={state} onFilterChange={setState} onOpenQueryBuilder={() => {}} facetValues={ALBUM_FACETS.map(() => [])} />;
};

test('Clear all sits in the filter row while something is in use, and clears it', () => {
  render(<Bar start={{ ...ALBUM_DEFAULT_FILTER_STATE, facets: { genre: ['Electronic---House'] } }} />);
  const toolbar = screen.getByRole('toolbar', { name: 'Filter albums' });
  // The chip reads as the style's name.
  expect(screen.getByRole('button', { name: 'Remove House filter' })).toBeTruthy();
  fireEvent.click(toolbar.querySelector('.filter-clear-btn')!);
  expect(screen.queryByRole('button', { name: 'Clear all' })).toBeNull();
  expect(screen.queryByRole('region', { name: 'Active filters' })).toBeNull();
});

test('no Clear all with nothing to clear', () => {
  render(<Bar start={ALBUM_DEFAULT_FILTER_STATE} />);
  expect(screen.queryByRole('button', { name: 'Clear all' })).toBeNull();
});
