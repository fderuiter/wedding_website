/** @jest-environment node */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createValidatedRoute } from '../createValidatedRoute';

test('createValidatedRoute exports a function', () => {
  expect(typeof createValidatedRoute).toBe('function');
});

test('createValidatedRoute returns HTTP 400 with _errors arrays in details when validation fails', async () => {
  const route = createValidatedRoute({
    schema: z.object({
      title: z.string().min(1, 'Title is required'),
    }),
    handler: async (_req, { body }) => NextResponse.json({ ok: true, title: body.title }),
  });

  const req = new Request('http://localhost/api/guest/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: '' }),
  }) as unknown as NextRequest;

  const res = await route(req, { params: {} });
  expect(res.status).toBe(400);
  const payload = await res.json();
  expect(payload.success).toBe(false);
  expect(payload.error).toBe('Validation Error');
  expect(payload.details._errors).toEqual([]);
  expect(payload.details.title._errors).toEqual(['Title is required']);
});

test('createValidatedRoute enforces the 256 KiB default limit and returns HTTP 413 on overflow', async () => {
  const route = createValidatedRoute({
    schema: z.object({ title: z.string() }),
    handler: async (_req, { body }) => NextResponse.json({ ok: true, title: body.title }),
  });

  const oversizedBody = JSON.stringify({ title: 'a'.repeat(256 * 1024 + 64) });
  const req = new Request('http://localhost/api/guest/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: oversizedBody,
  }) as unknown as NextRequest;

  const res = await route(req, { params: {} });
  expect(res.status).toBe(413);
  const payload = await res.json();
  expect(payload).toEqual({
    success: false,
    error: 'Request body too large',
  });
});

test('createValidatedRoute supports maxBodyBytes override and returns 400 on invalid JSON', async () => {
  const route = createValidatedRoute({
    schema: z.object({ title: z.string() }),
    maxBodyBytes: 512 * 1024,
    handler: async (_req, { body }) => NextResponse.json({ ok: true, length: body.title.length }),
  });

  const withinOverrideReq = new Request('http://localhost/api/guest/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'a'.repeat(300 * 1024) }),
  }) as unknown as NextRequest;
  const okRes = await route(withinOverrideReq, { params: {} });
  expect(okRes.status).toBe(200);

  const aboveOverrideReq = new Request('http://localhost/api/guest/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'a'.repeat(512 * 1024 + 64) }),
  }) as unknown as NextRequest;
  const tooLargeRes = await route(aboveOverrideReq, { params: {} });
  expect(tooLargeRes.status).toBe(413);

  const invalidJsonReq = new Request('http://localhost/api/guest/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{not-json',
  }) as unknown as NextRequest;
  const badJsonRes = await route(invalidJsonReq, { params: {} });
  expect(badJsonRes.status).toBe(400);
  const badPayload = await badJsonRes.json();
  expect(badPayload).toEqual({
    success: false,
    error: 'Invalid JSON payload',
  });
});
