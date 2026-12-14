/** @jest-environment node */
jest.mock('music-metadata', () => ({}), { virtual: true });
jest.mock('../database', () => ({ initDB: jest.fn() }));
import {
  interleave, labelRadioAvailable, labelRadioPaths, labelRadioTitle, LABEL_RADIO_MAX_SPREAD, LABEL_RADIO_MIN_ANALYSED,
} from './labelRadio.service';
import { genrePath } from './genreTaxonomy/paths';

describe('Label Radio', () => {
  it('is offered for a label with a sound of its own, and never for a major', () => {
    // Spreads measured on a real library (mean cosine distance to the centroid).
    for (const spread of [0.118, 0.142, 0.146, 0.151, 0.160, 0.21]) expect(labelRadioAvailable(200, spread)).toBe(true);
    for (const spread of [0.27, 0.346, 0.368]) expect(labelRadioAvailable(2000, spread)).toBe(false);
    expect(labelRadioAvailable(200, LABEL_RADIO_MAX_SPREAD)).toBe(true);
  });

  it('needs a few analysed tracks', () => {
    expect(labelRadioAvailable(LABEL_RADIO_MIN_ANALYSED - 1, 0.1)).toBe(false);
    expect(labelRadioAvailable(LABEL_RADIO_MIN_ANALYSED, 0.1)).toBe(true);
    expect(labelRadioAvailable(40, null)).toBe(false);
  });

  it('spreads the label\'s own tracks through the radio, first track its own', () => {
    const mixed = interleave(['A', 'B', 'C'], ['1', '2', '3', '4', '5', '6', '7', '8', '9']);
    expect(mixed).toHaveLength(12);
    expect(mixed[0]).toBe('A');
    expect(mixed.filter(x => /[A-Z]/.test(x))).toEqual(['A', 'B', 'C']);
    expect(mixed.indexOf('B')).toBe(4);
    expect(mixed.indexOf('C')).toBe(8);
    expect(interleave([], ['1', '2'])).toEqual(['1', '2']);
    expect(interleave(['A', 'B'], [])).toEqual(['A', 'B']);
  });

  it('aims at the label\'s strongest styles and the genre they sit in', () => {
    const paths = labelRadioPaths([
      { genre: 'Electronic', style: null, share: 0.9 },
      { genre: 'Electronic', style: 'Drum n Bass', share: 0.7 },
      { genre: 'Electronic', style: 'Liquid Funk', share: 0.2 },
      { genre: 'Electronic', style: 'Downtempo', share: 0.05 },
      { genre: 'Electronic', style: 'Dubstep', share: 0.04 },
      { genre: 'Electronic', style: 'Ambient', share: 0.03 },
    ]);
    expect(paths).toEqual([
      genrePath('Electronic', 'Drum n Bass'), genrePath('Electronic', 'Liquid Funk'),
      genrePath('Electronic', 'Downtempo'), genrePath('Electronic', 'Dubstep'), genrePath('Electronic'),
    ]);
    expect(labelRadioPaths([{ genre: 'Jazz', style: null, share: 1 }])).toEqual([genrePath('Jazz')]);
    expect(labelRadioPaths([])).toEqual([]);
  });

  it('is titled after the label, and the genre or style it is narrowed to', () => {
    expect(labelRadioTitle('Liquicity')).toBe('Liquicity Radio');
    expect(labelRadioTitle('Columbia', { genre: 'Electronic', style: 'Drum n Bass' })).toBe('Columbia · Drum n Bass Radio');
    expect(labelRadioTitle('Columbia', { genre: 'Jazz', style: null })).toBe('Columbia · Jazz Radio');
  });
});
