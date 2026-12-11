import { isFeatureEnabled, resolveModuleConfig } from '@/lib/modules';
import {
  Scene3dConfigSchema,
  extractScene3dConfigFromTokens,
  mergeScene3dConfigs,
  normalizeScene3dConfig,
  stripAll3DThemeTokens,
  type Scene3dConfig,
} from '@/lib/scene3d';
import { is3DTokenKey, validate3DTokenValue } from '@/lib/theme/scene3d';
import {
  cleanOptionalSetupText,
  hasCustomStoryText,
  hasNonPlaceholderVenueDetails,
  resolveSetupCopyField,
  syncUnmodifiedStarterCopy,
  synthesizeSetupStarterCopy,
} from '@/lib/setupCopy';
import { normalizeVenueWeddingDate } from '@/utils/venueDateTime';
import {
  getActiveAppConfig,
  pushAuditVersion,
  toAdminConfigDto,
  toPublicConfigDto,
} from '../../dtoMappers';
import {
  errorJson,
  readJsonBody,
  wrapMiddlewareJson,
} from '../../responseHelpers';
import {
  buildArchetypeSeedSnapshot,
  isValidArchetypeId,
} from '../../seeds';
import type {
  NormalizedDemoRequest,
  StaticDemoSnapshot,
  StaticDemoStore,
} from '../../types';

function computeSampleDataCounts(snapshot: StaticDemoSnapshot) {
  const faqs = snapshot.contentNode.filter(
    (n) => n.type.toUpperCase() === 'FAQ' && Boolean(n.data?.isSample),
  ).length;
  const counts = {
    registry: snapshot.registryItem.filter((r) => r.isSample).length,
    externalRegistries: (snapshot.externalRegistry ?? []).filter((s) => s.isSample).length,
    guests: snapshot.invitationCode.filter((i) => i.isSample).length,
    seating: snapshot.seatingTable.filter((t) => t.isSample).length,
    weddingParty: snapshot.weddingPartyMember.filter((m) => m.isSample).length,
    attractions: snapshot.attraction.filter((a) => a.isSample).length,
    faqs,
  };
  const hasSampleData = Object.values(counts).some((c) => c > 0);
  return { hasSampleData, counts };
}

