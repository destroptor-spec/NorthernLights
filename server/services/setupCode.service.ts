/**
 * Protected first setup (M2-3).
 *
 * While no account exists, whoever reaches a fresh server first could create
 * its owner. So creating the owner needs a one-time setup code: made when the
 * server finds no account, printed to its log (`docker compose logs norsona`),
 * kept in memory only, and gone once the owner exists. A restart makes a new
 * one.
 *
 * A request from this machine itself needs no code: a loopback peer whose
 * forwarding headers, if any, name only loopback addresses. A reverse proxy
 * on the same host also connects from loopback, but appends the visitor's
 * address to X-Forwarded-For (Caddy, nginx, the Vite dev proxy), so its
 * visitors still need the code; a visitor can't fake that by sending the
 * header, as the proxy appends to it. Inside a container nothing from
 * outside arrives from loopback (Docker and Podman forward from other
 * addresses), so there the code is needed except from `docker compose exec`.
 */
import crypto from 'crypto';

// 32 symbols without 0/O and 1/I: 16 of them carry 80 bits.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const LENGTH = 16;

// Headers that name the visitor's address: each must name only loopback.
const ADDRESS_HEADERS = ['x-forwarded-for', 'x-real-ip', 'cf-connecting-ip', 'true-client-ip'];
// Headers that only say a proxy was involved: never local.
const PROXY_HEADERS = ['forwarded', 'via'];

/** `pick(n)` returns a whole number from 0 to n - 1, each equally likely. */
export function generateSetupCode(pick: (max: number) => number = crypto.randomInt): string {
  let code = '';
  // randomInt draws again rather than folding a byte, so every symbol is
  // equally likely whatever the alphabet's length.
  for (let i = 0; i < LENGTH; i++) code += ALPHABET[pick(ALPHABET.length)];
  return code.match(/.{4}/g)!.join('-');
}

/** Case, spaces and dashes don't matter when the code is typed in. */
export function normalizeSetupCode(input: unknown): string {
  return typeof input === 'string' ? input.toUpperCase().replace(/[^A-Z0-9]/g, '') : '';
}

let current: string | null = null;

/** The code, made (and printed) the first time it is needed. */
export function getSetupCode(log: (line: string) => void = line => console.log(line)): string {
  if (!current) {
    current = generateSetupCode();
    const url = (process.env.SERVER_URL || '').trim().replace(/\/+$/, '');
    log('[Setup] No account exists yet. To create the owner, open Norsona in a browser and enter this setup code:');
    log(`[Setup]     ${current}`);
    if (url) log(`[Setup] Or open ${url}/?setup=${current}`);
    log('[Setup] The code works once and changes when Norsona restarts.');
  }
  return current;
}

export function setupCodeMatches(input: unknown): boolean {
  if (!current) return false;
  const given = Buffer.from(normalizeSetupCode(input));
  const expected = Buffer.from(normalizeSetupCode(current));
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

/** The owner exists: the code is no longer good for anything. */
export function retireSetupCode(): void {
  current = null;
}

export function isLoopbackAddress(address: string | undefined | null): boolean {
  if (!address) return false;
  const ip = address.startsWith('::ffff:') ? address.slice(7) : address;
  return ip === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(ip);
}

type HeaderMap = Record<string, string | string[] | undefined>;

/** A request from this machine itself, directly or through a proxy on it. */
export function isLocalRequest(socketAddress: string | undefined | null, headers: HeaderMap): boolean {
  if (!isLoopbackAddress(socketAddress)) return false;
  if (PROXY_HEADERS.some(name => headers[name] !== undefined)) return false;
  return ADDRESS_HEADERS.every(name => {
    const raw = headers[name];
    if (raw === undefined) return true;
    const entries = (Array.isArray(raw) ? raw : [raw]).flatMap(value => value.split(',')).map(entry => entry.trim());
    return entries.length > 0 && entries.every(isLoopbackAddress);
  });
}
