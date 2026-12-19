import React, { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { ComboboxInput, Dropdown } from './Dropdown';

const OPTIONS = [
  { value: 'anthropic', label: 'Anthropic' },
  { value: 'bedrock', label: 'Amazon Bedrock' },
  { value: 'gemini', label: 'Google Gemini', disabled: true },
  { value: 'ollama', label: 'Ollama' },
];

function Controlled({ onChange = jest.fn(), initial = 'anthropic' }: { onChange?: (value: string) => void; initial?: string }) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <label htmlFor="provider">Provider</label>
      <Dropdown id="provider" value={value} options={OPTIONS} onChange={(next) => { setValue(next); onChange(next); }} />
      <p>outside</p>
    </>
  );
}

it('shows the choice, opens on click and chooses with the pointer', () => {
  const onChange = jest.fn();
  render(<Controlled onChange={onChange} />);
  const field = screen.getByRole('combobox', { name: 'Provider' });
  expect(field.textContent).toBe('Anthropic');
  expect(field.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(field);
  expect(field.getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByRole('option', { name: 'Anthropic' }).getAttribute('aria-selected')).toBe('true');
  fireEvent.click(screen.getByRole('option', { name: 'Ollama' }));
  expect(onChange).toHaveBeenCalledWith('ollama');
  expect(field.textContent).toBe('Ollama');
  expect(screen.queryByRole('listbox')).toBeNull();
});

it('keyboard: arrows skip disabled options, Enter chooses, Escape closes without choosing', () => {
  const onChange = jest.fn();
  render(<Controlled onChange={onChange} />);
  const field = screen.getByRole('combobox', { name: 'Provider' });
  fireEvent.keyDown(field, { key: 'ArrowDown' });
  expect(field.getAttribute('aria-activedescendant')).toBe('provider-list-option-0');
  fireEvent.keyDown(field, { key: 'ArrowDown' });
  fireEvent.keyDown(field, { key: 'ArrowDown' });
  expect(field.getAttribute('aria-activedescendant')).toBe('provider-list-option-3');
  fireEvent.keyDown(field, { key: 'Escape' });
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.keyDown(field, { key: 'Enter' });
  fireEvent.keyDown(field, { key: 'End' });
  fireEvent.keyDown(field, { key: 'Enter' });
  expect(onChange).toHaveBeenCalledWith('ollama');
});

it('a letter jumps to the next option starting with it, closed or open', () => {
  const onChange = jest.fn();
  render(<Controlled onChange={onChange} />);
  const field = screen.getByRole('combobox', { name: 'Provider' });
  const now = jest.spyOn(Date, 'now').mockReturnValue(1_000);
  fireEvent.keyDown(field, { key: 'o' });
  expect(onChange).toHaveBeenLastCalledWith('ollama');
  fireEvent.click(field);
  // Within half a second letters add up ("oa" matches nothing); after it they start over.
  now.mockReturnValue(1_200);
  fireEvent.keyDown(field, { key: 'a' });
  expect(field.getAttribute('aria-activedescendant')).toBe('provider-list-option-3');
  now.mockReturnValue(2_000);
  fireEvent.keyDown(field, { key: 'a' });
  expect(field.getAttribute('aria-activedescendant')).toBe('provider-list-option-0');
  now.mockRestore();
});

it('closes on a press outside; disabled and busy fields stay shut', () => {
  render(<Controlled />);
  const field = screen.getByRole('combobox', { name: 'Provider' });
  fireEvent.click(field);
  fireEvent.pointerDown(screen.getByText('outside'));
  expect(screen.queryByRole('listbox')).toBeNull();

  render(<Dropdown aria-label="Level" value="a" options={[{ value: 'a', label: 'A' }]} onChange={jest.fn()} busy />);
  fireEvent.click(screen.getByRole('combobox', { name: 'Level' }));
  expect(screen.queryByRole('listbox')).toBeNull();
});

it('shows the placeholder while nothing is chosen', () => {
  render(<Dropdown aria-label="Add" value="" placeholder="Add provider…" options={OPTIONS} onChange={jest.fn()} />);
  expect(screen.getByRole('combobox', { name: 'Add' }).textContent).toBe('Add provider…');
});

describe('ComboboxInput', () => {
  function Model({ suggestions }: { suggestions: string[] }) {
    const [value, setValue] = useState('');
    return <><label htmlFor="model">Model</label><ComboboxInput id="model" value={value} onChange={setValue} suggestions={suggestions} /></>;
  }

  it('lists every model on focus, narrows as you type, and picks one', () => {
    render(<Model suggestions={['qwen3-8b', 'gemma-3-12b', 'qwen3-32b']} />);
    const input = screen.getByRole('combobox', { name: 'Model' }) as HTMLInputElement;
    fireEvent.focus(input);
    expect(screen.getAllByRole('option')).toHaveLength(3);
    fireEvent.change(input, { target: { value: 'qwen' } });
    expect(screen.getAllByRole('option').map(o => o.textContent)).toEqual(['qwen3-8b', 'qwen3-32b']);
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(input.value).toBe('qwen3-32b');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('takes a typed name no list knows, and shows no list without models', () => {
    render(<Model suggestions={[]} />);
    const input = screen.getByRole('combobox', { name: 'Model' }) as HTMLInputElement;
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'my-deployment' } });
    expect(input.value).toBe('my-deployment');
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});
