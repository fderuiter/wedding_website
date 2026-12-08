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
 * Accepts absolute `https:` / `http:` URLs or bare domains (normalized to `https://`)
 * with a dotted hostname.
 * Strictly rejects `javascript:`, `data:`, `vbscript:`, `mailto:`, protocol-relative `//`,
 * relative paths, null bytes, whitespace, and hostnames without a dot.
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

  if (
    trimmed.startsWith('//') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('.') ||
    /\s/.test(trimmed)
  ) {
    return null;
  }

  const lower = trimmed.toLowerCase();
  const hasExplicitScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed);
  let candidate = trimmed;

  if (hasExplicitScheme) {
    if (!lower.startsWith('https://') && !lower.startsWith('http://')) {
      return null;
    }
  } else {
    candidate = `https://${trimmed}`;
  }

  try {
    const parsed = new URL(candidate);
    if (
      (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
      !parsed.hostname ||
      !parsed.hostname.includes('.') ||
      parsed.hostname.startsWith('.') ||
      parsed.hostname.endsWith('.')
    ) {
      return null;
    }
    return candidate;
  } catch {
    return null;
  }
}

export function isValidExternalRegistryUrl(rawUrl?: string | null): boolean {
  return sanitizeExternalRegistryHref(rawUrl) !== null;
}

export interface PartnerStoreRegistryMatch {
  provider: ExternalRegistryProvider;
  label: string;
  defaultTitle: string;
  normalizedUrl: string;
}

const PARTNER_STORE_REGISTRY_PATTERNS: ReadonlyArray<{
  provider: ExternalRegistryProvider;
  hostRegex: RegExp;
  pathRegex: RegExp;
}> = [
  {
    provider: 'amazon',
    hostRegex: /(^|\.)amazon\.[a-z.]+$/i,
    pathRegex: /^\/(wedding|registries|baby-reg)(\/|$)/i,
  },
  {
    provider: 'target',
    hostRegex: /(^|\.)target\.com$/i,
    pathRegex: /^\/(gift-registry|registry)(\/|$)/i,
  },
  {
    provider: 'crate_and_barrel',
    hostRegex: /(^|\.)crateandbarrel\.com$/i,
    pathRegex: /^\/(gift-registry|wedding-registry|registry)(\/|$)/i,
  },
  {
    provider: 'williams_sonoma',
    hostRegex: /(^|\.)williams-sonoma\.com$/i,
    pathRegex: /^\/(registry|wedding-registry|gift-registry)(\/|$)/i,
  },
  {
    provider: 'custom',
    hostRegex: /(^|\.)(zola\.com|withjoy\.com|costco\.com|potterybarn\.com|westelm\.com|cb2\.com|bloomingdales\.com|macys\.com|anthropologie\.com|bedbathandbeyond\.com)$/i,
    pathRegex: /\/(wedding-registry|gift-registry|registry)(\/|$)/i,
  },
];

/**
 * Detects whether a pasted URL points to a partner store registry share page
 * rather than an individual product listing, so product scrapers can offer a
 * one-click handoff to the Store Link tab.
 */
export function matchPartnerStoreRegistryUrl(
  rawUrl?: string | null,
): PartnerStoreRegistryMatch | null {
  const normalizedUrl = sanitizeExternalRegistryHref(rawUrl);
  if (!normalizedUrl) {
    return null;
  }

  try {
    const parsed = new URL(normalizedUrl);
    const hostname = parsed.hostname.toLowerCase();
    const pathname = parsed.pathname;

    for (const pattern of PARTNER_STORE_REGISTRY_PATTERNS) {
      if (pattern.hostRegex.test(hostname) && pattern.pathRegex.test(pathname)) {
        const preset = getExternalRegistryPreset(pattern.provider);
        return {
          provider: preset.id,
          label: preset.label,
          defaultTitle: preset.defaultTitle,
          normalizedUrl,
        };
      }
    }
    return null;
  } catch {
    return null;
  }
}
