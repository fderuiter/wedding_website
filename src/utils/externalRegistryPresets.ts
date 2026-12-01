export const EXTERNAL_REGISTRY_PROVIDERS = [
  'amazon',
  'target',
  'crate_and_barrel',
  'williams_sonoma',
  'custom',
] as const;

export type ExternalRegistryProvider =
  (typeof EXTERNAL_REGISTRY_PROVIDERS)[number];

export interface ExternalRegistryPreset {
  id: ExternalRegistryProvider;
  label: string;
  defaultTitle: string;
  urlPlaceholder: string;
  notePlaceholder: string;
}

export const EXTERNAL_REGISTRY_PRESETS: readonly ExternalRegistryPreset[] = [
  {
    id: 'amazon',
    label: 'Amazon',
    defaultTitle: 'Amazon Wedding Registry',
    urlPlaceholder: 'https://www.amazon.com/wedding/share/your-names',
    notePlaceholder: 'Kitchen essentials & home goods',
  },
  {
    id: 'target',
    label: 'Target',
    defaultTitle: 'Target Registry',
    urlPlaceholder: 'https://www.target.com/gift-registry/gift/your-names',
    notePlaceholder: 'Everyday items & smart home',
  },
  {
    id: 'crate_and_barrel',
    label: 'Crate & Barrel',
    defaultTitle: 'Crate & Barrel Registry',
    urlPlaceholder:
      'https://www.crateandbarrel.com/gift-registry/your-names/r123456',
    notePlaceholder: 'Tabletop, glassware & linens',
  },
  {
    id: 'williams_sonoma',
    label: 'Williams Sonoma',
    defaultTitle: 'Williams Sonoma Registry',
    urlPlaceholder: 'https://www.williams-sonoma.com/registry/your-names',
    notePlaceholder: 'Cookware, bakeware & entertaining',
  },
  {
    id: 'custom',
    label: 'Custom Store',
    defaultTitle: '',
    urlPlaceholder: 'https://www.example.com/registry/your-names',
    notePlaceholder: 'Optional note for guests (e.g., Shipping or gift tips)',
  },
] as const;

export function getExternalRegistryPreset(
  provider?: string | null,
): ExternalRegistryPreset {
  const found = EXTERNAL_REGISTRY_PRESETS.find((p) => p.id === provider);
  return found ?? EXTERNAL_REGISTRY_PRESETS[EXTERNAL_REGISTRY_PRESETS.length - 1];
}

/**
 * Validates and normalizes an external store registry URL.
 * Strictly requires an absolute `https:` or `http:` URL with a non-empty hostname.
 * Rejects `javascript:`, `data:`, `vbscript:`, `mailto:`, protocol-relative `//`,
 * relative paths, and null bytes.
 */
export function sanitizeExternalRegistryHref(
  rawUrl?: string | null,
): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return null;
  }

  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2000 || trimmed.includes('\0')) {
    return null;
  }

  if (trimmed.startsWith('//')) {
    return null;
  }

  const lower = trimmed.toLowerCase();
  if (!lower.startsWith('https://') && !lower.startsWith('http://')) {
    return null;
  }

  try {
    const parsed = new URL(trimmed);
    if (
      (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
      !parsed.hostname
    ) {
      return null;
    }
    return trimmed;
  } catch {
    return null;
  }
}

export function isValidExternalRegistryUrl(rawUrl?: string | null): boolean {
  return sanitizeExternalRegistryHref(rawUrl) !== null;
}
