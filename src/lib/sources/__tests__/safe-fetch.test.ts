/** @jest-environment node */
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { gzipSync } from 'node:zlib';

import {
  isPublicAddress,
  safeFetchText,
  validatePublicUrl,
} from '../safe-fetch';

const mockLookup = jest.fn();
const mockRequest = jest.fn();
jest.mock('node:dns/promises', () => ({
  lookup: (...args: unknown[]) => mockLookup(...args),
}));
jest.mock('node:http', () => ({
  request: (...args: unknown[]) => mockRequest(...args),
}));
jest.mock('node:https', () => ({
  request: (...args: unknown[]) => mockRequest(...args),
}));

function respond(
  body: Buffer | string,
  status = 200,
  headers: Record<string, string> = {}
) {
  mockRequest.mockImplementationOnce((_url, _options, callback) => {
    const request = new EventEmitter() as EventEmitter & { end: () => void };
    request.end = () => {
      const response = Object.assign(new PassThrough(), {
        statusCode: status,
        headers,
      });
      callback(response);
      response.end(body);
    };
    return request;
  });
}
beforeEach(() => {
  mockLookup
    .mockReset()
    .mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
  mockRequest.mockReset();
});

test.each([
  '127.0.0.1',
  '10.0.0.1',
  '100.100.100.200',
  '169.254.169.254',
  '172.20.1.1',
  '192.168.1.1',
  '::1',
  '::ffff:127.0.0.1',
  'fc00::1',
  'fe80::1',
  '2002:7f00:1::1',
  '2001:db8::1',
])('rejects reserved address %s', (ip) => {
  expect(isPublicAddress(ip)).toBe(false);
});
test('accepts global IPv4 and IPv6 and rejects disguised loopback URLs', () => {
  expect(isPublicAddress('1.1.1.1')).toBe(true);
  expect(isPublicAddress('2606:4700:4700::1111')).toBe(true);
  expect(() => validatePublicUrl('http://2130706433/api')).toThrow();
  expect(() => validatePublicUrl('http://user:password@example.com')).toThrow();
});
test('pins the validated DNS answer rather than resolving again in the transport', async () => {
  respond('{"list":[]}');
  const response = await safeFetchText('https://public.example.com/api');
  expect(response.text).toBe('{"list":[]}');
  const options = mockRequest.mock.calls[0][1];
  const callback = jest.fn();
  options.lookup('public.example.com', {}, callback);
  expect(callback).toHaveBeenCalledWith(null, '93.184.216.34', 4);
  expect(mockLookup).toHaveBeenCalledTimes(1);
});
test('refuses mixed public/private DNS answers before any transport request', async () => {
  mockLookup.mockResolvedValue([
    { address: '93.184.216.34', family: 4 },
    { address: '10.0.0.1', family: 4 },
  ]);
  await expect(
    safeFetchText('https://public.example.com/api')
  ).rejects.toMatchObject({ code: 'PRIVATE_ADDRESS' });
  expect(mockRequest).not.toHaveBeenCalled();
});
test('revalidates redirect destinations and refuses local targets', async () => {
  respond('', 302, { location: 'http://127.0.0.1/secret' });
  await expect(
    safeFetchText('https://public.example.com/api')
  ).rejects.toMatchObject({ code: 'PRIVATE_ADDRESS' });
  expect(mockRequest).toHaveBeenCalledTimes(1);
});
test('bounds both plain and compressed decoded bodies', async () => {
  respond('123456');
  await expect(
    safeFetchText('https://public.example.com/api', { maxBytes: 5 })
  ).rejects.toMatchObject({ code: 'BODY_TOO_LARGE' });
  respond(gzipSync('x'.repeat(5000)), 200, { 'content-encoding': 'gzip' });
  await expect(
    safeFetchText('https://public.example.com/api', { maxBytes: 1000 })
  ).rejects.toMatchObject({ code: 'BODY_TOO_LARGE' });
});
test('supports a server that returns gzip despite identity preference', async () => {
  respond(gzipSync('{"list":[]}'), 200, { 'content-encoding': 'gzip' });
  expect((await safeFetchText('https://public.example.com/api')).text).toBe(
    '{"list":[]}'
  );
});
test('DNS resolution is included in the deadline and preserves cancel semantics', async () => {
  mockLookup.mockImplementation(() => new Promise(() => undefined));
  await expect(
    safeFetchText('https://public.example.com/api', { timeoutMs: 5 })
  ).rejects.toMatchObject({ name: 'TimeoutError' });
  const controller = new AbortController();
  controller.abort();
  await expect(
    safeFetchText('https://public.example.com/api', {
      signal: controller.signal,
    })
  ).rejects.toMatchObject({ name: 'AbortError' });
});
