/**
 * Blind comparison for Generate a Playlist's tools (#325): for each prompt,
 * one playlist from today's way (one question, no tools) and one where the AI
 * may look things up in the library first, both built by the same engine.
 * Saved privately for a user as "<label> NN · A" and "· B" in random order.
 * The key is printed as JSON on the last line (keep it away from whoever
 * rates); --out=<file> also saves both recipes per prompt.
 *
 *   npx tsx scripts/ai-playlist-eval/make-tools-ab.ts <userId> [label] [--prompts=<file>] [--listening] [--out=<file>]
 *
 * --prompts: a JSON array of strings (default below). --listening also
 * offers my_listening (it sends the user's listening to the AI provider).
 * Uses the AI set up in Settings → GenAI; the model must call tools.
 */
import fs from 'fs';
import { addTracksToPlaylist, createPlaylist, initDB } from '../../server/database';
import { getHubCollections } from '../../server/services/recommendation.service';
import { getLlmPlaylistSettings } from '../../server/services/hubRefresh.service';
import { generateCustomPlaylist } from '../../server/services/llm.service';
import { PLAYLIST_TOOLS } from '../../server/services/ai/playlistTools';
import { getToolSupport } from '../../server/services/ai';

// Requests the tools should help with (themes in tags and titles, exclusions,
// years) and a few they shouldn't change much (moods), to see both sides.
const DEFAULT_PROMPTS = [
  'Christmas jazz',
  'Upbeat songs for a Christmas party',
  'Movie soundtracks for a rainy afternoon',
  'Live recordings with a big crowd',
  'Cover versions of well-known songs',
  '90s rock, but no grunge',
  "Dansk rap fra 90'erne",
  'Melancholic indie rock for a rainy day',
  'Music for code: focused, steady, mostly instrumental',
  'Acoustic Sunday morning with coffee',
];

const args = process.argv.slice(2);
const userId = args[0];
const label = args[1] && !args[1].startsWith('--') ? args[1] : 'Tools test';
const promptsFile = args.find(a => a.startsWith('--prompts='))?.slice(10);
const outFile = args.find(a => a.startsWith('--out='))?.slice(6);
const listening = args.includes('--listening');
if (!userId) throw new Error('usage: make-tools-ab.ts <userId> [label] [--prompts=<file>] [--listening] [--out=<file>]');

(async () => {
  if (await getToolSupport() === 'unsupported') throw new Error('The AI set up in Settings → GenAI does not call tools; pick a model that does.');
  const prompts = promptsFile ? JSON.parse(fs.readFileSync(promptsFile, 'utf8')) as string[] : DEFAULT_PROMPTS;
  const tools = PLAYLIST_TOOLS.filter(tool => listening || tool.name !== 'my_listening');
  const tuning = await getLlmPlaylistSettings(userId);
  const playlistLength = tuning.llmTracksPerPlaylist;
  const key: Record<string, string> = {};
  const recipes: Array<{ prompt: string; before: unknown; tools: unknown }> = [];
  for (const [index, prompt] of prompts.entries()) {
    const make = async (offered: typeof tools) => {
      const concept = await generateCustomPlaylist(prompt, { userId, playlistLength, tools: offered });
      if (!concept) return { concept: null, hub: null };
      const hub = (await getHubCollections([{ ...concept }], userId, { ...tuning, llmGenerationSource: 'custom', persist: false }))[0];
      return { concept, hub: (concept as any).dropped ? null : hub };
    };
    const before = await make([]);
    const grounded = await make(tools);
    recipes.push({ prompt, before: before.concept, tools: grounded.concept });
    if (!before.hub?.tracks?.length || !grounded.hub?.tracks?.length) {
      console.log(`skip ${prompt}: ${!before.hub?.tracks?.length ? 'today\'s way' : 'with tools'} made nothing`);
      continue;
    }
    const toolsFirst = Math.random() < 0.5;
    const n = String(index + 1).padStart(2, '0');
    key[n] = toolsFirst ? 'A=tools B=before' : 'A=before B=tools';
    for (const [side, hub] of [['A', toolsFirst ? grounded.hub : before.hub], ['B', toolsFirst ? before.hub : grounded.hub]] as const) {
      const id = `abtest_${n}_${side}_${Date.now().toString(36)}`;
      await createPlaylist(id, `${label} ${n} · ${side}`, prompt, false, userId);
      await addTracksToPlaylist(id, hub.tracks.map((t: any) => t.id));
      // Test material: only its owner sees it.
      await (await initDB()).query('UPDATE playlists SET is_private = true WHERE id = $1', [id]);
    }
    console.log(`${label} ${n}: ${prompt}`);
  }
  if (outFile) fs.writeFileSync(outFile, JSON.stringify(recipes, null, 2));
  console.log(JSON.stringify(key));
  process.exit(0);
})();
