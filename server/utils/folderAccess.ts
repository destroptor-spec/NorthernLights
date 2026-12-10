import fs from 'fs';

/**
 * Why Aurora can't use a library folder, in words for the person adding it,
 * or null when it can. A folder Aurora can't read used to be added and
 * scanned as empty ("No changes detected"), with the reason only in the log.
 * In the image (AURORA_CONTAINER=1) the usual causes are a folder that isn't
 * mounted, and with rootless Podman a folder only its owner can read.
 */
export function libraryFolderProblem(
  dirPath: string,
  env: NodeJS.ProcessEnv = process.env,
  uid: number | undefined = process.getuid?.(),
): string | null {
  const inContainer = env.AURORA_CONTAINER === '1';
  let stat: fs.Stats;
  try {
    stat = fs.statSync(dirPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'EACCES' && code !== 'EPERM') {
      return inContainer
        ? 'Path does not exist in Aurora\'s container. Mount the folder in compose.yaml at the same path (MUSIC_DIR), then add it.'
        : 'Path does not exist or is not a directory';
    }
    return unreadable(inContainer, uid);
  }
  if (!stat.isDirectory()) return 'Path does not exist or is not a directory';
  try {
    fs.accessSync(dirPath, fs.constants.R_OK | fs.constants.X_OK);
    fs.readdirSync(dirPath);
  } catch {
    return unreadable(inContainer, uid);
  }
  return null;
}

function unreadable(inContainer: boolean, uid: number | undefined): string {
  const who = `Aurora's user (uid ${uid ?? 'unknown'})`;
  return inContainer
    ? `${who} can't read this folder. Let others read it, or with rootless Podman run Aurora as your own user: see "Rootless Podman" in docs/production_guide.md.`
    : `${who} can't read this folder. Give that user read access to it.`;
}
