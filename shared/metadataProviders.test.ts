import { DEFAULT_METADATA_PROVIDER_PRIORITY, isGeniusPlaceholderImage, normaliseMetadataProviderPriority, popularTracksAvailable } from './metadataProviders';

describe('normaliseMetadataProviderPriority', () => {
  it('gives the defaults when nothing is stored', () => {
    expect(normaliseMetadataProviderPriority(null)).toEqual(DEFAULT_METADATA_PROVIDER_PRIORITY);
  });

  it('keeps a stored order, drops unknown and unsupported providers and repeats', () => {
    expect(normaliseMetadataProviderPriority({
      artistImage: ['genius', 'musicbrainz', 'lastfm', 'genius', 'spotify'],
      artistBanner: [],
      artistBio: ['genius'],
      albumArt: ['lastfm', 'musicbrainz'],
    })).toEqual({
      artistImage: ['genius', 'lastfm'],
      artistBanner: [],
      artistBio: ['genius'],
      albumArt: ['lastfm', 'musicbrainz'],
      // Saved before "Popular tracks" and the label items existed: the default order.
      popularTracks: ['lastfm', 'listenbrainz'],
      labelLogo: ['fanarttv', 'wikimedia'],
      labelInfo: ['musicbrainz', 'wikipedia', 'lastfm'],
    });
  });

  it('follows the old single choices for items not stored yet', () => {
    expect(normaliseMetadataProviderPriority(undefined, {
      providerArtistImage: 'genius',
      providerArtistArtwork: 'none',
      providerArtistBio: 'lastfm',
      providerAlbumArt: 'genius',
    })).toEqual({
      artistImage: ['genius', 'lastfm'],
      artistBanner: [],
      artistBio: ['lastfm', 'genius'],
      // The Cover Art Archive was always asked first for a release the files name.
      albumArt: ['musicbrainz', 'genius', 'lastfm'],
      popularTracks: ['lastfm', 'listenbrainz'],
      labelLogo: ['fanarttv', 'wikimedia'],
      labelInfo: ['musicbrainz', 'wikipedia', 'lastfm'],
    });
  });

  it('ignores an old choice the item never supported', () => {
    expect(normaliseMetadataProviderPriority(undefined, { providerArtistImage: 'musicbrainz' }).artistImage)
      .toEqual(DEFAULT_METADATA_PROVIDER_PRIORITY.artistImage);
  });

  it('does not share the default lists with the result', () => {
    normaliseMetadataProviderPriority(null).artistImage.push('musicbrainz');
    expect(DEFAULT_METADATA_PROVIDER_PRIORITY.artistImage).toEqual(['lastfm', 'genius']);
  });
});

describe('isGeniusPlaceholderImage', () => {
  it('knows Genius’s stock pictures and nothing else', () => {
    expect(isGeniusPlaceholderImage('https://assets.genius.com/images/default_cover_image.png?1700000000')).toBe(true);
    expect(isGeniusPlaceholderImage('https://assets.genius.com/images/default_avatar_300.png')).toBe(true);
    expect(isGeniusPlaceholderImage('https://images.genius.com/0f3a1b.1000x1000x1.jpg')).toBe(false);
    expect(isGeniusPlaceholderImage(null)).toBe(false);
  });
});

describe('popularTracksAvailable', () => {
  const order = (popularTracks: Array<'lastfm' | 'listenbrainz'>) => ({ ...DEFAULT_METADATA_PROVIDER_PRIORITY, popularTracks });

  it('is on with ListenBrainz on the list, which needs no key', () => {
    expect(popularTracksAvailable(order(['listenbrainz']), 'none')).toBe(true);
    expect(popularTracksAvailable(order(['lastfm', 'listenbrainz']), 'free')).toBe(true);
  });

  it('counts Last.fm only while its key has Pro (or is not checked yet)', () => {
    expect(popularTracksAvailable(order(['lastfm']), 'pro')).toBe(true);
    expect(popularTracksAvailable(order(['lastfm']), 'unknown')).toBe(true);
    expect(popularTracksAvailable(order(['lastfm']), 'free')).toBe(false);
    expect(popularTracksAvailable(order(['lastfm']), 'none')).toBe(false);
  });

  it('is off with an empty list', () => {
    expect(popularTracksAvailable(order([]), 'pro')).toBe(false);
  });

  it('rejects ListenBrainz for any other item', () => {
    expect(normaliseMetadataProviderPriority({ artistImage: ['listenbrainz', 'genius'] }).artistImage).toEqual(['genius']);
  });
});

describe('label items', () => {
  it('keep a saved label order and drop providers that have no label data', () => {
    const priority = normaliseMetadataProviderPriority({ labelLogo: ['wikimedia', 'lastfm', 'fanarttv'], labelInfo: ['lastfm', 'genius'] });
    expect(priority.labelLogo).toEqual(['wikimedia', 'fanarttv']);
    expect(priority.labelInfo).toEqual(['lastfm']);
  });
});
