import type { PublicAppConfig } from '@/lib/config';
import { isFeatureEnabled, resolveModuleConfig, type ModuleConfig } from '@/lib/modules';
import { ARCHETYPE_PRESETS, type ArchetypeId } from '@/lib/sampleData/archetypes';
import {
  cleanOptionalSetupText,
  hasCustomStoryText,
  hasNonPlaceholderVenueDetails,
} from '@/lib/setupCopy';
import {
  Scene3dConfigSchema,
  extractScene3dConfigFromTokens,
  mergeScene3dConfigs,
  normalizeScene3dConfig,
  stripAll3DThemeTokens,
  type Scene3dConfig,
} from '@/lib/scene3d';
import { THEME_PRESET_KEYS, type ThemePreset } from '@/lib/theme/presets';
import { is3DTokenKey, validate3DTokenValue } from '@/lib/theme/scene3d';
import { normalizeVenueWeddingDate } from '@/utils/venueDateTime';
import type { DemoFeatureItem } from '../../demoSeed';
import {
  applyDemoSampleSelection,
  getActiveArchetypeDataset,
  getDemoState,
  getEffectiveDemoSettings,
  isDemoAdminSession,
  mutateActiveDataset,
  purgeDemoSampleData,
  recordDemoAuditVersion,
  setDemoPersona,
  setDemoSetupAuthenticated,
  updateDemoConfigOverrides,
} from '../../demoStore';
import {
  type DemoRouteContext,
  jsonResponse,
  parseJsonBody,
  parseRawJsonValue,
} from '../http';
import { isDemoAddressCollectionOnly } from './shared';

