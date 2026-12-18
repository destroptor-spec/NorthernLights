import { collabCredits, releaseCollab, withPartners } from '../artistCollabs';

const collab = {
  id: 'mrl', name: 'Macklemore & Ryan Lewis', imageUrl: null,
  members: [{ id: 'm', name: 'Macklemore', imageUrl: null }, { id: 'r', name: 'Ryan Lewis', imageUrl: null }],
};

describe('collaboration releases on a member page', () => {
  const credits = collabCredits([collab]);

  it('credits a release to the collaboration, by track owner or album credit', () => {
    expect(releaseCollab(credits, [{ artistId: 'mrl' }], 'Whoever')).toBe('Macklemore & Ryan Lewis');
    expect(releaseCollab(credits, [{ artistId: 'x' }], 'Macklemore & Ryan Lewis')).toBe('Macklemore & Ryan Lewis');
    expect(releaseCollab(credits, [{ artistId: 'r' }], 'Ryan Lewis')).toBeNull();
    expect(releaseCollab(new Map(), [{ artistId: 'mrl' }], 'Macklemore & Ryan Lewis')).toBeNull();
  });

  it('words the other members for About', () => {
    expect(withPartners(['Ryan Lewis'])).toBe('with Ryan Lewis');
    expect(withPartners(['A', 'B', 'C'])).toBe('with A, B and C');
  });
});
