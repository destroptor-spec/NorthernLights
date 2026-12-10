import jwt from 'jsonwebtoken';
import bcrypt from 'bcrypt';
import crypto from 'crypto';
import { getSystemSetting, setSystemSetting } from '../database';
import { isTokenCurrent } from './tokenCutoff.service';

const SALT_ROUNDS = 12;
// "Remember me on this device" issues long-lived tokens; otherwise the session
// is short-lived and the client keeps tokens out of persistent storage.
const TOKEN_EXPIRY_REMEMBERED = '30d';
const TOKEN_EXPIRY_SESSION = '12h';

let cachedSecret: string | null = null;

let loadingSecret: Promise<string> | null = null;

async function loadOrCreateJwtSecret(): Promise<string> {
  let secret = await getSystemSetting('jwtSecret');
  if (!secret) {
    // Generate a new secret on first use
    secret = crypto.randomBytes(64).toString('hex');
    await setSystemSetting('jwtSecret', secret);
    console.log('[Auth] Generated new JWT secret');
  }
  cachedSecret = secret;
  return secret;
}

export async function getJwtSecret(): Promise<string> {
  if (cachedSecret) return cachedSecret;
  // One lookup at a time. On a fresh server, setup signs the session, media
  // and event-stream tokens at once; each used to generate and store its own
  // secret, so the tokens setup handed out were refused at once.
  if (!loadingSecret) {
    loadingSecret = loadOrCreateJwtSecret().finally(() => { loadingSecret = null; });
  }
  return loadingSecret;
}

/** The secret once loaded (any signed-in request loads it), for synchronous callers; null before. */
export function getCachedJwtSecret(): string | null {
  return cachedSecret;
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, SALT_ROUNDS);
}

// No 0/o, 1/l/i: the admin reads the password out or types it into a message.
const TEMPORARY_PASSWORD_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

/**
 * The password an admin's reset gives an account, shown to the admin once:
 * four groups of four, about 79 bits, e.g. "k7mq-x3vd-ph9t-c2wn". The account
 * must replace it at its next sign-in.
 */
export function generateTemporaryPassword(): string {
  const groups: string[] = [];
  for (let g = 0; g < 4; g++) {
    let group = '';
    for (let i = 0; i < 4; i++) {
      group += TEMPORARY_PASSWORD_ALPHABET[crypto.randomInt(TEMPORARY_PASSWORD_ALPHABET.length)];
    }
    groups.push(group);
  }
  return groups.join('-');
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

// Unknown-username logins must cost the same as wrong-password ones, or the
// response time becomes a username-enumeration oracle. The dummy hash is
// generated (not hardcoded) so its cost factor always tracks SALT_ROUNDS.
let dummyHashPromise: Promise<string> | null = null;

function getDummyHash(): Promise<string> {
  dummyHashPromise ??= bcrypt.hash(crypto.randomBytes(16).toString('hex'), SALT_ROUNDS);
  return dummyHashPromise;
}

// Pre-warm at module load so the first unknown-user login doesn't pay an
// extra hash on top of the compare.
void getDummyHash().catch(() => { dummyHashPromise = null; });

export async function verifyDummyPassword(password: string): Promise<false> {
  try {
    await bcrypt.compare(password, await getDummyHash());
  } catch {
    // Even a bcrypt failure must not distinguish this path from a real compare.
  }
  return false;
}

export interface JwtPayload {
  userId: string;
  username: string;
  role: string;
}

export function getTokenExpiry(rememberMe: boolean) {
  return rememberMe ? TOKEN_EXPIRY_REMEMBERED : TOKEN_EXPIRY_SESSION;
}

export async function generateToken(payload: JwtPayload, rememberMe = true): Promise<string> {
  const secret = await getJwtSecret();
  return jwt.sign(payload, secret, { expiresIn: getTokenExpiry(rememberMe) });
}

export async function verifyToken(token: string): Promise<JwtPayload | null> {
  let decoded: JwtPayload;
  try {
    const secret = await getJwtSecret();
    decoded = jwt.verify(token, secret) as JwtPayload;
  } catch {
    return null;
  }
  // Signed and unexpired, but the account may have been signed out since.
  return (await isTokenCurrent(decoded)) ? decoded : null;
}
