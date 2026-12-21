/** @jest-environment node */

import {
  DEFAULT_MAX_JSON_BODY_BYTES,
  parseJsonRequestBody,
} from '../contentType';

describe('parseJsonRequestBody bounded parsing', () => {
  it('defaults maxBytes to 256 KiB (262144 bytes)', () => {
    expect(DEFAULT_MAX_JSON_BODY_BYTES).toBe(256 * 1024);
  });

  it('parses valid JSON bodies up to the configured maxBytes ceiling', async () => {
    const req = new Request('http://localhost/api/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ hello: 'world' }),
    });

    await expect(parseJsonRequestBody<{ hello: string }>(req, { maxBytes: 64 })).resolves.toEqual({
      hello: 'world',
    });
  });

  it('rejects oversized Content-Length headers with ApiError(413) before draining the stream', async () => {
    let bodyPulled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        bodyPulled = true;
        controller.enqueue(new TextEncoder().encode('{"ok":true}'));
        controller.close();
      },
    });

    const req = new Request('http://localhost/api/test', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': String(DEFAULT_MAX_JSON_BODY_BYTES + 1),
      },
      body: stream,
      duplex: 'half',
    } as RequestInit);

    await expect(parseJsonRequestBody(req)).rejects.toMatchObject({
      statusCode: 413,
      message: 'Request body too large',
    });
    expect(bodyPulled).toBe(false);
  });

  it('aborts chunked streams exceeding maxBytes with ApiError(413) and cancels the reader', async () => {
    let cancelled = false;
    let pulls = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        controller.enqueue(new Uint8Array(64).fill(0x61));
      },
      cancel() {
        cancelled = true;
      },
    });

    const req = new Request('http://localhost/api/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: stream,
      duplex: 'half',
    } as RequestInit);

    await expect(parseJsonRequestBody(req, { maxBytes: 100 })).rejects.toMatchObject({
      statusCode: 413,
      message: 'Request body too large',
    });
    expect(cancelled).toBe(true);
    expect(pulls).toBeLessThanOrEqual(3);
  });

  it('returns ApiError(400) with custom invalidJsonMessage for malformed JSON within limit', async () => {
    const req = new Request('http://localhost/api/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid-json',
    });

    await expect(
      parseJsonRequestBody(req, { invalidJsonMessage: 'Malformed body' })
    ).rejects.toMatchObject({
      statusCode: 400,
      message: 'Malformed body',
    });
  });

  it('enforces maxBytes in allowEmpty mode when Content-Type is omitted', async () => {
    const emptyReq = new Request('http://localhost/api/test', {
      method: 'POST',
    });
    await expect(parseJsonRequestBody(emptyReq, { allowEmpty: true })).resolves.toEqual({});

    const nonEmptyReq = new Request('http://localhost/api/test', {
      method: 'POST',
      body: '{"a":1}',
    });
    await expect(parseJsonRequestBody(nonEmptyReq, { allowEmpty: true })).rejects.toMatchObject({
      statusCode: 415,
    });

    let cancelled = false;
    const oversizedStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(80).fill(0x20));
      },
      cancel() {
        cancelled = true;
      },
    });
    const oversizedReq = new Request('http://localhost/api/test', {
      method: 'POST',
      body: oversizedStream,
      duplex: 'half',
    } as RequestInit);
    await expect(
      parseJsonRequestBody(oversizedReq, { allowEmpty: true, maxBytes: 100 })
    ).rejects.toMatchObject({
      statusCode: 413,
      message: 'Request body too large',
    });
    expect(cancelled).toBe(true);
  });

  it('preserves compatibility with lightweight mocked requests omitting body and text()', async () => {
    const lightReq = {
      headers: {
        get: (name: string) => (name.toLowerCase() === 'content-type' ? 'application/json' : null),
      },
      json: async () => ({ guest: 'Alice' }),
    };
    await expect(parseJsonRequestBody<{ guest: string }>(lightReq)).resolves.toEqual({
      guest: 'Alice',
    });

    const oversizedLightReq = {
      headers: {
        get: (name: string) => (name.toLowerCase() === 'content-type' ? 'application/json' : null),
      },
      json: async () => ({ payload: 'x'.repeat(200) }),
    };
    await expect(parseJsonRequestBody(oversizedLightReq, { maxBytes: 64 })).rejects.toMatchObject({
      statusCode: 413,
      message: 'Request body too large',
    });

    const emptyAllowEmptyLightReq = {
      headers: {
        get: () => null,
      },
      json: async () => ({}),
    };
    await expect(
      parseJsonRequestBody(emptyAllowEmptyLightReq, { allowEmpty: true })
    ).resolves.toEqual({});
  });
});
