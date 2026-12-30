import fs from 'fs';

/**
 * Why Norsona can't use a library folder, in words for the person adding it,
 * or null when it can. A folder Norsona can't read used to be added and
 * scanned as empty ("No changes detected"), with the reason only in the log.
 * In the image (NORSONA_CONTAINER=1) the usual causes are a folder that isn't
 * mounted, and with rootless Podman a folder only its owner can read.
 */
export async function libraryFolderProblem(
  dirPath: string,
  env: NodeJS.ProcessEnv = process.env,
  uid: number | undefined = process.getuid?.(),
): Promise<string | null> {
  // Asynchronous on purpose: on a network share that has hung, a synchronous
  // stat would stop the whole server (every stream) until the mount answers.
  const inContainer = env.NORSONA_CONTAINER === '1';
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(dirPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'EACCES' && code !== 'EPERM') {
      return inContainer
        ? 'Path does not exist in Norsona\'s container. Mount the folder in compose.yaml at the same path (MUSIC_DIR), then add it.'
        : 'Path does not exist or is not a directory';
    }
    return unreadable(inContainer, uid);
  }
  if (!stat.isDirectory()) return 'Path does not exist or is not a directory';
  try {
    await fs.promises.access(dirPath, fs.constants.R_OK | fs.constants.X_OK);
    // Opening the folder proves it can be listed without reading every entry.
    const dir = await fs.promises.opendir(dirPath);
    await dir.close();
  } catch {
    return unreadable(inContainer, uid);
  }
  return null;
}

function unreadable(inContainer: boolean, uid: number | undefined): string {
  const who = `Norsona's user (uid ${uid ?? 'unknown'})`;
  return inContainer
    ? `${who} can't read this folder. Let others read it, or with rootless Podman run Norsona as your own user: see "Rootless Podman" in docs/production_guide.md.`
    : `${who} can't read this folder. Give that user read access to it.`;
}
