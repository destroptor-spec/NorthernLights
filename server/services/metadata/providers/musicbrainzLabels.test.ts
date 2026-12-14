import { readFileSync } from 'fs';
import path from 'path';

jest.mock('../../musicbrainz.service', () => ({ mbFetch: jest.fn() }));

import { mbFetch } from '../../musicbrainz.service';
import { artistLabelRelations, commonsFileName, linkedWikidataId, mbArtistLabels, mbRead, parseMbLabel, releaseLabels } from './musicbrainzLabels';

// Trimmed copies of MusicBrainz's answers on 14 Dec 2026.
const fixture = (name: string) => JSON.parse(readFileSync(path.join(__dirname, '__fixtures__', name), 'utf8'));
const anjunabeats = fixture('mb-label-anjunabeats.json');
const warnerBros = fixture('mb-label-warner-bros-records.json');
const madonna = fixture('mb-artist-madonna-labels.json');

describe('parseMbLabel', () => {
  it('keeps the facts, the links worth showing, owners, imprints and founders, and leaves staff positions out', () => {
    const label = parseMbLabel(anjunabeats)!;
    expect(label).toMatchObject({
      name: 'Anjunabeats', type: 'Original Production', area: 'United Kingdom', begin: '2000-04-01', end: null,
      labelCode: null, wikidataId: 'Q551566', commonsLogo: null,
    });
    expect(label.relations.filter(r => r.kind === 'founder').map(r => r.targetName))
      .toEqual(['Jono Grant', 'Paavo Siljamäki', 'Above & Beyond']);
    expect(label.relations.filter(r => r.kind === 'owned-by').map(r => r.targetName)).toEqual(['Involved Group']);
    expect(label.relations.filter(r => r.kind === 'owns').map(r => r.targetName))
      .toEqual(['CDjshop.com', 'AnjunaDigital', 'Anjunadeep', 'Reflections', 'Anjunachill']);
    // "creative position at", "producer position at": staff, not kept.
    expect(label.relations.map(r => r.targetName)).not.toContain('Ben Chadwick');
    expect(label.links).toContainEqual({ url: 'https://anjunabeats.com/', type: 'official site' });
  });

  it('reads an imprint, its rename and its Commons logo', () => {
    const label = parseMbLabel(warnerBros)!;
    expect(label).toMatchObject({ type: 'Imprint', labelCode: 392, begin: '1958-03-19', end: '2019-05-28', commonsLogo: 'Warner_Bros._Records_Logo_2002.svg' });
    expect(label.relations.find(r => r.kind === 'renamed-to')).toMatchObject({ targetName: 'Warner Records', begin: '2019-05-28' });
    // "imprint" backwards: Warner Bros. Records is an imprint of Warner Bros. Records Inc.
    expect(label.relations.filter(r => r.kind === 'owned-by').map(r => r.targetName))
      .toEqual(['Warner Bros. Records Inc.', 'Warner–Pioneer Corporation']);
    expect(label.relations.some(r => r.kind === 'contract')).toBe(true);
    // Distribution and reissue relations aren't kept; the logo link isn't a link to show.
    expect(label.relations.map(r => r.targetName)).not.toContain('NPG Records');
    expect(label.links.some(link => link.type === 'logo')).toBe(false);
  });

  it('takes Commons logo files only', () => {
    expect(commonsFileName('https://commons.wikimedia.org/wiki/File:Columbia_Records_logo.svg')).toBe('Columbia_Records_logo.svg');
    expect(commonsFileName('https://i.imgur.com/abc.png')).toBeNull();
    expect(commonsFileName('https://static.wikia.nocookie.net/logos/images/x.png')).toBeNull();
  });
});

