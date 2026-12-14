/**
 * @jest-environment node
 */
import sharp from 'sharp';
import { analyseLogo, fetchLogoBytes } from './labelLogo';

/** A logo drawn for the test: shapes in the given colours over transparency (or a background). */
async function logo(shapes: Array<{ x: number; y: number; w: number; h: number; colour: string }>, background = 'transparent') {
  const rects = shapes.map(s => `<rect x="${s.x}" y="${s.y}" width="${s.w}" height="${s.h}" fill="${s.colour}"/>`).join('');
  const bg = background === 'transparent' ? '' : `<rect width="400" height="200" fill="${background}"/>`;
  return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200">${bg}${rects}</svg>`)).png().toBuffer();
}

describe('analyseLogo', () => {
  it('calls a black-only or white-only logo over transparency monochrome, antialiased greys included', async () => {
    expect(await analyseLogo(await logo([{ x: 20, y: 20, w: 200, h: 80, colour: '#000' }, { x: 230, y: 20, w: 3, h: 80, colour: '#555' }])))
      .toEqual({ width: 400, height: 200, monochrome: true });
    expect((await analyseLogo(await logo([{ x: 20, y: 20, w: 300, h: 120, colour: '#fff' }])))!.monochrome).toBe(true);
  });

  it('shows colour logos, badges with light and dark parts, and logos on a background as they are', async () => {
    expect((await analyseLogo(await logo([{ x: 20, y: 20, w: 300, h: 120, colour: '#1a4fd6' }])))!.monochrome).toBe(false);
    expect((await analyseLogo(await logo([{ x: 20, y: 20, w: 300, h: 120, colour: '#000' }, { x: 60, y: 50, w: 200, h: 60, colour: '#fff' }])))!.monochrome).toBe(false);
    expect((await analyseLogo(await logo([{ x: 20, y: 20, w: 300, h: 120, colour: '#000' }], '#fff')))!.monochrome).toBe(false);
  });

  it('fails on bytes that are no image (readLogo then gives null)', async () => {
    await expect(analyseLogo(Buffer.from('not an image'))).rejects.toThrow();
  });
});

describe('fetchLogoBytes', () => {
  const originalFetch = global.fetch;
  afterEach(() => { global.fetch = originalFetch; });

  const response = (status: number, headers: Record<string, string>, body = '') =>
    new Response(status >= 300 && status < 400 ? null : body, { status, headers });

  it('follows Commons to its thumbnail and keeps where the image came from, without tracking parameters', async () => {
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(response(302, { location: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/x/Logo.svg/500px-Logo.svg.png?utm_source=commons.wikimedia.org' }))
      .mockResolvedValueOnce(response(200, { 'content-type': 'image/png' }, 'png-bytes'));
    global.fetch = fetchMock as unknown as typeof fetch;
    const result = await fetchLogoBytes('https://commons.wikimedia.org/wiki/Special:FilePath/Logo.svg?width=600');
    expect(result?.url).toBe('https://thumb.wikimedia.org/wikipedia/commons/thumb/x/Logo.svg/500px-Logo.svg.png');
    expect(result?.bytes.toString()).toBe('png-bytes');
  });

  it('never fetches from another host, even through a redirect', async () => {
    await expect(fetchLogoBytes('https://example.com/logo.png')).rejects.toThrow('not allowed');
    await expect(fetchLogoBytes('http://assets.fanart.tv/logo.png')).rejects.toThrow('not allowed');
    global.fetch = jest.fn().mockResolvedValueOnce(response(302, { location: 'http://169.254.169.254/latest' })) as unknown as typeof fetch;
    await expect(fetchLogoBytes('https://assets.fanart.tv/fanart/labels/x/musiclabel/a.png')).rejects.toThrow('not allowed');
  });

  it('gives null for a missing image or something that is not an image', async () => {
    global.fetch = jest.fn()
      .mockResolvedValueOnce(response(404, {}))
      .mockResolvedValueOnce(response(200, { 'content-type': 'text/html' }, '<html>')) as unknown as typeof fetch;
    await expect(fetchLogoBytes('https://assets.fanart.tv/a.png')).resolves.toBeNull();
    await expect(fetchLogoBytes('https://assets.fanart.tv/b.png')).resolves.toBeNull();
  });
});
