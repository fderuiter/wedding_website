import type { ArchetypeId } from '@/lib/sampleData/archetypes';
import { getArchetypeSchedule } from '@/lib/sampleData/relativeDates';
import type { PublicAppConfig } from '@/lib/config';
import { THEME_PRESET_KEYS, type ThemePreset } from '@/lib/theme/presets';
import { evaluateHotelCutoff } from '@/utils/hotelCutoff';
import { notifyGuestSessionChanged } from '@/utils/guestSessionEvents';
import { normalizePartyTags } from '@/utils/invitationValidation';
import {
  buildArchetypeSeedSnapshot,
  getDefaultToolbarCollapsed,
  isValidArchetypeId,
  synthesizeDemoHouseholdMembersFromInvitations,
  synthesizeDemoSubEventMemberRsvps,
} from './seeds';
import { createDemoSvgDataUrl } from './svgAssets';
import {
  ALL_DEMO_MODULES,
  LEGACY_DEMO_STORAGE_KEY,
  STATIC_DEMO_MAX_STORAGE_BYTES,
  STATIC_DEMO_STORAGE_KEY,
  STATIC_DEMO_STORE_VERSION,
  type DemoAppConfigRecord,
  type DemoPersona,
  type StaticDemoSnapshot,
  type StaticDemoStore,
} from './types';

const VALID_PERSONAS: readonly DemoPersona[] = ['guest', 'admin', 'setup'];

function isValidPersona(value: unknown): value is DemoPersona {
  return typeof value === 'string' && (VALID_PERSONAS as readonly string[]).includes(value);
}

function isValidThemePreset(value: unknown): value is ThemePreset {
  return typeof value === 'string' && (THEME_PRESET_KEYS as readonly string[]).includes(value);
}

function applyPersonaToDraft(draft: StaticDemoSnapshot, persona: DemoPersona): void {
  draft.persona = persona;
  if (persona === 'admin') {
    draft.isSetupMode = false;
    draft.isAdminAuthenticated = true;
    if (draft.appConfig[0]) {
      draft.appConfig[0].setupCompleted = true;
    }
  } else if (persona === 'setup') {
    draft.isSetupMode = true;
    draft.setupStep2Saved = false;
    draft.isAdminAuthenticated = Boolean(draft.setupAuthenticated);
    if (draft.appConfig[0]) {
      draft.appConfig[0].setupCompleted = false;
    }
  } else {
    draft.isSetupMode = false;
    draft.isAdminAuthenticated = false;
    if (draft.appConfig[0]) {
      draft.appConfig[0].setupCompleted = true;
    }
  }
}

function applyConfigOverridesToAppConfig(
  cfg: DemoAppConfigRecord | undefined,
  overrides: Partial<PublicAppConfig>,
): void {
  if (!cfg) return;
  if (typeof overrides.partner1Name === 'string' && overrides.partner1Name.trim()) {
    cfg.partner1Name = overrides.partner1Name.trim();
    cfg.brideName = overrides.partner1Name.trim();
  }
  if (typeof overrides.partner2Name === 'string' && overrides.partner2Name.trim()) {
    cfg.partner2Name = overrides.partner2Name.trim();
    cfg.groomName = overrides.partner2Name.trim();
  }
  const rawWeddingDate: unknown = overrides.weddingDate;
  if (rawWeddingDate instanceof Date && !Number.isNaN(rawWeddingDate.getTime())) {
    cfg.weddingDate = rawWeddingDate.toISOString();
  } else if (typeof rawWeddingDate === 'string' && rawWeddingDate.trim()) {
    cfg.weddingDate = rawWeddingDate.trim();
  }
  if (typeof overrides.venueName === 'string') cfg.venueName = overrides.venueName;
  if (typeof overrides.venueAddress === 'string') cfg.venueAddress = overrides.venueAddress;
  if (typeof overrides.venueCity === 'string') cfg.venueCity = overrides.venueCity;
  if (typeof overrides.venueState === 'string') cfg.venueState = overrides.venueState;
  if (typeof overrides.venueZip === 'string') cfg.venueZip = overrides.venueZip;
  if (typeof overrides.latitude === 'number' && Number.isFinite(overrides.latitude)) {
    cfg.latitude = overrides.latitude;
  }
  if (typeof overrides.longitude === 'number' && Number.isFinite(overrides.longitude)) {
    cfg.longitude = overrides.longitude;
  }
  if (typeof overrides.timezone === 'string' && overrides.timezone.trim()) {
    cfg.timezone = overrides.timezone.trim();
  }
  if (typeof overrides.contactEmail === 'string') cfg.contactEmail = overrides.contactEmail;
  if (typeof overrides.themePreset === 'string' && overrides.themePreset.trim()) {
    cfg.themePreset = overrides.themePreset.trim();
  }
  if (typeof overrides.colorPrimary === 'string' && overrides.colorPrimary.trim()) {
    cfg.colorPrimary = overrides.colorPrimary.trim();
  }
  if (typeof overrides.colorSecondary === 'string' && overrides.colorSecondary.trim()) {
    cfg.colorSecondary = overrides.colorSecondary.trim();
  }
  if (overrides.themeTokens && typeof overrides.themeTokens === 'object') {
    cfg.themeTokens = overrides.themeTokens as Record<string, unknown>;
  }
  if (overrides.scene3dConfig && typeof overrides.scene3dConfig === 'object') {
    cfg.scene3dConfig = overrides.scene3dConfig;
  }
  if (Array.isArray(overrides.features)) {
    cfg.features = overrides.features as DemoAppConfigRecord['features'];
  }
  if (overrides.modules && typeof overrides.modules === 'object') {
    cfg.modules = {
      ...(cfg.modules ?? {}),
      ...overrides.modules,
    };
  }
}

