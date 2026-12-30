// AWS Signature Version 4 for Amazon Bedrock (#326), with Node's crypto:
// enough for JSON requests to one service in one region, so Norsona needs no
// AWS SDK. Checked against AWS's published examples (awsSigV4.test.ts).
import { createHash, createHmac } from 'crypto';

export interface AwsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}

export interface AwsRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
}

const sha256 = (data: string) => createHash('sha256').update(data, 'utf8').digest('hex');
const hmac = (key: Buffer | string, data: string) => createHmac('sha256', key).update(data, 'utf8').digest();

/** RFC 3986 encoding as SigV4 wants it: only A–Z a–z 0–9 - _ . ~ stay as they are. */
export function awsUriEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

function amzDate(date: Date): { stamp: string; day: string } {
  const stamp = date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  return { stamp, day: stamp.slice(0, 8) };
}

/**
 * The request's headers with x-amz-date, the session token and the
 * Authorization header added. Paths are encoded once more, as every service
 * but S3 expects (a model id's ":" is sent as %3A and signed as %253A).
 */
export function signAwsRequest(
  request: AwsRequest,
  options: { region: string; service: string; credentials: AwsCredentials; date?: Date },
): Record<string, string> {
  const url = new URL(request.url);
  const { stamp, day } = amzDate(options.date ?? new Date());
  const headers: Record<string, string> = { ...request.headers, host: url.host, 'x-amz-date': stamp };
  if (options.credentials.sessionToken) headers['x-amz-security-token'] = options.credentials.sessionToken;

  const canonicalUri = (url.pathname || '/').split('/').map(segment => awsUriEncode(segment)).join('/') || '/';
  const query = [...url.searchParams.entries()]
    .map(([key, value]) => [awsUriEncode(key), awsUriEncode(value)] as const)
    .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join('&');
  const named = Object.entries(headers)
    .map(([name, value]) => [name.toLowerCase(), String(value).trim().replace(/\s+/g, ' ')] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const canonicalHeaders = named.map(([name, value]) => `${name}:${value}\n`).join('');
  const signedHeaders = named.map(([name]) => name).join(';');
  const canonicalRequest = [request.method.toUpperCase(), canonicalUri, query, canonicalHeaders, signedHeaders, sha256(request.body)].join('\n');

  const scope = `${day}/${options.region}/${options.service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', stamp, scope, sha256(canonicalRequest)].join('\n');
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${options.credentials.secretAccessKey}`, day), options.region), options.service), 'aws4_request');
  const signature = createHmac('sha256', signingKey).update(stringToSign, 'utf8').digest('hex');

  return {
    ...headers,
    authorization: `AWS4-HMAC-SHA256 Credential=${options.credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}
