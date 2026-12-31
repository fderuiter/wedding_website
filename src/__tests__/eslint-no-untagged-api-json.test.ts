/**
 * @jest-environment node
 */
import { RuleTester } from 'eslint';
import noUntaggedApiJsonRule from '../../eslint-rules/no-untagged-api-json.mjs';

const ruleTester = new RuleTester({
  languageOptions: {
    ecmaVersion: 2022,
    sourceType: 'module',
  },
});

describe('local-rules/no-untagged-api-json', () => {
  ruleTester.run('no-untagged-api-json', noUntaggedApiJsonRule as any, {
    valid: [
      {
        name: 'apiJson inside withApiMiddleware',
        filename: 'src/app/api/example/route.ts',
        code: `
            import { withApiMiddleware } from '@/utils/withApiMiddleware';
            import { apiJson } from '@/utils/apiResponse';
            export const GET = withApiMiddleware(async () => {
              return apiJson({ success: true, items: [] });
            });
          `,
      },
      {
        name: 'apiData inside createValidatedRoute',
        filename: 'src/app/api/example/route.ts',
        code: `
            import { createValidatedRoute } from '@/utils/createValidatedRoute';
            import { apiData } from '@/utils/apiResponse';
            export const POST = createValidatedRoute({
              handler: async () => apiData({ id: '1' }, { status: 201 }),
            });
          `,
      },
      {
        name: '4xx and 5xx NextResponse.json calls inside withApiMiddleware',
        filename: 'src/app/api/example/route.ts',
        code: `
            import { NextResponse } from 'next/server';
            import { withApiMiddleware } from '@/utils/withApiMiddleware';
            import { apiJson } from '@/utils/apiResponse';
            export const POST = withApiMiddleware(async (req) => {
              if (!req) {
                return NextResponse.json({ success: false, error: 'Bad request' }, { status: 400 });
              }
              if (Math.random() > 2) {
                return NextResponse.json({ success: false, error: 'Server error' }, { status: 503 });
              }
              return apiJson({ success: true });
            });
          `,
      },
      {
        name: 'conditional 4xx/5xx status expression',
        filename: 'src/app/api/example/route.ts',
        code: `
            import { NextResponse } from 'next/server';
            import { withApiMiddleware } from '@/utils/withApiMiddleware';
            export const POST = withApiMiddleware(async (req) => {
              return NextResponse.json({ success: false }, { status: req ? 401 : 403 });
            });
          `,
      },
      {
        name: 'preserveResponseBody: true inline options',
        filename: 'src/features/registry/api/webhook.ts',
        code: `
            import { NextResponse } from 'next/server';
            import { withApiMiddleware } from '@/utils/withApiMiddleware';
            export const POST = withApiMiddleware(
              async () => NextResponse.json({ received: true }),
              { preserveResponseBody: true }
            );
          `,
      },
      {
        name: 'preserveResponseBody: true via const options identifier',
        filename: 'src/app/api/uploads/[...path]/route.ts',
        code: `
            import { NextResponse } from 'next/server';
            import { withApiMiddleware } from '@/utils/withApiMiddleware';
            function createErrorResponse(status) {
              return NextResponse.json({ error: 'err' }, { status });
            }
            const OPTS = { preserveResponseBody: true };
            export const GET = withApiMiddleware(async () => createErrorResponse(404), OPTS);
          `,
      },
      {
        name: 'unwrapped liveness probe route',
        filename: 'src/app/api/live/route.ts',
        code: `
            import { NextResponse } from 'next/server';
            export async function GET() {
              return NextResponse.json({ status: 'ok' }, { status: 200 });
            }
          `,
      },
      {
        name: 'shared API helper returning 503 error response',
        filename: 'src/features/registry/api/stripeSettlementHelpers.ts',
        code: `
            import { NextResponse } from 'next/server';
            export function buildStripeUnavailableResponse() {
              return NextResponse.json({ success: false, error: 'Unavailable' }, { status: 503 });
            }
          `,
      },
    ],
    invalid: [
      {
        name: 'implicit 200 NextResponse.json inside withApiMiddleware',
        filename: 'src/app/api/example/route.ts',
        code: `
            import { NextResponse } from 'next/server';
            import { withApiMiddleware } from '@/utils/withApiMiddleware';
            export const GET = withApiMiddleware(async () => {
              return NextResponse.json({ items: [] });
            });
          `,
        errors: [{ messageId: 'untaggedApiJson' }],
      },
      {
        name: 'explicit 201 NextResponse.json inside createValidatedRoute',
        filename: 'src/app/api/example/route.ts',
        code: `
            import { NextResponse } from 'next/server';
            import { createValidatedRoute } from '@/utils/createValidatedRoute';
            export const POST = createValidatedRoute({
              handler: async () => NextResponse.json({ success: true }, { status: 201 }),
            });
          `,
        errors: [{ messageId: 'untaggedApiJson' }],
      },
      {
        name: 'implicit 200 NextResponse.json inside createAdminBroadcastRoute file',
        filename: 'src/app/api/admin/broadcast/example/route.ts',
        code: `
            import { NextResponse } from 'next/server';
            import { createAdminBroadcastRoute } from '../routeHelper';
            export const POST = createAdminBroadcastRoute({
              handler: async () => NextResponse.json({ ok: true }),
            });
          `,
        errors: [{ messageId: 'untaggedApiJson' }],
      },
      {
        name: 'untagged 2xx NextResponse.json inside shared API route helper',
        filename: 'src/app/api/admin/photos/moderation/batchHandler.ts',
        code: `
            import { NextResponse } from 'next/server';
            export async function handleModeration() {
              return NextResponse.json({ success: true });
            }
          `,
        errors: [{ messageId: 'untaggedApiJson' }],
      },
      {
        name: 'dynamic status that may be 200 inside withApiMiddleware',
        filename: 'src/app/api/health/route.ts',
        code: `
            import { NextResponse } from 'next/server';
            import { withApiMiddleware } from '@/utils/withApiMiddleware';
            export const GET = withApiMiddleware(async () => {
              const statusCode = true ? 200 : 503;
              return NextResponse.json({ status: 'ok' }, { status: statusCode });
            });
          `,
        errors: [{ messageId: 'untaggedApiJson' }],
      },
    ],
  });
});
