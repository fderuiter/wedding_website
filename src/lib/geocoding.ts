import { safeFetch } from '@/utils/safeFetch';
import { hasValidCoordinates, isNonPlaceholderVenueText } from '@/utils/maps';
import { logger } from '@/lib/logger';

export interface GeocodeCandidate {
  displayName: string;
  name: string;
  streetAddress: string;
  city: string;
  state: string;
  zip: string;
  country: string;
  latitude: number;
  longitude: number;
}

interface NominatimAddress {
  house_number?: string;
  road?: string;
  pedestrian?: string;
  footway?: string;
  street?: string;
  city?: string;
  town?: string;
  village?: string;
  municipality?: string;
  suburb?: string;
  hamlet?: string;
  county?: string;
  state?: string;
  region?: string;
  province?: string;
  state_district?: string;
  postcode?: string;
  country?: string;
  amenity?: string;
  building?: string;
  hotel?: string;
  tourism?: string;
}

interface NominatimRawItem {
  name?: string;
  display_name?: string;
  lat?: string | number;
  lon?: string | number;
  address?: NominatimAddress;
}

interface CacheEntry {
  candidates: GeocodeCandidate[];
  expiresAt: number;
}

const NOMINATIM_SEARCH_URL = 'https://nominatim.openstreetmap.org/search';
const GEOCODE_TIMEOUT_MS = 5000;
const MAX_LRU_ENTRIES = 250;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const NEGATIVE_CACHE_TTL_MS = 120 * 1000;
const OUTBOUND_WINDOW_MS = 60 * 1000;
const MAX_OUTBOUND_PER_WINDOW = 30;

const geocodeLruCache = new Map<string, CacheEntry>();
const inFlightRequests = new Map<string, Promise<GeocodeCandidate[]>>();
let outboundTimestamps: number[] = [];

function getFromLruCache(key: string, now: number): GeocodeCandidate[] | null {
  const entry = geocodeLruCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= now) {
    geocodeLruCache.delete(key);
    return null;
  }
  // Refresh insertion order for LRU eviction
  geocodeLruCache.delete(key);
  geocodeLruCache.set(key, entry);
  return entry.candidates.map((item) => ({ ...item }));
}

function setInLruCache(
  key: string,
  candidates: GeocodeCandidate[],
  now: number,
  ttlMs: number = CACHE_TTL_MS
): void {
  if (geocodeLruCache.has(key)) {
    geocodeLruCache.delete(key);
  } else if (geocodeLruCache.size >= MAX_LRU_ENTRIES) {
    const oldestKey = geocodeLruCache.keys().next().value;
    if (oldestKey !== undefined) {
      geocodeLruCache.delete(oldestKey);
    }
  }
  geocodeLruCache.set(key, {
    candidates: candidates.map((item) => ({ ...item })),
    expiresAt: now + ttlMs,
  });
}

function normalizeSearchParams(
  rawQuery: string,
  limit: number
): { normalizedQuery: string; clampedLimit: number; cacheKey: string } | null {
  if (typeof rawQuery !== 'string') return null;
  const normalizedQuery = rawQuery.replace(/\s+/g, ' ').trim();
  if (normalizedQuery.length < 2 || !isNonPlaceholderVenueText(normalizedQuery)) {
    return null;
  }
  const clampedLimit = Math.min(10, Math.max(1, Math.trunc(limit) || 5));
  return {
    normalizedQuery,
    clampedLimit,
    cacheKey: `${normalizedQuery.toLowerCase()}::${clampedLimit}`,
  };
}

