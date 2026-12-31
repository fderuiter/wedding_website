import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { apiData } from '@/utils/apiResponse';
import { withApiMiddleware } from '@/utils/withApiMiddleware';

export const GET = withApiMiddleware(
  async () => {
    let dbStatus: 'connected' | 'disconnected' = 'disconnected';
    try {
      await prisma.$queryRaw`SELECT 1`;
      dbStatus = 'connected';
    } catch {
      dbStatus = 'disconnected';
    }

    const isHealthy = dbStatus === 'connected';
    if (isHealthy) {
      return apiData(
        {
          status: 'ok',
          timestamp: new Date().toISOString(),
          database: 'connected',
        },
        {
          status: 200,
          headers: { 'Cache-Control': 'no-store' },
        }
      );
    }

    return NextResponse.json(
      {
        status: 'degraded',
        timestamp: new Date().toISOString(),
        database: 'disconnected',
        error: 'Database connection failed',
      },
      {
        status: 503,
        headers: { 'Cache-Control': 'no-store' },
      }
    );
  },
  { isHealthProbe: true }
);
