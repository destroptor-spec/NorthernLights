// Norsona's release versions (docs/releasing.md): MAJOR.MINOR.PATCH, with
// -rc.N, -beta.N or -alpha.N for previews. Shared by the update check and its
// tests; the release workflows apply the same rules in shell.

export interface ReleaseVersion {
  major: number;
  minor: number;
  patch: number;
  /** ['rc', 4] for -rc.4; empty for a stable release. */
  prerelease: Array<string | number>;
}

const VERSION = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

/** A version or a release tag ("v1.0.1"); null for anything else. */
export function parseReleaseVersion(text: string): ReleaseVersion | null {
  const match = VERSION.exec(text.trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.').map(part => (/^\d+$/.test(part) ? Number(part) : part)) : [],
  };
}

export function isPreview(version: ReleaseVersion): boolean {
  return version.prerelease.length > 0;
}

/** Semver order: numbers first, a preview before its release, preview parts compared in turn. */
export function compareReleaseVersions(a: ReleaseVersion, b: ReleaseVersion): number {
  for (const key of ['major', 'minor', 'patch'] as const) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1;
  }
  if (!a.prerelease.length || !b.prerelease.length) return b.prerelease.length - a.prerelease.length;
  for (let i = 0; i < Math.max(a.prerelease.length, b.prerelease.length); i += 1) {
    const x = a.prerelease[i];
    const y = b.prerelease[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    if (typeof x === 'number' && typeof y === 'number') return x < y ? -1 : 1;
    if (typeof x === 'number') return -1;
    if (typeof y === 'number') return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

export function formatReleaseVersion(version: ReleaseVersion): string {
  const base = `${version.major}.${version.minor}.${version.patch}`;
  return version.prerelease.length ? `${base}-${version.prerelease.join('.')}` : base;
}
