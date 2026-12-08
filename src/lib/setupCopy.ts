import {
  extractVenueDateAndTime,
  formatVenueWeddingDate,
  resolveVenueDateTimeInstant,
  resolveVenueTimezone,
} from '@/utils/venueDateTime';

const PLACEHOLDER_VENUE_VALUES = new Set([
  'tbd',
  'tba',
  'n/a',
  'na',
  'none',
  'pending',
  'tbd venue',
  'unknown',
  '00000',
  'venue description...',
  'travel advice...',
]);

const PLACEHOLDER_STORY_VALUES = new Set([
  'tbd',
  'our story...',
  'welcome to the wedding showcase. replace these details in the admin dashboard once your database is connected.',
]);

const LEGACY_HERO_TITLE_PLACEHOLDERS = new Set(['we tied the knot!']);
const LEGACY_HERO_SUBTITLE_PLACEHOLDERS = new Set([
  'thank you for celebrating with us!',
  'thank you for celebrating with us on our special day!',
]);

export function cleanOptionalSetupText(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  const lower = trimmed.toLowerCase();
  if (PLACEHOLDER_VENUE_VALUES.has(lower) || lower === 'our story...') {
    return '';
  }
  return trimmed;
}

export function isUpcomingWeddingDate(
  weddingDate: Date | string | number | null | undefined,
  referenceDate: Date = new Date(),
  timezone?: string | null
): boolean {
  if (weddingDate === null || weddingDate === undefined || weddingDate === '') {
    return true;
  }

  const resolvedTz = resolveVenueTimezone(timezone);
  const normalizedInput =
    typeof weddingDate === 'number'
      ? Number.isFinite(weddingDate)
        ? new Date(weddingDate)
        : null
      : weddingDate;

  if (!normalizedInput) {
    return true;
  }

  const { date: venueDateStr } = extractVenueDateAndTime(normalizedInput, resolvedTz);
  if (!venueDateStr) {
    return true;
  }

  const endMinuteInstant = resolveVenueDateTimeInstant(venueDateStr, '23:59', resolvedTz);
  if (!endMinuteInstant) {
    return true;
  }

  const endOfDayMs = Math.trunc(endMinuteInstant.getTime() / 1000) * 1000 + 59_999;
  return endOfDayMs >= referenceDate.getTime();
}

export interface CleanVenueParts {
  venueName: string;
  venueAddress: string;
  venueCity: string;
  venueState: string;
  venueZip: string;
  cityState: string;
  venueWithAddress: string;
  shortLocation: string;
  fullLocation: string;
}

export function formatCleanVenueParts(input: {
  venueName?: string | null;
  venueAddress?: string | null;
  venueCity?: string | null;
  venueState?: string | null;
  venueZip?: string | null;
}): CleanVenueParts {
  const venueName = cleanOptionalSetupText(input.venueName);
  const venueAddress = cleanOptionalSetupText(input.venueAddress);
  const venueCity = cleanOptionalSetupText(input.venueCity);
  const venueState = cleanOptionalSetupText(input.venueState);
  const venueZip = cleanOptionalSetupText(input.venueZip);

  const cityState = [venueCity, venueState].filter(Boolean).join(', ');
  const venueWithAddress = [venueName, venueAddress].filter(Boolean).join(' · ');
  const shortLocation = cityState || venueName;
  const cityStateZip = [cityState, venueZip].filter(Boolean).join(' ');
  const fullLocation = [venueName, venueAddress, cityStateZip].filter(Boolean).join(', ');

  return {
    venueName,
    venueAddress,
    venueCity,
    venueState,
    venueZip,
    cityState,
    venueWithAddress,
    shortLocation,
    fullLocation,
  };
}

function formatWeddingDateDisplay(
  weddingDate: Date | string | null | undefined,
  timezone?: string | null
): string {
  return formatVenueWeddingDate(weddingDate, timezone);
}

export interface SetupStarterCopyInput {
  partner1Name?: string | null;
  partner2Name?: string | null;
  weddingDate?: Date | string | null;
  timezone?: string | null;
  venueName?: string | null;
  venueCity?: string | null;
  venueState?: string | null;
  referenceDate?: Date;
}

export interface SynthesizedSetupCopy {
  isUpcoming: boolean;
  formattedDate: string;
  heroTitle: string;
  heroSubtitle: string;
  storyText: string;
  seoTitle: string;
  seoDescription: string;
}

