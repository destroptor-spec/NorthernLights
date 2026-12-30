import { artistLinks, knownArtistKeys } from '../artistIndex';
import { parseArtistsForDisplay } from '../artistUtils';

/** An artist list that counts how often its names are read. */
function countedList(names: string[]) {
  let reads = 0;
  const artists = names.map((name, i) => ({ id: `a${i}`, get name() { reads += 1; return name; } }));
  return { artists, reads: () => reads };
}

describe('the artist index', () => {
  it('goes through the list once, however many rows ask', () => {
    const { artists, reads } = countedList(['Tony Bennett', 'Lady Gaga', 'Tiësto']);
    for (let row = 0; row < 20; row += 1) {
      expect(parseArtistsForDisplay('Tony Bennett & Lady Gaga', knownArtistKeys(artists))).toEqual(['Tony Bennett', 'Lady Gaga']);
      expect(artistLinks(artists).get('tiësto')).toBe('/library/artist/a2');
    }
    expect(reads()).toBe(6); // three names, for the keys and for the links
  });

  it('does not go through it for names that do not need it', () => {
    const { artists, reads } = countedList(['Tony Bennett', 'Lady Gaga']);
    expect(parseArtistsForDisplay('Tony Bennett, Lady Gaga', knownArtistKeys(artists))).toEqual(['Tony Bennett', 'Lady Gaga']);
    artistLinks(artists);
    expect(reads()).toBe(0);
  });

  it('is worked out again for a new list', () => {
    expect(knownArtistKeys([{ id: '1', name: 'York' }]).has('york')).toBe(true);
    expect(knownArtistKeys([{ id: '2', name: 'Lange' }]).has('york')).toBe(false);
  });
});
