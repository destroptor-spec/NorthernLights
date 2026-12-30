/**
 * @jest-environment node
 *
 * Vertex AI's sign-in (#326): the service account's signed JWT, checked
 * with its public key; only Google's token address; a broken key file says
 * so without echoing the key.
 */
import { createVerify, generateKeyPairSync } from 'crypto';
import { forgetGoogleTokens, googleAccessToken, parseServiceAccount, serviceAccountAssertion } from './googleAuth';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const account = { client_email: 'norsona@p.iam.gserviceaccount.com', private_key: privateKey, token_uri: 'https://oauth2.googleapis.com/token' };

it('signs a JWT Google accepts for the cloud-platform scope', () => {
  const jwt = serviceAccountAssertion(account, 1_700_000_000);
  const [header, claims, signature] = jwt.split('.');
  expect(JSON.parse(Buffer.from(header, 'base64url').toString())).toEqual({ alg: 'RS256', typ: 'JWT' });
  expect(JSON.parse(Buffer.from(claims, 'base64url').toString())).toEqual({
    iss: account.client_email, scope: 'https://www.googleapis.com/auth/cloud-platform', aud: account.token_uri, iat: 1_700_000_000, exp: 1_700_003_600,
  });
  expect(createVerify('RSA-SHA256').update(`${header}.${claims}`).verify(publicKey, Buffer.from(signature, 'base64url'))).toBe(true);
});

it('reads a key file, and refuses one that is broken or names another token address', () => {
  expect(parseServiceAccount(JSON.stringify({ ...account, type: 'service_account' }))).toEqual(account);
  expect(parseServiceAccount(JSON.stringify({ client_email: 'a', private_key: 'k' })).token_uri).toBe('https://oauth2.googleapis.com/token');
  const broken = (() => { try { parseServiceAccount('{"private_key": "-----BEGIN'); } catch (error) { return error as Error; } })();
  expect(broken).toMatchObject({ code: 'auth' });
  expect(broken!.message).not.toContain('BEGIN');
  expect(() => parseServiceAccount(JSON.stringify({ ...account, token_uri: 'https://evil.example/token' }))).toThrow(/outside googleapis\.com/);
});

it('keeps a token until five minutes before it runs out', async () => {
  forgetGoogleTokens();
  let issued = 0;
  const fetch = jest.fn(async () => new Response(JSON.stringify({ access_token: `ya29.t${++issued}`, expires_in: 3600 }), { status: 200 }));
  const start = Date.UTC(2026, 11, 19);
  await expect(googleAccessToken(account, fetch, start)).resolves.toBe('ya29.t1');
  await expect(googleAccessToken(account, fetch, start + 50 * 60_000)).resolves.toBe('ya29.t1');
  await expect(googleAccessToken(account, fetch, start + 56 * 60_000)).resolves.toBe('ya29.t2');
  const body = new URLSearchParams(String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body));
  expect(body.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
});

it('a refused key is an auth error', async () => {
  forgetGoogleTokens();
  const fetch = jest.fn(async () => new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'Invalid JWT Signature.' }), { status: 400 }));
  await expect(googleAccessToken(account, fetch)).rejects.toMatchObject({ code: 'auth', message: expect.stringContaining('Invalid JWT Signature') });
});
