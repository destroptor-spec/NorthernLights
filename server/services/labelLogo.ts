import sharp from 'sharp';
import { MB_USER_AGENT } from './musicbrainz.service';

// A record label's logo, fetched once when its page first opens
// (docs/record-labels.md, section 2): its size, for the hero's geometry, and
// whether it is one colour over transparency. fanart.tv's logos are mostly
// white-only and Commons' often black, so a one-colour logo is drawn as a
// mask in the text colour (readable in both themes); any other is shown as
// it is. Only the two image hosts are fetched, redirects included.

const ALLOWED_HOSTS = new Set(['assets.fanart.tv', 'commons.wikimedia.org', 'upload.wikimedia.org', 'thumb.wikimedia.org']);
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 4;
const TIMEOUT_MS = 15_000;

export interface LogoImage {
  /** Where the image is, after redirects (Commons' Special:FilePath leads to its thumbnail). */
  url: string;
  width: number;
  height: number;
  monochrome: boolean;
}

const allowed = (url: URL) => url.protocol === 'https:' && ALLOWED_HOSTS.has(url.hostname) && !url.username && !url.password;

/** The image's bytes and where they finally came from; null when it isn't there (404) or isn't an image. Throws on other failures. */
export async function fetchLogoBytes(start: string): Promise<{ url: string; bytes: Buffer } | null> {
  let url = new URL(start);
  for (let hop = 0; ; hop += 1) {
    if (!allowed(url)) throw new Error(`Logo host not allowed: ${url.hostname}`);
    const res = await fetch(url, {
      redirect: 'manual',
      headers: { 'User-Agent': MB_USER_AGENT, Accept: 'image/*' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location || hop >= MAX_REDIRECTS) throw new Error('Logo redirects too often');
      url = new URL(location, url);
      continue;
    }
    if (res.status === 404 || res.status === 410) return null;
    if (!res.ok) throw new Error(`Logo HTTP ${res.status}`);
    if (!/^image\//i.test(res.headers.get('content-type') ?? '')) return null;
    if (Number(res.headers.get('content-length')) > MAX_BYTES) return null;
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > MAX_BYTES) return null;
    // Tracking parameters Commons adds to its thumbnail links aren't part of the image.
    for (const key of [...url.searchParams.keys()]) if (key.startsWith('utm_')) url.searchParams.delete(key);
    return { url: url.toString(), bytes };
  }
}

/**
 * Size and tone of a logo. "Monochrome" means black-only or white-only over
 * transparency, the logos that vanish against one of the themes: at least
 * 5 % of its pixels clear, 97 % of the solid ones without colour (greys,
 * antialiasing included), and 90 % of those on one side of mid-grey (a black
 * badge with white lettering isn't one tone). A one-colour logo in a hue is
 * shown as it is.
 */
export async function analyseLogo(bytes: Buffer): Promise<Omit<LogoImage, 'url'> | null> {
  const image = sharp(bytes, { limitInputPixels: 40_000_000 });
  const meta = await image.metadata();
  if (!meta.width || !meta.height) return null;
  const { data, info } = await image
    .ensureAlpha()
    .resize(400, 400, { fit: 'inside', withoutEnlargement: true })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const pixels = info.width * info.height;
  let clear = 0;
  let solid = 0;
  let grey = 0;
  let dark = 0;
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3];
    if (alpha < 32) { clear += 1; continue; }
    if (alpha < 224) continue;
    solid += 1;
    const high = Math.max(data[i], data[i + 1], data[i + 2]);
    const low = Math.min(data[i], data[i + 1], data[i + 2]);
    if (high - low <= 48) grey += 1;
    if (high + low < 255) dark += 1;
  }
  const monochrome = pixels > 0 && solid > 0 && clear / pixels >= 0.05
    && grey / solid >= 0.97
    && (dark / solid >= 0.9 || dark / solid <= 0.1);
  return { width: meta.width, height: meta.height, monochrome };
}

/** A logo ready to show; null when there is no usable image at that address. */
export async function readLogo(url: string): Promise<LogoImage | null> {
  const fetched = await fetchLogoBytes(url);
  if (!fetched) return null;
  const analysed = await analyseLogo(fetched.bytes).catch(() => null);
  return analysed ? { url: fetched.url, ...analysed } : null;
}
