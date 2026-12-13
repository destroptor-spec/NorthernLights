/**
 * @jest-environment node
 *
 * The Compose bundle (docs/archive/server-platform-m0.md M2-2) keeps its promises:
 * this release's image, a pinned database, no published database port, and
 * the password as a file. Read as text: the bundle is small and flat.
 */
import fs from 'fs';
import path from 'path';

const root = path.resolve(__dirname, '..');
const compose = fs.readFileSync(path.join(__dirname, 'compose.yaml'), 'utf8');
const envExample = fs.readFileSync(path.join(__dirname, '.env.example'), 'utf8');
const version: string = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;

/** The lines of one service, from its name to the next top-level or service key. */
function service(name: string): string {
  const start = compose.indexOf(`\n  ${name}:\n`);
  expect(start).toBeGreaterThan(-1);
  const rest = compose.slice(start + 1);
  const end = rest.slice(1).search(/\n(?: {2}\S|\S)/);
  return end === -1 ? rest : rest.slice(0, end + 1);
}

describe('deploy/compose.yaml', () => {
  it("defaults to this release's image", () => {
    expect(service('aurora')).toContain(`image: \${AURORA_IMAGE:-ghcr.io/destroptor-spec/aurora:${version}}`);
  });

  it('pins the database image by digest, to a pgvector on PostgreSQL 16', () => {
    expect(service('db')).toMatch(/image: \$\{AURORA_DB_IMAGE:-docker\.io\/pgvector\/pgvector:[\d.]+-pg16[\w-]*@sha256:[0-9a-f]{64}\}/);
  });

  it('publishes no database port', () => {
    expect(service('db')).not.toMatch(/\n {4}ports:/);
  });

  it('publishes Aurora where AURORA_PUBLISH says, so a proxy setup can keep it on loopback', () => {
    // With TRUSTED_PROXY_MODE=proxy Aurora believes X-Forwarded-For; a port open
    // to the LAN would let anyone skip the proxy and name their own address.
    expect(service('aurora')).toContain('- "${AURORA_PUBLISH:-3001}:3001"');
    expect(envExample).toContain('# AURORA_PUBLISH=127.0.0.1:3001');
  });

  it('reads more settings from an optional aurora.env', () => {
    // Optional, so a bundle without the file still starts (podman-compose 1.3
    // and Docker Compose both take the long form).
    expect(service('aurora')).toMatch(/env_file:\n {6}- path: \.\/aurora\.env\n {8}required: false\n/);
  });

  it('gives both containers the password as a file, never as a value', () => {
    expect(compose).not.toMatch(/(DB_PASSWORD|POSTGRES_PASSWORD):/);
    expect(service('aurora')).toContain('DB_PASSWORD_FILE: /run/aurora/db_password');
    expect(service('db')).toContain('POSTGRES_PASSWORD_FILE: /run/aurora/db_password');
    for (const name of ['aurora', 'db']) {
      expect(service(name)).toContain('- ./secrets/db_password:/run/aurora/db_password:ro,z');
    }
  });

  it('runs Aurora read-only, restarts both, and checks both', () => {
    const aurora = service('aurora');
    expect(aurora).toContain('read_only: true');
    for (const name of ['aurora', 'db']) {
      // always: older Podman (Debian 13) starts nothing else at boot.
      expect(service(name)).toContain('restart: always');
      expect(service(name)).toMatch(/\n {4}healthcheck:/);
    }
    expect(aurora).toMatch(/condition: service_healthy/);
  });

  it('keeps healthcheck commands free of quotes and brackets', () => {
    // podman-compose 1.3 (Debian 13) re-quotes them into a shell syntax error.
    const tests = [...compose.matchAll(/^ +test: \[(.*)\]$/gm)].map(m => m[1]);
    expect(tests).toHaveLength(2);
    for (const test of tests) {
      const args = JSON.parse(`[${test}]`) as string[];
      for (const arg of args) expect(arg).toMatch(/^[\w./-]+$/);
    }
  });

  it('mounts music read-only at the same path, never with a private label', () => {
    expect(service('aurora')).toContain('- ${MUSIC_DIR:?set MUSIC_DIR in .env}:${MUSIC_DIR}:ro,z');
    expect(compose).not.toMatch(/:ro,Z|:Z\b/);
  });

  it('documents every variable it reads in .env.example', () => {
    const used = new Set([...compose.matchAll(/\$\{([A-Z_]+)/g)].map(m => m[1]));
    for (const name of used) expect(envExample).toMatch(new RegExp(`^#? ?${name}=`, 'm'));
  });
});