function cloneSnapshot(snapshot: StaticDemoSnapshot): StaticDemoSnapshot {
  if (typeof structuredClone === 'function') {
    return structuredClone(snapshot);
  }
  return JSON.parse(JSON.stringify(snapshot)) as StaticDemoSnapshot;
}

function measureUtf8Bytes(serialized: string): number {
  if (typeof Buffer !== 'undefined') {
    return Buffer.byteLength(serialized, 'utf8');
  }
  return new TextEncoder().encode(serialized).length;
}

function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const candidate = err as { name?: unknown; code?: unknown; message?: unknown };
  if (
    candidate.name === 'QuotaExceededError' ||
    candidate.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    candidate.code === 22 ||
    candidate.code === 1014
  ) {
    return true;
  }
  return typeof candidate.message === 'string' && /quota/i.test(candidate.message);
}

/**
 * Compacts snapshot history and oversized inline media URLs if serialized state approaches
 * the 2 MB `localStorage` budget or encounters `QuotaExceededError`.
 */
function compactSnapshotForStorage(
  snapshot: StaticDemoSnapshot,
  aggressive = false,
): StaticDemoSnapshot {
  const next = cloneSnapshot(snapshot);

  const maxSnapshots = aggressive ? 5 : 40;
  if (next.snapshotVersion.length > maxSnapshots) {
    next.snapshotVersion = next.snapshotVersion.slice(-maxSnapshots);
  }

  const maxDataUrlChars = aggressive ? 950 : 2400;
  const replacedMediaUrls = new Map<string, string>();
  next.media = next.media.map((m) => {
    if (m.url.startsWith('data:image/') && m.url.length > maxDataUrlChars) {
      const compactUrl = createDemoSvgDataUrl(m.altText || 'Wedding Photo', 'Saved Locally', 'neutral');
      replacedMediaUrls.set(m.id, compactUrl);
      return { ...m, url: compactUrl };
    }
    return m;
  });

  if (replacedMediaUrls.size > 0 || aggressive) {
    next.contentNode = next.contentNode.map((node) => {
      if (node.type !== 'Photo') return node;
      const mediaId = typeof node.data.mediaId === 'string' ? node.data.mediaId : '';
      const mapped = mediaId ? replacedMediaUrls.get(mediaId) : undefined;
      if (mapped) {
        return { ...node, data: { ...node.data, url: mapped } };
      }
      const rawUrl = typeof node.data.url === 'string' ? node.data.url : '';
      if (rawUrl.startsWith('data:image/') && rawUrl.length > maxDataUrlChars) {
        const title = typeof node.data.title === 'string' ? node.data.title : 'Wedding Photo';
        return {
          ...node,
          data: {
            ...node.data,
            url: createDemoSvgDataUrl(title, 'Saved Locally', 'neutral'),
          },
        };
      }
      return node;
    });
  }

  return next;
}

