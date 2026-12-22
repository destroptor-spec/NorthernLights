// Every tool the AI may be given, and which ones the admin has on per feature
// (Settings → GenAI, system setting `aiTools`, #324).
import { getSystemSetting } from '../../database';
import { getMusicBrainzArtist, getMusicBrainzLabel, searchMusicBrainzArtists, searchMusicBrainzLabels } from '../reviewTools';
import { PLAYLIST_TOOLS } from './playlistTools';
import { getToolSupport } from './index';
import type { AiToolCatalog } from '../../../shared/aiTools';
import { AI_TOOL_FEATURES, type AiTool, type AiToolFeature } from './tools';

/** All tools, in the order Settings lists them. */
export const AI_TOOLS: readonly AiTool[] = [searchMusicBrainzArtists, getMusicBrainzArtist, searchMusicBrainzLabels, getMusicBrainzLabel, ...PLAYLIST_TOOLS];

export const AI_TOOLS_SETTING = 'aiTools';

/**
 * Tool names per feature, as the admin chose; a feature not in it has its
 * defaults. `seen`: every tool there was when it was saved, so a tool added
 * later starts as its default instead of off.
 */
export type AiToolsSetting = Partial<Record<AiToolFeature, string[]>> & { seen?: string[] };

/** The tools there were before saved values recorded `seen` (rc.12). */
const TOOLS_BEFORE_SEEN = [
  'search_musicbrainz_artists', 'get_musicbrainz_artist',
  'search_library', 'get_artist', 'get_album', 'search_tags', 'find_tracks', 'check_recipe', 'my_listening',
];

const toolsFor = (feature: AiToolFeature) => AI_TOOLS.filter(tool => tool.features.includes(feature));

/** What Settings → GenAI shows: each feature's tools with their notes. */
export function aiToolCatalog(): AiToolCatalog {
  return Object.fromEntries(AI_TOOL_FEATURES.map(feature => [feature, toolsFor(feature).map(tool => ({
    name: tool.name, label: tool.label, summary: tool.summary, touches: tool.touches, defaultOn: tool.defaultOn,
  }))])) as AiToolCatalog;
}

/** A saved value cleaned up: known features, each with only its own known tools, once each. Null when it isn't an object. */
export function normaliseAiToolsSetting(value: unknown): AiToolsSetting | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out: AiToolsSetting = {};
  for (const feature of AI_TOOL_FEATURES) {
    const names = (value as Record<string, unknown>)[feature];
    if (!Array.isArray(names)) continue;
    const known = new Set(toolsFor(feature).map(tool => tool.name));
    out[feature] = [...new Set(names.filter((name): name is string => typeof name === 'string' && known.has(name)))];
  }
  const seen = (value as Record<string, unknown>).seen;
  if (Array.isArray(seen)) out.seen = [...new Set(seen.filter((name): name is string => typeof name === 'string'))];
  return out;
}

/** A value to save from what Settings sends: cleaned up, with every tool there is now marked seen. */
export function aiToolsSettingToSave(value: unknown): AiToolsSetting | null {
  const clean = normaliseAiToolsSetting(value);
  return clean && { ...clean, seen: AI_TOOLS.map(tool => tool.name) };
}

/** Each feature's tools that are on: the admin's choice, else the defaults; a tool added since the choice, its default. */
export async function getAiToolsSetting(): Promise<Record<AiToolFeature, string[]>> {
  const saved = normaliseAiToolsSetting(await getSystemSetting(AI_TOOLS_SETTING)) ?? {};
  const seen = new Set(saved.seen ?? TOOLS_BEFORE_SEEN);
  return Object.fromEntries(AI_TOOL_FEATURES.map(feature => {
    const defaults = toolsFor(feature).filter(tool => tool.defaultOn).map(tool => tool.name);
    const chosen = saved[feature];
    if (!chosen) return [feature, defaults];
    const on = new Set([...chosen, ...defaults.filter(name => !seen.has(name))]);
    return [feature, toolsFor(feature).map(tool => tool.name).filter(name => on.has(name))];
  })) as Record<AiToolFeature, string[]>;
}

/**
 * The tools to offer a feature now: those on, none when the model is known
 * not to call tools. An untested model is offered them; a server that
 * refuses gets the question again without (toolRunner.ts).
 */
export async function getEnabledTools(feature: AiToolFeature): Promise<AiTool[]> {
  if (await getToolSupport().catch(() => 'untested') === 'unsupported') return [];
  const on = new Set((await getAiToolsSetting())[feature]);
  return toolsFor(feature).filter(tool => on.has(tool.name));
}
