/**
 * @jest-environment node
 *
 * The tool registry (#324): which tools each feature has, the admin's
 * choice per feature, and no tools for a model known not to call them.
 */
const settings = new Map<string, unknown>();
jest.mock('../../database', () => ({
  getSystemSetting: jest.fn(async (key: string) => settings.get(key) ?? null),
  setSystemSetting: jest.fn(async (key: string, value: unknown) => { settings.set(key, value); }),
}));
jest.mock('../musicbrainz.service', () => ({ mbFetch: jest.fn() }));
jest.mock('../recommendation.service', () => ({ originFilterOf: jest.fn(), originFilterSql: jest.fn() }));

import { AI_TOOLS, aiToolCatalog, aiToolsSettingToSave, getAiToolsSetting, getEnabledTools, normaliseAiToolsSetting } from './registry';
import { configKey } from './index';

beforeEach(() => {
  settings.clear();
  for (const key of ['LLM_API_KEY', 'LLM_BASE_URL', 'LLM_MODEL_NAME']) delete process.env[key];
});

describe('the AI tool registry', () => {
  it('names every tool once, each with a label, a summary and at least one feature', () => {
    const names = AI_TOOLS.map(tool => tool.name);
    expect(new Set(names).size).toBe(names.length);
    for (const tool of AI_TOOLS) {
      expect(tool.name).toMatch(/^[a-z][a-z0-9_]{2,63}$/);
      expect(tool.label).toBeTruthy();
      expect(tool.summary).toBeTruthy();
      expect(tool.features.length).toBeGreaterThan(0);
    }
  });

  it("lists Analyze with AI's MusicBrainz tools, on by default, and Generate a Playlist's library tools, off until a blind A/B", async () => {
    const catalog = aiToolCatalog();
    expect(catalog.reviewAnalysis.map(tool => tool.name)).toEqual(['search_musicbrainz_artists', 'get_musicbrainz_artist', 'search_musicbrainz_labels', 'get_musicbrainz_label']);
    expect(catalog.reviewAnalysis.every(tool => tool.defaultOn && tool.touches === 'musicbrainz')).toBe(true);
    expect(catalog.customPlaylist.map(tool => tool.name)).toEqual([
      'search_library', 'get_artist', 'get_album', 'search_tags', 'find_tracks', 'check_recipe', 'my_listening',
    ]);
    expect(catalog.customPlaylist.some(tool => tool.defaultOn)).toBe(false);
    // Only my_listening reads a listener's own data; none asks an outside service.
    expect(catalog.customPlaylist.filter(tool => tool.touches !== 'library').map(tool => tool.name)).toEqual(['my_listening']);
    await expect(getAiToolsSetting()).resolves.toEqual({ reviewAnalysis: ['search_musicbrainz_artists', 'get_musicbrainz_artist', 'search_musicbrainz_labels', 'get_musicbrainz_label'], customPlaylist: [] });
  });

  it('a tool added after the admin saved starts as its default; one the admin saw and turned off stays off', async () => {
    // Saved before `seen` existed: the label lookups came later, so they are on.
    settings.set('aiTools', { reviewAnalysis: ['get_musicbrainz_artist'], customPlaylist: [] });
    await expect(getAiToolsSetting()).resolves.toEqual({
      reviewAnalysis: ['get_musicbrainz_artist', 'search_musicbrainz_labels', 'get_musicbrainz_label'], customPlaylist: [],
    });
    // Saved now: every tool is seen, so the admin's list is all there is.
    const saved = aiToolsSettingToSave({ reviewAnalysis: ['get_musicbrainz_label'], customPlaylist: ['search_library'] })!;
    expect(saved.seen).toEqual(expect.arrayContaining(['search_musicbrainz_labels', 'my_listening']));
    settings.set('aiTools', saved);
    await expect(getAiToolsSetting()).resolves.toEqual({ reviewAnalysis: ['get_musicbrainz_label'], customPlaylist: ['search_library'] });
    settings.delete('aiTools');
  });

  it("keeps only known features and each feature's own tools from a saved value", () => {
    expect(normaliseAiToolsSetting({
      reviewAnalysis: ['get_musicbrainz_artist', 'get_musicbrainz_artist', 'rm_rf', 7],
      customPlaylist: ['search_musicbrainz_artists'],
      somethingElse: ['x'],
    })).toEqual({ reviewAnalysis: ['get_musicbrainz_artist'], customPlaylist: [] });
    expect(normaliseAiToolsSetting([])).toBeNull();
    expect(normaliseAiToolsSetting('x')).toBeNull();
  });

  it("offers the admin's choice, and nothing to a model known not to call tools", async () => {
    settings.set('aiTools', aiToolsSettingToSave({ reviewAnalysis: ['get_musicbrainz_artist'] }));
    expect((await getEnabledTools('reviewAnalysis')).map(tool => tool.name)).toEqual(['get_musicbrainz_artist']);

    settings.set('aiTools', aiToolsSettingToSave({ reviewAnalysis: [] }));
    await expect(getEnabledTools('reviewAnalysis')).resolves.toEqual([]);

    settings.delete('aiTools');
    const config = jest.requireActual('./config').makeLlmConfig('openai-compatible', { baseUrl: 'http://localhost:1234/v1', model: 'm', apiKey: 'k' });
    settings.set('llmBaseUrl', config.baseUrl);
    settings.set('llmModelName', config.modelName);
    settings.set('llmApiKey', 'k');
    settings.set('llmToolSupport', { config: configKey(config), tools: 'unsupported', checkedAt: 'now' });
    await expect(getEnabledTools('reviewAnalysis')).resolves.toEqual([]);
    settings.set('llmToolSupport', { config: configKey(config), tools: 'supported', checkedAt: 'now' });
    expect(await getEnabledTools('reviewAnalysis')).toHaveLength(4);
  });
});
