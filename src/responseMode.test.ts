import { afterEach, expect, it, jest } from '@jest/globals';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { basePath, getCache } from './__testUtils__/helpers/index.ts';
import { createRestClient } from './main.ts';

afterEach(() => {
  jest.restoreAllMocks();
});

it('When a request sends FormData, then fetch supplies the multipart boundary and preserves the file', async () => {
  // Arrange
  const body = new FormData();
  const bytes = Uint8Array.of(0, 127, 255);
  body.set('file', new File([bytes], 'test.png', { type: 'image/png' }));
  const client = createRestClient({ basePath, headers: { 'Content-Type': 'application/json' }, performance });
  let request: Request | undefined;

  jest.spyOn(globalThis, 'fetch').mockImplementation((url, options) => {
    request = new Request(url, options);
    return Promise.resolve(Response.json({ ok: true }));
  });

  // Act
  await client.post('/upload', { body, headers: { 'content-type': 'multipart/form-data' } });

  // Assert
  expect(request?.headers.get('content-type')).toMatch(/^multipart\/form-data; boundary=/u);
  const received = await request?.formData();
  const upload = received?.get('file');
  expect(upload).toMatchObject({ name: 'test.png', type: 'image/png' });
  assert.ok(upload instanceof Blob);
  expect(new Uint8Array(await upload.arrayBuffer())).toEqual(bytes);
});

it.each([200, 503])('When raw mode receives HTTP %i, then it returns an untouched response', async status => {
  // Arrange
  const upstream = new Response(Uint8Array.of(0, 255), { headers: { 'content-type': 'image/webp' }, status });
  const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(upstream);
  const client = createRestClient({ basePath, performance });

  // Act
  const response = await client.get('/preview', {
    cache: 'no-store',
    redirect: 'error',
    responseMode: 'raw',
    retry: false,
  });

  // Assert
  expect(response).toBe(upstream);
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type')).toBe('image/webp');
  expect(response.bodyUsed).toBe(false);

  expect(fetch).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ cache: 'no-store', redirect: 'error' }),
  );

  expect(new Uint8Array(await response.arrayBuffer())).toEqual(Uint8Array.of(0, 255));
});

it('When raw reads overlap on a cached URL, then each gets its own response stream', async () => {
  // Arrange
  const cache = getCache();

  const fetch = jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ cached: true }, { headers: { 'cache-control': 'max-age=3600' } }))
    .mockImplementation(() => Promise.resolve(new Response('preview')));

  const client = createRestClient({ basePath, cache, performance });
  await client.get('/items');

  // Act
  const [first, second] = await Promise.all([
    client.get('/items', { responseMode: 'raw' }),
    client.get('/items', { responseMode: 'raw' }),
  ]);

  // Assert
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(first).not.toBe(second);
  await expect(first.text()).resolves.toBe('preview');
  await expect(second.text()).resolves.toBe('preview');
});