function hydrateSnapshotRelations(snapshot: StaticDemoSnapshot): StaticDemoSnapshot {
  if (!Array.isArray(snapshot.householdMember)) {
    snapshot.householdMember = synthesizeDemoHouseholdMembersFromInvitations(
      snapshot.invitationCode ?? [],
      snapshot.updatedAt,
    );
  }
  if (!Array.isArray(snapshot.subEventMemberRsvp)) {
    snapshot.subEventMemberRsvp = synthesizeDemoSubEventMemberRsvps(
      snapshot.subEventRsvp ?? [],
      snapshot.householdMember,
      snapshot.updatedAt,
    );
  }
  if (!Array.isArray(snapshot.externalRegistry)) {
    snapshot.externalRegistry = buildArchetypeSeedSnapshot(
      snapshot.activeArchetype,
    ).externalRegistry;
  }
  if (!isValidPersona(snapshot.persona)) {
    snapshot.persona = snapshot.isSetupMode
      ? 'setup'
      : snapshot.isAdminAuthenticated
        ? 'admin'
        : 'guest';
  }
  if (!isValidThemePreset(snapshot.themePreset)) {
    const cfgPreset = snapshot.appConfig[0]?.themePreset;
    snapshot.themePreset = isValidThemePreset(cfgPreset) ? cfgPreset : 'classic';
  }
  if (typeof snapshot.isToolbarCollapsed !== 'boolean') {
    snapshot.isToolbarCollapsed = getDefaultToolbarCollapsed();
  }
  if (typeof snapshot.setupAuthenticated !== 'boolean') {
    snapshot.setupAuthenticated = false;
  }
  if (!Array.isArray(snapshot.activeModules)) {
    snapshot.activeModules = [...ALL_DEMO_MODULES];
  }
  if (!snapshot.configOverrides || typeof snapshot.configOverrides !== 'object') {
    snapshot.configOverrides = {};
  } else if (
    snapshot.configOverrides.weddingDate &&
    !(snapshot.configOverrides.weddingDate instanceof Date)
  ) {
    const parsedDate = new Date(String(snapshot.configOverrides.weddingDate));
    if (!Number.isNaN(parsedDate.getTime())) {
      snapshot.configOverrides = {
        ...snapshot.configOverrides,
        weddingDate: parsedDate,
      };
    }
  }
  if (typeof snapshot.resetCounter !== 'number' || !Number.isFinite(snapshot.resetCounter)) {
    snapshot.resetCounter = 0;
  }
  return snapshot;
}

function isValidStoredSnapshot(parsed: unknown): parsed is StaticDemoSnapshot {
  if (!parsed || typeof parsed !== 'object') return false;
  const record = parsed as Record<string, unknown>;
  return (
    record.storeVersion === STATIC_DEMO_STORE_VERSION &&
    isValidArchetypeId(record.activeArchetype) &&
    Array.isArray(record.appConfig) &&
    record.appConfig.length > 0 &&
    Array.isArray(record.registryItem) &&
    Array.isArray(record.invitationCode) &&
    Array.isArray(record.seatingTable) &&
    Array.isArray(record.subEvent) &&
    Array.isArray(record.contentNode) &&
    Array.isArray(record.media)
  );
}

export interface CreateDemoStoreOptions {
  storage?: Storage | null;
  storageKey?: string;
  initialArchetype?: ArchetypeId;
  initialPersona?: DemoPersona;
  maxBytes?: number;
  syncAdminLocalStorage?: boolean;
  referenceDate?: Date;
}

