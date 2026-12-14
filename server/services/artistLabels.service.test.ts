import { DEFAULT_METADATA_PROVIDER_PRIORITY } from '../../shared/metadataProviders';
import { labelLinkNames, presentArtistLabels } from './artistLabels.service';

jest.mock('../database', () => ({}));

const priority = DEFAULT_METADATA_PROVIDER_PRIORITY;

describe('labelLinkNames', () => {
  it("adds the \"Records\" form, and leaves out the artist's own name and very short names", () => {
    expect(labelLinkNames('Above & Beyond', ['Anjunabeats', 'Anjunabeats Records', 'anjunabeats'])).toEqual(['Anjunabeats', 'Anjunabeats Records']);
    expect(labelLinkNames('Kygo', ['Kygo', 'Kygo Records'])).toEqual([]);
    expect(labelLinkNames('Kygo', ['XL'])).toEqual(['XL Records']);
    // A company's name gets no "Records".
    expect(labelLinkNames('Kygo', ['Ultra Records, LLC', 'Sony Music', 'RCA Records Label'])).toEqual(['Ultra Records, LLC', 'Sony Music', 'RCA Records Label']);
  });
});

describe('presentArtistLabels', () => {
  const catalogue = [
    { labelId: 'l-sony', name: 'Sony Music', releases: 6 },
    { labelId: 'l-ultra', name: 'Ultra', releases: 2 },
  ];
  const relations = [
    { labelId: 'l-ultra', name: 'Ultra', providerName: 'Ultra Records', source: 'wikidata' as const, kind: 'signed' as const, begin: '2014', end: null },
    { labelId: 'l-ultra', name: 'Ultra', providerName: 'Ultra Music', source: 'musicbrainz' as const, kind: 'contract' as const, begin: '2013', end: '2016' },
    { labelId: 'l-palm', name: 'Palm Tree Records', providerName: 'Palm Tree Records', source: 'musicbrainz' as const, kind: 'founder' as const, begin: '2018', end: '2018' },
    { labelId: 'l-kygo', name: 'Kygo', providerName: 'Kygo', source: 'musicbrainz' as const, kind: 'personal' as const, begin: null, end: null },
  ];
  const spellings = new Map([['l-sony', ['Sony Music', 'Sony Music Entertainment']]]);

  it('lists its own releases\' labels first, with what the providers say, and the names to link', () => {
    const { labels } = presentArtistLabels('Kygo', catalogue, relations, spellings, priority);
    expect(labels.map(l => [l.name, l.releases, l.relations])).toEqual([
      ['Sony Music', 6, []],
      // Two sources' contracts: the earliest start, and still running by Wikidata's.
      ['Ultra', 2, [{ kind: 'signed', from: '2013', to: null }]],
      ['Kygo', 0, [{ kind: 'own', from: null, to: null }]],
      ['Palm Tree Records', 0, [{ kind: 'founder', from: null, to: null }]],
    ]);
    expect(labels[0].names).toEqual(['Sony Music', 'Sony Music Entertainment']);
    expect(labels[1].names).toEqual(['Ultra', 'Ultra Records', 'Ultra Music']);
    // The artist's own name never links: its bio is full of it.
    expect(labels[2].names).toEqual([]);
  });

  it("shows a provider's relations only while it is on the admin's Label info list; the files' labels always", () => {
    const filesOnly = presentArtistLabels('Kygo', catalogue, relations, spellings, { ...priority, labelInfo: [] });
    expect(filesOnly.labels.map(l => [l.name, l.relations.length])).toEqual([['Sony Music', 0], ['Ultra', 0]]);
    const wikipediaOnly = presentArtistLabels('Kygo', catalogue, relations, spellings, { ...priority, labelInfo: ['wikipedia'] });
    expect(wikipediaOnly.labels.find(l => l.name === 'Ultra')?.relations).toEqual([{ kind: 'signed', from: '2014', to: null }]);
    expect(wikipediaOnly.labels.some(l => l.name === 'Kygo')).toBe(false);
  });
});
