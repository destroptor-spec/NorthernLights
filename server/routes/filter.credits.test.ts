/** @jest-environment node */
// Credit conditions in the library query builder: "Credited as" on artists
// (resolved from the cached library roles) and "Credits" on albums.
const query = jest.fn(async (_sql: string, _params?: unknown[]) => ({ rows: [{ id: 'x' }] }));
const getArtistLibraryRoles = jest.fn(async () => ({
  inLibrary: new Set(['a1']),
  roles: new Map([['a1', ['producer']], ['a2', ['featured', 'writer']], ['a3', ['writer']]]),
}));
jest.mock('../database', () => ({ initDB: jest.fn(async () => ({ query })), getArtistLibraryRoles }));

import express from 'express';
import type { AddressInfo } from 'net';
import type { Server } from 'http';
import router from './filter.routes';

let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/filter', router);
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/filter`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => { query.mockClear(); getArtistLibraryRoles.mockClear(); });

const post = (view: string, conditions: Array<{ metadataType: string; operator: string; value: string }>) =>
  fetch(`${base}/${view}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ groups: [{ id: 'g', conditions }] }),
  });

describe('credit filters', () => {
  it('"Credited as" matches the artists holding that role', async () => {
    const res = await post('artists', [{ metadataType: 'credit_role', operator: 'equals', value: 'writer' }]);
    expect(res.status).toBe(200);
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain('artists.id = ANY($1::uuid[])');
    expect((params as unknown[])[0]).toEqual(['a2', 'a3']);
  });

  it('artist queries without a role do not load the roles', async () => {
    await post('artists', [{ metadataType: 'name', operator: 'contains', value: 'max' }]);
    expect(getArtistLibraryRoles).not.toHaveBeenCalled();
  });

  it('album "Credits" contains matches credit names and track performers', async () => {
    await post('albums', [{ metadataType: 'credit', operator: 'contains', value: 'Max' }]);
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain('track_artist_credits');
    expect(sql).toContain('t.artists ILIKE $1');
    expect(params).toEqual(['%Max%']);
  });

  it('album "Credits" equals matches a whole name', async () => {
    await post('albums', [{ metadataType: 'credit', operator: 'equals', value: 'Rihanna' }]);
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain('lower(btrim(ca.name)) = lower($1)');
    expect(sql).toContain('to_json($1::text)');
    expect(params).toEqual(['Rihanna']);
  });
});
