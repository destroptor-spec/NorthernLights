import { generateSetupCode, getSetupCode, isLocalRequest, isLoopbackAddress, normalizeSetupCode, retireSetupCode, setupCodeMatches } from './setupCode.service';

afterEach(() => retireSetupCode());

describe('setup code', () => {
  it('is 16 unambiguous symbols in four groups', () => {
    const code = generateSetupCode();
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{4}(-[A-HJ-NP-Z2-9]{4}){3}$/);
    expect(generateSetupCode()).not.toBe(code);
  });

  it('picks each symbol from the whole alphabet', () => {
    const asked: number[] = [];
    let next = 0;
    const code = generateSetupCode(max => { asked.push(max); return next++; });
    expect(code).toBe('ABCD-EFGH-JKLM-NPQR');
    expect(asked).toEqual(Array(16).fill(32));
  });

  it('uses every symbol about equally often', () => {
    const counts = new Map<string, number>();
    for (let i = 0; i < 2000; i++) {
      for (const symbol of generateSetupCode().replace(/-/g, '')) counts.set(symbol, (counts.get(symbol) ?? 0) + 1);
    }
    // 32,000 symbols over 32: 1,000 each expected; ±20 % is far outside chance.
    expect(counts.size).toBe(32);
    for (const n of counts.values()) {
      expect(n).toBeGreaterThan(800);
      expect(n).toBeLessThan(1200);
    }
  });

  it('is printed once, with the link when the server knows its address', () => {
    const previous = process.env.SERVER_URL;
    process.env.SERVER_URL = 'http://192.168.1.10:3001/';
    const lines: string[] = [];
    try {
      const code = getSetupCode(line => lines.push(line));
      expect(getSetupCode(line => lines.push(line))).toBe(code);
      expect(lines.join('\n')).toContain(`[Setup]     ${code}`);
      expect(lines.join('\n')).toContain(`Or open http://192.168.1.10:3001/?setup=${code}`);
      expect(lines).toHaveLength(4);
    } finally {
      if (previous === undefined) delete process.env.SERVER_URL;
      else process.env.SERVER_URL = previous;
    }
  });

  it('matches however it is typed, and not after it is retired', () => {
    const code = getSetupCode(() => {});
    expect(setupCodeMatches(code)).toBe(true);
    expect(setupCodeMatches(` ${code.toLowerCase().replace(/-/g, ' ')} `)).toBe(true);
    expect(setupCodeMatches(code.slice(0, -1))).toBe(false);
    expect(setupCodeMatches('')).toBe(false);
    expect(setupCodeMatches(undefined)).toBe(false);
    expect(setupCodeMatches({ code })).toBe(false);
    retireSetupCode();
    expect(setupCodeMatches(code)).toBe(false);
    expect(getSetupCode(() => {})).not.toBe(code);
  });

  it('normalizes only strings', () => {
    expect(normalizeSetupCode('ab-cd ef')).toBe('ABCDEF');
    expect(normalizeSetupCode(42)).toBe('');
  });
});

describe('local requests', () => {
  it('knows loopback addresses', () => {
    for (const ip of ['127.0.0.1', '127.1.2.3', '::1', '::ffff:127.0.0.1']) expect(isLoopbackAddress(ip)).toBe(true);
    for (const ip of ['10.0.0.1', '::ffff:10.0.0.11', '169.254.1.2', '2a13::1', '', null, undefined, '127.0.0.1.evil']) {
      expect(isLoopbackAddress(ip)).toBe(false);
    }
  });

  it('counts this machine, directly or through a proxy on it', () => {
    expect(isLocalRequest('127.0.0.1', {})).toBe(true);
    expect(isLocalRequest('::1', { 'x-forwarded-for': '::1' })).toBe(true);
    expect(isLocalRequest('::ffff:127.0.0.1', { 'x-forwarded-for': '127.0.0.1, ::1', 'x-real-ip': '127.0.0.1' })).toBe(true);
  });

  it('never counts a visitor passed on by a proxy on this machine', () => {
    // Caddy, nginx or `vite --host` on the same host: loopback peer, the visitor in the header.
    expect(isLocalRequest('127.0.0.1', { 'x-forwarded-for': '192.168.1.20' })).toBe(false);
    // A visitor's own "127.0.0.1" with the real address appended by the proxy.
    expect(isLocalRequest('127.0.0.1', { 'x-forwarded-for': '127.0.0.1, 203.0.113.9' })).toBe(false);
    expect(isLocalRequest('127.0.0.1', { 'x-real-ip': '203.0.113.9' })).toBe(false);
    expect(isLocalRequest('127.0.0.1', { 'cf-connecting-ip': '203.0.113.9' })).toBe(false);
    expect(isLocalRequest('127.0.0.1', { forwarded: 'for=127.0.0.1' })).toBe(false);
    expect(isLocalRequest('127.0.0.1', { via: '1.1 caddy' })).toBe(false);
    expect(isLocalRequest('127.0.0.1', { 'x-forwarded-for': '' })).toBe(false);
  });

  it('never counts another address, whatever its headers say', () => {
    expect(isLocalRequest('192.168.1.20', {})).toBe(false);
    expect(isLocalRequest('::ffff:169.254.1.2', { 'x-forwarded-for': '127.0.0.1' })).toBe(false);
    expect(isLocalRequest(undefined, {})).toBe(false);
  });
});