export function synthesizeSetupStarterCopy(input: SetupStarterCopyInput): SynthesizedSetupCopy {
  const p1 = cleanOptionalSetupText(input.partner1Name);
  const p2 = cleanOptionalSetupText(input.partner2Name);
  const coupleHeadline = p1 && p2 ? `${p1} & ${p2}` : p1 || p2;
  const venue = formatCleanVenueParts({
    venueName: input.venueName,
    venueCity: input.venueCity,
    venueState: input.venueState,
  });

  const formattedDate = formatWeddingDateDisplay(input.weddingDate, input.timezone);
  const isUpcoming = isUpcomingWeddingDate(
    input.weddingDate,
    input.referenceDate,
    input.timezone
  );

  const locationClause =
    venue.venueName && venue.cityState
      ? ` at ${venue.venueName} in ${venue.cityState}`
      : venue.cityState
        ? ` in ${venue.cityState}`
        : venue.venueName
          ? ` at ${venue.venueName}`
          : '';

  const pastLocationClause = venue.cityState
    ? `, in ${venue.cityState}`
    : venue.venueName
      ? ` at ${venue.venueName}`
      : '';

  const seoTitle = coupleHeadline
    ? `${coupleHeadline}'s Wedding`
    : 'Wedding Celebration';

  if (isUpcoming) {
    const heroTitle = coupleHeadline || 'Celebrating Our Wedding';
    const heroSubtitle = formattedDate
      ? `Join us to celebrate our wedding on ${formattedDate}${locationClause}.`
      : `Join us to celebrate our upcoming wedding${locationClause}.`;
    const storyText =
      p1 && p2
        ? `Welcome to our wedding website! ${p1} and ${p2} cannot wait to celebrate with family and friends${formattedDate ? ` on ${formattedDate}` : ''}${locationClause}. Check back soon as we share our story, weekend schedule, and travel details.`
        : `Welcome to our wedding website! We cannot wait to celebrate with family and friends${formattedDate ? ` on ${formattedDate}` : ''}${locationClause}.`;
    const seoDescription =
      p1 && p2
        ? `Join ${p1} and ${p2} for their wedding celebration${locationClause}.`
        : `Join us for our wedding celebration${locationClause}.`;

    return {
      isUpcoming,
      formattedDate,
      heroTitle,
      heroSubtitle,
      storyText,
      seoTitle,
      seoDescription,
    };
  }

  const heroTitle = 'We Tied the Knot!';
  const heroSubtitle = formattedDate
    ? `Thank you for celebrating with us on ${formattedDate}${pastLocationClause}. We're so grateful for all the love and support from our family and friends.`
    : 'Thank you for celebrating with us on our special day!';
  const seoDescription =
    p1 && p2
      ? `Celebrating the marriage of ${p1} and ${p2}${locationClause}.`
      : 'Thank you for celebrating our wedding with us.';

  return {
    isUpcoming,
    formattedDate,
    heroTitle,
    heroSubtitle,
    storyText: '',
    seoTitle,
    seoDescription,
  };
}

export function resolveSetupCopyField(
  incomingValue: unknown,
  synthesizedFallback: string,
  kind: 'heroTitle' | 'heroSubtitle' | 'storyText' | 'seo'
): string {
  if (typeof incomingValue !== 'string') {
    return synthesizedFallback;
  }
  const trimmed = incomingValue.trim();
  if (!trimmed) {
    return synthesizedFallback;
  }
  const lower = trimmed.toLowerCase();
  if (kind === 'heroTitle' && LEGACY_HERO_TITLE_PLACEHOLDERS.has(lower)) {
    return synthesizedFallback;
  }
  if (kind === 'heroSubtitle' && LEGACY_HERO_SUBTITLE_PLACEHOLDERS.has(lower)) {
    return synthesizedFallback;
  }
  if (kind === 'storyText' && PLACEHOLDER_STORY_VALUES.has(lower)) {
    return synthesizedFallback;
  }
  return trimmed;
}

export function hasNonPlaceholderVenueDetails(
  config:
    | {
      venueName?: string | null;
      venueCity?: string | null;
      venueState?: string | null;
    }
    | null
    | undefined
): boolean {
  if (!config) return false;
  const venue = formatCleanVenueParts({
    venueName: config.venueName,
    venueCity: config.venueCity,
    venueState: config.venueState,
  });
  return Boolean(venue.venueName && venue.venueCity && venue.venueState);
}

const PLACEHOLDER_SEO_TITLE_VALUES = new Set([
  'wedding celebration',
  'wedding website',
]);

