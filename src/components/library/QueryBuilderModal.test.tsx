import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryBuilderModal } from './QueryBuilderModal';
import type { QueryGroup } from '../../utils/filterState';

const fetchMock = jest.fn();
beforeEach(() => {
  fetchMock.mockReset().mockImplementation(async (url: string) => ({
    ok: true,
    json: async () => ({
      values: (String(url).endsWith('/albums/label') ? ['Virgin', 'Warp'] : String(url).endsWith('/albums/release_country') ? ['GB', 'XW'] : [])
        .map(value => ({ value, count: 1 })),
    }),
  }));
  global.fetch = fetchMock as unknown as typeof fetch;
});

const open = (props: Partial<React.ComponentProps<typeof QueryBuilderModal>> = {}) => {
  const onApply = jest.fn();
  const onClose = jest.fn();
  render(<QueryBuilderModal view="albums" isOpen onClose={onClose} onApply={onApply} initialGroups={null} {...props} />);
  return { onApply, onClose };
};

const choose = (field: HTMLElement, option: string) => {
  fireEvent.click(field);
  fireEvent.click(screen.getByRole('option', { name: option }));
};

test('a yes/no field takes no value, and Apply sends it', () => {
  const { onApply, onClose } = open();
  const apply = screen.getByRole('button', { name: 'Apply' }) as HTMLButtonElement;
  expect(apply.disabled).toBe(true);
  choose(screen.getByRole('combobox', { name: 'Field' }), 'Explicit');
  expect(screen.getByRole('combobox', { name: 'Operator' }).textContent).toBe('yes');
  expect(screen.queryByRole('textbox', { name: 'Value' })).toBeNull();
  choose(screen.getByRole('combobox', { name: 'Operator' }), 'no');
  fireEvent.click(apply);
  expect(onApply).toHaveBeenCalledWith([expect.objectContaining({ conditions: [{ metadataType: 'explicit', operator: 'is not', value: '' }] })]);
  expect(onClose).toHaveBeenCalled();
});

test('a decade is chosen from a list; a year saved in an older query shows as its decade', () => {
  const old: QueryGroup[] = [{ id: 'g', conditions: [{ metadataType: 'year', operator: 'equals', value: '1995' }] }];
  open({ initialGroups: old });
  expect(screen.getByRole('combobox', { name: 'Operator' }).textContent).toBe('in the');
  const value = screen.getByRole('combobox', { name: 'Value' });
  expect(value.textContent).toBe('1990s');
  fireEvent.click(value);
  expect(within(screen.getByRole('listbox')).getByRole('option', { name: '1960s' })).toBeTruthy();
});

test('library values: suggested for labels, and release countries by name', async () => {
  const { onApply } = open();
  choose(screen.getByRole('combobox', { name: 'Field' }), 'Label');
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/filter/values/albums/label', expect.anything()));
  const label = screen.getByRole('combobox', { name: 'Value' }) as HTMLInputElement;
  fireEvent.change(label, { target: { value: 'War' } });

  fireEvent.click(screen.getByRole('button', { name: 'Or another condition' }));
  choose(screen.getAllByRole('combobox', { name: 'Field' })[1], 'Release country');
  const country = screen.getAllByRole('combobox', { name: 'Value' })[1];
  await waitFor(() => { fireEvent.click(country); expect(screen.getByRole('option', { name: 'Worldwide' })).toBeTruthy(); });
  fireEvent.click(screen.getByRole('option', { name: 'Worldwide' }));

  fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
  expect(onApply.mock.calls[0][0][0].conditions).toEqual([
    { metadataType: 'label', operator: 'equals', value: 'War' },
    { metadataType: 'release_country', operator: 'equals', value: 'XW' },
  ]);
});

