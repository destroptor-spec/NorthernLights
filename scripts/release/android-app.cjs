#!/usr/bin/env node
// Prepares the Android app for a release (docs/releasing.md, "The Android app"):
//
//   node scripts/release/android-app.cjs <app-release.apk> <out folder>
//     writes norsona-android-<version>.apk and norsona-android.json, from
//     android/gradle.properties and android/CHANGELOG.md
//   node scripts/release/android-app.cjs --check <release.json> <norsona-android.json>
//     the Promote release workflow's check: `gh release view --json assets`
//     against the metadata on that release
//
// Servers read norsona-android.json to decide what to offer
// (server/services/androidAppRelease.ts). Plain Node, no packages.
'use strict';

const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');
const { parse } = require('./channels.cjs');

const METADATA = 'norsona-android.json';
/** The Android people know, by the minSdk in android/app/build.gradle.kts. */
const ANDROID_OF_SDK = { 26: '8.0', 27: '8.1', 28: '9', 29: '10', 30: '11', 31: '12', 32: '12', 33: '13', 34: '14', 35: '15', 36: '16' };

/** The same numbers as codeOf in android/app/build.gradle.kts. */
function versionCode(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-(alpha|beta|rc)\.(\d+))?$/.exec(version);
  if (!match) throw new Error(`${version} is not a version the app can carry`);
  const from = { alpha: 0, beta: 20, rc: 40 }[match[4]] ?? 99;
  return Number(match[1]) * 1_000_000 + Number(match[2]) * 10_000 + Number(match[3]) * 100 + from + Number(match[5] ?? 0);
}

/** The lines under "## <version>" in android/CHANGELOG.md. */
function changesOf(changelog, version) {
  const lines = changelog.split('\n');
  const start = lines.findIndex(line => line.startsWith('## ') && line.slice(3).trim().split(' ')[0] === version);
  if (start < 0) throw new Error(`android/CHANGELOG.md has no "## ${version}"`);
  const changes = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('## ')) break;
    if (line.startsWith('- ')) changes.push(line.slice(2).trim());
  }
  if (!changes.length) throw new Error(`android/CHANGELOG.md says nothing under "## ${version}"`);
  return changes;
}

function describe({ apk, properties, gradle, changelog }) {
  const property = name => new RegExp(`^${name.replace('.', '\\.')}=(.+)$`, 'm').exec(properties)?.[1].trim();
  const version = property('norsona.version');
  const minServer = property('norsona.minServer');
  if (!version || !parse(version)) throw new Error('android/gradle.properties has no norsona.version');
  if (!minServer || !parse(minServer)) throw new Error('android/gradle.properties has no norsona.minServer');
  const minAndroid = ANDROID_OF_SDK[/minSdk = (\d+)/.exec(gradle)?.[1]];
  if (!minAndroid) throw new Error('scripts/release/android-app.cjs has no Android version for this minSdk');
  return {
    package: 'app.norsona',
    version,
    versionCode: versionCode(version),
    minServer,
    minAndroid,
    file: `norsona-android-${version}.apk`,
    size: apk.length,
    sha256: createHash('sha256').update(apk).digest('hex'),
    changes: changesOf(changelog, version),
  };
}

/** What is wrong with a release's app; an empty list when it can be published. */
function problems(assets, metadata) {
  const apks = assets.filter(asset => asset.name.endsWith('.apk'));
  const listed = assets.some(asset => asset.name === METADATA);
  if (!apks.length) return listed ? [`${METADATA} without an APK`] : [];
  if (!listed || !metadata) return [`${apks[0].name} without ${METADATA}`];
  if (apks.length > 1) return [`more than one APK: ${apks.map(apk => apk.name).join(', ')}`];
  const [apk] = apks;
  const found = [];
  if (metadata.package !== 'app.norsona') found.push('the package is not app.norsona');
  if (!parse(metadata.version) || metadata.versionCode !== versionCode(metadata.version)) found.push("the version code isn't the version's");
  if (!parse(metadata.minServer)) found.push('minServer is no version');
  if (!Object.values(ANDROID_OF_SDK).includes(metadata.minAndroid)) found.push('minAndroid is no Android version');
  if (!Array.isArray(metadata.changes) || !metadata.changes.length) found.push('no changes');
  if (metadata.file !== apk.name || metadata.file !== `norsona-android-${metadata.version}.apk`) found.push(`it describes ${metadata.file}, the release has ${apk.name}`);
  if (metadata.size !== apk.size) found.push("the APK's size differs");
  if (apk.digest && apk.digest !== `sha256:${metadata.sha256}`) found.push("the APK's SHA-256 differs");
  return found;
}

function main([first, second, third]) {
  if (first === '--check') {
    const { assets } = JSON.parse(fs.readFileSync(second, 'utf8'));
    const metadata = third && fs.existsSync(third) ? JSON.parse(fs.readFileSync(third, 'utf8')) : null;
    const found = problems(assets, metadata);
    if (found.length) throw new Error(found.join('; '));
    console.log(metadata ? `The Android app ${metadata.version} is described correctly.` : 'This release has no Android app.');
    return;
  }
  if (!first || !second) throw new Error('Usage: android-app.cjs <app-release.apk> <out folder>');
  if (/unsigned/.test(path.basename(first))) throw new Error('This APK is unsigned: no phone installs it');
  const android = path.join(__dirname, '../../android');
  const read = name => fs.readFileSync(path.join(android, name), 'utf8');
  const apk = fs.readFileSync(first);
  const metadata = describe({ apk, properties: read('gradle.properties'), gradle: read('app/build.gradle.kts'), changelog: read('CHANGELOG.md') });
  fs.mkdirSync(second, { recursive: true });
  fs.writeFileSync(path.join(second, metadata.file), apk);
  fs.writeFileSync(path.join(second, METADATA), `${JSON.stringify(metadata, null, 2)}\n`);
  console.log(`${path.join(second, metadata.file)}\n${path.join(second, METADATA)}`);
}

module.exports = { versionCode, changesOf, describe, problems };
if (require.main === module) {
  try { main(process.argv.slice(2)); } catch (error) { console.error(`::error::${error.message}`); process.exit(1); }
}
