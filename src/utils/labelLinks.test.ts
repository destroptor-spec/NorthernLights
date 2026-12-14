import { labelPillText, linkLabelsInText, type LinkableLabel } from './labelLinks';

const anjunabeats: LinkableLabel = { labelId: 'l-beats', names: ['Anjunabeats', 'Anjunabeats Records'] };
const anjunadeep: LinkableLabel = { labelId: 'l-deep', names: ['Anjunadeep', 'Anjunadeep Records'] };
const ultra: LinkableLabel = { labelId: 'l-ultra', names: ['Ultra', 'Ultra Records'] };
const columbia: LinkableLabel = { labelId: 'l-col', names: ['Columbia', 'Columbia Records'] };
const island: LinkableLabel = { labelId: 'l-island', names: ['Island', 'Island Records'] };

const linked = (text: string, labels: LinkableLabel[]) =>
  linkLabelsInText(text, labels).filter(p => p.labelId).map(p => `${p.text}→${p.labelId}`);

describe('linkLabelsInText', () => {
  it("links the artist's labels where the bio first names them, and keeps the text whole", () => {
    const bio = 'In 2000 they founded Anjunabeats. In 2005 came Anjunadeep, and Anjunabeats grew.';
    const parts = linkLabelsInText(bio, [anjunabeats, anjunadeep]);
    expect(parts.map(p => p.text).join('')).toBe(bio);
    expect(linked(bio, [anjunabeats, anjunadeep])).toEqual(['Anjunabeats→l-beats', 'Anjunadeep→l-deep']);
  });

  it('prefers the longer name and links only labels in the relation set', () => {
    expect(linked('He signed with Columbia Records in 1961, later Asylum Records.', [columbia]))
      .toEqual(['Columbia Records→l-col']);
  });

  it('leaves a name inside a longer proper name, other cases, and parts of words alone', () => {
    expect(linked('They headlined Ultra Music Festival in Miami.', [ultra])).toEqual([]);
    expect(linked('Their Anjunabeats Volume One mix sold well.', [anjunabeats])).toEqual([]);
    expect(linked('Recorded on an island off Norway.', [island])).toEqual([]);
    expect(linked('The Islanders played on.', [island])).toEqual([]);
    expect(linked('Pre-Columbia days were quiet.', [columbia])).toEqual([]);
    // A sentence's first word or a year before the name is no proper name.
    expect(linked('Ultra signed him in 2014.', [ultra])).toEqual(['Ultra→l-ultra']);
    expect(linked('By 2016 Ultra had released three of his singles.', [ultra])).toEqual(['Ultra→l-ultra']);
  });

  it('keeps a name plain when it could mean two of the labels', () => {
    const one = { labelId: 'a', names: ['Maverick'] };
    const two = { labelId: 'b', names: ['Maverick', 'Maverick Recording Company'] };
    expect(linked('She founded Maverick in 1992; Maverick Recording Company followed.', [one, two]))
      .toEqual(['Maverick Recording Company→b']);
  });
});

describe('labelPillText', () => {
  it('says how the artist is related, with years for a contract', () => {
    expect(labelPillText({ name: 'Liquicity', releases: 4, relations: [{ kind: 'founder', from: null, to: null }] })).toBe('Founder · Liquicity');
    expect(labelPillText({ name: 'Kygo', releases: 2, relations: [{ kind: 'own', from: null, to: null }] })).toBe('Own label · Kygo');
    expect(labelPillText({ name: 'Maverick', releases: 3, relations: [{ kind: 'signed', from: '1992', to: '2004-06' }] })).toBe('Signed 1992–2004 · Maverick');
    expect(labelPillText({ name: 'Ultra', releases: 0, relations: [{ kind: 'signed', from: '2014', to: null }] })).toBe('Signed since 2014 · Ultra');
    expect(labelPillText({ name: 'Sony Music', releases: 6, relations: [{ kind: 'signed', from: null, to: null }] })).toBe('Sony Music');
    expect(labelPillText({ name: 'Sire', releases: 0, relations: [{ kind: 'signed', from: null, to: null }] })).toBe('Signed · Sire');
    expect(labelPillText({ name: 'Hospital Records', releases: 2, relations: [] })).toBe('Hospital Records');
  });
});
