import { renderHook, act, waitFor } from '@testing-library/react';
import {
  setupWizardReducer,
  createInitialMachineState,
  useSetupWizardMachine,
  SETUP_WIZARD_STORAGE_KEY,
  SetupWizardMachineState,
  initialSetupWizardState,
  isValidIanaTimezone,
  detectBrowserTimezone,
} from '../useSetupWizardMachine';
import { DEFAULT_MODULE_CONFIG } from '@/lib/modules';
import * as authClient from '@/core/auth/auth.client';

jest.mock('@/core/auth/auth.client', () => ({
  checkAdminClient: jest.fn(),
}));

describe('Setup Wizard State Machine Reducer', () => {
  it('creates default initial state starting on step 1 with authentication false', () => {
    expect(initialSetupWizardState.step).toBe(1);
    const state = createInitialMachineState();
    expect(state.step).toBe(1);
    expect(state.isAuthenticated).toBe(false);
    expect(state.isLoading).toBe(false);
    expect(state.error).toBeNull();
    expect(state.activeModal).toBeNull();
    expect(state.persistedDraftStep).toBe(1);
    expect(state.importedGuestCount).toBe(0);
  });

  it('restores draft values and sets persistedDraftStep when provided in initializer', () => {
    const state = createInitialMachineState({
      step: 3,
      partner1Name: 'Taylor',
      partner2Name: 'Jordan',
    });
    expect(state.step).toBe(1); // unauthenticated starts at step 1
    expect(state.persistedDraftStep).toBe(3);
    expect(state.partner1Name).toBe('Taylor');
    expect(state.partner2Name).toBe('Jordan');
  });

  describe('SESSION_VERIFIED', () => {
    it('restores directly to persisted draft step when authenticated and savedStep >= 2', () => {
      const initial = createInitialMachineState({ step: 4 });
      const state = setupWizardReducer(initial, {
        type: 'SESSION_VERIFIED',
        isAuthenticated: true,
      });

      expect(state.isAuthenticated).toBe(true);
      expect(state.step).toBe(4);
      expect(state.persistedDraftStep).toBe(4);
      expect(state.error).toBeNull();
      expect(state.isLoading).toBe(false);
    });

    it('defaults to step 2 if draftStep was 1 when authenticated session is verified', () => {
      const initial = createInitialMachineState({ step: 1 });
      const state = setupWizardReducer(initial, {
        type: 'SESSION_VERIFIED',
        isAuthenticated: true,
      });

      expect(state.isAuthenticated).toBe(true);
      expect(state.step).toBe(2);
      expect(state.persistedDraftStep).toBe(2);
    });

    it('keeps user at step 1 with isAuthenticated false when unauthenticated', () => {
      const initial = createInitialMachineState({ step: 3 });
      const state = setupWizardReducer(initial, {
        type: 'SESSION_VERIFIED',
        isAuthenticated: false,
      });

      expect(state.isAuthenticated).toBe(false);
      expect(state.step).toBe(1);
      expect(state.persistedDraftStep).toBe(3); // preserves draft step for when login occurs
    });
  });

  describe('LOGIN_SUCCESS', () => {
    it('advances to step 2 when saved draft step is <= 2', () => {
      const initial = createInitialMachineState({ step: 1 });
      const state = setupWizardReducer(initial, { type: 'LOGIN_SUCCESS' });

      expect(state.isAuthenticated).toBe(true);
      expect(state.step).toBe(2);
      expect(state.persistedDraftStep).toBe(2);
      expect(state.error).toBeNull();
      expect(state.isLoading).toBe(false);
    });

    it('preserves saved draft step greater than step 2 upon successful authentication', () => {
      const initial = createInitialMachineState({ step: 3 });
      const state = setupWizardReducer(initial, { type: 'LOGIN_SUCCESS' });

      expect(state.isAuthenticated).toBe(true);
      expect(state.step).toBe(3);
      expect(state.persistedDraftStep).toBe(3);
      expect(state.error).toBeNull();

      const initialStep4 = createInitialMachineState({ step: 4 });
      const state4 = setupWizardReducer(initialStep4, { type: 'LOGIN_SUCCESS' });
      expect(state4.step).toBe(4);

      const initialStep5 = createInitialMachineState({ step: 5 });
      const state5 = setupWizardReducer(initialStep5, { type: 'LOGIN_SUCCESS' });
      expect(state5.step).toBe(5);
    });
  });

  describe('Guard against invalid state transitions', () => {
    it('prevents unauthenticated user from advancing beyond step 1', () => {
      const initial = createInitialMachineState();
      const state = setupWizardReducer(initial, { type: 'SET_STEP', step: 2 });
      expect(state.step).toBe(1);

      const state3 = setupWizardReducer(initial, { type: 'SET_STEP', step: 3 });
      expect(state3.step).toBe(1);
    });

    it('prevents transitioning to invalid step numbers (< 1 or > 5)', () => {
      const authState: SetupWizardMachineState = {
        ...createInitialMachineState(),
        isAuthenticated: true,
        step: 2,
      };

      const belowMin = setupWizardReducer(authState, { type: 'SET_STEP', step: 0 });
      expect(belowMin.step).toBe(2);

      const aboveMax = setupWizardReducer(authState, { type: 'SET_STEP', step: 6 });
      expect(aboveMax.step).toBe(2);

      const negative = setupWizardReducer(authState, { type: 'SET_STEP', step: -1 });
      expect(negative.step).toBe(2);
    });

    it('prevents opening modal overlays when unauthenticated', () => {
      const unauthState = createInitialMachineState();
      const state = setupWizardReducer(unauthState, {
        type: 'OPEN_MODAL',
        modal: 'weddingParty',
      });
      expect(state.activeModal).toBeNull();
    });
  });

  describe('Error auto-clearing and modal mutual exclusion', () => {
    it('clears error automatically on form submission start', () => {
      const stateWithError: SetupWizardMachineState = {
        ...createInitialMachineState(),
        error: 'Previous error message',
      };

      const nextState = setupWizardReducer(stateWithError, { type: 'SUBMIT_START' });
      expect(nextState.isLoading).toBe(true);
      expect(nextState.error).toBeNull();
    });

    it('clears error automatically on step transitions', () => {
      const authStateWithError: SetupWizardMachineState = {
        ...createInitialMachineState(),
        isAuthenticated: true,
        step: 2,
        error: 'Validation failed on step 2',
      };

      const nextState = setupWizardReducer(authStateWithError, {
        type: 'SET_STEP',
        step: 3,
      });

      expect(nextState.step).toBe(3);
      expect(nextState.error).toBeNull();
    });

    it('enforces mutual exclusion across modal overlays', () => {
      const authState: SetupWizardMachineState = {
        ...createInitialMachineState(),
        isAuthenticated: true,
        step: 5,
      };

      // Open weddingParty modal
      const state1 = setupWizardReducer(authState, {
        type: 'OPEN_MODAL',
        modal: 'weddingParty',
      });
      expect(state1.activeModal).toBe('weddingParty');

      // Switch to attractions modal directly
      const state2 = setupWizardReducer(state1, {
        type: 'OPEN_MODAL',
        modal: 'attractions',
      });
      expect(state2.activeModal).toBe('attractions');

      // Switch to csv modal
      const state3 = setupWizardReducer(state2, {
        type: 'OPEN_MODAL',
        modal: 'csv',
      });
      expect(state3.activeModal).toBe('csv');

      // Close modal
      const stateClosed = setupWizardReducer(state3, { type: 'CLOSE_MODAL' });
      expect(stateClosed.activeModal).toBeNull();
    });

    it('automatically closes any open modal when changing steps', () => {
      const stateWithModal: SetupWizardMachineState = {
        ...createInitialMachineState(),
        isAuthenticated: true,
        step: 4,
        activeModal: 'csv',
      };

      const nextState = setupWizardReducer(stateWithModal, { type: 'SET_STEP', step: 5 });
      expect(nextState.step).toBe(5);
      expect(nextState.activeModal).toBeNull();
    });
  });

  describe('Draft updates and toggles', () => {
    it('updates draft fields correctly', () => {
      const initial = createInitialMachineState();
      const updated = setupWizardReducer(initial, {
        type: 'UPDATE_DRAFT',
        payload: {
          partner1Name: 'Alex',
          weddingDate: '2026-10-10',
          timezone: 'America/New_York',
          contactEmail: 'hosts@alexandsam.com',
        },
      });

      expect(updated.partner1Name).toBe('Alex');
      expect(updated.weddingDate).toBe('2026-10-10');
      expect(updated.timezone).toBe('America/New_York');
      expect(updated.contactEmail).toBe('hosts@alexandsam.com');
    });

    it('toggles sample data modules', () => {
      const initial = createInitialMachineState();
      expect(initial.selectedModules).toContain('registry');

      // Toggle registry off
      const stateWithout = setupWizardReducer(initial, {
        type: 'TOGGLE_MODULE',
        moduleKey: 'registry',
      });
      expect(stateWithout.selectedModules).not.toContain('registry');

      // Toggle registry back on
      const stateWith = setupWizardReducer(stateWithout, {
        type: 'TOGGLE_MODULE',
        moduleKey: 'registry',
      });
      expect(stateWith.selectedModules).toContain('registry');
    });

    it('resets state to initial machine state', () => {
      const modified: SetupWizardMachineState = {
        ...createInitialMachineState(),
        isAuthenticated: true,
        step: 5,
        partner1Name: 'Alex',
        activeModal: 'weddingParty',
      };

      const resetState = setupWizardReducer(modified, { type: 'RESET' });
      expect(resetState.step).toBe(1);
      expect(resetState.isAuthenticated).toBe(false);
      expect(resetState.partner1Name).toBe('');
      expect(resetState.activeModal).toBeNull();
    });
  });
});

