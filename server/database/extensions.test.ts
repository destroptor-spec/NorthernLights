import { compareVersions, ensureExtensions, DatabaseExtensionError, REQUIRED_EXTENSIONS } from './extensions';

type Row = { name: string; default_version: string | null; installed_version: string | null };

/** A database answering pg_available_extensions from `rows`; CREATE EXTENSION installs the default version unless `refuse` says otherwise. */
function fakeDb(rows: Row[], refuse: Record<string, { code?: string; message: string }> = {}) {
  const created: string[] = [];
  return {
    created,
    query: async (text: string, values?: unknown[]) => {
      if (text.startsWith('SELECT')) {
        const names = values?.[0] as string[];
        return { rows: rows.filter(r => names.includes(r.name)).map(r => ({ ...r })) };
      }
      const name = text.match(/CREATE EXTENSION IF NOT EXISTS (\w+)/)?.[1] ?? '';
      if (refuse[name]) throw Object.assign(new Error(refuse[name].message), { code: refuse[name].code });
      const row = rows.find(r => r.name === name)!;
      row.installed_version = row.default_version;
      created.push(name);
      return { rows: [] };
    },
  };
}

const all = (over: Partial<Record<string, Partial<Row>>> = {}): Row[] =>
  REQUIRED_EXTENSIONS.map(e => ({ name: e.name, default_version: e.name === 'vector' ? '0.8.1' : '1.6', installed_version: null, ...over[e.name] }));

async function problemsOf(promise: Promise<void>) {
  try {
    await promise;
    return null;
  } catch (e) {
    expect(e).toBeInstanceOf(DatabaseExtensionError);
    return e as DatabaseExtensionError;
  }
}

describe('compareVersions', () => {
  it('compares dotted numbers, not strings', () => {
    expect(compareVersions('0.10.0', '0.5.0')).toBe(1);
    expect(compareVersions('0.4.4', '0.5.0')).toBe(-1);
    expect(compareVersions('0.5', '0.5.0')).toBe(0);
    expect(compareVersions('1.6', '1.6')).toBe(0);
  });
});

describe('ensureExtensions', () => {
  it('creates the extensions that are available but not created, then passes', async () => {
    const db = fakeDb(all());
    await expect(ensureExtensions(db)).resolves.toBeUndefined();
    expect(db.created).toEqual(['vector', 'pg_trgm', 'pgcrypto']);
  });

  it('leaves alone what is already there', async () => {
    const db = fakeDb(all({ vector: { installed_version: '0.8.1' }, pg_trgm: { installed_version: '1.6' }, pgcrypto: { installed_version: '1.3' } }));
    await ensureExtensions(db);
    expect(db.created).toEqual([]);
  });

  it('names an extension the server does not have, with where to get it', async () => {
    const err = await problemsOf(ensureExtensions(fakeDb(all().filter(r => r.name !== 'vector'))));
    expect(err?.extensions).toEqual(['vector']);
    expect(err?.problems[0]).toMatch(/"vector" is not available.*pgvector\/pgvector image/);
  });

  it('says when the user may not create it, and how a superuser can', async () => {
    const err = await problemsOf(ensureExtensions(fakeDb(all(), { vector: { code: '42501', message: 'permission denied to create extension "vector"' } })));
    expect(err?.extensions).toEqual(['vector']);
    expect(err?.problems[0]).toContain('CREATE EXTENSION vector;');
  });

  it('refuses a pgvector older than 0.5.0 (no HNSW), whether found or just created', async () => {
    const old = await problemsOf(ensureExtensions(fakeDb(all({ vector: { installed_version: '0.4.4' } }))));
    expect(old?.problems[0]).toMatch(/is 0\.4\.4, Norsona needs 0\.5\.0/);
    const created = await problemsOf(ensureExtensions(fakeDb(all({ vector: { default_version: '0.4.1' } }))));
    expect(created?.extensions).toEqual(['vector']);
  });

  it('lists every problem at once', async () => {
    const err = await problemsOf(ensureExtensions(fakeDb(all().filter(r => r.name === 'pgcrypto'))));
    expect(err?.extensions).toEqual(['vector', 'pg_trgm']);
    expect(err?.message).toContain('; ');
  });
});
