import { collabCredits, releaseCollab, withCollabMembers } from '../artistCollabs';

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
});

describe('Go to Artist', () => {
  const index = new Map([
    ['mrl', [{ id: 'm', name: 'Macklemore' }, { id: 'r', name: 'Ryan Lewis' }]],
    ['macklemore & ryan lewis', [{ id: 'm', name: 'Macklemore' }, { id: 'r', name: 'Ryan Lewis' }]],
  ]);

  it("lists a collaboration's members after it, each artist once", () => {
    expect(withCollabMembers([{ id: 'mrl', name: 'Macklemore & Ryan Lewis' }, { id: 'rd', name: 'Ray Dalton' }], index).map(a => a.name))
      .toEqual(['Macklemore & Ryan Lewis', 'Macklemore', 'Ryan Lewis', 'Ray Dalton']);
    expect(withCollabMembers([{ id: null, name: 'Macklemore & Ryan Lewis' }, { id: 'm', name: 'Macklemore' }], index).map(a => a.id))
      .toEqual([null, 'm', 'r']);
    expect(withCollabMembers([{ id: 'x', name: 'Solo' }], index)).toEqual([{ id: 'x', name: 'Solo' }]);
  });
});
