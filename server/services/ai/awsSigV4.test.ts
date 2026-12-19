/**
 * @jest-environment node
 *
 * Signature V4 (#326) against AWS's published examples: the test suite's
 * "get-vanilla" and the IAM ListUsers walk-through in the SigV4 guide.
 */
import { awsUriEncode, signAwsRequest } from './awsSigV4';

const credentials = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' };
const date = new Date('2015-08-30T12:36:00Z');

test('get-vanilla', () => {
  const headers = signAwsRequest({ method: 'GET', url: 'https://example.amazonaws.com/', headers: {}, body: '' }, { region: 'us-east-1', service: 'service', credentials, date });
  expect(headers.authorization).toBe('AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31');
  expect(headers['x-amz-date']).toBe('20150830T123600Z');
});

test('IAM ListUsers, with a content type and a query', () => {
  const headers = signAwsRequest({
    method: 'GET', url: 'https://iam.amazonaws.com/?Version=2010-05-08&Action=ListUsers',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8' }, body: '',
  }, { region: 'us-east-1', service: 'iam', credentials, date });
  expect(headers.authorization).toBe('AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/iam/aws4_request, SignedHeaders=content-type;host;x-amz-date, Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7');
});

test('a session token is sent and signed; paths are encoded once more', () => {
  const headers = signAwsRequest({ method: 'POST', url: 'https://bedrock-runtime.eu-central-1.amazonaws.com/model/anthropic.claude-v2%3A1/converse', headers: { 'content-type': 'application/json' }, body: '{}' },
    { region: 'eu-central-1', service: 'bedrock', credentials: { ...credentials, sessionToken: 'TOKEN' }, date });
  expect(headers['x-amz-security-token']).toBe('TOKEN');
  expect(headers.authorization).toContain('SignedHeaders=content-type;host;x-amz-date;x-amz-security-token,');
  expect(awsUriEncode('a:b')).toBe('a%3Ab');
  expect(awsUriEncode('a%3Ab')).toBe('a%253Ab');
  expect(awsUriEncode("it's (a)*")).toBe('it%27s%20%28a%29%2A');
});