export async function handleSetupAndSettingsWorkflowRoutes(
  req: NormalizedDemoRequest,
  store: StaticDemoStore,
): Promise<Response | null> {
  const { method, pathname, searchParams, request } = req;

  // --- Admin Session & Auth ---
  if (pathname === '/api/admin/login' && method === 'POST') {
    store.mutate((draft) => {
      draft.isAdminAuthenticated = true;
      draft.persona = 'admin';
      draft.isSetupMode = false;
    });
    return wrapMiddlewareJson({ success: true });
  }

  if (pathname === '/api/admin/logout' && method === 'POST') {
    store.mutate((draft) => {
      draft.isAdminAuthenticated = false;
      draft.persona = 'guest';
      draft.isSetupMode = false;
    });
    return wrapMiddlewareJson({ success: true });
  }

  if (pathname === '/api/admin/me' && method === 'GET') {
    const snapshot = store.getSnapshot();
    return wrapMiddlewareJson({
      authenticated: snapshot.isAdminAuthenticated,
      isAdmin: snapshot.isAdminAuthenticated,
    });
  }

  // --- First-Run Setup Wizard ---
  if (pathname === '/api/admin/setup') {
    if (method === 'GET') {
      const snapshot = store.getSnapshot();
      const config = getActiveAppConfig(snapshot);
      const initialized = !snapshot.isSetupMode;
      const setupCompleted = initialized && config.setupCompleted !== false;
      return wrapMiddlewareJson({
        success: true,
        initialized,
        setupCompleted,
        requiresSetup: !initialized || !setupCompleted,
      });
    }

    if (method === 'POST') {
      const body = await readJsonBody(request);
      let validatedScene3d: Scene3dConfig | undefined;
      if (body.scene3dConfig !== undefined) {
        const parsedScene3d = Scene3dConfigSchema.safeParse(body.scene3dConfig);
        if (!parsedScene3d.success) {
          const firstIssue = parsedScene3d.error.issues[0];
          const issuePath = firstIssue?.path?.length ? `${firstIssue.path.join('.')}: ` : '';
          return errorJson(
            400,
            `Validation Error: ${issuePath}${firstIssue?.message || 'Invalid 3D scene configuration'}`,
          );
        }
        validatedScene3d = parsedScene3d.data;
      }
      let incoming3dFromTokens: Scene3dConfig | undefined;
      let hasIncoming3DTokens = false;
      let cleanedIncomingThemeTokens: Record<string, string> | undefined;
      if (
        body.themeTokens &&
        typeof body.themeTokens === 'object' &&
        !Array.isArray(body.themeTokens)
      ) {
        const rawTokens: Record<string, string> = {};
        for (const [k, v] of Object.entries(body.themeTokens as Record<string, unknown>)) {
          if (typeof v === 'string') {
            if (is3DTokenKey(k)) {
              const tokenErr = validate3DTokenValue(k, v);
              if (tokenErr) {
                return errorJson(400, `Validation Error: ${tokenErr}`);
              }
              hasIncoming3DTokens = true;
            }
            rawTokens[k] = v;
          }
        }
        incoming3dFromTokens = extractScene3dConfigFromTokens(rawTokens);
        cleanedIncomingThemeTokens = stripAll3DThemeTokens(rawTokens);
      }
      const hasConfigPayload =
        body.partner1Name !== undefined ||
        body.partner2Name !== undefined ||
        body.brideName !== undefined ||
        body.groomName !== undefined ||
        body.baseUrl !== undefined ||
        body.contactEmail !== undefined;

      if (!hasConfigPayload) {
        const outcome = store.mutate((draft) => {
          draft.isAdminAuthenticated = true;
          const config = getActiveAppConfig(draft);
          let didMutate = false;
          if (
            body.modules !== undefined ||
            typeof body.showCountdown === 'boolean' ||
            typeof body.showAddToCalendar === 'boolean'
          ) {
            const resolvedModules = resolveModuleConfig({
              ...(config.modules ?? {}),
              ...(typeof body.showCountdown === 'boolean'
                ? { countdown: body.showCountdown }
                : {}),
              ...(typeof body.showAddToCalendar === 'boolean'
                ? { addToCalendar: body.showAddToCalendar }
                : {}),
              ...(body.modules && typeof body.modules === 'object' && !Array.isArray(body.modules)
                ? (body.modules as Record<string, unknown>)
                : {}),
            });
            config.modules = resolvedModules;
            config.showCountdown =
              typeof body.showCountdown === 'boolean'
                ? body.showCountdown
                : resolvedModules.countdown;
            config.showAddToCalendar =
              typeof body.showAddToCalendar === 'boolean'
                ? body.showAddToCalendar
                : resolvedModules.addToCalendar;
            didMutate = true;
          }
          if (typeof body.setupCompleted === 'boolean') {
            config.setupCompleted = body.setupCompleted;
            if (body.setupCompleted) {
              draft.isSetupMode = false;
              draft.setupStep2Saved = false;
            }
            didMutate = true;
          }
          if (didMutate) {
            config.updatedAt = new Date().toISOString();
          }
          const initialized = !draft.isSetupMode;
          const setupCompleted = initialized && config.setupCompleted !== false;
          return { initialized, setupCompleted, modules: config.modules };
        });
        return wrapMiddlewareJson({
          success: true,
          initialized: outcome.initialized,
          setupCompleted: outcome.setupCompleted,
          requiresSetup: !outcome.initialized || !outcome.setupCompleted,
          modules: outcome.modules,
        });
      }

      const partner1Name =
        typeof body.partner1Name === 'string' && body.partner1Name.trim()
          ? body.partner1Name.trim()
          : typeof body.brideName === 'string' && body.brideName.trim()
            ? body.brideName.trim()
            : '';
      const partner2Name =
        typeof body.partner2Name === 'string' && body.partner2Name.trim()
          ? body.partner2Name.trim()
          : typeof body.groomName === 'string' && body.groomName.trim()
            ? body.groomName.trim()
            : '';

      if (!partner1Name || !partner2Name) {
        return errorJson(400, 'Both partner names are required.');
      }

      const requestedSetupCompleted =
        typeof body.setupCompleted === 'boolean' ? body.setupCompleted : true;

      const updatedConfig = store.mutate((draft) => {
        const config = getActiveAppConfig(draft);
        const nowIso = new Date().toISOString();
        config.partner1Name = partner1Name;
        config.partner2Name = partner2Name;
        config.brideName = partner1Name;
        config.groomName = partner2Name;
        const rawWeddingDate =
          typeof body.weddingDate === 'string' && body.weddingDate.trim()
            ? body.weddingDate.trim()
            : config.weddingDate;
        const resolvedTimezone =
          typeof body.timezone === 'string' && body.timezone.trim()
            ? body.timezone.trim()
            : config.timezone;
        const normalizedSetupInstant = normalizeVenueWeddingDate(
          rawWeddingDate,
          resolvedTimezone,
          typeof body.ceremonyTime === 'string' ? body.ceremonyTime : undefined,
        );
        const resolvedWeddingDate = normalizedSetupInstant
          ? normalizedSetupInstant.toISOString()
          : rawWeddingDate;
        const cleanedVenueName =
          body.venueName !== undefined
            ? cleanOptionalSetupText(body.venueName)
            : config.venueName;
        const cleanedVenueAddress =
          body.venueAddress !== undefined
            ? cleanOptionalSetupText(body.venueAddress)
            : config.venueAddress;
        const cleanedVenueCity =
          body.venueCity !== undefined
            ? cleanOptionalSetupText(body.venueCity)
            : config.venueCity;
        const cleanedVenueState =
          body.venueState !== undefined
            ? cleanOptionalSetupText(body.venueState)
            : config.venueState;
        const cleanedVenueZip =
          body.venueZip !== undefined
            ? cleanOptionalSetupText(body.venueZip)
            : config.venueZip;
        const starterCopy = synthesizeSetupStarterCopy({
          partner1Name,
          partner2Name,
          weddingDate: resolvedWeddingDate,
          timezone: resolvedTimezone,
          venueName: cleanedVenueName,
          venueCity: cleanedVenueCity,
          venueState: cleanedVenueState,
        });

        config.weddingDate = resolvedWeddingDate;
        config.timezone = resolvedTimezone;
        if (typeof body.baseUrl === 'string' && body.baseUrl.trim()) {
          config.baseUrl = body.baseUrl.trim();
        }
        if (typeof body.contactEmail === 'string') {
          config.contactEmail = body.contactEmail.trim();
        }
        config.venueName = cleanedVenueName;
        config.venueAddress = cleanedVenueAddress;
        config.venueCity = cleanedVenueCity;
        config.venueState = cleanedVenueState;
        config.venueZip = cleanedVenueZip;
        if (typeof body.latitude === 'number' && Number.isFinite(body.latitude)) {
          config.latitude = body.latitude;
        }
        if (typeof body.longitude === 'number' && Number.isFinite(body.longitude)) {
          config.longitude = body.longitude;
        }
        if (typeof body.themePreset === 'string' && body.themePreset.trim()) {
          config.themePreset = body.themePreset.trim();
        }
        if (typeof body.colorPrimary === 'string' && body.colorPrimary.trim()) {
          config.colorPrimary = body.colorPrimary.trim();
        }
        if (typeof body.colorSecondary === 'string' && body.colorSecondary.trim()) {
          config.colorSecondary = body.colorSecondary.trim();
        }
        if (cleanedIncomingThemeTokens !== undefined) {
          config.themeTokens = cleanedIncomingThemeTokens;
        } else if (validatedScene3d !== undefined && config.themeTokens) {
          config.themeTokens = stripAll3DThemeTokens(config.themeTokens);
        }
        if (validatedScene3d !== undefined || hasIncoming3DTokens) {
          const existingScene3d = normalizeScene3dConfig(config.scene3dConfig);
          config.scene3dConfig =
            validatedScene3d !== undefined
              ? mergeScene3dConfigs(validatedScene3d, incoming3dFromTokens)
              : mergeScene3dConfigs(incoming3dFromTokens, existingScene3d);
        }
        if (
          body.modules !== undefined ||
          typeof body.showCountdown === 'boolean' ||
          typeof body.showAddToCalendar === 'boolean'
        ) {
          const resolvedModules = resolveModuleConfig({
            ...(config.modules ?? {}),
            ...(typeof body.showCountdown === 'boolean'
              ? { countdown: body.showCountdown }
              : {}),
            ...(typeof body.showAddToCalendar === 'boolean'
              ? { addToCalendar: body.showAddToCalendar }
              : {}),
            ...(body.modules && typeof body.modules === 'object' && !Array.isArray(body.modules)
              ? (body.modules as Record<string, unknown>)
              : {}),
          });
          config.modules = resolvedModules;
          config.showCountdown =
            typeof body.showCountdown === 'boolean'
              ? body.showCountdown
              : resolvedModules.countdown;
          config.showAddToCalendar =
            typeof body.showAddToCalendar === 'boolean'
              ? body.showAddToCalendar
              : resolvedModules.addToCalendar;
        }
        if (body.venueDescription !== undefined) {
          config.venueDescription = cleanOptionalSetupText(body.venueDescription);
        }
        if (body.travelAdvice !== undefined) {
          config.travelAdvice = cleanOptionalSetupText(body.travelAdvice);
        }
        config.storyText = resolveSetupCopyField(
          body.storyText,
          starterCopy.storyText,
          'storyText',
        );
        config.heroTitle = resolveSetupCopyField(
          body.heroTitle,
          starterCopy.heroTitle,
          'heroTitle',
        );
        config.heroSubtitle = resolveSetupCopyField(
          body.heroSubtitle,
          starterCopy.heroSubtitle,
          'heroSubtitle',
        );
        config.seoTitle = resolveSetupCopyField(
          body.seoTitle,
          starterCopy.seoTitle,
          'seo',
        );
        config.seoDescription = resolveSetupCopyField(
          body.seoDescription,
          starterCopy.seoDescription,
          'seo',
        );
        config.setupCompleted = requestedSetupCompleted;
        draft.setupStep2Saved = !requestedSetupCompleted;
        if (requestedSetupCompleted) {
          draft.isSetupMode = false;
          draft.persona = 'admin';
        }
        config.updatedAt = nowIso;
        draft.isAdminAuthenticated = true;
        pushAuditVersion(draft, 'AppConfig', config.id, config, 'Setup Wizard');
        return toPublicConfigDto(config);
      });

      return wrapMiddlewareJson({
        success: true,
        initialized: true,
        ...updatedConfig,
        config: updatedConfig,
        setupCompleted: requestedSetupCompleted,
      });
    }
  }

  // --- Admin Venue & Attraction Geocoding ---
  if (pathname === '/api/admin/geocode' && method === 'GET') {
    const q = (searchParams.get('q') || '').trim();
    if (q.length < 2) {
      return errorJson(400, 'Search query is required.');
    }
    const rawLimit = Number(searchParams.get('limit') || '5');
    const limit = Number.isFinite(rawLimit)
      ? Math.min(10, Math.max(1, Math.trunc(rawLimit)))
      : 5;
    const snapshot = store.getSnapshot();
    const archetype = snapshot.activeArchetype;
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

    const candidates = [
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
    ].slice(0, limit);

    return wrapMiddlewareJson(candidates);
  }

  // --- Onboarding Milestones ---
  if (pathname === '/api/admin/onboarding-milestones' && method === 'GET') {
    const snapshot = store.getSnapshot();
    const config = getActiveAppConfig(snapshot);
    const hasWeddingDate =
      Boolean(config.weddingDate?.trim()) &&
      !Number.isNaN(new Date(config.weddingDate).getTime());
    const isInitializedInDemo =
      !snapshot.isSetupMode || Boolean(snapshot.setupStep2Saved);
    const weddingDetailsCompleted =
      isInitializedInDemo &&
      Boolean(
        config.partner1Name.trim() &&
          config.partner2Name.trim() &&
          config.baseUrl.trim(),
      ) &&
      hasWeddingDate;
    const venueDetailsCompleted = hasNonPlaceholderVenueDetails(config);
    const customStoryConfigured = hasCustomStoryText(config);
    const hasPublicSubEvent = snapshot.subEvent.some((s) => !s.isPrivate);
    const hasPublicScheduleNode = snapshot.contentNode.some((node) => {
      const data = node.data ?? {};
      if (data.isSample === true || data.isSample === 'true') return false;
      if (data.isPrivate === true || data.isPrivate === 'true') return false;
      const hasScheduleTag =
        node.tags.includes('Schedule') || node.tags.includes('schedule');
      const hasStartTime =
        typeof data.startTime === 'string' && data.startTime.trim().length > 0;
      const hasCeremonyTitle =
        typeof data.ceremonyTitle === 'string' &&
        data.ceremonyTitle.trim().length > 0;
      return (
        node.type === 'Schedule' ||
        hasScheduleTag ||
        hasStartTime ||
        (node.type === 'Logistics' && hasCeremonyTitle)
      );
    });
    const storyAndScheduleCompleted =
      customStoryConfigured && (hasPublicSubEvent || hasPublicScheduleNode);
    const guestListCompleted = snapshot.invitationCode.some(
      (i) =>
        !i.isSample &&
        !i.partyTags.some(
          (tag) => tag.trim().toLowerCase() === 'address-collection',
        ),
    );
    const registryCompleted =
      snapshot.registryItem.some((r) => !r.isSample) ||
      (snapshot.externalRegistry ?? []).some((s) => !s.isSample);
    const seatingCompleted = snapshot.seatingTable.some((t) => !t.isSample);
    const faqCompleted = snapshot.contentNode.some(
      (n) =>
        n.type.toUpperCase() === 'FAQ' &&
        !n.data?.isSample &&
        n.data?.isVisible !== false &&
        Boolean(n.data?.question && n.data?.answer),
    );

    const milestones = [
      {
        id: 'wedding-details',
        title: 'Wedding Details',
        description: weddingDetailsCompleted
          ? 'Partner names, wedding date, and site URL are configured.'
          : 'Verify partner names, wedding date, and your public website URL.',
        completed: weddingDetailsCompleted,
        href: '/admin/dashboard/settings',
        actionLabel: weddingDetailsCompleted
          ? 'Edit Wedding Details'
          : 'Configure Wedding Details',
      },
      {
        id: 'venue-details',
        title: 'Venue Details',
        description: 'Add your ceremony venue name, city, and state when ready.',
        completed: venueDetailsCompleted,
        href: '/admin/dashboard/settings',
        actionLabel: venueDetailsCompleted
          ? 'Edit Venue Details'
          : 'Add Venue Details',
      },
      {
        id: 'story-and-schedule',
        title: 'Story & Schedule',
        description:
          'Share your custom couple story and publish at least one public schedule event.',
        completed: storyAndScheduleCompleted,
        href: !customStoryConfigured
          ? '/admin/dashboard/settings'
          : '/admin/dashboard/sub-events',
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
      ...(isFeatureEnabled('registry', config.modules)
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
        actionLabel: seatingCompleted
          ? 'Edit Seating Layout'
          : 'Create Seating Layout',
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

    const totalCount = milestones.length;
    const completedCount = milestones.filter((m) => m.completed).length;
    const pendingCount = totalCount - completedCount;

    return wrapMiddlewareJson({
      success: true,
      completedCount,
      pendingCount,
      totalCount,
      allComplete: completedCount === totalCount,
      milestones,
    });
  }

  // --- Admin Overview KPI Summary ---
  if (pathname === '/api/admin/overview-summary' && method === 'GET') {
    const snapshot = store.getSnapshot();
    const config = getActiveAppConfig(snapshot);
    const registryEnabled = isFeatureEnabled('registry', config.modules);

    const eligibleInvitations = snapshot.invitationCode.filter(
      (i) =>
        !i.partyTags.some(
          (tag) => tag.trim().toLowerCase() === 'address-collection',
        ),
    );
    const rsvpsByInvite = new Map<string, typeof snapshot.subEventRsvp>();
    for (const rsvp of snapshot.subEventRsvp) {
      const existing = rsvpsByInvite.get(rsvp.invitationCodeId) ?? [];
      existing.push(rsvp);
      rsvpsByInvite.set(rsvp.invitationCodeId, existing);
    }

    let attendingHouseholds = 0;
    let declinedHouseholds = 0;
    let pendingHouseholds = 0;
    let attendingHeadcount = 0;
    let declinedHeadcount = 0;
    let pendingHeadcount = 0;

    for (const inv of eligibleInvitations) {
      const guestRsvps = rsvpsByInvite.get(inv.id) ?? [];
      const hasAttending = guestRsvps.some((r) => r.status === 'attending');
      const hasDeclined =
        !hasAttending && guestRsvps.length > 0 && guestRsvps.every((r) => r.status === 'declined');
      const maxPlusOnes = guestRsvps.reduce(
        (max, r) => (r.status === 'attending' ? Math.max(max, r.plusOneCount || 0) : max),
        0,
      );
      if (hasAttending || (guestRsvps.length === 0 && inv.used)) {
        attendingHouseholds += 1;
        attendingHeadcount += 1 + maxPlusOnes;
      } else if (hasDeclined) {
        declinedHouseholds += 1;
        declinedHeadcount += 1;
      } else {
        pendingHouseholds += 1;
        pendingHeadcount += 1;
      }
    }

    const totalFundedAmount =
      Math.round(
        snapshot.registryItem.reduce(
          (sum, item) => sum + Math.max(0, Number(item.amountContributed) || 0),
          0,
        ) * 100,
      ) / 100;
    const claimedItems = snapshot.registryItem.filter((item) => Boolean(item.purchased)).length;
    const mostWantedCount = snapshot.registryItem.filter((item) => Boolean(item.isMostWanted)).length;
    const pendingHoldsCount = snapshot.contributor.filter(
      (c) => String(c.status || 'CONFIRMED').toUpperCase() === 'RESERVED',
    ).length;

    const confirmedContributors = snapshot.contributor.filter(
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

    return wrapMiddlewareJson({
      success: true,
      registryEnabled,
      rsvp: {
        totalInvitations: eligibleInvitations.length,
        attendingHouseholds,
        declinedHouseholds,
        pendingHouseholds,
        attendingHeadcount,
        declinedHeadcount,
        pendingHeadcount,
      },
      registry: registryEnabled
        ? {
          totalItems: snapshot.registryItem.length,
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
    });
  }

  // --- Sample Data Lifecycle ---
  if (pathname === '/api/admin/sample-data') {
    if (method === 'GET') {
      const snapshot = store.getSnapshot();
      const status = computeSampleDataCounts(snapshot);
      return wrapMiddlewareJson({
        success: true,
        ...status,
      });
    }

    if (method === 'POST') {
      const body = await readJsonBody(request);
      const archetype = isValidArchetypeId(body.archetype)
        ? body.archetype
        : store.getSnapshot().activeArchetype;
      const modulesFilter = Array.isArray(body.modules)
        ? new Set(body.modules.filter((m): m is string => typeof m === 'string'))
        : null;

      const createdCounts = store.mutate((draft) => {
        const seed = buildArchetypeSeedSnapshot(archetype);
        const suffix = Date.now().toString(36).slice(-4);
        const counts = {
          registry: 0,
          externalRegistries: 0,
          guests: 0,
          seating: 0,
          weddingParty: 0,
          attractions: 0,
          faqs: 0,
        };

        for (const m of seed.media) {
          if (!draft.media.some((existing) => existing.id === m.id)) {
            draft.media.push({ ...m, isSample: true });
          }
        }

        if (!modulesFilter || modulesFilter.has('registry')) {
          for (const item of seed.registryItem.slice(0, 3)) {
            draft.registryItem.push({
              ...item,
              id: `sample-reg-${suffix}-${counts.registry + 1}`,
              isSample: true,
              amountContributed: 0,
              purchased: false,
            });
            counts.registry += 1;
          }
          if (!Array.isArray(draft.externalRegistry)) {
            draft.externalRegistry = [];
          }
          for (const ext of (seed.externalRegistry ?? []).slice(0, 2)) {
            draft.externalRegistry.push({
              ...ext,
              id: `sample-store-${suffix}-${counts.externalRegistries + 1}`,
              isSample: true,
            });
            counts.externalRegistries += 1;
          }
        }

        if (!modulesFilter || modulesFilter.has('seating')) {
          for (const tbl of seed.seatingTable.slice(0, 2)) {
            draft.seatingTable.push({
              ...tbl,
              id: `sample-tbl-${suffix}-${counts.seating + 1}`,
              name: `${tbl.name} (Sample)`,
              isSample: true,
            });
            counts.seating += 1;
          }
        }

        if (!modulesFilter || modulesFilter.has('guests')) {
          for (const inv of seed.invitationCode.slice(0, 3)) {
            const sampleInvId = `sample-inv-${suffix}-${counts.guests + 1}`;
            draft.invitationCode.push({
              ...inv,
              id: sampleInvId,
              code: `SMP${suffix.toUpperCase()}${counts.guests + 1}`,
              isSample: true,
              tableId: null,
              seatNumber: null,
              plusOneSeatNumbers: [],
            });
            const seededMembers = seed.householdMember.filter(
              (m) => m.invitationCodeId === inv.id,
            );
            seededMembers.forEach((m, mIdx) => {
              draft.householdMember.push({
                ...m,
                id: `${sampleInvId}-member-${mIdx + 1}`,
                invitationCodeId: sampleInvId,
                seatNumber: null,
              });
            });
            counts.guests += 1;
          }
        }

        if (!modulesFilter || modulesFilter.has('weddingParty')) {
          for (const member of seed.weddingPartyMember.slice(0, 2)) {
            draft.weddingPartyMember.push({
              ...member,
              id: `sample-party-${suffix}-${counts.weddingParty + 1}`,
              isSample: true,
            });
            counts.weddingParty += 1;
          }
        }

        if (!modulesFilter || modulesFilter.has('attractions')) {
          for (const attr of seed.attraction.slice(0, 2)) {
            draft.attraction.push({
              ...attr,
              id: `sample-attr-${suffix}-${counts.attractions + 1}`,
              isSample: true,
            });
            counts.attractions += 1;
          }
        }

        if (!modulesFilter || modulesFilter.has('faqs')) {
          const seedFaqs = seed.contentNode.filter(
            (n) => n.type.toUpperCase() === 'FAQ',
          );
          for (const faq of seedFaqs.slice(0, 2)) {
            draft.contentNode.push({
              ...faq,
              id: `sample-faq-${suffix}-${counts.faqs + 1}`,
              data: { ...faq.data, isSample: true },
            });
            counts.faqs += 1;
          }
        }

        return counts;
      });

      return wrapMiddlewareJson({
        success: true,
        archetype,
        createdCounts,
      });
    }

    if (method === 'DELETE') {
      const purgedCounts = store.mutate((draft) => {
        const previous = computeSampleDataCounts(draft).counts;
        const sampleItemIds = new Set(
          draft.registryItem.filter((r) => r.isSample).map((r) => r.id),
        );
        const sampleInviteIds = new Set(
          draft.invitationCode.filter((i) => i.isSample).map((i) => i.id),
        );

        draft.contributor = draft.contributor.filter(
          (c) =>
            !(c.registryItemId && sampleItemIds.has(c.registryItemId)) &&
            !(c.invitationCodeId && sampleInviteIds.has(c.invitationCodeId)),
        );
        const sampleRsvpIds = new Set(
          draft.subEventRsvp
            .filter((r) => sampleInviteIds.has(r.invitationCodeId))
            .map((r) => r.id),
        );
        draft.subEventAccess = draft.subEventAccess.filter(
          (a) => !sampleInviteIds.has(a.invitationCodeId),
        );
        draft.subEventMemberRsvp = draft.subEventMemberRsvp.filter(
          (mr) => !sampleRsvpIds.has(mr.subEventRsvpId),
        );
        draft.subEventRsvp = draft.subEventRsvp.filter(
          (r) => !sampleInviteIds.has(r.invitationCodeId),
        );
        draft.householdMember = draft.householdMember.filter(
          (m) => !sampleInviteIds.has(m.invitationCodeId),
        );
        draft.registryItem = draft.registryItem.filter((r) => !r.isSample);
        draft.externalRegistry = (draft.externalRegistry ?? []).filter(
          (s) => !s.isSample,
        );
        draft.invitationCode = draft.invitationCode.filter((i) => !i.isSample);
        draft.seatingTable = draft.seatingTable.filter((t) => !t.isSample);
        draft.weddingPartyMember = draft.weddingPartyMember.filter(
          (m) => !m.isSample,
        );
        draft.attraction = draft.attraction.filter((a) => !a.isSample);
        draft.contentNode = draft.contentNode.filter(
          (n) => !(n.type.toUpperCase() === 'FAQ' && Boolean(n.data?.isSample)),
        );
        draft.media = draft.media.filter((m) => !m.isSample);
        return previous;
      });

      return wrapMiddlewareJson({
        success: true,
        purgedCounts,
      });
    }
  }

  // --- Settings & Feature Toggles ---
  if (pathname === '/api/admin/settings') {
    if (method === 'GET') {
      const snapshot = store.getSnapshot();
      const config = getActiveAppConfig(snapshot);
      if (searchParams.get('list') === 'true') {
        return wrapMiddlewareJson([toAdminConfigDto(config)]);
      }
      return wrapMiddlewareJson(toAdminConfigDto(config));
    }

    if (method === 'PUT' || method === 'POST') {
      const body = await readJsonBody(request);
      let validatedScene3d: Scene3dConfig | undefined;
      if (body.scene3dConfig !== undefined) {
        const parsedScene3d = Scene3dConfigSchema.safeParse(body.scene3dConfig);
        if (!parsedScene3d.success) {
          const firstIssue = parsedScene3d.error.issues[0];
          const issuePath = firstIssue?.path?.length ? `${firstIssue.path.join('.')}: ` : '';
          return errorJson(
            400,
            `Validation Error: ${issuePath}${firstIssue?.message || 'Invalid 3D scene configuration'}`,
          );
        }
        validatedScene3d = parsedScene3d.data;
      }
      let incoming3dFromTokens: Scene3dConfig | undefined;
      let hasIncoming3DTokens = false;
      let cleanedIncomingThemeTokens: Record<string, string> | undefined;
      if (
        body.themeTokens &&
        typeof body.themeTokens === 'object' &&
        !Array.isArray(body.themeTokens)
      ) {
        const rawTokens: Record<string, string> = {};
        for (const [k, v] of Object.entries(body.themeTokens as Record<string, unknown>)) {
          if (typeof v === 'string') {
            if (is3DTokenKey(k)) {
              const tokenErr = validate3DTokenValue(k, v);
              if (tokenErr) {
                return errorJson(400, `Validation Error: ${tokenErr}`);
              }
              hasIncoming3DTokens = true;
            }
            rawTokens[k] = v;
          }
        }
        incoming3dFromTokens = extractScene3dConfigFromTokens(rawTokens);
        cleanedIncomingThemeTokens = stripAll3DThemeTokens(rawTokens);
      }
      const updated = store.mutate((draft) => {
        const config = getActiveAppConfig(draft);
        const previousSnapshot = { ...config };
        const editableStringFields = [
          'partner1Name',
          'partner2Name',
          'brideName',
          'groomName',
          'weddingDate',
          'baseUrl',
          'venueName',
          'venueAddress',
          'venueCity',
          'venueState',
          'venueZip',
          'storyText',
          'venueDescription',
          'travelAdvice',
          'heroTitle',
          'heroSubtitle',
          'seoTitle',
          'seoDescription',
          'seoKeywords',
          'contactEmail',
          'photoAlbumUrl',
          'faviconUrl',
          'ogImageUrl',
          'brandMonogram',
          'brandLogoUrl',
          'brandLogoAlt',
          'heroImageUrl',
          'heroImageAlt',
          'colorPrimary',
          'colorSecondary',
          'themePreset',
          'layoutContainerMaxWidth',
          'layoutGridGap',
          'layoutCardPadding',
          'layoutBorderRadius',
          'timezone',
          'rsvpDeadlineDate',
          'rsvpClosedMessage',
          'emailProvider',
          'smtpHost',
          'smtpUser',
          'smtpFrom',
          'resendFrom',
          'sendgridFrom',
          'smsProvider',
          'twilioAccountSid',
          'twilioFromNumber',
          'shippingRecipientName',
          'shippingAddressLine1',
          'shippingAddressLine2',
          'shippingCity',
          'shippingState',
          'shippingZip',
          'shippingCountry',
          'shippingPhone',
          'shippingDeliveryNotes',
          'defaultPaymentHandleType',
          'defaultPaymentHandle',
          'registryGiftAccessTier',
          'shippingDisclosureTier',
          'rsvpAccessMode',
        ] as const;

        const configMap = config as unknown as Record<string, unknown>;
        for (const key of editableStringFields) {
          if (typeof body[key] === 'string') {
            configMap[key] = body[key];
          }
        }
        if (
          typeof body.weddingDate === 'string' ||
          typeof body.ceremonyTime === 'string'
        ) {
          const normalizedSettingsInstant = normalizeVenueWeddingDate(
            config.weddingDate,
            config.timezone,
            typeof body.ceremonyTime === 'string' ? body.ceremonyTime : undefined,
          );
          if (normalizedSettingsInstant) {
            config.weddingDate = normalizedSettingsInstant.toISOString();
          }
        }
        const syncedCopy = syncUnmodifiedStarterCopy(previousSnapshot, config);
        config.heroTitle = syncedCopy.heroTitle;
        config.heroSubtitle = syncedCopy.heroSubtitle;
        config.storyText = syncedCopy.storyText;
        config.seoTitle = syncedCopy.seoTitle;
        config.seoDescription = syncedCopy.seoDescription;
        if (typeof body.latitude === 'number') config.latitude = body.latitude;
        if (typeof body.longitude === 'number') config.longitude = body.longitude;
        if (typeof body.showCountdown === 'boolean') {
          config.showCountdown = body.showCountdown;
        }
        if (typeof body.showAddToCalendar === 'boolean') {
          config.showAddToCalendar = body.showAddToCalendar;
        }
        if (typeof body.rsvpOpen === 'boolean') {
          config.rsvpOpen = body.rsvpOpen;
        }
        if (typeof body.rsvpGracePeriodHours === 'number') {
          config.rsvpGracePeriodHours = body.rsvpGracePeriodHours;
        }
        if (typeof body.maxPendingReservations === 'number' && Number.isFinite(body.maxPendingReservations)) {
          config.maxPendingReservations = Math.min(100, Math.max(1, Math.trunc(body.maxPendingReservations)));
        }
        if (cleanedIncomingThemeTokens !== undefined) {
          config.themeTokens = cleanedIncomingThemeTokens;
        }
        if (validatedScene3d !== undefined || hasIncoming3DTokens) {
          const existingScene3d = normalizeScene3dConfig(config.scene3dConfig);
          config.scene3dConfig =
            validatedScene3d !== undefined
              ? mergeScene3dConfigs(validatedScene3d, incoming3dFromTokens)
              : mergeScene3dConfigs(incoming3dFromTokens, existingScene3d);
        }
        if (Array.isArray(body.features)) {
          config.features = body.features as typeof config.features;
        }
        if (
          body.modules &&
          typeof body.modules === 'object' &&
          !Array.isArray(body.modules)
        ) {
          config.modules = {
            ...config.modules,
            ...(body.modules as Partial<typeof config.modules>),
          };
        }
        config.updatedAt = new Date().toISOString();
        pushAuditVersion(draft, 'AppConfig', config.id, config);
        return toAdminConfigDto(config);
      });
      return wrapMiddlewareJson(updated);
    }

    if (method === 'DELETE') {
      return wrapMiddlewareJson({ deleted: true });
    }
  }

  if (pathname === '/api/admin/features') {
    if (method === 'GET') {
      const snapshot = store.getSnapshot();
      const config = getActiveAppConfig(snapshot);
      return wrapMiddlewareJson(config.features);
    }

    if (method === 'PUT' || method === 'POST') {
      const body = await readJsonBody(request);
      const result = store.mutate((draft) => {
        const config = getActiveAppConfig(draft);
        if (Array.isArray(body.features)) {
          config.features = body.features as typeof config.features;
        }
        if (
          body.modules &&
          typeof body.modules === 'object' &&
          !Array.isArray(body.modules)
        ) {
          config.modules = {
            ...config.modules,
            ...(body.modules as Partial<typeof config.modules>),
          };
        }
        config.updatedAt = new Date().toISOString();
        pushAuditVersion(draft, 'AppConfig', config.id, {
          current: config.features,
          modules: config.modules,
        });
        return {
          features: config.features,
          modules: config.modules,
        };
      });
      return wrapMiddlewareJson(result);
    }
  }

  return null;
}
