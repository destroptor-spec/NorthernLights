import path from 'path';
import { APP_ROOT, findAppRoot } from './appRoot';

describe('findAppRoot', () => {
  const at = (files: string[]) => (file: string) => files.includes(file);

  it('is the nearest folder above the code with package.json, from the source and from dist-server', () => {
    const exists = at(['/app/package.json']);
    expect(findAppRoot('/app/server/config', exists)).toBe('/app');
    expect(findAppRoot('/app/dist-server/server/config', exists)).toBe('/app');
  });

  it('falls back to two folders up when no package.json is found', () => {
    expect(findAppRoot('/opt/norsona/server/config', at([]))).toBe('/opt/norsona');
  });

  it('finds this checkout', () => {
    expect(APP_ROOT).toBe(path.resolve(__dirname, '..', '..'));
  });
});
