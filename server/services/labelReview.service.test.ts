import { looseLabelKey, proposeLabelSplit, unsureSplit } from './labelReview.service';
import { labelMatchKey } from '../../shared/labelCredits';

const keys = (...names: string[]) => new Set(names.map(labelMatchKey));

describe('proposeLabelSplit', () => {
  // The library's labels, from the dev library's joined names (14 Dec 2026).
  const known = keys('Columbia', 'Legacy', 'Sony BMG Music Entertainment', 'BMG', 'RCA', 'Atlantic', 'Grand Hustle', 'Island', 'ZTT',
    'Bite This!', 'Deadbeats', '19 Recordings', 'Poe Boy', 'Universal', 'Motown', 'EMI', 'Medley', 'Victor', 'Music');

  it('splits names joined at a comma, a " - " or a case change into labels the library has', () => {
    expect(proposeLabelSplit('Columbia,Legacy', known)).toEqual(['Columbia', 'Legacy']);
    expect(proposeLabelSplit('Columbia,Legacy,Sony BMG Music Entertainment', known)).toEqual(['Columbia', 'Legacy', 'Sony BMG Music Entertainment']);
    expect(proposeLabelSplit('BMGRCA', known)).toEqual(['BMG', 'RCA']);
    expect(proposeLabelSplit('AtlanticGrand Hustle', known)).toEqual(['Atlantic', 'Grand Hustle']);
    expect(proposeLabelSplit('IslandZTT', known)).toEqual(['Island', 'ZTT']);
    expect(proposeLabelSplit('Bite This!Deadbeats', known)).toEqual(['Bite This', 'Deadbeats']);
    expect(proposeLabelSplit('RCA19 Recordings', known)).toEqual(['RCA', '19 Recordings']);
    expect(proposeLabelSplit('Poe Boy - Atlantic', known)).toEqual(['Poe Boy', 'Atlantic']);
  });

  it('leaves names of their own: a plain space, a hyphen, a word alone, a known piece missing', () => {
    expect(proposeLabelSplit('Universal Motown', known)).toBeNull();
    expect(proposeLabelSplit('RCA Victor', known)).toBeNull();
    expect(proposeLabelSplit('EMI‐Medley', known)).toBeNull();
    expect(proposeLabelSplit('EMI Music', known)).toBeNull();
    expect(proposeLabelSplit('Columbia,Nowhere', known)).toBeNull();
    expect(proposeLabelSplit('Columbia', known)).toBeNull();
  });
});

describe('unsureSplit', () => {
  it('cuts where a lowercase run meets a capitalised word', () => {
    expect(unsureSplit('GoodGroove')).toEqual(['Good', 'Groove']);
    expect(unsureSplit('Universal MotownIsland Records Group')).toEqual(['Universal Motown', 'Island Records Group']);
    expect(unsureSplit('LaFace Records')).toBeNull();
  });
});

describe('looseLabelKey', () => {
  it('groups spellings by their name words', () => {
    expect(looseLabelKey(labelMatchKey('YoYo Records'))).toBe(looseLabelKey(labelMatchKey('Yo-Yo Records')));
    expect(looseLabelKey(labelMatchKey('Elektra Entertainment'))).toBe(looseLabelKey(labelMatchKey('Elektra')));
    expect(looseLabelKey(labelMatchKey('Atlantic Records UK'))).toBe('atlantic');
    expect(looseLabelKey(labelMatchKey('Liquicity'))).not.toBe(looseLabelKey(labelMatchKey('Liquid V')));
  });
});
