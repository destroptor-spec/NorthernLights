import path from 'path';
import { readBuildInfo } from './buildInfo';

const files = (contents: Record<string, string>) => (file: string) => {
  const name = path.basename(file);
  if (!(name in contents)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
  return contents[name];
};

describe('readBuildInfo', () => {
  const pkg = JSON.stringify({ version: '1.0.0-rc.6' });

  it('takes the commit and date from the environment first', () => {
    expect(readBuildInfo({
      env: { NORSONA_COMMIT: 'ABCDEF1234567890', NORSONA_BUILD_DATE: '2026-12-06T10:00:00Z' },
      appRoot: '/app',
      readFile: files({ 'package.json': pkg, 'build-info.json': JSON.stringify({ commit: '1111111', buildDate: '2020-01-01' }) }),
      gitCommit: () => '2222222',
    })).toEqual({ version: '1.0.0-rc.6', commit: 'abcdef123456', buildDate: '2026-12-06T10:00:00.000Z' });
  });

  it('then build-info.json, which an image carries instead of git', () => {
    const gitCommit = jest.fn(() => '2222222');
    expect(readBuildInfo({
      env: {},
      appRoot: '/app',
      readFile: files({ 'package.json': pkg, 'build-info.json': JSON.stringify({ commit: '1a2b3c4d', buildDate: '2026-12-01T08:30:00Z' }) }),
      gitCommit,
    })).toEqual({ version: '1.0.0-rc.6', commit: '1a2b3c4d', buildDate: '2026-12-01T08:30:00.000Z' });
    expect(gitCommit).not.toHaveBeenCalled();
  });

  it('then git in a checkout; no date without a build', () => {
    expect(readBuildInfo({ env: {}, appRoot: '/app', readFile: files({ 'package.json': pkg }), gitCommit: () => '3333333' }))
      .toEqual({ version: '1.0.0-rc.6', commit: '3333333', buildDate: null });
  });

  it('drops values that are not a commit or a date', () => {
    expect(readBuildInfo({
      env: { NORSONA_COMMIT: 'main; rm -rf /', NORSONA_BUILD_DATE: 'yesterday' },
      appRoot: '/app',
      readFile: files({ 'build-info.json': '{not json' }),
      gitCommit: () => null,
    })).toEqual({ version: 'unknown', commit: null, buildDate: null });
  });
});
