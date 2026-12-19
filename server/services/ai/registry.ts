// Every tool the AI may be given, and which ones the admin has on per feature
// (Settings → GenAI, system setting `aiTools`, #324).
import { getSystemSetting } from '../../database';
import { getMusicBrainzArtist, searchMusicBrainzArtists } from '../reviewTools';
import { PLAYLIST_TOOLS } from './playlistTools';
import { getToolSupport } from './index';
import type { AiToolCatalog } from '../../../shared/aiTools';
import { AI_TOOL_FEATURES, type AiTool, type AiToolFeature } from './tools';

/** All tools, in the order Settings lists them. */
export const AI_TOOLS: readonly AiTool[] = [searchMusicBrainzArtists, getMusicBrainzArtist, ...PLAYLIST_TOOLS];

export const AI_TOOLS_SETTING = 'aiTools';

/** Tool names per feature, as the admin chose; a feature not in it has its defaults. */
export type AiToolsSetting = Partial<Record<AiToolFeature, string[]>>;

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
  return out;
}

/** Each feature's tools that are on: the admin's choice, else the defaults. */
export async function getAiToolsSetting(): Promise<Record<AiToolFeature, string[]>> {
  const saved = normaliseAiToolsSetting(await getSystemSetting(AI_TOOLS_SETTING)) ?? {};
  return Object.fromEntries(AI_TOOL_FEATURES.map(feature => [
    feature,
    saved[feature] ?? toolsFor(feature).filter(tool => tool.defaultOn).map(tool => tool.name),
  ])) as Record<AiToolFeature, string[]>;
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
