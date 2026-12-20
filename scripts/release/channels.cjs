#!/usr/bin/env node
// Which channel tags a promoted release moves (docs/releasing.md), run by the
// Promote release workflow (.github/workflows/promote.yml):
//
//   node scripts/release/channels.cjs <version> <releases.json>
//
// releases.json is `gh release list --json tagName,isDraft,isPrerelease`.
// Prints { channels: [{ tag, move, reason }], latest }.
//
// Stable 1.2.3 moves 1.2 and 1; preview 1.2.3-rc.4 moves rc; alpha and beta
// move nothing. A channel never goes back: a tag that a newer published
// release already holds is left where it is (a 1.0.4 fix after 1.1.0 moves
// 1.0 but not 1). "Latest" on GitHub goes to the newest stable release only.
// Plain Node, no packages: the workflow runs it right after checkout. The
// ordering matches shared/releaseVersion.ts (its test holds them together).
'use strict';

const VERSION = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

function parse(text) {
  const match = VERSION.exec(String(text).trim());
  if (!match) return null;
  return {
    text: String(text).trim().replace(/^v/, ''),
    numbers: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] ? match[4].split('.').map(part => (/^\d+$/.test(part) ? Number(part) : part)) : [],
  };
}

function compare(a, b) {
  for (let i = 0; i < 3; i += 1) if (a.numbers[i] !== b.numbers[i]) return a.numbers[i] < b.numbers[i] ? -1 : 1;
  if (!a.pre.length || !b.pre.length) return b.pre.length - a.pre.length;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i += 1) {
    const x = a.pre[i];
    const y = b.pre[i];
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

function channelsOf(version) {
  if (!version.pre.length) return [`${version.numbers[0]}.${version.numbers[1]}`, `${version.numbers[0]}`];
  return version.pre[0] === 'rc' ? ['rc'] : [];
}

function plan(versionText, releases) {
  const version = parse(versionText);
  if (!version) throw new Error(`'${versionText}' isn't a version (1.0.1, 1.0.1-rc.2)`);
  const published = releases
    .filter(release => release && release.isDraft === false)
    .map(release => parse(release.tagName))
    .filter(other => other && compare(other, version) !== 0);
  const channels = channelsOf(version).map(tag => {
    const holder = published
      .filter(other => compare(other, version) > 0 && channelsOf(other).includes(tag))
      .sort(compare)
      .pop();
    return holder
      ? { tag, move: false, reason: `${holder.text} is newer and already holds ${tag}` }
      : { tag, move: true, reason: null };
  });
  const latest = !version.pre.length && !published.some(other => !other.pre.length && compare(other, version) > 0);
  return { channels, latest };
}

module.exports = { parse, compare, channelsOf, plan };

if (require.main === module) {
  const [versionText, releasesFile] = process.argv.slice(2);
  try {
    const releases = JSON.parse(require('fs').readFileSync(releasesFile, 'utf8'));
    process.stdout.write(`${JSON.stringify(plan(versionText, releases))}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
}