describe('useSetupWizardMachine Hook', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    jest.clearAllMocks();
  });

  it('verifies admin session on mount and restores to draft step when valid cookie exists', async () => {
    (authClient.checkAdminClient as jest.Mock).mockResolvedValue(true);
    window.sessionStorage.setItem(
      SETUP_WIZARD_STORAGE_KEY,
      JSON.stringify({ step: 3, partner1Name: 'Sam' })
    );

    const { result } = renderHook(() => useSetupWizardMachine());

    // Initially synchronous render is step 1
    expect(result.current.state.step).toBe(1);

    await waitFor(() => {
      expect(result.current.state.isAuthenticated).toBe(true);
      expect(result.current.state.step).toBe(3);
    });

    expect(result.current.state.partner1Name).toBe('Sam');
  });

  it('stays unauthenticated on step 1 when admin session check fails or returns false', async () => {
    (authClient.checkAdminClient as jest.Mock).mockResolvedValue(false);
    window.sessionStorage.setItem(
      SETUP_WIZARD_STORAGE_KEY,
      JSON.stringify({ step: 3, partner1Name: 'Sam' })
    );

    const { result } = renderHook(() => useSetupWizardMachine());

    await waitFor(() => {
      expect(authClient.checkAdminClient).toHaveBeenCalled();
    });

    expect(result.current.state.isAuthenticated).toBe(false);
    expect(result.current.state.step).toBe(1);
    expect(result.current.state.partner1Name).toBe('Sam');

    // When admin logs in, draft step 3 is preserved!
    act(() => {
      result.current.loginSuccess();
    });

    expect(result.current.state.isAuthenticated).toBe(true);
    expect(result.current.state.step).toBe(3);
  });

  it('persists changes to sessionStorage in compatible format', async () => {
    (authClient.checkAdminClient as jest.Mock).mockResolvedValue(false);
    const { result } = renderHook(() => useSetupWizardMachine());

    await waitFor(() => {
      expect(authClient.checkAdminClient).toHaveBeenCalled();
    });

    act(() => {
      result.current.loginSuccess();
      result.current.updateDraft({ partner1Name: 'Riley', partner2Name: 'Casey' });
      result.current.setStep(2);
    });

    const stored = window.sessionStorage.getItem(SETUP_WIZARD_STORAGE_KEY);
    expect(stored).not.toBeNull();
    const parsed = JSON.parse(stored!);
    expect(parsed.step).toBe(2);
    expect(parsed.partner1Name).toBe('Riley');
    expect(parsed.partner2Name).toBe('Casey');
  });

  it('clears sessionStorage and resets state when clearPersistedState is called', async () => {
    (authClient.checkAdminClient as jest.Mock).mockResolvedValue(false);
    window.sessionStorage.setItem(
      SETUP_WIZARD_STORAGE_KEY,
      JSON.stringify({ step: 2, partner1Name: 'Riley' })
    );

    const { result } = renderHook(() => useSetupWizardMachine());

    await waitFor(() => {
      expect(authClient.checkAdminClient).toHaveBeenCalled();
    });

    act(() => {
      result.current.clearPersistedState();
    });

    expect(window.sessionStorage.getItem(SETUP_WIZARD_STORAGE_KEY)).toBeNull();
    expect(result.current.state.partner1Name).toBe('');
    expect(result.current.state.step).toBe(1);
  });

  it('persists and hydrates themePreset, colorPrimary, colorSecondary, and enabledFeatures across reloads while enforcing module dependencies', async () => {
    (authClient.checkAdminClient as jest.Mock).mockResolvedValue(true);
    const { result, unmount } = renderHook(() => useSetupWizardMachine());

    await waitFor(() => {
      expect(result.current.state.isAuthenticated).toBe(true);
    });

    act(() => {
      result.current.updateDraft({
        themePreset: 'editorial',
        colorPrimary: '#1E3A8A',
        colorSecondary: '#D97706',
        enabledFeatures: {
          ...DEFAULT_MODULE_CONFIG,
          registry: false,
          groupGifting: true,
          countdown: false,
        },
      });
      result.current.setStep(3);
    });

    // Disabling registry automatically resolves groupGifting to false and strips 'registry' sample module
    expect(result.current.state.enabledFeatures.registry).toBe(false);
    expect(result.current.state.enabledFeatures.groupGifting).toBe(false);
    expect(result.current.state.enabledFeatures.countdown).toBe(false);
    expect(result.current.state.selectedModules).not.toContain('registry');

    const storedRaw = window.sessionStorage.getItem(SETUP_WIZARD_STORAGE_KEY);
    expect(storedRaw).not.toBeNull();
    const stored = JSON.parse(storedRaw!);
    expect(stored.themePreset).toBe('editorial');
    expect(stored.colorPrimary).toBe('#1E3A8A');
    expect(stored.colorSecondary).toBe('#D97706');
    expect(stored.enabledFeatures.registry).toBe(false);
    expect(stored.enabledFeatures.groupGifting).toBe(false);

    unmount();

    const { result: remounted } = renderHook(() => useSetupWizardMachine());
    await waitFor(() => {
      expect(remounted.current.state.step).toBe(3);
    });
    expect(remounted.current.state.themePreset).toBe('editorial');
    expect(remounted.current.state.colorPrimary).toBe('#1E3A8A');
    expect(remounted.current.state.colorSecondary).toBe('#D97706');
    expect(remounted.current.state.enabledFeatures.registry).toBe(false);
    expect(remounted.current.state.enabledFeatures.groupGifting).toBe(false);
    expect(remounted.current.state.selectedModules).not.toContain('registry');
  });

  it('maintains backwards compatibility with legacy setup_wizard_draft payloads lacking theme or feature keys', async () => {
    (authClient.checkAdminClient as jest.Mock).mockResolvedValue(true);
    window.sessionStorage.setItem(
      SETUP_WIZARD_STORAGE_KEY,
      JSON.stringify({
        step: 2,
        partner1Name: 'LegacyOne',
        partner2Name: 'LegacyTwo',
      })
    );

    const { result } = renderHook(() =>
      useSetupWizardMachine({
        themePreset: 'romantic',
        colorPrimary: '#9F1239',
        colorSecondary: '#065F46',
      })
    );

    await waitFor(() => {
      expect(result.current.state.step).toBe(2);
    });

    expect(result.current.state.partner1Name).toBe('LegacyOne');
    expect(result.current.state.themePreset).toBe('romantic');
    expect(result.current.state.colorPrimary).toBe('#9F1239');
    expect(result.current.state.colorSecondary).toBe('#065F46');
    expect(result.current.state.enabledFeatures).toEqual(DEFAULT_MODULE_CONFIG);
  });

  it('persists and restores custom ceremonyTime in sessionStorage across reloads', async () => {
    (authClient.checkAdminClient as jest.Mock).mockResolvedValue(true);

    const { result, unmount } = renderHook(() => useSetupWizardMachine());
    await waitFor(() => {
      expect(result.current.state.isAuthenticated).toBe(true);
    });

    act(() => {
      result.current.updateDraft({ ceremonyTime: '18:45' });
    });

    await waitFor(() => {
      const storedRaw = window.sessionStorage.getItem(SETUP_WIZARD_STORAGE_KEY);
      expect(storedRaw).not.toBeNull();
      const parsed = JSON.parse(storedRaw as string);
      expect(parsed.ceremonyTime).toBe('18:45');
    });

    unmount();

    const { result: remounted } = renderHook(() => useSetupWizardMachine());
    await waitFor(() => {
      expect(remounted.current.state.isAuthenticated).toBe(true);
    });
    expect(remounted.current.state.ceremonyTime).toBe('18:45');
  });

  it('persists and hydrates canonical scene3dConfig and clean themeTokens across reloads', async () => {
    (authClient.checkAdminClient as jest.Mock).mockResolvedValue(true);
    const { result, unmount } = renderHook(() => useSetupWizardMachine());

    await waitFor(() => {
      expect(result.current.state.isAuthenticated).toBe(true);
    });

    act(() => {
      result.current.updateDraft({
        scene3dConfig: {
          schemaVersion: 1,
          material: { metalness: 0.35, roughness: 0.45, envMapIntensity: 1.0 },
          lighting: { ambientIntensity: 0.9, directionalIntensity: 1.4 },
        },
        themeTokens: {
          '--print-bg': '#ffffff',
          '--3d-metalness': '0.99',
        },
      });
    });

    expect(result.current.state.themeTokens).toEqual({ '--print-bg': '#ffffff' });
    expect(result.current.state.scene3dConfig).toEqual({
      schemaVersion: 1,
      material: { metalness: 0.35, roughness: 0.45, envMapIntensity: 1.0 },
      lighting: { ambientIntensity: 0.9, directionalIntensity: 1.4 },
    });

    await waitFor(() => {
      const storedRaw = window.sessionStorage.getItem(SETUP_WIZARD_STORAGE_KEY);
      expect(storedRaw).not.toBeNull();
      const parsed = JSON.parse(storedRaw as string);
      expect(parsed.scene3dConfig).toEqual({
        schemaVersion: 1,
        material: { metalness: 0.35, roughness: 0.45, envMapIntensity: 1.0 },
        lighting: { ambientIntensity: 0.9, directionalIntensity: 1.4 },
      });
      expect(parsed.themeTokens).toEqual({ '--print-bg': '#ffffff' });
    });

    unmount();

    const { result: remounted } = renderHook(() => useSetupWizardMachine());
    await waitFor(() => {
      expect(remounted.current.state.isAuthenticated).toBe(true);
    });
    expect(remounted.current.state.scene3dConfig).toEqual({
      schemaVersion: 1,
      material: { metalness: 0.35, roughness: 0.45, envMapIntensity: 1.0 },
      lighting: { ambientIntensity: 0.9, directionalIntensity: 1.4 },
    });
    expect(remounted.current.state.themeTokens).toEqual({ '--print-bg': '#ffffff' });
  });

  it('migrates legacy --3d-* tokens from sessionStorage drafts into scene3dConfig and strips them from themeTokens', async () => {
    (authClient.checkAdminClient as jest.Mock).mockResolvedValue(true);
    window.sessionStorage.setItem(
      SETUP_WIZARD_STORAGE_KEY,
      JSON.stringify({
        step: 2,
        themeTokens: {
          '--print-bg': '#fafafa',
          '--3d-metalness': '0.35',
          '--3d-roughness': '0.45',
        },
      }),
    );

    const { result } = renderHook(() => useSetupWizardMachine());
    await waitFor(() => {
      expect(result.current.state.isAuthenticated).toBe(true);
    });

    expect(result.current.state.themeTokens).toEqual({ '--print-bg': '#fafafa' });
    expect(result.current.state.scene3dConfig).toMatchObject({
      schemaVersion: 1,
      material: expect.objectContaining({
        metalness: 0.35,
        roughness: 0.45,
      }),
    });
  });
});