const PLACEHOLDER_SEO_DESCRIPTION_VALUES = new Set([
  'welcome to our wedding website.',
  'thank you for celebrating our wedding with us.',
]);

export interface StarterCopyConfigLike {
  partner1Name?: string | null;
  partner2Name?: string | null;
  brideName?: string | null;
  groomName?: string | null;
  weddingDate?: Date | string | null;
  timezone?: string | null;
  venueName?: string | null;
  venueCity?: string | null;
  venueState?: string | null;
  heroTitle?: string | null;
  heroSubtitle?: string | null;
  storyText?: string | null;
  seoTitle?: string | null;
  seoDescription?: string | null;
}

function buildStarterCopyVariants(config: StarterCopyConfigLike): SynthesizedSetupCopy[] {
  const p1 = config.partner1Name || config.brideName || '';
  const p2 = config.partner2Name || config.groomName || '';
  const upcomingRef = new Date(0);
  const pastRef = new Date('9999-01-01T00:00:00.000Z');
  const variants: SynthesizedSetupCopy[] = [
    synthesizeSetupStarterCopy({
      partner1Name: p1,
      partner2Name: p2,
      weddingDate: config.weddingDate,
      timezone: config.timezone,
      venueName: config.venueName,
      venueCity: config.venueCity,
      venueState: config.venueState,
      referenceDate: upcomingRef,
    }),
    synthesizeSetupStarterCopy({
      partner1Name: p1,
      partner2Name: p2,
      weddingDate: config.weddingDate,
      timezone: config.timezone,
      referenceDate: upcomingRef,
    }),
    synthesizeSetupStarterCopy({
      partner1Name: p1,
      partner2Name: p2,
      weddingDate: config.weddingDate,
      timezone: 'UTC',
      venueName: config.venueName,
      venueCity: config.venueCity,
      venueState: config.venueState,
      referenceDate: upcomingRef,
    }),
    synthesizeSetupStarterCopy({
      partner1Name: p1,
      partner2Name: p2,
      weddingDate: config.weddingDate,
      timezone: 'UTC',
      referenceDate: upcomingRef,
    }),
    synthesizeSetupStarterCopy({
      partner1Name: p1,
      partner2Name: p2,
      weddingDate: config.weddingDate,
      timezone: config.timezone,
      venueName: config.venueName,
      venueCity: config.venueCity,
      venueState: config.venueState,
      referenceDate: pastRef,
    }),
    synthesizeSetupStarterCopy({
      partner1Name: p1,
      partner2Name: p2,
      weddingDate: config.weddingDate,
      timezone: config.timezone,
      referenceDate: pastRef,
    }),
  ];
  return variants;
}

export function hasCustomHeroTitle(config: StarterCopyConfigLike | null | undefined): boolean {
  if (!config || typeof config.heroTitle !== 'string') return false;
  const trimmed = config.heroTitle.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (LEGACY_HERO_TITLE_PLACEHOLDERS.has(lower) || lower === 'celebrating our wedding') {
    return false;
  }
  const variants = buildStarterCopyVariants(config);
  return !variants.some((v) => v.heroTitle === trimmed);
}

export function hasCustomHeroSubtitle(config: StarterCopyConfigLike | null | undefined): boolean {
  if (!config || typeof config.heroSubtitle !== 'string') return false;
  const trimmed = config.heroSubtitle.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (LEGACY_HERO_SUBTITLE_PLACEHOLDERS.has(lower)) {
    return false;
  }
  const variants = buildStarterCopyVariants(config);
  return !variants.some((v) => v.heroSubtitle === trimmed);
}

export function hasCustomSeoTitle(config: StarterCopyConfigLike | null | undefined): boolean {
  if (!config || typeof config.seoTitle !== 'string') return false;
  const trimmed = config.seoTitle.trim();
  if (!trimmed) return false;
  if (PLACEHOLDER_SEO_TITLE_VALUES.has(trimmed.toLowerCase())) {
    return false;
  }
  const variants = buildStarterCopyVariants(config);
  return !variants.some((v) => v.seoTitle === trimmed);
}

export function hasCustomSeoDescription(config: StarterCopyConfigLike | null | undefined): boolean {
  if (!config || typeof config.seoDescription !== 'string') return false;
  const trimmed = config.seoDescription.trim();
  if (!trimmed) return false;
  if (PLACEHOLDER_SEO_DESCRIPTION_VALUES.has(trimmed.toLowerCase())) {
    return false;
  }
  const variants = buildStarterCopyVariants(config);
  return !variants.some((v) => v.seoDescription === trimmed);
}

