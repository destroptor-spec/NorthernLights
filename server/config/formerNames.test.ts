import { applyFormerSettingNames } from './formerNames';

it('reads settings by their old name, and lets the new name win', () => {
  const env: NodeJS.ProcessEnv = { AURORA_DATA_DIR: '/data', AURORA_PYTHON: 'old', NORSONA_PYTHON: 'new', OTHER: 'x' };
  expect(applyFormerSettingNames(env)).toEqual(['AURORA_DATA_DIR']);
  expect(env).toMatchObject({ NORSONA_DATA_DIR: '/data', NORSONA_PYTHON: 'new', OTHER: 'x' });
});