describe('Timezone detection helpers', () => {
  it('validates IANA timezones and falls back to America/Chicago when browser timezone is invalid', () => {
    expect(isValidIanaTimezone('America/New_York')).toBe(true);
    expect(isValidIanaTimezone('UTC')).toBe(true);
    expect(isValidIanaTimezone('Mars/Olympus_Mons')).toBe(false);
    expect(isValidIanaTimezone('')).toBe(false);

    const originalDateTimeFormat = Intl.DateTimeFormat;
    try {
      Intl.DateTimeFormat = jest.fn().mockImplementation((_locales?: unknown, options?: { timeZone?: string }) => {
        if (options?.timeZone) {
          return originalDateTimeFormat(undefined, options);
        }
        return {
          resolvedOptions: () => ({ timeZone: 'Europe/Paris' }),
        };
      }) as unknown as typeof Intl.DateTimeFormat;
      expect(detectBrowserTimezone()).toBe('Europe/Paris');

      Intl.DateTimeFormat = jest.fn().mockImplementation((_locales?: unknown, options?: { timeZone?: string }) => {
        if (options?.timeZone) {
          return originalDateTimeFormat(undefined, options);
        }
        return {
          resolvedOptions: () => ({ timeZone: 'Invalid/NotReal' }),
        };
      }) as unknown as typeof Intl.DateTimeFormat;
      expect(detectBrowserTimezone()).toBe('America/Chicago');
    } finally {
      Intl.DateTimeFormat = originalDateTimeFormat;
    }
  });
});
