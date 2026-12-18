import { collabPartners, releasePartners, withPartners } from '../artistCollabs';

const collab = {
  id: 'mrl', name: 'Macklemore & Ryan Lewis', imageUrl: null,
  members: [{ id: 'm', name: 'Macklemore', imageUrl: null }, { id: 'r', name: 'Ryan Lewis', imageUrl: null }],
};

describe('collaboration releases on a member page', () => {
  const partners = collabPartners([collab], 'm');

  it('marks a release by the collaboration with the other members, by track owner or album credit', () => {
    expect(releasePartners(partners, [{ artistId: 'mrl' }], 'Whoever')).toEqual(['Ryan Lewis']);
    expect(releasePartners(partners, [{ artistId: 'x' }], 'Macklemore & Ryan Lewis')).toEqual(['Ryan Lewis']);
    expect(releasePartners(partners, [{ artistId: 'm' }], 'Macklemore')).toBeNull();
    expect(releasePartners(new Map(), [{ artistId: 'mrl' }], 'Macklemore & Ryan Lewis')).toBeNull();
  });

  it('words the other members', () => {
    expect(withPartners(['Ryan Lewis'])).toBe('with Ryan Lewis');
    expect(withPartners(['A', 'B', 'C'])).toBe('with A, B and C');
  });
});