describe('releaseLabels', () => {
  it('lists each label of a co-release once', () => {
    expect(releaseLabels({
      'label-info': [
        { 'catalog-number': 'A1', label: { id: '011d1192-6f65-45bd-85c4-0400dd45693e', name: 'Columbia' } },
        { 'catalog-number': 'A2', label: { id: '011d1192-6f65-45bd-85c4-0400dd45693e', name: 'Columbia' } },
        { 'catalog-number': null, label: null },
        { label: { id: 'c595c289-47ce-4fba-b999-b87503e8cb71', name: 'Warner Bros. Records' } },
      ],
    })).toEqual([
      { mbid: '011d1192-6f65-45bd-85c4-0400dd45693e', name: 'Columbia' },
      { mbid: 'c595c289-47ce-4fba-b999-b87503e8cb71', name: 'Warner Bros. Records' },
    ]);
    expect(releaseLabels(null)).toEqual([]);
  });
});

describe('mbRead', () => {
  beforeEach(() => jest.mocked(mbFetch).mockReset());

  it('asks again after MusicBrainz sheds load, and gives null for 404', async () => {
    jest.mocked(mbFetch)
      .mockRejectedValueOnce(new Error('MusicBrainz HTTP 503'))
      .mockResolvedValueOnce({ id: 'x' });
    await expect(mbRead('https://musicbrainz.org/ws/2/label/x', [0])).resolves.toEqual({ id: 'x' });
    jest.mocked(mbFetch).mockRejectedValueOnce(new Error('MusicBrainz HTTP 404'));
    await expect(mbRead('https://musicbrainz.org/ws/2/label/y', [0])).resolves.toBeNull();
  });

  it('gives up after its retries', async () => {
    jest.mocked(mbFetch).mockRejectedValue(new Error('MusicBrainz HTTP 503'));
    await expect(mbRead('https://musicbrainz.org/ws/2/label/x', [0, 0])).rejects.toThrow('503');
    expect(mbFetch).toHaveBeenCalledTimes(3);
  });
});

describe("an artist's labels", () => {
  it('keeps founder, personal label and recording contract, with years', () => {
    expect(artistLabelRelations(madonna.relations)).toEqual([
      { kind: 'founder', labelMbid: '79afd9ce-c6b2-4e9a-9b23-a13e25d70688', labelName: 'Maverick', begin: '1992', end: '1992' },
      { kind: 'founder', labelMbid: 'fae857b1-f321-4394-845d-402537840ecc', labelName: 'Maverick Recording Company', begin: '1992', end: '1992' },
      { kind: 'personal', labelMbid: 'ed4403cd-ca50-4f59-a742-d14394fe3a2c', labelName: 'Boy Toy Inc.', begin: null, end: null },
      { kind: 'contract', labelMbid: '79afd9ce-c6b2-4e9a-9b23-a13e25d70688', labelName: 'Maverick', begin: '1992', end: '2004' },
    ]);
    expect(linkedWikidataId(madonna.relations)).toBe('Q1744');
  });

  it('joins two contracts with one label into one span, open while either runs', () => {
    const contract = (begin: string | null, end: string | null, ended = true) => ({
      'target-type': 'label', type: 'recording contract', begin, end, ended,
      label: { id: '011d1192-6f65-45bd-85c4-0400dd45693e', name: 'Columbia' },
    });
    expect(artistLabelRelations([contract('1961', '1972'), contract('1974', '2010')]))
      .toEqual([{ kind: 'contract', labelMbid: '011d1192-6f65-45bd-85c4-0400dd45693e', labelName: 'Columbia', begin: '1961', end: '2010' }]);
    expect(artistLabelRelations([contract('1961', '1972'), contract('1974', null, false)])[0]).toMatchObject({ begin: '1961', end: null });
    // Staff and other relations are left out.
    expect(artistLabelRelations([{ ...contract('2000', null), type: 'producer position' }])).toEqual([]);
  });

  it('asks MusicBrainz once for relations and the Wikidata item', async () => {
    jest.mocked(mbFetch).mockResolvedValueOnce(madonna);
    const result = await mbArtistLabels('79239441-bfd5-4981-a70c-55c3f15c1287');
    expect(result?.wikidataId).toBe('Q1744');
    expect(result?.relations).toHaveLength(4);
    expect(jest.mocked(mbFetch).mock.calls.at(-1)?.[0]).toContain('/artist/79239441-bfd5-4981-a70c-55c3f15c1287?inc=label-rels+url-rels');
  });
});
