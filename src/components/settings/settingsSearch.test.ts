/**
 * @jest-environment node
 *
 * Settings search finds what each tab shows: every word of its headings,
 * labels, sub-tabs and choices, read from the tab's own components.
 */
import fs from 'fs';
import path from 'path';
import { SETTINGS_SEARCH_TERMS, settingsTabMatches } from './settingsSearch';

/** Each tab and the components it draws. */
const TAB_FILES: Record<string, string[]> = {
  'My Account': ['AccountTab'],
  Scrobbling: ['ScrobblingTab'],
  'API Keys': ['ApiKeysTab'],
  'Live Music': ['LiveMusicTab'],
  Appearance: ['AppearanceTab'],
  Library: ['LibraryTab'],
  'Library Entities': ['LibraryEntitiesTab', 'ArtistEntitiesTab', 'GenreEntitiesTab', 'LabelEntitiesTab', 'ManualArtistMerge', 'ReviewQueue'],
  Metadata: ['MetadataTab', 'ProviderOrderEditor'],
  Playback: ['PlaybackTab', 'PlaybackLoggingSettings'],
  System: ['SystemTab', 'ServerLoggingSettings', 'ServerCard'],
  GenAI: ['GenAiTab', 'AiToolSettings'],
  Database: ['DatabaseTab', 'DatabaseBackups'],
  Users: ['AdminDashboard'],
};

/** Headings, labels, sub-tab buttons and the labels of choice lists. */
const PATTERNS = [
  /<(?:h[1-6]|legend|summary|label)\b[^>]*>\s*([^<{]+?)\s*[<{]/g,
  /\b(?:title|label|heading):\s*'([^']+)'/g,
  /\bbtn-tab\b[\s\S]*?>\s*([^<{]+?)\s*</g,
  // A tab's own header (SettingsPageHeader).
  /<SettingsPageHeader\b[^>]*?\b(?:eyebrow|title)="([^"]+)"/g,
  /<SettingsPageHeader\b[^>]*?\btitle="([^"]+)"/g,
];

const STOPWORDS = new Set('the and for with your you its are not all any per this that from into only when what than then after each one off kept keep within never every same between enter loading shown once where may use'.split(' '));

function shownText(file: string): string[] {
  const source = fs.readFileSync(path.join(__dirname, `${file}.tsx`), 'utf8');
  // A choice's name, not its explanation after the dash ("Hard Veto — never include …").
  return PATTERNS.flatMap(pattern => [...source.matchAll(pattern)].map(match => match[1].split(' — ')[0]))
    .filter(text => !/[=(){};]/.test(text));
}

it('knows every tab', () => {
  expect(Object.keys(SETTINGS_SEARCH_TERMS).sort()).toEqual(Object.keys(TAB_FILES).sort());
});

it.each(Object.entries(TAB_FILES))('%s: every heading and label can be found', (tab, files) => {
  const texts = files.flatMap(shownText);
  expect(texts.length).toBeGreaterThan(0);
  const missing = new Set<string>();
  for (const text of texts) {
    for (const word of text.toLowerCase().split(/[^a-z0-9]+/)) {
      if (word.length < 3 || /^\d/.test(word) || STOPWORDS.has(word)) continue;
      if (!settingsTabMatches({ id: tab, label: tab }, word)) missing.add(word);
    }
  }
  expect([...missing]).toEqual([]);
});

it('matches the start of words, every typed word, in any order', () => {
  const genai = { id: 'GenAI', label: 'GenAI' };
  expect(settingsTabMatches(genai, 'tool')).toBe(true);
  expect(settingsTabMatches(genai, 'tools')).toBe(true);
  expect(settingsTabMatches({ id: 'Library Entities', label: 'Library Entities' }, 'collabs')).toBe(true);
  expect(settingsTabMatches(genai, 'Claude')).toBe(true);
  expect(settingsTabMatches(genai, 'model ai')).toBe(true);
  expect(settingsTabMatches(genai, 'ool')).toBe(false);
  expect(settingsTabMatches(genai, 'tool kitchen')).toBe(false);
  expect(settingsTabMatches({ id: 'Scrobbling', label: 'Scrobbling' }, 'last.fm')).toBe(true);
  expect(settingsTabMatches({ id: 'Database', label: 'Database' }, 'backup')).toBe(true);
  expect(settingsTabMatches({ id: 'Database', label: 'Database' }, '  ')).toBe(true);
});
