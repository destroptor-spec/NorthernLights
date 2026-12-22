import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { GenreFacetMenu } from './GenreFacetMenu';
import type { GenreFacetKey } from '../../utils/genreFacet';

const keys: GenreFacetKey[] = [
  { key: 'Electronic', genre: 'Electronic', style: null },
  { key: 'Electronic---House', genre: 'Electronic', style: 'House' },
  { key: 'Electronic---Techno', genre: 'Electronic', style: 'Techno' },
  { key: 'Rock---Pop Rock', genre: 'Rock', style: 'Pop Rock' },
  { key: 'Pop', genre: 'Pop', style: null },
  { key: 'Pop---Pop Rock', genre: 'Pop', style: 'Pop Rock' },
];
const values = keys.map((k, i) => ({ value: k.key, count: i + 1 }));

const menu = (props: Partial<React.ComponentProps<typeof GenreFacetMenu>> = {}) => {
  const onToggle = jest.fn();
  render(<GenreFacetMenu isMobile={false} facetLabel="Genre" values={values} selected={[]} keys={keys} onToggle={onToggle} {...props} />);
  return onToggle;
};

test('shows a spinner while the genres are read', () => {
  menu({ keys: null });
  expect(screen.getByLabelText('Loading genres')).toBeTruthy();
});

test('genres first, styles inside them', () => {
  const onToggle = menu({ selected: ['Electronic---House'] });
  // Rock has no artists of its own here, only a style: it still opens.
  expect(screen.getAllByRole('button').map(b => b.textContent).filter(Boolean)).toEqual(
    expect.arrayContaining(['Electronic1', 'Pop5', 'Rock']),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Open Electronic styles' }));
  expect(screen.getByRole('button', { name: /^House/ }).getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: /^Techno/ }));
  expect(onToggle).toHaveBeenCalledWith('Electronic---Techno');
});

test('search finds styles across genres and says which genre', () => {
  const onToggle = menu();
  fireEvent.change(screen.getByPlaceholderText('Find in genre'), { target: { value: 'pop r' } });
  const rows = screen.getAllByRole('button', { name: /^Pop Rock/ });
  expect(rows.map(r => r.textContent)).toEqual(['Pop RockPop6', 'Pop RockRock4']);
  fireEvent.click(rows[1]);
  expect(onToggle).toHaveBeenCalledWith('Rock---Pop Rock');
});
