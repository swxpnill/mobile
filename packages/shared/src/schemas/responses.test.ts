import { describe, expect, it } from 'vitest';
import {
  apiErrorBodySchema,
  metaSchema,
  validationDetailsSchema,
} from '../index.ts';


describe('response schemas', () => {
  it('apiErrorBodySchema accepts { code, message, details? } with a known code only', () => {
    expect(apiErrorBodySchema.parse({ code: 'STALE', message: 'Changed' })).toEqual({
      code: 'STALE',
      message: 'Changed',
    });
    expect(
      apiErrorBodySchema.safeParse({ code: 'VALIDATION', message: 'x', details: [] }).success,
    ).toBe(true);
    expect(apiErrorBodySchema.safeParse({ code: 'TEAPOT', message: 'x' }).success).toBe(false);
    expect(apiErrorBodySchema.safeParse({ code: 'STALE' }).success).toBe(false);
  });

  it('validationDetailsSchema is a non-empty list of { path, message }', () => {
    const d = [{ path: ['plantIds', 0], message: 'Invalid UUID' }];
    expect(validationDetailsSchema.parse(d)).toEqual(d);
    expect(validationDetailsSchema.safeParse([]).success).toBe(false);
    expect(validationDetailsSchema.safeParse([{ path: 'code', message: 'x' }]).success).toBe(false);
  });


  it('metaSchema', () => {
    expect(
      metaSchema.parse({ minSupportedVersion: '1.0.0', serverTime: '2026-11-03T04:30:00.000Z', apiVersion: '0.2.0' }),
    ).toMatchObject({ minSupportedVersion: '1.0.0' });
    expect(
      metaSchema.safeParse({ minSupportedVersion: 'one', serverTime: '2026-11-03T04:30:00.000Z', apiVersion: '0.2.0' })
        .success,
    ).toBe(false);
  });
});
