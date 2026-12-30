#!/usr/bin/env node
/**
 * npm run build:server — compiles the server to dist-server (M1-6).
 *
 *   dist-server/server/index.js        the server: npm start
 *   dist-server/server/workers/*.js    scan and analysis workers
 *   dist-server/scripts/db-*.js        database export and import
 *   dist-server/scripts/norsona-info.js version and known schema, for norsona-update
 *
 * Data files (server/data, server/workers/extractor.py) stay where they are
 * and are found from the app folder (server/config/appRoot.ts), so the
 * compiled server needs package.json, dist-server, dist (the web app), server/data
 * and server/workers/extractor.py beside it, plus node_modules.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist-server');

rmSync(out, { recursive: true, force: true });
const tsc = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');
const result = spawnSync(process.execPath, [tsc, '-p', path.join(root, 'tsconfig.server.json')], { cwd: root, stdio: 'inherit' });
if (result.status !== 0) process.exit(result.status ?? 1);

for (const file of ['server/index.js', 'server/workers/scanTrack.js', 'server/workers/analyzeTrack.js', 'scripts/db-export.js', 'scripts/db-import.js', 'scripts/norsona-info.js']) {
  if (!existsSync(path.join(out, file))) {
    console.error(`build:server: dist-server/${file} is missing`);
    process.exit(1);
  }
}
console.log('build:server: dist-server is ready (npm start)');
