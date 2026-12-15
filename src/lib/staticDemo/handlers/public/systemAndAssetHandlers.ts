import { getArchetypeSchedule } from '@/lib/sampleData/relativeDates';
import {
  extractVenueDateAndTime,
  subtractCalendarDays,
} from '@/utils/venueDateTime';
import { getActiveAppConfig } from '../../dtoMappers';
import { binaryResponse, wrapMiddlewareJson } from '../../responseHelpers';
import { createDemoSvgDataUrl } from '../../svgAssets';
import type { NormalizedDemoRequest, StaticDemoStore } from '../../types';

function buildClimateForecast(
  latitude: number,
  weddingDateIso: string,
  timezone?: string,
) {
  const dayStr =
    extractVenueDateAndTime(weddingDateIso, timezone || 'UTC').date ||
    getArchetypeSchedule('classic').weddingDateOnly;
  const availStr = subtractCalendarDays(dayStr, 16);
  const absLat = Math.abs(Number.isFinite(latitude) ? latitude : 40.7128);
  const high = absLat < 24 ? 84 : absLat < 45 ? 75 : 68;
  const low = absLat < 24 ? 71 : absLat < 45 ? 57 : 50;

  return {
    isLiveForecast: false,
    liveForecastAvailableDate: availStr,
    daily: {
      time: [dayStr],
      weathercode: [1],
      temperature_2m_max: [high],
      temperature_2m_min: [low],
      apparent_temperature_max: [high - 2],
      precipitation_probability_max: [15],
      wind_speed_10m_max: [8],
    },
  };
}

function decodeDataUrlSvgMarkup(dataUrl: string): string {
  const prefix = 'data:image/svg+xml;base64,';
  if (!dataUrl.startsWith(prefix)) {
    return '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="420"></svg>';
  }
  const b64 = dataUrl.slice(prefix.length);
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(b64, 'base64').toString('utf8');
  }
  return atob(b64);
}

export async function handleSystemAndAssetPublicRoutes(
  req: NormalizedDemoRequest,
  store: StaticDemoStore,
): Promise<Response | null> {
  const { method, pathname, searchParams } = req;

  if (pathname === '/api/health' && method === 'GET') {
    return wrapMiddlewareJson(
      {
        status: 'ok',
        timestamp: new Date().toISOString(),
        database: 'connected',
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  }

  if (pathname === '/api/live' && method === 'GET') {
    return new Response(
      JSON.stringify({
        status: 'alive',
        timestamp: new Date().toISOString(),
      }),
      {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
        },
      },
    );
  }

  if (pathname === '/api/ready' && method === 'GET') {
    return new Response(
      JSON.stringify({
        status: 'ready',
        database: 'connected',
        timestamp: new Date().toISOString(),
      }),
      {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
        },
      },
    );
  }

  if (pathname === '/api/weather' && method === 'GET') {
    const snapshot = store.getSnapshot();
    const config = getActiveAppConfig(snapshot);
    const forecast = buildClimateForecast(
      config.latitude,
      config.weddingDate,
      config.timezone,
    );
    return wrapMiddlewareJson({
      success: true,
      ...forecast,
      data: forecast,
    });
  }

  if (pathname === '/api/og' && method === 'GET') {
    const snapshot = store.getSnapshot();
    const config = getActiveAppConfig(snapshot);
    const title =
      searchParams.get('title') ||
      `${config.partner1Name} & ${config.partner2Name}`;
    const subtitle = searchParams.get('subtitle') || config.venueName;
    const svg = decodeDataUrlSvgMarkup(
      createDemoSvgDataUrl(title, subtitle, snapshot.activeArchetype),
    );
    return binaryResponse(svg, 'image/svg+xml; charset=utf-8');
  }

  if (pathname.startsWith('/api/uploads/') && method === 'GET') {
    const snapshot = store.getSnapshot();
    const segment = pathname.slice('/api/uploads/'.length);
    const svg = decodeDataUrlSvgMarkup(
      createDemoSvgDataUrl(segment || 'Asset', 'Media', snapshot.activeArchetype),
    );
    const isDownload =
      searchParams.get('download') === '1' || searchParams.get('download') === 'true';
    const rawFilename = searchParams.get('filename') || segment.split('/').pop() || 'photo.svg';
    const safeFilename = rawFilename.replace(/[^a-zA-Z0-9._-]/g, '_') || 'photo.svg';
    return binaryResponse(
      svg,
      'image/svg+xml; charset=utf-8',
      isDownload
        ? { 'Content-Disposition': `attachment; filename="${safeFilename}"` }
        : undefined,
    );
  }

  return null;
}
