/**
 * @jest-environment node
 */
import { mountsFor, parseMountInfo } from './mounts';

const INFO = [
  '22 1 0:21 / / rw,relatime shared:1 - overlay overlay rw,lowerdir=/x',
  '30 22 0:40 / /mnt/music ro,relatime - virtiofs music rw',
  '31 30 0:41 / /mnt/music/Live\\040Sets rw,relatime master:2 - nfs nas:/live rw',
  '40 22 0:50 / /data rw - ext4 /dev/sda1 rw',
].join('\n');

describe('mounts', () => {
  it('reads mount point, type and read-only from mountinfo, never the source', () => {
    expect(parseMountInfo(INFO)[1]).toEqual({ mountPoint: '/mnt/music', fsType: 'virtiofs', readOnly: true });
    expect(JSON.stringify(parseMountInfo(INFO))).not.toContain('nas:');
  });

  it('finds the deepest mount holding each folder, with escaped spaces', () => {
    expect(mountsFor(['/mnt/music/Artists', '/mnt/music/Live Sets/2019', '/srv/other'], INFO)).toEqual([
      { root: '/mnt/music/Artists', mountPoint: '/mnt/music', fsType: 'virtiofs', readOnly: true },
      { root: '/mnt/music/Live Sets/2019', mountPoint: '/mnt/music/Live Sets', fsType: 'nfs', readOnly: false },
      { root: '/srv/other', mountPoint: '/', fsType: 'overlay', readOnly: false },
    ]);
  });

  it('does not take a sibling with a common prefix for the parent', () => {
    expect(mountsFor(['/mnt/musicbox'], INFO)[0].mountPoint).toBe('/');
  });

  it('gives nothing where mountinfo is unavailable', () => {
    expect(mountsFor(['/music'], null)).toEqual([]);
  });
});
