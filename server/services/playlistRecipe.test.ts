/**
 * @jest-environment node
 *
 * The recipe's grounding (#325): its shape, and the out-of-season Christmas
 * filter, lifted only for a Christmas tag (a seed song lets in only itself).
 */
import { groundingOf, isChristmasTag, seasonalFilterFor, tagTitlePattern, type RecipeGrounding } from './playlistRecipe';

const JULY = new Date(2026, 6, 15);
const DECEMBER = new Date(2026, 11, 19);
const none: RecipeGrounding = { seedTrackIds: [], seedArtistIds: [], excludeArtistIds: [], requiredTags: [] };
const binder = () => {
  const values: unknown[] = [];
  return { values, bind: (value: unknown) => { values.push(value); return `$${values.length}`; } };
};

describe('Christmas tags', () => {
  it.each(['christmas', 'christmas music', 'xmas songs', 'noel', 'Christmas Pop'])('%s asks for Christmas music', tag => {
    expect(isChristmasTag(tag)).toBe(true);
  });
  it.each(['soundtrack', 'holiday', 'billie holiday', 'live', 'xchristmasville'])('%s does not', tag => {
    expect(isChristmasTag(tag)).toBe(false);
  });
});

describe('the out-of-season Christmas filter for a recipe', () => {
  it('stays for a recipe without grounding, another tag, excluded artists and seed artists', () => {
    for (const grounding of [null, none,
      { ...none, requiredTags: ['soundtrack'] },
      { ...none, requiredTags: ['holiday'] },
      { ...none, excludeArtistIds: ['00000000-0000-0000-0000-000000000001'] },
      { ...none, seedArtistIds: ['00000000-0000-0000-0000-000000000002'] }]) {
      const { values, bind } = binder();
      const sql = seasonalFilterFor(grounding, bind, JULY);
      expect(sql).toMatch(/christmas\|xmas\|holiday\|noel/);
      expect(sql).not.toContain('t.id = ANY');
      expect(values).toEqual([]);
    }
  });

  it('is lifted when a required tag asks for Christmas music, even beside another tag', () => {
    expect(seasonalFilterFor({ ...none, requiredTags: ['christmas music'] }, binder().bind, JULY)).toBeNull();
    expect(seasonalFilterFor({ ...none, requiredTags: ['soundtrack', 'xmas'] }, binder().bind, JULY)).toBeNull();
  });

  it('lets a seed song in, and only the seed songs', () => {
    const { values, bind } = binder();
    const sql = seasonalFilterFor({ ...none, seedTrackIds: ['song-1', 'song-2'] }, bind, JULY);
    expect(sql).toMatch(/^\(t\.id = ANY\(\$1::text\[\]\) OR \(COALESCE/);
    expect(values).toEqual([['song-1', 'song-2']]);
  });

  it('is not there in the season, whatever the recipe', () => {
    for (const grounding of [null, { ...none, requiredTags: ['soundtrack'] }, { ...none, seedTrackIds: ['song-1'] }]) {
      expect(seasonalFilterFor(grounding, binder().bind, DECEMBER)).toBeNull();
    }
  });
});

describe('a recipe’s grounding', () => {
  it('keeps well-formed ids and tag keys, once each, within the caps; null when there is none', () => {
    const artist = '0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b';
    expect(groundingOf({
      seed_tracks: ['a', 'a', { id: 'b' }, 7],
      seed_artists: [artist, 'not-a-uuid'],
      exclude_artists: [{ id: artist.toUpperCase() }],
      required_tags: ['Christmas Music', 'christmas music'],
    })).toEqual({ seedTrackIds: ['a', 'b', '7'], seedArtistIds: [artist], excludeArtistIds: [artist.toUpperCase()], requiredTags: ['christmas music'] });
    expect(groundingOf({})).toBeNull();
    expect(groundingOf({ seed_artists: ['nope'] })).toBeNull();
  });

  it('turns tags into a whole-word title pattern, leaving out short or empty ones', () => {
    expect(tagTitlePattern(['christmas music', 'xmas'])).toBe('\\m(christmas\\s+music|xmas)\\M');
    expect(tagTitlePattern(['ok', '!!'])).toBeNull();
  });
});
