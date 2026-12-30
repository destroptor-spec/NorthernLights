import { lastFmBioDescribesLabel, pickReleaseLabel, plainText, pickSearchHit, suggestedReleaseLabel } from './labelEnrichment.service';

const A = '4fcdf709-d710-4524-ae76-0d1c19c77d42';
const B = 'c595c289-47ce-4fba-b999-b87503e8cb71';

describe('which MusicBrainz label a label is', () => {
  it('takes the release label-info entry with the same match key, only when it is one label', () => {
    expect(pickReleaseLabel('columbia', [{ mbid: A, name: 'Columbia Records' }, { mbid: B, name: 'Sony Music' }])).toBe(A);
    // The files say "Atlantic Records UK", MusicBrainz "Atlantic": not taken (review proposes it later).
    expect(pickReleaseLabel('atlantic uk', [{ mbid: A, name: 'Atlantic' }])).toBeNull();
    expect(pickReleaseLabel('columbia', [{ mbid: A, name: 'Columbia' }, { mbid: B, name: 'Columbia Records' }])).toBeNull();
  });

  it('takes a search hit only when exactly one label matches by name or alias', () => {
    expect(pickSearchHit('liquicity', [{ mbid: A, name: 'Liquicity', aliases: [] }, { mbid: B, name: 'Liquid V', aliases: [] }])).toBe(A);
    expect(pickSearchHit('wb', [{ mbid: B, name: 'Warner Bros. Records', aliases: ['WB Records'] }])).toBe(B);
    // Two labels of one name (Lofi Records, Good Looking Records): neither.
    expect(pickSearchHit('lofi', [{ mbid: A, name: 'Lofi Records', aliases: [] }, { mbid: B, name: 'Lofi Records', aliases: [] }])).toBeNull();
    expect(pickSearchHit('avenue', [])).toBeNull();
  });
});

describe('suggestedReleaseLabel', () => {
  const label = (matchKey: string, mbid: string | null = null) => ({ id: matchKey, matchKey, mbid });

  it('keeps MusicBrainz\'s other name for a release\'s one label, for review', () => {
    const ref = { mbid: A, name: 'Atlantic' };
    expect(suggestedReleaseLabel([label('atlantic records uk')], [ref])).toEqual({ labelId: 'atlantic records uk', ref });
  });

  it('asks nothing when the release has several labels, the name matches or the label is known', () => {
    expect(suggestedReleaseLabel([label('a'), label('b')], [{ mbid: A, name: 'Atlantic' }])).toBeNull();
    expect(suggestedReleaseLabel([label('atlantic uk')], [{ mbid: A, name: 'Atlantic' }, { mbid: B, name: 'Rhino' }])).toBeNull();
    expect(suggestedReleaseLabel([label('atlantic')], [{ mbid: A, name: 'Atlantic Records' }])).toBeNull();
    expect(suggestedReleaseLabel([label('atlantic uk', B)], [{ mbid: A, name: 'Atlantic' }])).toBeNull();
    expect(suggestedReleaseLabel([label('atlantic uk')], [])).toBeNull();
  });
});

describe('plainText', () => {
  it('drops tags and decodes each entity once', () => {
    expect(plainText('<b>Above &amp; Beyond</b>&nbsp;&quot;live&quot; ')).toBe('Above & Beyond "live"');
    expect(plainText('written &amp;lt;b&amp;gt; and &amp;quot;')).toBe('written &lt;b&gt; and &quot;');
  });
});

describe('lastFmBioDescribesLabel', () => {
  // First sentences of Last.fm's bios, 14 Dec 2026.
  it('accepts bios whose subject is a label', () => {
    expect(lastFmBioDescribesLabel('Liquicity', 'Liquicity is a Dutch liquid drum and bass record label, YouTube channel and events promoter, run by Maris Goudzwaard and Mark van der Schoot since 2011.')).toBe(true);
    expect(lastFmBioDescribesLabel('Anjunadeep', 'Anjunadeep is an independent label based in London, set up in 2005 by Above & Beyond. In its early years…')).toBe(true);
  });

  it('turns down bios about a band, a duo or a channel of that name', () => {
    expect(lastFmBioDescribesLabel('Anjunabeats', 'Anjunabeats is Jono Grant and Paavo Siljamaki. They were later joined by Tony to become Above & Beyond.')).toBe(false);
    expect(lastFmBioDescribesLabel('Columbia', 'There are at least three bands called "Columbia". One of them is a Canadian rock band.')).toBe(false);
    expect(lastFmBioDescribesLabel('Monstercat', 'Monstercat Media is a YouTube channel set up for the sole purpose of sharing EDM.')).toBe(false);
    // "label" only in a later sentence doesn't count.
    expect(lastFmBioDescribesLabel('Kygo', 'Kygo is a Norwegian DJ. He runs a record label called Palm Tree Records.')).toBe(false);
  });
});
