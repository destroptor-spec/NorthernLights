import fs from 'fs';
import os from 'os';
import path from 'path';
import { libraryFolderProblem } from './folderAccess';

describe('libraryFolderProblem', () => {
  let root: string;
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'norsona-folder-')); });
  afterEach(() => {
    fs.chmodSync(root, 0o700);
    for (const entry of fs.readdirSync(root)) fs.chmodSync(path.join(root, entry), 0o700);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('accepts a readable folder', async () => {
    expect(await libraryFolderProblem(root, {}, 1000)).toBeNull();
  });

  it('says a missing folder may not be mounted, in the image only', async () => {
    const missing = path.join(root, 'missing');
    expect(await libraryFolderProblem(missing, {}, 1000)).toBe('Path does not exist or is not a directory');
    expect(await libraryFolderProblem(missing, { NORSONA_CONTAINER: '1' }, 1000)).toContain('Mount the folder in compose.yaml');
  });

  it('refuses a file', async () => {
    const file = path.join(root, 'a.flac');
    fs.writeFileSync(file, '');
    expect(await libraryFolderProblem(file, {}, 1000)).toBe('Path does not exist or is not a directory');
  });

  it('names the user that cannot read the folder', async () => {
    // Root ignores file modes; the check is only meaningful as a normal user.
    if (process.getuid?.() === 0) return;
    const locked = path.join(root, 'locked');
    fs.mkdirSync(locked, { mode: 0o000 });
    expect(await libraryFolderProblem(locked, {}, 1234)).toBe("Norsona's user (uid 1234) can't read this folder. Give that user read access to it.");
    expect(await libraryFolderProblem(locked, { NORSONA_CONTAINER: '1' }, 1000)).toContain('Rootless Podman');
    // Inside a folder it can't enter, stat itself fails.
    expect(await libraryFolderProblem(path.join(locked, 'music'), { NORSONA_CONTAINER: '1' }, 1000)).toContain("can't read this folder");
  });
});
