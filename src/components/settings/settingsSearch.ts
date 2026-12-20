/**
 * Settings search: which tabs hold what was typed. Each tab lists the words on
 * it (headings, labels, sub-tabs, choices) and the words people use for them.
 * Every typed word must start one of a tab's words, in any order, so "tool"
 * finds "Tools the AI may use" and "ai model" finds the GenAI tab.
 * settingsSearch.test.ts reads each tab's headings and labels and fails when
 * one can't be found here, so new settings can't go missing from search.
 */

export const SETTINGS_SEARCH_TERMS: Record<string, string> = {
  'My Account': `account profile username name email password change confirm sign out log out logout
    danger zone delete account remove`,
  Scrobbling: `listening services scrobble scrobbling scrobbles accounts last.fm lastfm listenbrainz listen brainz
    connect disconnect now playing love loved history opensubsonic subsonic clients symfonium bridge`,
  'API Keys': `api keys key aurora app access apps connected clients subsonic opensubsonic rest token rotate rotated revoke
    delete pairing pair phone`,
  'Live Music': `live music concerts concert gigs tour tours tickets ticket cards hub events location city radius
    distance subscribed subscribe artists auto-add add an artist won't dismissed jambase`,
  Appearance: `appearance look feel theme light dark system mode colours colors reduced motion animation now playing music video videos
    backgrounds background genre style browse preview`,
  Library: `library sources mapped folders folder name rename path paths map absolute music scan scanner rescan automatic walk
    watch audio analysis analyse analyze fallback simulated features ml models model essentia re-analyze all tracks
    stats coverage remove server`,
  'Library Entities': `library entities artists artist genres genre styles style labels label record merge merges
    merged duplicate duplicates canonical collaboration collaborations collab credit credits identity review queue
    decided undo skip apply split publisher hygiene confirm analyze with ai all fold keep`,
  Metadata: `metadata providers provider order priority images image banner bio biography album art artwork logo
    callback url redirect uri api key keys monthly usage hard stop limit cap max subs user cache ttl days daily quota
    units overview last.fm lastfm genius musicbrainz theaudiodb audiodb fanart.tv fanart jambase youtube music videos
    popular tracks listenbrainz wikipedia wikidata pro plan`,
  Playback: `playback discovery streaming quality bitrate kbps auto adaptive low normal high very source original
    lossless prebuffer policy preload preparation conservative aggressive resume left off place always staleness days
    loudness normalization normalize volume replaygain track album output speaker device audio infinity mode repeat
    protection artist amnesia strict standard llm ai playlists number tracks per playlist banned genre handling veto
    hard adaptive penalty style match receiver probe browser diagnostics cast chromecast logging debug sync`,
  System: `system processing audio analysis cpu usage processes cores scanner concurrency hdd ssd nvme loudness
    computation lazy full both update updates check new releases release version upgrade aurora-update hub generation schedule manual hourly daily playlists system personalized rails
    up next vault jump back mix genre heavy rotation rediscovery decade mixes uniquely yours wrapped reset service sync
    playback across devices off everyone each user decides opensubsonic subsonic api server version update security
    sign-in login captcha cloudflare turnstile site secret key logging logs log level hls diagnostics library
    scanner audio analyzer ffmpeg output warnings errors info debug normal detailed`,
  GenAI: `genai ai llm artificial intelligence provider providers model models openai chatgpt gpt anthropic claude
    google gemini vertex ollama lm studio azure amazon aws bedrock mistral cohere openrouter compatible api base url
    host endpoint deployment region project key keys secret test connection tools tool calling function musicbrainz
    search library lookups playlists generate playlist analyze review hub concepts special lists daylist privacy`,
  Database: `database db postgres postgresql container podman docker start stop status management maintenance
    clean orphaned playlists backup backups export exports restore restoring automatically schedule download`,
  Users: `users user management accounts account create new invite invites admin administrator role roles owner
    password reset permissions`,
};

const words = (text: string) => text
  .toLowerCase()
  .normalize('NFKD')
  .replace(/[\u0300-\u036f]/g, '')
  .split(/[^a-z0-9]+/)
  .filter(Boolean);

const indexCache = new Map<string, string[]>();

/** Does the tab hold what was typed? Every typed word must start one of its words. */
export function settingsTabMatches(tab: { id: string; label: string }, query: string): boolean {
  const typed = words(query);
  if (typed.length === 0) return true;
  let index = indexCache.get(tab.id);
  if (!index) {
    index = [...new Set(words(`${tab.label} ${SETTINGS_SEARCH_TERMS[tab.id] ?? ''}`))];
    indexCache.set(tab.id, index);
  }
  // A plural finds its singular ("backups" finds "backup").
  return typed.every(word => {
    const singular = word.length > 3 && word.endsWith('s') ? word.slice(0, -1) : word;
    return index.some(term => term.startsWith(word) || term.startsWith(singular));
  });
}
