import { labelCodeText, labelGlance, labelInitials, labelKind } from './labelAbout';

describe('labelInitials', () => {
  it('takes the first letters of the first two words, skipping articles', () => {
    expect(labelInitials('Good Looking Records')).toBe('GL');
    expect(labelInitials('Anjunabeats')).toBe('A');
    expect(labelInitials('The Echo Label')).toBe('EL');
    expect(labelInitials('Bite This!')).toBe('BT');
    expect(labelInitials('+31 Records')).toBe('3R');
    expect(labelInitials('ÅMV-Records')).toBe('ÅR');
    expect(labelInitials('ninja tune')).toBe('NT');
  });
});

describe('labelKind', () => {
  it('says what kind of label it is and where', () => {
    expect(labelKind({ type: 'Imprint', area: 'United States' })).toBe('Imprint · United States');
    expect(labelKind({ type: 'Original Production', area: null })).toBe('Record label');
    expect(labelKind({ type: null, area: 'Netherlands' })).toBe('Record label · Netherlands');
    expect(labelKind(null)).toBe('Record label');
  });
});

describe('labelGlance', () => {
  it('says when it was active and its label code', () => {
    expect(labelGlance({ founded: '1958-03-19', dissolved: '2019-05-28', labelCode: 392 }))
      .toEqual(['Active from 19 March 1958 to 28 May 2019.', 'Its label code is LC 00392.']);
    expect(labelGlance({ founded: '2000-04', dissolved: null, labelCode: null })).toEqual(['Founded in April 2000.']);
    expect(labelGlance({ founded: null, dissolved: '2019', labelCode: null })).toEqual(['Closed in 2019.']);
    expect(labelGlance({ founded: null, dissolved: null, labelCode: null })).toEqual([]);
    expect(labelCodeText(12345)).toBe('LC 12345');
  });
});