export async function handleDemoSetupAndSettingsRoutes(
  ctx: DemoRouteContext,
): Promise<Response | null> {
  const { url, path, method, init, rawInput } = ctx;

  // 1. Admin Auth & Setup Wizard
  if (path === '/api/admin/me' && method === 'GET') {
    return jsonResponse({ isAdmin: isDemoAdminSession() });
  }

  if (path === '/api/admin/login' && method === 'POST') {
    const body = await parseJsonBody(init, rawInput);
    const password = typeof body.password === 'string' ? body.password.trim() : 'demo';
    if ('password' in body && !password) {
      return jsonResponse({ success: false, error: 'Password is required.' }, 400);
    }
    setDemoPersona('admin');
    return jsonResponse({
      success: true,
      authenticated: true,
      requiresSetup: false,
      data: { success: true, authenticated: true, requiresSetup: false },
    });
  }

  if (path === '/api/admin/logout' && method === 'POST') {
    setDemoPersona('guest');
    return jsonResponse({ success: true });
  }

  if (path === '/api/admin/setup') {
    if (method === 'GET') {
      const isSetup = getDemoState().persona === 'setup' && !getDemoState().setupAuthenticated;
      return jsonResponse({
        success: true,
        initialized: true,
        setupCompleted: !isSetup,
        requiresSetup: isSetup,
      });
    }

    if (method === 'POST') {
      const body = await parseJsonBody(init, rawInput);
      const bodyKeys = Object.keys(body);
      if (bodyKeys.length === 0) {
        const isSetup = getDemoState().persona === 'setup' && !getDemoState().setupAuthenticated;
        return jsonResponse({
          success: true,
          initialized: true,
          setupCompleted: !isSetup,
          requiresSetup: isSetup,
        });
      }
      if ('password' in body && bodyKeys.length === 1) {
        setDemoSetupAuthenticated(true);
        return jsonResponse({ success: true });
      }
      if (
        'setupCompleted' in body &&
        typeof body.setupCompleted === 'boolean' &&
        bodyKeys.length === 1
      ) {
        if (body.setupCompleted) {
          setDemoSetupAuthenticated(true);
          if (getDemoState().persona === 'setup') {
            setDemoPersona('admin');
          }
        }
        return jsonResponse({
          success: true,
          initialized: true,
          setupCompleted: body.setupCompleted,
          requiresSetup: !body.setupCompleted,
        });
      }
      const overrides: Partial<PublicAppConfig> = {};
      const existingSetupTz = getEffectiveDemoSettings().timezone;
      const resolvedSetupTimezone =
        typeof body.timezone === 'string' && body.timezone.trim()
          ? body.timezone.trim()
          : typeof existingSetupTz === 'string' && existingSetupTz.trim()
            ? existingSetupTz.trim()
            : 'America/Chicago';
      if (typeof body.partner1Name === 'string') overrides.partner1Name = body.partner1Name;
      if (typeof body.partner2Name === 'string') overrides.partner2Name = body.partner2Name;
      if (typeof body.weddingDate === 'string' && body.weddingDate) {
        const normalized = normalizeVenueWeddingDate(
          body.weddingDate,
          resolvedSetupTimezone,
          typeof body.ceremonyTime === 'string' ? body.ceremonyTime : undefined,
        );
        if (normalized) {
          overrides.weddingDate = normalized;
        }
      }
      if (typeof body.venueName === 'string') {
        overrides.venueName = cleanOptionalSetupText(body.venueName);
      }
      if (typeof body.venueAddress === 'string') {
        overrides.venueAddress = cleanOptionalSetupText(body.venueAddress);
      }
      if (typeof body.venueCity === 'string') {
        overrides.venueCity = cleanOptionalSetupText(body.venueCity);
      }
      if (typeof body.venueState === 'string') {
        overrides.venueState = cleanOptionalSetupText(body.venueState);
      }
      if (typeof body.venueZip === 'string') {
        overrides.venueZip = cleanOptionalSetupText(body.venueZip);
      }
      if (typeof body.latitude === 'number' && Number.isFinite(body.latitude)) {
        overrides.latitude = body.latitude;
      }
      if (typeof body.longitude === 'number' && Number.isFinite(body.longitude)) {
        overrides.longitude = body.longitude;
      }
      if (typeof body.timezone === 'string') overrides.timezone = body.timezone;
      if (typeof body.contactEmail === 'string') overrides.contactEmail = body.contactEmail;
      if (typeof body.heroTitle === 'string') overrides.heroTitle = body.heroTitle;
      if (typeof body.heroSubtitle === 'string') overrides.heroSubtitle = body.heroSubtitle;
      if (typeof body.storyText === 'string') {
        overrides.storyText = cleanOptionalSetupText(body.storyText);
      }
      if (typeof body.venueDescription === 'string') {
        overrides.venueDescription = cleanOptionalSetupText(body.venueDescription);
      }
      if (typeof body.travelAdvice === 'string') {
        overrides.travelAdvice = cleanOptionalSetupText(body.travelAdvice);
      }
      if (typeof body.seoTitle === 'string') overrides.seoTitle = body.seoTitle;
      if (typeof body.seoDescription === 'string') overrides.seoDescription = body.seoDescription;
      if (
        typeof body.themePreset === 'string' &&
        THEME_PRESET_KEYS.includes(body.themePreset as ThemePreset)
      ) {
        overrides.themePreset = body.themePreset as ThemePreset;
      }
      if (typeof body.colorPrimary === 'string') overrides.colorPrimary = body.colorPrimary;
      if (typeof body.colorSecondary === 'string') overrides.colorSecondary = body.colorSecondary;
      if (typeof body.showCountdown === 'boolean') overrides.showCountdown = body.showCountdown;
      if (typeof body.showAddToCalendar === 'boolean') {
        overrides.showAddToCalendar = body.showAddToCalendar;
      }
      if (body.modules && typeof body.modules === 'object' && !Array.isArray(body.modules)) {
        const currentModules = getDemoState().configOverrides.modules;
        const resolvedModules = resolveModuleConfig({
          ...(currentModules ?? {}),
          ...(body.modules as Record<string, unknown>),
        });
        overrides.modules = resolvedModules;
        if (overrides.showCountdown === undefined) {
          overrides.showCountdown = resolvedModules.countdown;
        }
        if (overrides.showAddToCalendar === undefined) {
          overrides.showAddToCalendar = resolvedModules.addToCalendar;
        }
      }
      updateDemoConfigOverrides(overrides);
      setDemoSetupAuthenticated(true);
      recordDemoAuditVersion('AppConfig', 'global', 'SETUP', 'Updated setup wizard configuration', {
        ...overrides,
      });
      return jsonResponse({
        success: true,
        ...(overrides.modules ? { modules: overrides.modules } : {}),
      });
    }
  }

  if (path === '/api/admin/geocode' && method === 'GET') {
    const q = (url.searchParams.get('q') || '').trim();
    if (q.length < 2) {
      return jsonResponse({ success: false, error: 'Search query is required.' }, 400);
    }
    const archetype = getDemoState().archetype;
    const region =
      archetype === 'destination'
        ? {
          streetAddress: '450 Ocean Drive',
          city: 'Miami Beach',
          state: 'FL',
          zip: '33139',
          latitude: 25.7743,
          longitude: -80.1304,
        }
        : archetype === 'romantic'
          ? {
            streetAddress: '1120 Silverado Trail',
            city: 'Napa',
            state: 'CA',
            zip: '94558',
            latitude: 38.2975,
            longitude: -122.2869,
          }
          : {
            streetAddress: '123 Oak Ave',
            city: 'Chicago',
            state: 'IL',
            zip: '60601',
            latitude: 41.8842,
            longitude: -87.6324,
          };
    return jsonResponse({
      success: true,
      data: [
        {
          displayName: `${q}, ${region.streetAddress}, ${region.city}, ${region.state} ${region.zip}, United States`,
          name: q,
          streetAddress: region.streetAddress,
          city: region.city,
          state: region.state,
          zip: region.zip,
          country: 'United States',
          latitude: region.latitude,
          longitude: region.longitude,
        },
      ],
    });
  }

  // 2. Sample Data Status, Seed, and Purge
  if (path === '/api/admin/sample-data') {
    if (method === 'GET') {
      const dataset = getActiveArchetypeDataset();
      const counts = {
        registry: dataset.registryItems.filter((i) => i.isSample).length,
        externalRegistries: (dataset.externalRegistries ?? []).filter((s) => s.isSample).length,
        guests: dataset.guests.filter((g) => g.isSample).length,
        seating: dataset.seatingTables.filter((t) => t.isSample).length,
        weddingParty: dataset.weddingParty.filter((m) => m.isSample).length,
        attractions: dataset.attractions.filter((a) => a.isSample).length,
        faqs: dataset.faqs.length,
      };
      const total =
        counts.registry +
        counts.externalRegistries +
        counts.guests +
        counts.seating +
        counts.weddingParty +
        counts.attractions +
        counts.faqs;
      return jsonResponse({
        success: true,
        hasSampleData: total > 0,
        counts,
      });
    }
    if (method === 'POST') {
      const body = await parseJsonBody(init, rawInput);
      const rawArch = typeof body.archetype === 'string' ? body.archetype : 'classic';
      const archetype: ArchetypeId =
        rawArch in ARCHETYPE_PRESETS ? (rawArch as ArchetypeId) : 'classic';
      const modules = Array.isArray(body.modules)
        ? body.modules.filter((m): m is string => typeof m === 'string')
        : ['registry', 'guests', 'seating', 'weddingParty', 'attractions', 'faqs'];
      applyDemoSampleSelection(archetype, modules);
      return jsonResponse({ success: true });
    }
    if (method === 'DELETE') {
      purgeDemoSampleData();
      return jsonResponse({ success: true });
    }
  }

  // 3. Onboarding Milestones
  if (path === '/api/admin/onboarding-milestones' && method === 'GET') {
    const state = getDemoState();
    const dataset = getActiveArchetypeDataset();
    const effectiveConfig = state.configOverrides;
    const partner1 = (effectiveConfig.partner1Name || effectiveConfig.brideName || '').trim();
    const partner2 = (effectiveConfig.partner2Name || effectiveConfig.groomName || '').trim();
    const hasWeddingDate =
      effectiveConfig.weddingDate !== null &&
      effectiveConfig.weddingDate !== undefined &&
      String(effectiveConfig.weddingDate).trim() !== '' &&
      !Number.isNaN(new Date(effectiveConfig.weddingDate).getTime());
    const weddingDetailsCompleted = Boolean(partner1 && partner2) && hasWeddingDate;
    const venueDetailsCompleted = hasNonPlaceholderVenueDetails(effectiveConfig);
    const customStoryConfigured = hasCustomStoryText(effectiveConfig);
    const hasPublicScheduleEvent =
      dataset.subEvents.some(
        (s) => !s.isPrivate && !(s as { isSample?: boolean }).isSample,
      ) ||
      dataset.logisticsNodes.some((node) => {
        const data =
          node?.data && typeof node.data === 'object' && !Array.isArray(node.data)
            ? (node.data as Record<string, unknown>)
            : {};
        if (data.isSample === true || data.isSample === 'true') return false;
        if (data.isPrivate === true || data.isPrivate === 'true') return false;
        return (
          node.type === 'Schedule' ||
          (typeof data.startTime === 'string' && data.startTime.trim().length > 0) ||
          (node.type === 'Logistics' &&
            typeof data.ceremonyTitle === 'string' &&
            data.ceremonyTitle.trim().length > 0)
        );
      });
    const storyAndScheduleCompleted = customStoryConfigured && hasPublicScheduleEvent;
    const guestListCompleted = dataset.guests.some(
      (g) => !g.isSample && !isDemoAddressCollectionOnly(g.partyTags),
    );
    const registryCompleted =
      dataset.registryItems.some((i) => !i.isSample) ||
      (dataset.externalRegistries ?? []).some((s) => !s.isSample);
    const seatingCompleted = dataset.seatingTables.some((t) => !t.isSample);
    const faqCompleted = dataset.faqs.some((n) => n.type === 'FAQ' && !n.data.isSample);
    const milestones = [
      {
        id: 'wedding-details',
        title: 'Wedding Details',
        description: weddingDetailsCompleted
          ? 'Partner names, wedding date, and site URL are configured.'
          : 'Verify partner names, wedding date, and your public website URL.',
        completed: weddingDetailsCompleted,
        href: '/admin/dashboard/settings',
        actionLabel: weddingDetailsCompleted ? 'Edit Wedding Details' : 'Configure Wedding Details',
      },
      {
        id: 'venue-details',
        title: 'Venue Details',
        description: 'Add your ceremony venue name, city, and state when ready.',
        completed: venueDetailsCompleted,
        href: '/admin/dashboard/settings',
        actionLabel: venueDetailsCompleted ? 'Edit Venue Details' : 'Add Venue Details',
      },
      {
        id: 'story-and-schedule',
        title: 'Story & Schedule',
        description:
          'Share your custom couple story and publish at least one public schedule event.',
        completed: storyAndScheduleCompleted,
        href: !customStoryConfigured ? '/admin/dashboard/settings' : '/admin/dashboard/sub-events',
        actionLabel: storyAndScheduleCompleted
          ? 'Edit Story & Schedule'
          : !customStoryConfigured
            ? 'Write Our Story'
            : 'Add Schedule Event',
      },
      {
        id: 'guest-list',
        title: 'Guest List',
        description: 'Import or add guest invitations so guests can RSVP.',
        completed: guestListCompleted,
        href: '/admin/dashboard/invitation-codes',
        actionLabel: guestListCompleted ? 'Manage Guest List' : 'Add Guest List',
      },
      ...(isFeatureEnabled('registry', effectiveConfig.modules)
        ? [
          {
            id: 'registry',
            title: 'Gift Registry',
            description: 'Add gifts or cash funds to your wedding registry.',
            completed: registryCompleted,
            href: '/registry/add-item',
            actionLabel: registryCompleted ? 'Add More Gifts' : 'Add Registry Gifts',
          },
        ]
        : []),
      {
        id: 'seating-layout',
        title: 'Seating Layout',
        description: 'Create reception tables and organize your seating chart.',
        completed: seatingCompleted,
        href: '/admin/dashboard/seating-chart',
        actionLabel: seatingCompleted ? 'Edit Seating Layout' : 'Create Seating Layout',
      },
      {
        id: 'faq-setup',
        title: 'Wedding Q&A (FAQs)',
        description:
          'Publish guest Q&A answers for attire, RSVP deadlines, travel, and accommodations.',
        completed: faqCompleted,
        href: '/admin/dashboard/content',
        actionLabel: faqCompleted ? 'Manage Wedding Q&A' : 'Add Starter FAQs',
      },
    ];
    const completedCount = milestones.filter((m) => m.completed).length;
    return jsonResponse({
      success: true,
      data: {
        completedCount,
        pendingCount: milestones.length - completedCount,
        totalCount: milestones.length,
        allComplete: completedCount === milestones.length,
        milestones,
      },
    });
  }

  // 3b. Admin Overview KPI Summary
  if (path === '/api/admin/overview-summary' && method === 'GET') {
    const state = getDemoState();
    const dataset = getActiveArchetypeDataset();
    const registryEnabled = isFeatureEnabled('registry', state.configOverrides.modules);
    const eligibleGuests = dataset.guests.filter(
      (g) => !isDemoAddressCollectionOnly(g.partyTags),
    );
    const attendingHouseholds = eligibleGuests.filter((g) => g.used).length;
    const pendingHouseholds = eligibleGuests.length - attendingHouseholds;
    const attendingHeadcount = eligibleGuests.reduce(
      (sum, g) => sum + (g.used ? 1 + (g.plusOneAllocations || 0) : 0),
      0,
    );

    const allContributors = dataset.registryItems.flatMap((item) => item.contributors ?? []);
    const totalFundedAmount =
      Math.round(
        dataset.registryItems.reduce(
          (sum, item) => sum + Math.max(0, Number(item.amountContributed) || 0),
          0,
        ) * 100,
      ) / 100;
    const claimedItems = dataset.registryItems.filter((item) => Boolean(item.purchased)).length;
    const mostWantedCount = dataset.registryItems.filter((item) => Boolean(item.isMostWanted)).length;
    const pendingHoldsCount = allContributors.filter(
      (c) => String(c.status || 'CONFIRMED').toUpperCase() === 'RESERVED',
    ).length;

    const confirmedContributors = allContributors.filter(
      (c) => String(c.status || 'CONFIRMED').toUpperCase() === 'CONFIRMED',
    );
    let sent = 0;
    let notNeeded = 0;
    let unsent = 0;
    for (const c of confirmedContributors) {
      const st = (c.thankYouStatus || 'Unsent').trim().toLowerCase().replace(/_/g, ' ');
      if (st === 'sent') {
        sent += 1;
      } else if (st === 'not needed' || st === 'notneeded') {
        notNeeded += 1;
      } else {
        unsent += 1;
      }
    }
    const totalThankYou = confirmedContributors.length;
    const thanked = sent + notNeeded;

    return jsonResponse({
      success: true,
      data: {
        registryEnabled,
        rsvp: {
          totalInvitations: eligibleGuests.length,
          attendingHouseholds,
          declinedHouseholds: 0,
          pendingHouseholds,
          attendingHeadcount,
          declinedHeadcount: 0,
          pendingHeadcount: pendingHouseholds,
        },
        registry: registryEnabled
          ? {
            totalItems: dataset.registryItems.length,
            claimedItems,
            mostWantedCount,
            totalFundedAmount,
            pendingHoldsCount,
          }
          : null,
        thankYou: registryEnabled
          ? {
            total: totalThankYou,
            sent,
            unsent,
            notNeeded,
            thanked,
            completionPercentage:
              totalThankYou > 0 ? Math.round((thanked / totalThankYou) * 100) : 0,
          }
          : null,
      },
    });
  }

  // 4. Site Manager Features (GET returns typed Feature[] directly inside data!)
  if (path === '/api/admin/features') {
    if (method === 'GET') {
      const state = getDemoState();
      const dataset = getActiveArchetypeDataset();
      const features: DemoFeatureItem[] = Array.isArray(state.configOverrides.features)
        ? state.configOverrides.features
        : dataset.features;
      return jsonResponse({
        success: true,
        data: features,
      });
    }

    if (method === 'PUT' || method === 'POST' || method === 'PATCH') {
      const rawPayload = await parseRawJsonValue(init, rawInput);
      const bodyObj =
        rawPayload && typeof rawPayload === 'object' && !Array.isArray(rawPayload)
          ? (rawPayload as Record<string, unknown>)
          : {};
      const incomingFeatures: DemoFeatureItem[] | null = Array.isArray(rawPayload)
        ? (rawPayload as DemoFeatureItem[])
        : Array.isArray(bodyObj.features)
          ? (bodyObj.features as DemoFeatureItem[])
          : null;

      if (!incomingFeatures) {
        return jsonResponse({ success: false, error: 'Expected features array.' }, 400);
      }

      const nextFeatures: DemoFeatureItem[] = incomingFeatures.map((f, idx) => ({
        id: String(f.id || `feature-${idx + 1}`),
        type: f.type || 'custom',
        title: String(f.title || 'Section'),
        visible: f.visible !== false,
        ...(typeof f.content === 'string' ? { content: f.content } : {}),
      }));

      mutateActiveDataset((current) => ({
        ...current,
        features: nextFeatures,
        ...(bodyObj.modules && typeof bodyObj.modules === 'object'
          ? { modules: resolveModuleConfig(bodyObj.modules as Partial<ModuleConfig>) }
          : {}),
      }));
      updateDemoConfigOverrides({
        features: nextFeatures,
        ...(bodyObj.modules && typeof bodyObj.modules === 'object'
          ? { modules: resolveModuleConfig(bodyObj.modules as Partial<ModuleConfig>) }
          : {}),
      });
      recordDemoAuditVersion(
        'AppConfig',
        'global',
        'UPDATE_FEATURES',
        'Updated homepage section layout & visibility in Site Manager',
        { features: nextFeatures },
      );

      return jsonResponse({
        success: true,
        data: nextFeatures,
        features: nextFeatures,
      });
    }
  }

  // 5. Admin Settings & Profiles
  if (path === '/api/admin/settings') {
    if (method === 'GET') {
      const settings = getEffectiveDemoSettings();
      if (url.searchParams.get('list') === 'true') {
        return jsonResponse({ success: true, data: [settings] });
      }
      return jsonResponse({ success: true, data: settings });
    }

    if (method === 'PUT' || method === 'POST' || method === 'PATCH') {
      const body = await parseJsonBody(init, rawInput);
      const overrides: Partial<PublicAppConfig> = {};

      const existingSettingsTz = getEffectiveDemoSettings().timezone;
      const resolvedSettingsTimezone =
        typeof body.timezone === 'string' && body.timezone.trim()
          ? body.timezone.trim()
          : typeof existingSettingsTz === 'string' && existingSettingsTz.trim()
            ? existingSettingsTz.trim()
            : 'UTC';
      if (typeof body.partner1Name === 'string') overrides.partner1Name = body.partner1Name;
      if (typeof body.partner2Name === 'string') overrides.partner2Name = body.partner2Name;
      if (typeof body.brideName === 'string') overrides.brideName = body.brideName;
      if (typeof body.groomName === 'string') overrides.groomName = body.groomName;
      if (typeof body.weddingDate === 'string' && body.weddingDate) {
        const parsed = normalizeVenueWeddingDate(
          body.weddingDate,
          resolvedSettingsTimezone,
          typeof body.ceremonyTime === 'string' ? body.ceremonyTime : undefined,
        );
        if (parsed && !Number.isNaN(parsed.getTime())) {
          overrides.weddingDate = parsed;
        }
      }
      if (typeof body.venueName === 'string') overrides.venueName = body.venueName;
      if (typeof body.venueAddress === 'string') overrides.venueAddress = body.venueAddress;
      if (typeof body.venueCity === 'string') overrides.venueCity = body.venueCity;
      if (typeof body.venueState === 'string') overrides.venueState = body.venueState;
      if (typeof body.venueZip === 'string') overrides.venueZip = body.venueZip;
      if (typeof body.latitude === 'number' && Number.isFinite(body.latitude)) {
        overrides.latitude = body.latitude;
      }
      if (typeof body.longitude === 'number' && Number.isFinite(body.longitude)) {
        overrides.longitude = body.longitude;
      }
      if (typeof body.storyText === 'string') overrides.storyText = body.storyText;
      if (typeof body.venueDescription === 'string') {
        overrides.venueDescription = body.venueDescription;
      }
      if (typeof body.travelAdvice === 'string') overrides.travelAdvice = body.travelAdvice;
      if (typeof body.heroTitle === 'string') overrides.heroTitle = body.heroTitle;
      if (typeof body.heroSubtitle === 'string') overrides.heroSubtitle = body.heroSubtitle;
      if (typeof body.seoTitle === 'string') overrides.seoTitle = body.seoTitle;
      if (typeof body.seoDescription === 'string') overrides.seoDescription = body.seoDescription;
      if (typeof body.contactEmail === 'string') overrides.contactEmail = body.contactEmail;
      if (typeof body.timezone === 'string') overrides.timezone = body.timezone;
      if (typeof body.colorPrimary === 'string') overrides.colorPrimary = body.colorPrimary;
      if (typeof body.colorSecondary === 'string') overrides.colorSecondary = body.colorSecondary;
      if (typeof body.showCountdown === 'boolean') overrides.showCountdown = body.showCountdown;
      if (typeof body.showAddToCalendar === 'boolean') {
        overrides.showAddToCalendar = body.showAddToCalendar;
      }
      if (typeof body.rsvpOpen === 'boolean') overrides.rsvpOpen = body.rsvpOpen;
      if (typeof body.rsvpClosedMessage === 'string') {
        overrides.rsvpClosedMessage = body.rsvpClosedMessage;
      }
      if (
        typeof body.themePreset === 'string' &&
        THEME_PRESET_KEYS.includes(body.themePreset as ThemePreset)
      ) {
        overrides.themePreset = body.themePreset as ThemePreset;
      }
      let validatedScene3d: Scene3dConfig | undefined;
      if (body.scene3dConfig !== undefined) {
        const parsedScene3d = Scene3dConfigSchema.safeParse(body.scene3dConfig);
        if (!parsedScene3d.success) {
          const firstIssue = parsedScene3d.error.issues[0];
          const issuePath = firstIssue?.path?.length ? `${firstIssue.path.join('.')}: ` : '';
          return jsonResponse(
            {
              success: false,
              error: `Validation Error: ${issuePath}${firstIssue?.message || 'Invalid 3D scene configuration'}`,
            },
            400,
          );
        }
        validatedScene3d = parsedScene3d.data;
      }

      let incoming3dFromTokens: Scene3dConfig | undefined;
      let hasIncoming3DTokens = false;
      if (
        body.themeTokens &&
        typeof body.themeTokens === 'object' &&
        !Array.isArray(body.themeTokens)
      ) {
        const sanitizedTokens: Record<string, string> = {};
        for (const [k, v] of Object.entries(body.themeTokens as Record<string, unknown>)) {
          if (k.startsWith('--') && typeof v === 'string') {
            if (is3DTokenKey(k)) {
              const tokenErr = validate3DTokenValue(k, v);
              if (tokenErr) {
                return jsonResponse(
                  { success: false, error: `Validation Error: ${tokenErr}` },
                  400,
                );
              }
              hasIncoming3DTokens = true;
            }
            sanitizedTokens[k] = v;
          }
        }
        incoming3dFromTokens = extractScene3dConfigFromTokens(sanitizedTokens);
        overrides.themeTokens = stripAll3DThemeTokens(sanitizedTokens);
      }

      if (validatedScene3d !== undefined || hasIncoming3DTokens) {
        const existingScene3d = normalizeScene3dConfig(
          getEffectiveDemoSettings().scene3dConfig,
        );
        overrides.scene3dConfig =
          validatedScene3d !== undefined
            ? mergeScene3dConfigs(validatedScene3d, incoming3dFromTokens)
            : mergeScene3dConfigs(incoming3dFromTokens, existingScene3d);
      }
      if (Array.isArray(body.features)) {
        overrides.features = body.features as DemoFeatureItem[];
      }
      if (body.modules && typeof body.modules === 'object' && !Array.isArray(body.modules)) {
        const mergedModules = resolveModuleConfig({
          ...getActiveArchetypeDataset().modules,
          ...(body.modules as Partial<ModuleConfig>),
        });
        overrides.modules = mergedModules;
      }

      updateDemoConfigOverrides(overrides);
      mutateActiveDataset((current) => ({
        ...current,
        ...(overrides.features ? { features: overrides.features } : {}),
        ...(overrides.modules ? { modules: overrides.modules } : {}),
        siteConfig: {
          ...current.siteConfig,
          ...(typeof body.autoApproveGuestPhotos === 'boolean'
            ? { autoApproveGuestPhotos: body.autoApproveGuestPhotos }
            : {}),
          ...(typeof body.rsvpOpen === 'boolean' ? { rsvpOpen: body.rsvpOpen } : {}),
          ...(typeof body.rsvpGracePeriodHours === 'number'
            ? { rsvpGracePeriodHours: body.rsvpGracePeriodHours }
            : {}),
          ...(typeof body.rsvpDeadlineDate === 'string' || body.rsvpDeadlineDate === null
            ? { rsvpDeadlineDate: body.rsvpDeadlineDate }
            : {}),
          ...(typeof body.rsvpClosedMessage === 'string'
            ? { rsvpClosedMessage: body.rsvpClosedMessage }
            : {}),
          ...(typeof body.timezone === 'string' ? { timezone: body.timezone } : {}),
          updatedAt: new Date().toISOString(),
        },
      }));

      const updated = getEffectiveDemoSettings();
      recordDemoAuditVersion(
        'AppConfig',
        'global',
        'UPDATE_SETTINGS',
        'Updated site settings configuration',
        updated,
      );
      return jsonResponse({ success: true, data: updated });
    }

    if (method === 'DELETE') {
      return jsonResponse({ success: true, data: { deleted: true } });
    }
  }

  return null;
}
