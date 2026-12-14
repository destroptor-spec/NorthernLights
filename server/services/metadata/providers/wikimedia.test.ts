/**
 * @jest-environment node
 */
jest.mock('../rateLimiter', () => ({ wikimediaThrottle: { run: (fn: () => unknown) => fn() } }));

import { wikidataArtistLabels } from './wikimedia';

// Shapes as Wikidata answered on 14 Dec 2026 (Madonna, Q1744), trimmed.
const time = (year: string) => [{ datavalue: { value: { time: `+${year}-00-00T00:00:00Z`, precision: 9 } } }];
const artist = {
  entities: {
    Q1744: {
      claims: {
        P264: [
          { rank: 'normal', mainsnak: { datavalue: { value: { id: 'Q165711' } } }, qualifiers: { P580: time('1982'), P582: time('1994') } },
          { rank: 'normal', mainsnak: { datavalue: { value: { id: 'Q2016567' } } }, qualifiers: { P580: time('1992'), P582: time('2004') } },
          { rank: 'normal', mainsnak: { datavalue: { value: { id: 'Q21077' } } } },
          { rank: 'deprecated', mainsnak: { datavalue: { value: { id: 'Q999' } } } },
          { rank: 'normal', mainsnak: { datavalue: { value: { id: 'Q1061903' } } } },
        ],
      },
    },
  },
};
const p966 = (...ids: string[]) => ({ P966: ids.map(id => ({ rank: 'normal', mainsnak: { datavalue: { value: id } } })) });
const labels = {
  entities: {
    Q165711: { labels: { en: { value: 'Sire' } }, claims: p966('BE0FEC81-5C18-4494-8BBF-0D81DEC006BF') },
    Q2016567: { labels: { en: { value: 'Maverick' } }, claims: p966('79afd9ce-c6b2-4e9a-9b23-a13e25d70688') },
    Q21077: { labels: { en: { value: 'Warner Music Group' } }, claims: p966('85010168-8987-4540-a058-296d426c3981', '11111111-2222-4333-8444-555555555555') },
    // A company with no MusicBrainz label id: dropped.
    Q1061903: { labels: { en: { value: 'Live Nation Entertainment' } }, claims: {} },
  },
};

const originalFetch = global.fetch;
afterEach(() => { global.fetch = originalFetch; });

describe('wikidataArtistLabels', () => {
  it("resolves an artist's record labels to MusicBrainz label ids, with years, in two requests", async () => {
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(artist), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(labels), { status: 200 }));
    global.fetch = fetchMock as unknown as typeof fetch;
    expect(await wikidataArtistLabels('Q1744')).toEqual([
      { labelMbid: 'be0fec81-5c18-4494-8bbf-0d81dec006bf', labelName: 'Sire', begin: '1982', end: '1994' },
      { labelMbid: '79afd9ce-c6b2-4e9a-9b23-a13e25d70688', labelName: 'Maverick', begin: '1992', end: '2004' },
      { labelMbid: '85010168-8987-4540-a058-296d426c3981', labelName: 'Warner Music Group', begin: null, end: null },
      { labelMbid: '11111111-2222-4333-8444-555555555555', labelName: 'Warner Music Group', begin: null, end: null },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // The deprecated claim isn't asked about.
    expect(String(fetchMock.mock.calls[1][0])).toContain(encodeURIComponent('Q165711|Q2016567|Q21077|Q1061903'));
  });

  it('asks once when the artist has no record label, and not at all for a bad id', async () => {
    const fetchMock = jest.fn().mockResolvedValueOnce(new Response(JSON.stringify({ entities: { Q5: { claims: {} } } }), { status: 200 }));
    global.fetch = fetchMock as unknown as typeof fetch;
    expect(await wikidataArtistLabels('Q5')).toEqual([]);
    expect(await wikidataArtistLabels('not-an-id')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