function buildGeocodeBestMatchQueries(
  parts: Array<string | null | undefined>
): string[] {
  const cleanParts = parts
    .filter((part): part is string => isNonPlaceholderVenueText(part))
    .map((part) => part.trim())
    .filter((part) => !/^https?:\/\//i.test(part) && !part.startsWith('/'));

  if (cleanParts.length === 0) {
    return [];
  }

  const fullQuery = cleanParts.join(', ');
  const queries = [fullQuery];

  // If the first part was a custom venue name (e.g. "Sunset Barn") and remaining street/city parts exist,
  // retry without the venue name so street/city coordinates still resolve.
  if (cleanParts.length >= 2) {
    const fallbackQuery = cleanParts.slice(1).join(', ');
    if (fallbackQuery.length >= 2 && fallbackQuery !== fullQuery) {
      queries.push(fallbackQuery);
    }
  }

  return queries;
}

function consumeOutboundQuota(now: number): boolean {
  outboundTimestamps = outboundTimestamps.filter((ts) => now - ts < OUTBOUND_WINDOW_MS);
  if (outboundTimestamps.length >= MAX_OUTBOUND_PER_WINDOW) {
    return false;
  }
  outboundTimestamps.push(now);
  return true;
}

function normalizeNominatimItem(raw: NominatimRawItem): GeocodeCandidate | null {
  const latitude = typeof raw.lat === 'number' ? raw.lat : Number(raw.lat);
  const longitude = typeof raw.lon === 'number' ? raw.lon : Number(raw.lon);
  if (!hasValidCoordinates(latitude, longitude)) {
    return null;
  }

  const addr = raw.address || {};
  const streetRoad = addr.road || addr.pedestrian || addr.footway || addr.street || '';
  const streetAddress = [addr.house_number, streetRoad]
    .map((s) => (s || '').trim())
    .filter(Boolean)
    .join(' ');
  const city =
    addr.city ||
    addr.town ||
    addr.village ||
    addr.municipality ||
    addr.suburb ||
    addr.hamlet ||
    addr.county ||
    '';
  const state = addr.state || addr.region || addr.province || addr.state_district || '';
  const zip = addr.postcode || '';
  const country = addr.country || '';

  const firstDisplaySegment = raw.display_name ? raw.display_name.split(',')[0]?.trim() || '' : '';
  const name =
    (raw.name || addr.hotel || addr.tourism || addr.amenity || addr.building || firstDisplaySegment).trim();
  const displayName =
    (raw.display_name || [name, streetAddress, city, state, zip, country].filter(Boolean).join(', ')).trim();

  if (!displayName) {
    return null;
  }

  return {
    displayName,
    name,
    streetAddress,
    city: city.trim(),
    state: state.trim(),
    zip: zip.trim(),
    country: country.trim(),
    latitude: Number(latitude.toFixed(6)),
    longitude: Number(longitude.toFixed(6)),
  };
}

/**
 * Searches a key-free public geocoding provider (OpenStreetMap Nominatim) via SSRF-hardened `safeFetch`
 * with a 5-second timeout, bounded LRU response caching, in-flight promise deduplication,
 * short-TTL negative caching on errors, and outbound rate limiting.
 */
export async function geocodeSearch(
  rawQuery: string,
  limit = 5
): Promise<GeocodeCandidate[]> {
  const normalized = normalizeSearchParams(rawQuery, limit);
  if (!normalized) {
    return [];
  }

  const { normalizedQuery, clampedLimit, cacheKey } = normalized;
  const now = Date.now();

  const cached = getFromLruCache(cacheKey, now);
  if (cached !== null) {
    return cached;
  }

  const existingInFlight = inFlightRequests.get(cacheKey);
  if (existingInFlight) {
    return existingInFlight.then((results) => results.map((item) => ({ ...item })));
  }

  // Prevent unmocked unit tests from making live DNS/HTTPS requests to external services
  const isSafeFetchMocked = Boolean(
    (safeFetch as unknown as { _isMockFunction?: boolean })._isMockFunction
  );
  if (process.env.NODE_ENV === 'test' && !isSafeFetchMocked) {
    return [];
  }

  if (!consumeOutboundQuota(now)) {
    logger.warn('Outbound geocoding rate limit reached; skipping external lookup');
    return [];
  }

  const url = `${NOMINATIM_SEARCH_URL}?format=jsonv2&addressdetails=1&limit=${clampedLimit}&q=${encodeURIComponent(normalizedQuery)}`;

  const requestPromise = (async (): Promise<GeocodeCandidate[]> => {
    try {
      const response = await safeFetch(url, {
        method: 'GET',
        signal: AbortSignal.timeout(GEOCODE_TIMEOUT_MS),
        headers: {
          Accept: 'application/json',
          'Accept-Language': 'en',
          'User-Agent': 'SelfHostedWeddingWebsite/1.0 (+https://github.com/fderuiter/wedding_website)',
        },
      });

      if (!response.ok) {
        logger.warn(`Geocoding provider returned HTTP ${response.status}`);
        setInLruCache(cacheKey, [], Date.now(), NEGATIVE_CACHE_TTL_MS);
        return [];
      }

      const payload = await response.json();
      if (!Array.isArray(payload)) {
        logger.warn('Geocoding provider returned non-array payload');
        setInLruCache(cacheKey, [], Date.now(), NEGATIVE_CACHE_TTL_MS);
        return [];
      }

      const candidates = payload
        .map((item) => normalizeNominatimItem(item as NominatimRawItem))
        .filter((item): item is GeocodeCandidate => item !== null)
        .slice(0, clampedLimit);

      setInLruCache(cacheKey, candidates, Date.now(), CACHE_TTL_MS);
      return candidates;
    } catch (err) {
      logger.warn('Geocoding lookup failed or timed out:', err instanceof Error ? err.message : String(err));
      setInLruCache(cacheKey, [], Date.now(), NEGATIVE_CACHE_TTL_MS);
      return [];
    } finally {
      inFlightRequests.delete(cacheKey);
    }
  })();

  inFlightRequests.set(cacheKey, requestPromise);
  return requestPromise.then((results) => results.map((item) => ({ ...item })));
}

/**
 * Synchronously checks the in-memory geocode LRU cache for the best match corresponding
 * to non-placeholder address segments without issuing any network requests.
 */
export function getCachedGeocodeBestMatch(
  parts: Array<string | null | undefined>
): { hit: boolean; match: GeocodeCandidate | null } {
  const queries = buildGeocodeBestMatchQueries(parts);
  if (queries.length === 0) {
    return { hit: true, match: null };
  }

  const now = Date.now();
  for (const query of queries) {
    const normalized = normalizeSearchParams(query, 1);
    if (!normalized) {
      continue;
    }
    const cached = getFromLruCache(normalized.cacheKey, now);
    if (cached === null) {
      return { hit: false, match: null };
    }
    if (cached.length > 0) {
      return { hit: true, match: cached[0] };
    }
  }

  return { hit: true, match: null };
}

/**
 * Resolves the best-matching verified coordinate pair from non-placeholder address segments.
 * Tries the full address query first and falls back to broader city/state segments if needed.
 */
export async function geocodeBestMatch(
  parts: Array<string | null | undefined>
): Promise<GeocodeCandidate | null> {
  const queries = buildGeocodeBestMatchQueries(parts);
  if (queries.length === 0) {
    return null;
  }

  for (const query of queries) {
    const matches = await geocodeSearch(query, 1);
    if (matches.length > 0) {
      return matches[0];
    }
  }

  return null;
}
