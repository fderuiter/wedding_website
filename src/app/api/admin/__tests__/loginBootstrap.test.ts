/** @jest-environment node */

import { NextRequest } from 'next/server';
import { POST } from '../login/route';
import { hashPassword } from '@/utils/password';
import { getAppConfig } from '@/lib/config';
import { resetRateLimitsForTesting } from '@/utils/rateLimit';

jest.mock('@/lib/config', () => ({
  getAppConfig: jest.fn(),
  isSetupCompleted: jest.fn().mockReturnValue(true),
}));

jest.mock('@/lib/prisma', () => ({
  prisma: {
    authLockout: {
      findUnique: jest.fn().mockResolvedValue(null),
      upsert: jest.fn().mockResolvedValue({}),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
  },
}));

describe('POST /api/admin/login with persisted AppConfig.adminPasswordHash', () => {
  const mockGetAppConfig = getAppConfig as jest.Mock;
  const savedAdminPassword = process.env.ADMIN_PASSWORD;
  const savedAdminSessionSecret = process.env.ADMIN_SESSION_SECRET;

  beforeEach(() => {
    jest.clearAllMocks();
    resetRateLimitsForTesting();
    delete process.env.ADMIN_PASSWORD;
    process.env.ADMIN_SESSION_SECRET = 'bootstrap-admin-session-secret-32-chars-min!';
  });

  afterEach(() => {
    if (savedAdminPassword === undefined) {
      delete process.env.ADMIN_PASSWORD;
    } else {
      process.env.ADMIN_PASSWORD = savedAdminPassword;
    }
    if (savedAdminSessionSecret === undefined) {
      delete process.env.ADMIN_SESSION_SECRET;
    } else {
      process.env.ADMIN_SESSION_SECRET = savedAdminSessionSecret;
    }
  });

  it('authenticates against AppConfig.adminPasswordHash when ADMIN_PASSWORD is unset', async () => {
    const storedHash = await hashPassword('MyBootstrappedPassword2026!');
    mockGetAppConfig.mockResolvedValue({
      id: 'global',
      subdomain: null,
      adminPasswordHash: storedHash,
    });

    const validReq = new NextRequest('http://localhost/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'MyBootstrappedPassword2026!' }),
    });
    const validRes = await POST(validReq);
    expect(validRes.status).toBe(200);
    expect(validRes.cookies.get('admin_auth')?.value).toBeTruthy();

    const invalidReq = new NextRequest('http://localhost/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'WrongPassword!' }),
    });
    const invalidRes = await POST(invalidReq);
    expect(invalidRes.status).toBe(401);
  });
});