test('unfinished conditions are left out; emptying a saved query clears it', () => {
  const saved: QueryGroup[] = [
    { id: 'a', conditions: [{ metadataType: 'title', operator: 'contains', value: 'Live' }] },
    { id: 'b', conditions: [{ metadataType: 'tags', operator: 'contains', value: '' }] },
  ];
  const { onApply } = open({ initialGroups: saved });
  expect(screen.getAllByText('and')).toHaveLength(1);
  fireEvent.click(screen.getAllByRole('button', { name: 'Remove condition' })[0]);
  // Only the unfinished one is left: Apply would clear the query, and says so.
  fireEvent.click(screen.getByRole('button', { name: 'Clear query' }));
  expect(onApply).toHaveBeenCalledWith([]);
});

test('Escape closes an open list, not the dialog; then the dialog', () => {
  const { onClose } = open();
  const field = screen.getByRole('combobox', { name: 'Field' });
  fireEvent.click(field);
  fireEvent.keyDown(field, { key: 'Escape' });
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.keyDown(document.body, { key: 'Escape' });
  expect(onClose).toHaveBeenCalled();
});

test('artists offer their own fields', () => {
  open({ view: 'artists' });
  fireEvent.click(screen.getByRole('combobox', { name: 'Field' }));
  const names = screen.getAllByRole('option').map(option => option.textContent);
  expect(names).toEqual(expect.arrayContaining(['Style', 'Label', 'A collaboration', 'Started', 'Credited as']));
  expect(names).not.toContain('Release country');
});

test('tags: any of a list, picked or typed, sent as a list; "contains" keeps the first', async () => {
  fetchMock.mockImplementation(async () => ({ ok: true, json: async () => ({ values: [{ value: 'trance', count: 9 }, { value: 'house', count: 4 }] }) }));
  const { onApply } = open({ view: 'artists' });
  choose(screen.getByRole('combobox', { name: 'Field' }), 'Tags');
  expect(screen.getByRole('combobox', { name: 'Operator' }).textContent).toBe('any of');
  const input = screen.getByRole('combobox', { name: 'Add a tag' }) as HTMLInputElement;
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/filter/values/artists/community_tags', expect.anything()));
  fireEvent.change(input, { target: { value: 'tra' } });
  await waitFor(() => expect(screen.getByRole('option', { name: 'trance' })).toBeTruthy());
  fireEvent.click(screen.getByRole('option', { name: 'trance' }));
  fireEvent.change(input, { target: { value: 'Uplifting Trance' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(within(screen.getByRole('list', { name: 'Tags' })).getAllByRole('listitem').map(item => item.textContent)).toEqual(['trance', 'Uplifting Trance']);
  // Backspace in the empty field takes the last back; a chip's own button removes it.
  fireEvent.keyDown(input, { key: 'Backspace' });
  fireEvent.change(input, { target: { value: 'house' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  fireEvent.click(screen.getByRole('button', { name: 'Remove trance' }));
  fireEvent.change(input, { target: { value: 'trance' } });
  fireEvent.keyDown(input, { key: 'Enter' });

  choose(screen.getByRole('combobox', { name: 'Operator' }), 'not any of');
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
  expect(onApply.mock.calls[0][0][0].conditions).toEqual([
    { metadataType: 'community_tags', operator: 'none of', value: JSON.stringify(['house', 'trance']) },
  ]);
});

test('tags: switching to "contains" keeps the first tag as text, and an empty list isn\'t applied', () => {
  const saved: QueryGroup[] = [{ id: 'g', conditions: [{ metadataType: 'tags', operator: 'any of', value: JSON.stringify(['indie', 'pop']) }] }];
  const { onApply } = open({ initialGroups: saved });
  choose(screen.getByRole('combobox', { name: 'Operator' }), 'contains');
  expect((screen.getByRole('combobox', { name: 'Value' }) as HTMLInputElement).value).toBe('indie');
  choose(screen.getByRole('combobox', { name: 'Operator' }), 'any of');
  fireEvent.click(screen.getByRole('button', { name: 'Remove indie' }));
  expect(screen.getByRole('button', { name: 'Clear query' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Clear query' }));
  expect(onApply).toHaveBeenCalledWith([]);
});
