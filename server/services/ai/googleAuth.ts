// Signing in to Google Cloud with a service account key (Vertex AI, #326):
// a JWT signed with the key, traded at Google's token address for an access
// token, kept until shortly before it runs out. Node's crypto only, no SDK.
import { createHash, createSign } from 'crypto';
import { AiError } from './errors';
import { requestJson, type FetchLike } from './http';

export interface ServiceAccount {
  client_email: string;
  private_key: string;
  token_uri: string;
}

const SCOPE = 'https://www.googleapis.com/auth/cloud-platform';
const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';

/** The key file's JSON, checked; never echoes the key in an error. */
export function parseServiceAccount(json: string): ServiceAccount {
  let parsed: any;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new AiError('auth', 'The service account key is not valid JSON: paste the whole key file');
  }
  if (typeof parsed?.client_email !== 'string' || typeof parsed?.private_key !== 'string') {
    throw new AiError('auth', 'The service account key has no client_email or private_key: use a key file for a service account');
  }
  const tokenUri = typeof parsed.token_uri === 'string' ? parsed.token_uri : DEFAULT_TOKEN_URI;
  // Only Google's own token addresses: the key file must not send the signed assertion elsewhere.
  if (!/^https:\/\/([a-z0-9-]+\.)*googleapis\.com\//.test(tokenUri)) throw new AiError('auth', 'The service account key names a token address outside googleapis.com');
  return { client_email: parsed.client_email, private_key: parsed.private_key, token_uri: tokenUri };
}

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}

/** The signed JWT Google trades for an access token. */
export function serviceAccountAssertion(account: ServiceAccount, nowSeconds: number): string {
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64url(JSON.stringify({ iss: account.client_email, scope: SCOPE, aud: account.token_uri, iat: nowSeconds, exp: nowSeconds + 3600 }));
  let signature: Buffer;
  try {
    signature = createSign('RSA-SHA256').update(`${header}.${claims}`).sign(account.private_key);
  } catch {
    throw new AiError('auth', "The service account key's private key can't be read");
  }
  return `${header}.${claims}.${base64url(signature)}`;
}

const tokens = new Map<string, { token: string; expiresAt: number }>();

export function forgetGoogleTokens(): void {
  tokens.clear();
}

/** An access token for the account, from memory while it has 5 minutes left. */
export async function googleAccessToken(account: ServiceAccount, fetchImpl?: FetchLike, now = Date.now()): Promise<string> {
  const key = createHash('sha256').update(`${account.client_email}\n${account.private_key}`).digest('hex');
  const known = tokens.get(key);
  if (known && known.expiresAt - 300_000 > now) return known.token;
  const assertion = serviceAccountAssertion(account, Math.floor(now / 1000));
  const response: any = await requestJson(account.token_uri, () => ({
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
  }), {
    fetch: fetchImpl, timeoutMs: 30_000, maxRetries: 1, secrets: [account.private_key, assertion],
    describeError: (status, body: any) => ({
      message: body?.error_description ?? body?.error,
      kind: status === 400 || status === 401 ? 'auth' as const : null,
    }),
  });
  if (typeof response.access_token !== 'string') throw new AiError('auth', 'Google gave no access token for the service account');
  tokens.set(key, { token: response.access_token, expiresAt: now + Number(response.expires_in ?? 3600) * 1000 });
  return response.access_token;
}