export function createDemoStore(options: CreateDemoStoreOptions = {}): StaticDemoStore {
  const storageKey = options.storageKey || STATIC_DEMO_STORAGE_KEY;
  const maxBytes = options.maxBytes ?? STATIC_DEMO_MAX_STORAGE_BYTES;
  const initialArchetype: ArchetypeId = isValidArchetypeId(options.initialArchetype)
    ? options.initialArchetype
    : 'classic';
  const initialPersona: DemoPersona = isValidPersona(options.initialPersona)
    ? options.initialPersona
    : 'admin';
  const listeners = new Set<() => void>();

  const getStorage = (): Storage | null => {
    if (options.storage !== undefined) {
      return options.storage;
    }
    if (typeof window === 'undefined') {
      return null;
    }
    try {
      return window.localStorage;
    } catch {
      return null;
    }
  };

  const syncAdminFlag = (isAdmin: boolean) => {
    if (!options.syncAdminLocalStorage) return;
    const storage = getStorage();
    if (!storage) return;
    try {
      if (isAdmin) {
        storage.setItem('isAdminLoggedIn', 'true');
      } else {
        storage.removeItem('isAdminLoggedIn');
      }
    } catch {
      // Ignore storage access errors
    }
  };

  let lastSerializedLength = 0;

  const persistSnapshot = (candidate: StaticDemoSnapshot): StaticDemoSnapshot => {
    let working = compactSnapshotForStorage(candidate, false);
    working.storageWarning = null;

    let serialized = JSON.stringify(working);
    let byteLength = measureUtf8Bytes(serialized);

    if (byteLength > maxBytes) {
      working = compactSnapshotForStorage(working, true);
      working.storageWarning =
        'Local demo storage neared the 2 MB browser limit; older history thumbnails were compacted.';
      serialized = JSON.stringify(working);
      byteLength = measureUtf8Bytes(serialized);
    }

    lastSerializedLength = byteLength;

    const storage = getStorage();
    if (!storage) {
      return working;
    }

    try {
      storage.setItem(storageKey, serialized);
      syncAdminFlag(working.isAdminAuthenticated);
      return working;
    } catch (err: unknown) {
      if (isQuotaExceededError(err)) {
        const compacted = compactSnapshotForStorage(working, true);
        compacted.snapshotVersion = [];
        compacted.storageWarning =
          'Browser storage quota reached; changes remain active in memory for this session.';
        const retrySerialized = JSON.stringify(compacted);
        lastSerializedLength = measureUtf8Bytes(retrySerialized);
        try {
          storage.setItem(storageKey, retrySerialized);
          compacted.storageWarning =
            'Storage was compacted automatically after reaching browser localStorage quota.';
        } catch {
          // Keep compacted snapshot in memory without throwing
        }
        return compacted;
      }

      working.storageWarning = 'Local browser storage is unavailable; running in session memory.';
      return working;
    }
  };

  const buildSeedForStore = (
    archetype: ArchetypeId,
    resetCounter = 0,
    referenceDate?: Date,
  ): StaticDemoSnapshot => {
    const resolvedRef = referenceDate ?? options.referenceDate;
    const seeded = buildArchetypeSeedSnapshot(
      archetype,
      resolvedRef ? { referenceDate: resolvedRef } : undefined,
    );
    seeded.resetCounter = resetCounter;
    applyPersonaToDraft(seeded, initialPersona);
    return seeded;
  };

  const migrateLegacySeed = (rawLegacy: string): StaticDemoSnapshot | null => {
    try {
      const parsed = JSON.parse(rawLegacy) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object') return null;
      const archetype: ArchetypeId = isValidArchetypeId(parsed.archetype)
        ? parsed.archetype
        : initialArchetype;
      const migrated = buildSeedForStore(archetype, 0);
      migrated.setupAuthenticated = Boolean(parsed.setupAuthenticated);
      if (isValidPersona(parsed.persona)) {
        applyPersonaToDraft(migrated, parsed.persona);
      }
      if (isValidThemePreset(parsed.themePreset)) {
        migrated.themePreset = parsed.themePreset;
        if (migrated.appConfig[0]) {
          migrated.appConfig[0].themePreset = parsed.themePreset;
        }
      }
      if (typeof parsed.isToolbarCollapsed === 'boolean') {
        migrated.isToolbarCollapsed = parsed.isToolbarCollapsed;
      }
      if (Array.isArray(parsed.activeModules)) {
        migrated.activeModules = parsed.activeModules.filter(
          (m): m is string => typeof m === 'string',
        );
      }
      if (parsed.configOverrides && typeof parsed.configOverrides === 'object') {
        const overrides = parsed.configOverrides as Partial<PublicAppConfig>;
        migrated.configOverrides = { ...overrides };
        applyConfigOverridesToAppConfig(migrated.appConfig[0], overrides);
      }
      if (parsed.guestSession && typeof parsed.guestSession === 'object') {
        const gs = parsed.guestSession as Record<string, unknown>;
        const code =
          typeof gs.code === 'string'
            ? gs.code
            : typeof gs.invitationCode === 'string'
              ? gs.invitationCode
              : '';
        const guestName = typeof gs.guestName === 'string' ? gs.guestName : '';
        if (code && guestName) {
          migrated.guestSession = {
            code,
            guestName,
            sessionType: gs.sessionType === 'guest' ? 'guest' : 'invite',
            ...(typeof gs.hasPasscodeSession === 'boolean'
              ? { hasPasscodeSession: gs.hasPasscodeSession }
              : {}),
          };
        }
      } else if (parsed.guestSession === null) {
        migrated.guestSession = null;
      }
      return hydrateSnapshotRelations(migrated);
    } catch {
      return null;
    }
  };

  const loadInitialSnapshot = (): StaticDemoSnapshot => {
    const storage = getStorage();
    if (storage) {
      try {
        const rawLegacy = storage.getItem(LEGACY_DEMO_STORAGE_KEY);
        if (rawLegacy) {
          const migrated = migrateLegacySeed(rawLegacy);
          try {
            storage.removeItem(LEGACY_DEMO_STORAGE_KEY);
          } catch {
            // Ignore removal errors
          }
          if (migrated) {
            return persistSnapshot(migrated);
          }
        }
      } catch {
        // Ignore legacy storage read errors
      }
      try {
        const raw = storage.getItem(storageKey);
        if (raw) {
          const parsed: unknown = JSON.parse(raw);
          if (isValidStoredSnapshot(parsed)) {
            hydrateSnapshotRelations(parsed);
            lastSerializedLength = measureUtf8Bytes(raw);
            syncAdminFlag(parsed.isAdminAuthenticated);
            return parsed;
          }
        }
      } catch {
        // Corrupted or unreadable storage entry: re-seed cleanly below
      }
    }
    const seeded = buildSeedForStore(initialArchetype, 0);
    return persistSnapshot(seeded);
  };

  let state: StaticDemoSnapshot = loadInitialSnapshot();

  const notify = () => {
    listeners.forEach((listener) => {
      try {
        listener();
      } catch {
        // Prevent individual subscriber errors from breaking notifications
      }
    });
  };

  if (
    options.storage === undefined &&
    typeof window !== 'undefined' &&
    typeof window.addEventListener === 'function'
  ) {
    window.addEventListener('storage', (event: StorageEvent) => {
      if (event.key !== storageKey || !event.newValue) return;
      try {
        const incoming: unknown = JSON.parse(event.newValue);
        if (isValidStoredSnapshot(incoming)) {
          state = hydrateSnapshotRelations(incoming);
          lastSerializedLength = measureUtf8Bytes(event.newValue);
          notify();
        }
      } catch {
        // Ignore malformed cross-tab storage payloads
      }
    });
  }

  const commitDraft = (draft: StaticDemoSnapshot): StaticDemoSnapshot => {
    const prevGuestCode = state.guestSession?.code ?? null;
    draft.updatedAt = new Date().toISOString();
    state = persistSnapshot(draft);
    notify();
    const nextGuestCode = state.guestSession?.code ?? null;
    if (getStorage() !== null && prevGuestCode !== nextGuestCode) {
      notifyGuestSessionChanged();
    }
    return state;
  };

  return {
    getSnapshot: () => state,

    mutate<T>(updater: (_draft: StaticDemoSnapshot) => T): T {
      const draft = cloneSnapshot(state);
      const result = updater(draft);
      commitDraft(draft);
      return result;
    },

    replaceSnapshot: (next: StaticDemoSnapshot) => {
      const copy = hydrateSnapshotRelations(cloneSnapshot(next));
      copy.storeVersion = STATIC_DEMO_STORE_VERSION;
      commitDraft(copy);
    },

    reset: (archetype?: ArchetypeId): StaticDemoSnapshot => {
      const hadGuestSession = Boolean(state.guestSession);
      const nextResetCounter = (state.resetCounter ?? 0) + 1;
      const targetArchetype = isValidArchetypeId(archetype) ? archetype : state.activeArchetype;
      const storage = getStorage();
      if (storage) {
        try {
          storage.removeItem(storageKey);
          storage.removeItem(LEGACY_DEMO_STORAGE_KEY);
          storage.removeItem('setup_wizard_draft');
          storage.removeItem('wedding_setup_wizard_draft');
          storage.removeItem('admin_onboarding_checklist_collapsed');
          storage.removeItem('isAdminLoggedIn');
          if (typeof window !== 'undefined') {
            window.sessionStorage?.removeItem('setup_wizard_draft');
          }
        } catch {
          // Ignore storage removal errors
        }
      }
      const fresh = buildSeedForStore(targetArchetype, nextResetCounter);
      state = persistSnapshot(fresh);
      notify();
      if (storage !== null && hadGuestSession) {
        notifyGuestSessionChanged();
      }
      return state;
    },

    switchArchetype: (archetype: ArchetypeId): StaticDemoSnapshot => {
      const resolved = isValidArchetypeId(archetype) ? archetype : 'classic';
      const prev = state;
      const fresh = buildSeedForStore(resolved, prev.resetCounter);
      fresh.themePreset = prev.themePreset;
      fresh.isToolbarCollapsed = prev.isToolbarCollapsed;
      fresh.setupAuthenticated = prev.setupAuthenticated;
      fresh.activeModules = [...prev.activeModules];
      fresh.configOverrides = { ...prev.configOverrides };
      applyPersonaToDraft(fresh, prev.persona);
      if (fresh.appConfig[0]) {
        fresh.appConfig[0].themePreset = prev.themePreset;
      }
      applyConfigOverridesToAppConfig(fresh.appConfig[0], fresh.configOverrides);

      const currentCode = prev.guestSession?.code?.toUpperCase() ?? '';
      if (currentCode && prev.guestSession?.sessionType === 'invite') {
        const matchingGuest = fresh.invitationCode.find(
          (g) =>
            g.code.toUpperCase() === currentCode &&
            !normalizePartyTags(g.partyTags).includes('address-collection'),
        );
        fresh.guestSession = matchingGuest
          ? {
            code: matchingGuest.code,
            guestName: matchingGuest.guestName,
            sessionType: 'invite',
          }
          : null;
      } else {
        fresh.guestSession = prev.guestSession;
      }

      return commitDraft(fresh);
    },

    setSetupMode: (enabled: boolean): StaticDemoSnapshot => {
      const draft = cloneSnapshot(state);
      draft.isSetupMode = enabled;
      draft.setupStep2Saved = false;
      if (enabled) {
        draft.persona = 'setup';
      } else if (draft.persona === 'setup') {
        draft.persona = draft.isAdminAuthenticated ? 'admin' : 'guest';
      }
      if (draft.appConfig[0]) {
        draft.appConfig[0].setupCompleted = !enabled;
      }
      return commitDraft(draft);
    },

    setPersona: (persona: DemoPersona): StaticDemoSnapshot => {
      const draft = cloneSnapshot(state);
      applyPersonaToDraft(draft, persona);
      return commitDraft(draft);
    },

    setThemePreset: (preset: ThemePreset): StaticDemoSnapshot => {
      const draft = cloneSnapshot(state);
      const nextOverrides = { ...draft.configOverrides };
      delete nextOverrides.colorPrimary;
      delete nextOverrides.colorSecondary;
      nextOverrides.themePreset = preset;
      draft.themePreset = preset;
      draft.configOverrides = nextOverrides;
      if (draft.appConfig[0]) {
        draft.appConfig[0].themePreset = preset;
        draft.appConfig[0].colorPrimary = '';
        draft.appConfig[0].colorSecondary = '';
      }
      return commitDraft(draft);
    },

    setToolbarCollapsed: (collapsed: boolean): StaticDemoSnapshot => {
      const draft = cloneSnapshot(state);
      draft.isToolbarCollapsed = collapsed;
      return commitDraft(draft);
    },

    setSetupAuthenticated: (authenticated: boolean): StaticDemoSnapshot => {
      const draft = cloneSnapshot(state);
      draft.setupAuthenticated = authenticated;
      if (draft.persona === 'setup') {
        draft.isAdminAuthenticated = authenticated;
      }
      return commitDraft(draft);
    },

    updateConfigOverrides: (overrides: Partial<PublicAppConfig>): StaticDemoSnapshot => {
      const draft = cloneSnapshot(state);
      if (isValidThemePreset(overrides.themePreset)) {
        draft.themePreset = overrides.themePreset;
      }
      draft.configOverrides = {
        ...draft.configOverrides,
        ...overrides,
      };
      applyConfigOverridesToAppConfig(draft.appConfig[0], overrides);
      return commitDraft(draft);
    },

    applySampleSelection: (archetype: ArchetypeId, modules: string[]): StaticDemoSnapshot => {
      const normalizedModules = [...modules];
      if (normalizedModules.length > 0) {
        if (!normalizedModules.includes('gallery')) normalizedModules.push('gallery');
        if (!normalizedModules.includes('subEvents')) normalizedModules.push('subEvents');
      }
      const resolved = isValidArchetypeId(archetype) ? archetype : 'classic';
      const prev = state;
      const fresh = buildSeedForStore(resolved, prev.resetCounter);
      fresh.themePreset = prev.themePreset;
      fresh.isToolbarCollapsed = prev.isToolbarCollapsed;
      fresh.setupAuthenticated = prev.setupAuthenticated;
      fresh.activeModules = normalizedModules;
      fresh.configOverrides = { ...prev.configOverrides };
      applyPersonaToDraft(fresh, prev.persona);
      if (fresh.appConfig[0]) {
        fresh.appConfig[0].themePreset = prev.themePreset;
      }
      applyConfigOverridesToAppConfig(fresh.appConfig[0], fresh.configOverrides);
      return commitDraft(fresh);
    },

    setGuestSession: (session: StaticDemoSnapshot['guestSession']): StaticDemoSnapshot => {
      const draft = cloneSnapshot(state);
      draft.guestSession = session;
      return commitDraft(draft);
    },

    syncSeedDates: (referenceDate?: Date): StaticDemoSnapshot => {
      if (state.configOverrides?.weddingDate) {
        return state;
      }
      const now = referenceDate ?? options.referenceDate ?? new Date();
      const cfg = state.appConfig[0];
      if (!cfg) return state;

      const parsedWeddingMs = Date.parse(cfg.weddingDate);
      const weddingExpired = !Number.isFinite(parsedWeddingMs) || parsedWeddingMs <= now.getTime();
      const anySeededHotelExpired = state.attraction.some(
        (attr) =>
          attr.id.startsWith('attr-') &&
          Boolean(attr.promoCode) &&
          evaluateHotelCutoff(attr.cutoffDate, cfg.timezone, now).isExpired,
      );

      if (!weddingExpired && !anySeededHotelExpired) {
        return state;
      }

      const schedule = getArchetypeSchedule(state.activeArchetype, now);
      const draft = cloneSnapshot(state);
      if (draft.appConfig[0]) {
        draft.appConfig[0].weddingDate = schedule.weddingDateIso;
      }
      for (const attr of draft.attraction) {
        if (attr.id.startsWith('attr-') && attr.promoCode) {
          attr.cutoffDate = schedule.hotelCutoffDate;
        }
      }
      const seededEventTimes: Record<string, [string, string]> = {
        'sub-1': [schedule.resolveEventIso(-1, '18:00'), schedule.resolveEventIso(-1, '21:00')],
        'sub-2': [schedule.resolveEventIso(0, '15:30'), schedule.resolveEventIso(0, '16:30')],
        'sub-3': [schedule.resolveEventIso(0, '17:00'), schedule.resolveEventIso(0, '23:30')],
        'sub-4': [schedule.resolveEventIso(1, '10:00'), schedule.resolveEventIso(1, '13:00')],
      };
      for (const evt of draft.subEvent) {
        const pair = seededEventTimes[evt.id];
        if (pair) {
          evt.startTime = pair[0];
          evt.endTime = pair[1];
        }
      }
      return commitDraft(draft);
    },

    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    getSerializedByteLength: () => {
      if (lastSerializedLength === 0) {
        lastSerializedLength = measureUtf8Bytes(JSON.stringify(state));
      }
      return lastSerializedLength;
    },
  };
}
