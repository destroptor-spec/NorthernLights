import fs from 'fs';
import path from 'path';

/** Where a folder is mounted, as this process sees it; never the mount's source (a host path or a NAS name). */
export interface FolderMount {
  root: string;
  mountPoint: string;
  fsType: string;
  readOnly: boolean;
}

interface MountEntry { mountPoint: string; fsType: string; readOnly: boolean }

/** mountinfo escapes space, tab, newline and backslash as octal (\040 …). */
const unescape = (field: string) => field.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(Number.parseInt(octal, 8)));

/** Parses /proc/self/mountinfo (proc(5)): "id parent dev root mountpoint options [optional…] - fstype source superoptions". */
export function parseMountInfo(text: string): MountEntry[] {
  const entries: MountEntry[] = [];
  for (const line of text.split('\n')) {
    const fields = line.trim().split(' ');
    const dash = fields.indexOf('-');
    if (fields.length < 7 || dash < 6 || dash + 1 >= fields.length) continue;
    const options = fields[5].split(',');
    entries.push({ mountPoint: unescape(fields[4]), fsType: fields[dash + 1], readOnly: options.includes('ro') });
  }
  return entries;
}

/** The mount holding each folder: the longest mount point that contains it (the last one wins when mounts stack). */
export function mountsFor(roots: string[], mountInfo: string | null = readMountInfo()): FolderMount[] {
  if (!mountInfo) return [];
  const entries = parseMountInfo(mountInfo);
  return roots.map((root) => {
    const resolved = path.resolve(root);
    let best: MountEntry | null = null;
    for (const entry of entries) {
      const inside = entry.mountPoint === '/' || resolved === entry.mountPoint || resolved.startsWith(`${entry.mountPoint}/`);
      if (inside && (!best || entry.mountPoint.length >= best.mountPoint.length)) best = entry;
    }
    return best ? { root, ...best } : null;
  }).filter((m): m is FolderMount => m !== null);
}

function readMountInfo(): string | null {
  try {
    return fs.readFileSync('/proc/self/mountinfo', 'utf8');
  } catch {
    return null; // not Linux
  }
}
