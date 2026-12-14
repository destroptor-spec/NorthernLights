/**
 * @jest-environment node
 *
 * When artist tags change, mapping and fusion follow, but not for every
 * artist: an artist refreshed every few seconds (the picture backfill) once
 * rebuilt all genres and styles every minute or two.
 */
jest.mock('../../database', () => ({ initDB: jest.fn(async () => ({})), getSystemSetting: jest.fn(), setSystemSetting: jest.fn(), invalidateGenreEntityCache: jest.fn() }));
jest.mock('./mapping', () => ({ runTagMapping: jest.fn(), mappingIsCurrent: jest.fn() }));
jest.mock('./fusion', () => ({ runFusion: jest.fn(), fusionIsCurrent: jest.fn(), FUSION_VERSION: 1, getFusionStatus: jest.fn(), setTrackStyleOverride: jest.fn(), TrackStyleOverrideError: class extends Error {} }));
jest.mock('./trackGenres', () => ({}));
jest.mock('./coverage', () => ({ getMappingCoverage: jest.fn() }));
jest.mock('./seed', () => ({}));
jest.mock('./trackTags', () => ({}));
jest.mock('./artistTagBackfill', () => ({ runArtistTagBackfill: jest.fn() }));
jest.mock('./centroids', () => ({}));
jest.mock('./disputed', () => ({}));
jest.mock('../trackOrigin.service', () => ({}));

import type * as Mapping from './mapping';
import type * as Fusion from './fusion';

const fusion = { tracks: 1, durationMs: 1, byGenreSource: { tag: 0, artist: 0, audio: 0, override: 0 }, withStyle: 0, addedFromSound: 0, disputed: 0 };

let taxonomy: typeof import('./index');
let runTagMapping: jest.MockedFunction<typeof Mapping.runTagMapping>;
let runFusion: jest.MockedFunction<typeof Fusion.runFusion>;
const env = process.env.NODE_ENV;

beforeEach(async () => {
  jest.useFakeTimers();
  jest.resetModules();
  process.env.NODE_ENV = 'development';
  jest.spyOn(console, 'log').mockImplementation(() => {});
  taxonomy = await import('./index');
  // The fresh module's own mocks.
  runTagMapping = jest.requireMock('./mapping').runTagMapping;
  runFusion = jest.requireMock('./fusion').runFusion;
  runTagMapping.mockResolvedValue({ version: 1, keys: 0, mapped: 0, unmapped: 0, rowsWritten: 0, rowsRemoved: 0 });
  runFusion.mockResolvedValue(fusion as never);
});
afterEach(() => {
  jest.useRealTimers();
  process.env.NODE_ENV = env;
  jest.restoreAllMocks();
});

const settle = async (ms: number) => { await jest.advanceTimersByTimeAsync(ms); };

test("maps only the changed artists' keys, gathered, and fuses once after ten minutes", async () => {
  taxonomy.noteArtistTagsChanged(['liquid funk', 'dash berlin']);
  await settle(3000);
  taxonomy.noteArtistTagsChanged(['drum and bass']);
  await settle(5000);
  expect(runTagMapping).toHaveBeenCalledTimes(1);
  expect(runTagMapping.mock.calls[0][1]).toEqual({ full: false, keys: ['liquid funk', 'dash berlin', 'drum and bass'] });

  // The first mapping (at 8 s) planned a fusion for 10 minutes later. More artists keep
  // coming every 15 s: each is mapped, and the planned fusion is not pushed back.
  for (let i = 0; i < 39; i++) {
    taxonomy.noteArtistTagsChanged([`tag ${i}`]);
    await settle(15_000);
  }
  expect(runTagMapping).toHaveBeenCalledTimes(40);
  expect(runFusion).toHaveBeenCalledTimes(0); // 593 s in
  await settle(20_000);
  expect(runFusion).toHaveBeenCalledTimes(1);
  // Changes after it plan the next one, again 10 minutes out; none follow, so nothing else runs.
  taxonomy.noteArtistTagsChanged(['late tag']);
  await settle(5000 + 10 * 60_000);
  expect(runFusion).toHaveBeenCalledTimes(2);
  await settle(60 * 60_000);
  expect(runFusion).toHaveBeenCalledTimes(2);
});

test('rides along with a fusion a scan already planned, without delaying it', async () => {
  taxonomy.scheduleFusion(5000);
  taxonomy.noteArtistTagsChanged(['techno']);
  await settle(6000);
  expect(runFusion).toHaveBeenCalledTimes(1);
});
