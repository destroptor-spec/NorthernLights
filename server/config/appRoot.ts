import fs from 'fs';
import path from 'path';

/**
 * The folder Norsona is installed in: the checkout, or /app in the container.
 * Relative paths in the configuration resolve against it, never against the
 * working directory the server happened to be started from (PATH-01).
 *
 * It is the nearest folder above this file that holds package.json, so the
 * answer is the same from the source (server/config) and from the compiled
 * server (dist-server/server/config, M1-6).
 */
export function findAppRoot(start: string, exists: (file: string) => boolean = fs.existsSync): string {
  for (let dir = start; ; dir = path.dirname(dir)) {
    if (exists(path.join(dir, 'package.json'))) return dir;
    if (path.dirname(dir) === dir) return path.resolve(start, '..', '..');
  }
}

export const APP_ROOT = findAppRoot(__dirname);