export function hasCustomStoryText(
  config: StarterCopyConfigLike | null | undefined
): boolean {
  if (!config || typeof config.storyText !== 'string') return false;
  const trimmed = config.storyText.trim();
  if (!trimmed) return false;

  const lower = trimmed.toLowerCase();
  if (PLACEHOLDER_STORY_VALUES.has(lower)) {
    return false;
  }

  // Recognize auto-synthesized starter copy (with or without venue details) as starter text
  const variants = buildStarterCopyVariants(config);

  if (
    variants.some((v) => v.storyText === trimmed) ||
    /^welcome to our wedding website!\s+.+\s+cannot wait to celebrate with family and friends[\s\S]*check back soon as we share our story, weekend schedule, and travel details\.$/i.test(
      trimmed
    ) ||
    /^welcome to our wedding website!\s+we cannot wait to celebrate with family and friends/i.test(
      trimmed
    )
  ) {
    return false;
  }

  return true;
}

type StarterCopyFieldKey =
  | 'heroTitle'
  | 'heroSubtitle'
  | 'storyText'
  | 'seoTitle'
  | 'seoDescription';

export interface SyncedStarterCopyResult {
  heroTitle: string;
  heroSubtitle: string;
  storyText: string;
  seoTitle: string;
  seoDescription: string;
  refreshedFields: StarterCopyFieldKey[];
  synthesized: SynthesizedSetupCopy;
}

/**
 * Refreshes unmodified starter copy fields when core identity, wedding date, timezone,
 * or venue fields change, while preserving any custom copy or explicit edits in this save.
 */
export function syncUnmodifiedStarterCopy(
  existingConfig: StarterCopyConfigLike | null | undefined,
  incomingConfig: StarterCopyConfigLike,
  referenceDate?: Date
): SyncedStarterCopyResult {
  const p1 = incomingConfig.partner1Name || incomingConfig.brideName || '';
  const p2 = incomingConfig.partner2Name || incomingConfig.groomName || '';
  const synthesized = synthesizeSetupStarterCopy({
    partner1Name: p1,
    partner2Name: p2,
    weddingDate: incomingConfig.weddingDate,
    timezone: incomingConfig.timezone,
    venueName: incomingConfig.venueName,
    venueCity: incomingConfig.venueCity,
    venueState: incomingConfig.venueState,
    ...(referenceDate ? { referenceDate } : {}),
  });

  const refreshedFields: StarterCopyFieldKey[] = [];

  const resolveField = (
    field: StarterCopyFieldKey,
    isCustom: boolean
  ): string => {
    const existingRaw = existingConfig?.[field];
    const incomingRaw = incomingConfig[field];
    const existingTrimmed = typeof existingRaw === 'string' ? existingRaw.trim() : '';
    const incomingTrimmed = typeof incomingRaw === 'string' ? incomingRaw.trim() : '';

    // If the admin explicitly edited this field in the current save, always preserve their edit.
    if (incomingRaw !== undefined && incomingTrimmed !== existingTrimmed) {
      return typeof incomingRaw === 'string' ? incomingRaw : '';
    }

    // If the saved field was already customized, keep it untouched.
    if (isCustom) {
      return typeof incomingRaw === 'string' ? incomingRaw : existingTrimmed;
    }

    // Only auto-refresh when there was an existing starter/placeholder value (or blank/missing on existing).
    const nextValue = synthesized[field];
    if (existingTrimmed !== nextValue && (existingTrimmed !== '' || incomingRaw === undefined)) {
      refreshedFields.push(field);
      return nextValue;
    }

    return typeof incomingRaw === 'string' ? incomingRaw : nextValue;
  };

  const heroTitle = resolveField('heroTitle', hasCustomHeroTitle(existingConfig));
  const heroSubtitle = resolveField('heroSubtitle', hasCustomHeroSubtitle(existingConfig));
  const storyText = resolveField('storyText', hasCustomStoryText(existingConfig));
  const seoTitle = resolveField('seoTitle', hasCustomSeoTitle(existingConfig));
  const seoDescription = resolveField('seoDescription', hasCustomSeoDescription(existingConfig));

  return {
    heroTitle,
    heroSubtitle,
    storyText,
    seoTitle,
    seoDescription,
    refreshedFields,
    synthesized,
  };
}
