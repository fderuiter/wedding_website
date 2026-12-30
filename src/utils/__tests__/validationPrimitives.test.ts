/** @jest-environment node */

import { z } from 'zod';
import {
  deriveAdminInputSchema,
  makePartialWithoutDefaults,
} from '../validationPrimitives';

describe('deriveAdminInputSchema & makePartialWithoutDefaults', () => {
  const SampleEntitySchema = z.object({
    id: z.string(),
    name: z.string().min(1),
    isVisible: z.boolean().default(true),
    tags: z.array(z.string()).optional().default([]),
    notes: z.string().nullable().default(null),
    isSample: z.boolean().default(false),
    createdAt: z.date(),
    updatedAt: z.date(),
  });

  it('omits id, createdAt, updatedAt, and isSample in both create and partial update modes', () => {
    const createSchema = deriveAdminInputSchema(SampleEntitySchema, false);
    const updateSchema = deriveAdminInputSchema(SampleEntitySchema, true);

    const parsedCreate = createSchema.parse({
      id: 'injected-id',
      isSample: true,
      createdAt: new Date('2020-01-01T00:00:00Z'),
      updatedAt: new Date('2020-01-01T00:00:00Z'),
      unknownKey: 'evil',
      name: 'Valid Name',
    });

    expect(parsedCreate).toEqual({
      name: 'Valid Name',
      isVisible: true,
      tags: [],
      notes: null,
    });
    expect(parsedCreate).not.toHaveProperty('id');
    expect(parsedCreate).not.toHaveProperty('isSample');
    expect(parsedCreate).not.toHaveProperty('createdAt');
    expect(parsedCreate).not.toHaveProperty('updatedAt');
    expect(parsedCreate).not.toHaveProperty('unknownKey');

    const parsedUpdate = updateSchema.parse({
      id: 'injected-id',
      isSample: true,
      createdAt: new Date('2020-01-01T00:00:00Z'),
      updatedAt: new Date('2020-01-01T00:00:00Z'),
      unknownKey: 'evil',
      name: 'Updated Name',
    });

    expect(parsedUpdate).toEqual({ name: 'Updated Name' });
    expect(parsedUpdate).not.toHaveProperty('id');
    expect(parsedUpdate).not.toHaveProperty('isSample');
    expect(parsedUpdate).not.toHaveProperty('isVisible');
    expect(parsedUpdate).not.toHaveProperty('tags');
    expect(parsedUpdate).not.toHaveProperty('notes');
  });

  it('never injects .default() values for omitted keys in partial update schemas', () => {
    const updateSchema = deriveAdminInputSchema(SampleEntitySchema, true);
    expect(updateSchema.parse({})).toEqual({});

    const partialNoDefaults = makePartialWithoutDefaults(SampleEntitySchema);
    expect(partialNoDefaults.parse({})).toEqual({});
    expect(partialNoDefaults.parse({ isVisible: false })).toEqual({ isVisible: false });
  });
});
