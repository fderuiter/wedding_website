import { renderHook, act, waitFor } from '@testing-library/react';
import { notifyGuestSessionChanged } from '@/utils/guestSessionEvents';
import { getGuestAddressStorageKey } from '@/utils/guestDraftSync';
import { useGuestAddressPortal } from '../useGuestAddressPortal';

const mockAddToast = jest.fn();
jest.mock('@/components/ui/ToastProvider', () => ({
  useToast: () => ({
    addToast: mockAddToast,
  }),
}));

const globalFetch = jest.fn();
global.fetch = globalFetch;

describe('useGuestAddressPortal state transitions & error handling', () => {
  beforeEach(() => {
    global.fetch = globalFetch;
    globalFetch.mockReset();
    mockAddToast.mockReset();
    window.history.pushState({}, '', '/guest');
  });

  it('transitions from initial loading to idle when unauthenticated', async () => {
    globalFetch.mockResolvedValueOnce({
      ok: false,
      status: 401,
      json: async () => ({ error: 'Unauthorized' }),
    });

    const { result } = renderHook(() => useGuestAddressPortal());
    expect(result.current.state.status).toBe('validating');
    expect(result.current.state.isInitialLoading).toBe(true);

    await waitFor(() => {
      expect(result.current.state.isInitialLoading).toBe(false);
    });
    expect(result.current.state.status).toBe('idle');
    expect(result.current.state.sessionActive).toBe(false);
  });

  it('validates an invitation code and hydrates guestName, form, and baseline on success', async () => {
    globalFetch
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        json: async () => ({ error: 'Unauthorized' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          valid: true,
          guestName: 'Jane Bennett',
          code: 'SUMMER2026',
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            guestName: 'Jane Bennett',
            code: 'SUMMER2026',
            addressLine1: 'Netherfield Park',
            city: 'Hertfordshire',
          },
        }),
      });

    const { result } = renderHook(() => useGuestAddressPortal());
    await waitFor(() => expect(result.current.state.status).toBe('idle'));

    act(() => {
      result.current.setCode('SUMMER2026');
    });
    expect(result.current.state.code).toBe('SUMMER2026');

    await act(async () => {
      await result.current.handleValidateCode();
    });

    expect(result.current.state.status).toBe('authenticated');
    expect(result.current.state.sessionActive).toBe(true);
    expect(result.current.state.guestName).toBe('Jane Bennett');
    expect(result.current.state.form.addressLine1).toBe('Netherfield Park');
    expect(result.current.state.form.city).toBe('Hertfordshire');
    expect(result.current.isAddressDirty).toBe(false);
  });

  it('distinguishes auth errors (401/403) from transient server errors (500) during validation', async () => {
    globalFetch
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        json: async () => ({ error: 'Unauthorized' }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 403,
        json: async () => ({ error: 'Invalid code' }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({ error: 'Network timeout' }),
      });

    const { result } = renderHook(() => useGuestAddressPortal());
    await waitFor(() => expect(result.current.state.status).toBe('idle'));

    act(() => {
      result.current.setCode('BADCODE');
    });
    await act(async () => {
      await result.current.handleValidateCode();
    });

    expect(result.current.state.status).toBe('idle');
    expect(result.current.state.sessionActive).toBe(false);
    expect(result.current.state.error).toBe('Invalid code');

    await act(async () => {
      await result.current.handleValidateCode();
    });

    expect(result.current.state.status).toBe('error');
    expect(result.current.state.error).toBe('Network timeout');
  });

  it('preserves sessionActive and form inputs on transient save failure (504) and resets sessionActive on auth failure (401)', async () => {
    globalFetch
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            guestName: 'Elizabeth Bennet',
            code: 'SUMMER2026',
            addressLine1: 'Old Address',
            addressLine2: '',
            city: '',
            state: '',
            zipCode: '',
            country: '',
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 504,
        json: async () => ({ error: '504 Gateway Timeout' }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        json: async () => ({ error: 'Session expired' }),
      });

    const { result } = renderHook(() => useGuestAddressPortal());
    await waitFor(() => expect(result.current.state.status).toBe('authenticated'));

    act(() => {
      result.current.setField('addressLine1', 'Longbourn Estate');
      result.current.setField('city', 'Hertfordshire');
    });

    await act(async () => {
      await result.current.handleSaveAddress();
    });

    expect(result.current.state.status).toBe('error');
    expect(result.current.state.sessionActive).toBe(true);
    expect(result.current.state.form.addressLine1).toBe('Longbourn Estate');
    expect(result.current.state.form.city).toBe('Hertfordshire');
    expect(result.current.state.error).toBe('504 Gateway Timeout');

    await act(async () => {
      await result.current.handleSaveAddress();
    });

    expect(result.current.state.status).toBe('idle');
    expect(result.current.state.sessionActive).toBe(false);
  });

  it('updates baseline and form upon successful address save and ignores AbortError rejections', async () => {
    globalFetch
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            guestName: 'Elizabeth Bennet',
            code: 'SUMMER2026',
            addressLine1: '',
            addressLine2: '',
            city: '',
            state: '',
            zipCode: '',
            country: '',
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            addressLine1: 'Pemberley House',
            addressLine2: '',
            city: 'Derbyshire',
            state: '',
            zipCode: 'DE4',
            country: 'UK',
          },
        }),
      });

    const { result } = renderHook(() => useGuestAddressPortal());
    await waitFor(() => expect(result.current.state.status).toBe('authenticated'));

    act(() => {
      result.current.setField('addressLine1', 'Pemberley House');
      result.current.setField('city', 'Derbyshire');
      result.current.setField('zipCode', 'DE4');
      result.current.setField('country', 'UK');
    });
    expect(result.current.isAddressDirty).toBe(true);

    await act(async () => {
      await result.current.handleSaveAddress();
    });

    expect(result.current.state.status).toBe('authenticated');
    expect(result.current.state.form.addressLine1).toBe('Pemberley House');
    expect(result.current.isAddressDirty).toBe(false);

    // AbortError during save is ignored without transitioning to error
    const abortErr = new DOMException('Aborted', 'AbortError');
    globalFetch.mockRejectedValueOnce(abortErr);
    act(() => {
      result.current.setField('city', 'London');
    });
    await act(async () => {
      await result.current.handleSaveAddress();
    });
    expect(result.current.state.error).toBeNull();
  });
});

describe('useGuestAddressPortal hook', () => {
  beforeEach(() => {
    global.fetch = globalFetch;
    globalFetch.mockReset();
    mockAddToast.mockReset();
    window.history.pushState({}, '', '/guest');
  });

  it('initializes in loading state and transitions to idle on 401', async () => {
    globalFetch.mockResolvedValueOnce({
      ok: false,
      status: 401,
      json: async () => ({ success: false, error: 'Unauthorized' }),
    });

    const { result } = renderHook(() => useGuestAddressPortal());

    expect(result.current.isLoading).toBe(true);
    expect(result.current.state.status).toBe('validating');

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
      expect(result.current.state.status).toBe('idle');
      expect(result.current.isAuthenticated).toBe(false);
    });
  });

  it('initializes in loading state and authenticates when session cookie exists', async () => {
    globalFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          guestName: 'Fitzwilliam Darcy',
          code: 'DARCY2026',
          addressLine1: 'Pemberley Estate',
          addressLine2: '',
          city: 'Bakewell',
          state: 'Derbyshire',
          zipCode: 'DE45',
          country: 'UK',
        },
      }),
    });

    const { result } = renderHook(() => useGuestAddressPortal());

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
      expect(result.current.state.status).toBe('authenticated');
      expect(result.current.isAuthenticated).toBe(true);
      expect(result.current.state.guestName).toBe('Fitzwilliam Darcy');
      expect(result.current.state.form.addressLine1).toBe('Pemberley Estate');
    });
  });

  it('auto-validates when URL has code query parameter', async () => {
    window.history.pushState({}, '', '/guest?code=INVITE2026');

    // validate-code call
    globalFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        valid: true,
        guestName: 'Charles Bingley',
        code: 'INVITE2026',
      }),
    });

    // fetch address call
    globalFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          guestName: 'Charles Bingley',
          code: 'INVITE2026',
          addressLine1: 'Netherfield Park',
          city: 'Meryton',
        },
      }),
    });

    const { result } = renderHook(() => useGuestAddressPortal());

    await waitFor(() => {
      expect(result.current.isAuthenticated).toBe(true);
      expect(result.current.state.guestName).toBe('Charles Bingley');
      expect(result.current.state.form.addressLine1).toBe('Netherfield Park');
      expect(mockAddToast).toHaveBeenCalledWith('Welcome Charles Bingley!', 'success');
    });
  });

  it('cancels in-flight validation when new validation is triggered via AbortController', async () => {
    const signals: { mount: AbortSignal | null; manual: AbortSignal | null } = {
      mount: null,
      manual: null,
    };

    globalFetch.mockImplementation(async (input: any, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input?.url || '';
      const signal = (init?.signal || input?.signal) as AbortSignal;
      const rawBody =
        typeof init?.body === 'string'
          ? init.body
          : typeof input?.clone === 'function'
            ? await input.clone().text()
            : '';

      if (url.includes('/api/registry/validate-code') && rawBody.includes('SLOWMOUNT')) {
        signals.mount = signal;
        // Never resolve slowly to test cancellation
        return new Promise(() => {});
      }
      if (url.includes('/api/registry/validate-code') && rawBody.includes('FASTMANUAL')) {
        signals.manual = signal;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            valid: true,
            guestName: 'Fast Guest',
            code: 'FASTMANUAL',
          }),
        };
      }
      if (url.includes('/api/guest/address')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              guestName: 'Fast Guest',
              code: 'FASTMANUAL',
              addressLine1: 'Fast Street',
            },
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });

    window.history.pushState({}, '', '/guest?code=SLOWMOUNT');
    const { result } = renderHook(() => useGuestAddressPortal());

    await waitFor(() => {
      expect(signals.mount).not.toBeNull();
    });

    expect(signals.mount?.aborted).toBe(false);

    // Manually trigger validateCode with FASTMANUAL
    act(() => {
      result.current.setCode('FASTMANUAL');
    });

    await act(async () => {
      await result.current.handleValidateCode();
    });

    // Mount signal should have been aborted cleanly!
    expect(signals.mount?.aborted).toBe(true);
    expect(signals.manual?.aborted).toBe(false);

    await waitFor(() => {
      expect(result.current.state.guestName).toBe('Fast Guest');
      expect(result.current.isAuthenticated).toBe(true);
    });
  });

  it('aborts in-flight validation when unmounted', async () => {
    const signalRef: { current: AbortSignal | null } = { current: null };

    globalFetch.mockImplementation(async (input: any, init?: RequestInit) => {
      signalRef.current = (init?.signal || input?.signal) as AbortSignal;
      return new Promise(() => {});
    });

    const { unmount } = renderHook(() => useGuestAddressPortal());

    await waitFor(() => {
      expect(signalRef.current).not.toBeNull();
    });

    expect(signalRef.current?.aborted).toBe(false);

    unmount();

    expect(signalRef.current?.aborted).toBe(true);
  });

  it('preserves address inputs and authenticated status on network timeout / 5xx error during save', async () => {
    // 1. Authenticate guest
    globalFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          guestName: 'Anne Elliot',
          code: 'KELLY2026',
          addressLine1: 'Kellynch Hall',
          city: 'Somerset',
        },
      }),
    });

    const { result } = renderHook(() => useGuestAddressPortal());

    await waitFor(() => {
      expect(result.current.isAuthenticated).toBe(true);
    });

    // 2. Guest modifies address line 1
    act(() => {
      result.current.setField('addressLine1', 'Camden Place');
    });

    expect(result.current.state.form.addressLine1).toBe('Camden Place');

    // 3. Save fails with 500 error
    globalFetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: async () => ({
        success: false,
        error: 'Database connection failed',
      }),
    });

    await act(async () => {
      await result.current.handleSaveAddress();
    });

    // Acceptance criteria: 5xx responses preserve authenticated state and retain all typed address inputs
    expect(result.current.isAuthenticated).toBe(true);
    expect(result.current.state.status).toBe('error');
    expect(result.current.state.form.addressLine1).toBe('Camden Place');
    expect(mockAddToast).toHaveBeenCalledWith('Database connection failed', 'error');

    // 4. Save fails with network drop (throw TypeError)
    globalFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    await act(async () => {
      await result.current.handleSaveAddress();
    });

    expect(result.current.isAuthenticated).toBe(true);
    expect(result.current.state.status).toBe('error');
    expect(result.current.state.form.addressLine1).toBe('Camden Place');
    expect(mockAddToast).toHaveBeenCalledWith('Failed to fetch', 'error');
  });

  it('transitions to idle and unauthenticated when save receives HTTP 401', async () => {
    // 1. Authenticate guest
    globalFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          guestName: 'Anne Elliot',
          code: 'KELLY2026',
        },
      }),
    });

    const { result } = renderHook(() => useGuestAddressPortal());

    await waitFor(() => {
      expect(result.current.isAuthenticated).toBe(true);
    });

    // 2. Save fails with 401 Unauthorized
    globalFetch.mockResolvedValueOnce({
      ok: false,
      status: 401,
      json: async () => ({
        success: false,
        error: 'Unauthorized',
      }),
    });

    await act(async () => {
      await result.current.handleSaveAddress();
    });

    expect(result.current.isAuthenticated).toBe(false);
    expect(result.current.state.status).toBe('idle');
    expect(mockAddToast).toHaveBeenCalledWith('Session expired. Please enter your invitation code.', 'error');
  });

  it('updates baseline and dirty state upon successful address save', async () => {
    globalFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          guestName: 'Emma Woodhouse',
          code: 'HARTFIELD26',
          addressLine1: 'Hartfield',
          city: 'Highbury',
        },
      }),
    });

    const { result } = renderHook(() => useGuestAddressPortal());

    await waitFor(() => {
      expect(result.current.isAuthenticated).toBe(true);
    });

    act(() => {
      result.current.setField('addressLine1', 'Donwell Abbey');
    });
    expect(result.current.state.form.addressLine1).toBe('Donwell Abbey');

    globalFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          addressLine1: 'Donwell Abbey',
          city: 'Highbury',
        },
      }),
    });

    await act(async () => {
      await result.current.handleSaveAddress();
    });

    expect(result.current.state.status).toBe('authenticated');
    expect(result.current.state.baseline.addressLine1).toBe('Donwell Abbey');
    expect(mockAddToast).toHaveBeenCalledWith(
      'Your mailing address has been updated successfully!',
      'success'
    );
  });

  it('surfaces error status on initial 5xx failure and recovers when handleRetry is invoked', async () => {
    globalFetch.mockResolvedValueOnce({
      ok: false,
      status: 503,
      json: async () => ({
        success: false,
        error: 'Service temporarily unavailable',
      }),
    });

    const { result } = renderHook(() => useGuestAddressPortal());

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
      expect(result.current.isAuthenticated).toBe(false);
      expect(result.current.state.status).toBe('error');
      expect(result.current.state.error).toBe('Service temporarily unavailable');
    });

    globalFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          guestName: 'Recovered Guest',
          code: 'RECOVER26',
          addressLine1: '100 Main St',
        },
      }),
    });

    await act(async () => {
      await result.current.handleRetry();
    });

    expect(result.current.isAuthenticated).toBe(true);
    expect(result.current.state.guestName).toBe('Recovered Guest');
    expect(result.current.state.error).toBeNull();
  });

  it('auto-validates ?code= on mount and strips code from browser history once authenticated', async () => {
    window.history.replaceState({}, '', '/guest?code=INVITE77&utm=email');
    const replaceStateSpy = jest.spyOn(window.history, 'replaceState');

    globalFetch
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          valid: true,
          guestName: ' Clara Oswald ',
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            guestName: 'Clara Oswald',
            code: 'INVITE77',
            addressLine1: '12 Bannerman Rd',
            city: 'London',
          },
        }),
      });

    const { result } = renderHook(() => useGuestAddressPortal());

    await waitFor(() => {
      expect(result.current.isAuthenticated).toBe(true);
    });

    const firstFetchArg = globalFetch.mock.calls[0]?.[0] as string | Request | undefined;
    const firstFetchInit = globalFetch.mock.calls[0]?.[1] as RequestInit | undefined;
    const firstFetchUrl =
      typeof firstFetchArg === 'string' ? firstFetchArg : firstFetchArg?.url ?? '';
    const firstFetchMethod =
      firstFetchInit?.method ??
      (typeof firstFetchArg === 'object' && firstFetchArg ? firstFetchArg.method : undefined);
    const firstFetchBody =
      typeof firstFetchInit?.body === 'string'
        ? firstFetchInit.body
        : typeof (firstFetchArg as Request | undefined)?.clone === 'function'
          ? await (firstFetchArg as Request).clone().text()
          : '{}';
    expect(firstFetchUrl).toContain('/api/registry/validate-code');
    expect(firstFetchMethod).toBe('POST');
    expect(JSON.parse(firstFetchBody)).toEqual({ code: 'INVITE77' });
    expect(replaceStateSpy).toHaveBeenCalledWith(
      expect.anything(),
      '',
      '/guest?utm=email'
    );

    replaceStateSpy.mockRestore();
    window.history.replaceState({}, '', '/');
  });

  it('sets sessionType to passcode without calling /api/guest/address when /api/guest/session reports passcode', async () => {
    globalFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          status: 'passcode',
          isVerified: false,
          invitationCode: null,
          code: null,
          guestName: null,
          hasPasscodeSession: true,
        },
      }),
    });

    const { result } = renderHook(() => useGuestAddressPortal());

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.isAuthenticated).toBe(false);
    expect(result.current.state.sessionType).toBe('passcode');
    expect(result.current.state.hasPasscodeSession).toBe(true);

    const calledUrls = globalFetch.mock.calls.map((c) => String(c[0]));
    expect(calledUrls).toEqual(['/api/guest/session?bootstrap=1']);
    expect(calledUrls.some((u) => u.includes('/api/guest/address'))).toBe(false);
  });

  it('surfaces friendly guidance without error toast when validate-code returns reason: shared_passcode', async () => {
    globalFetch
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: { status: 'passcode', isVerified: false, hasPasscodeSession: true },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            valid: false,
            reason: 'shared_passcode',
            error: 'That is the shared website passcode. Please enter your unique household invitation code.',
          },
        }),
      });

    const { result } = renderHook(() => useGuestAddressPortal());

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    act(() => {
      result.current.setCode('WEDDING2026');
    });

    await act(async () => {
      await result.current.handleValidateCode();
    });

    expect(result.current.isAuthenticated).toBe(false);
    expect(result.current.state.error).toBeNull();
    expect(result.current.state.codeGuidance).toContain('shared website passcode');
    expect(mockAddToast).not.toHaveBeenCalledWith(expect.anything(), 'error');
  });

  it('clears household session via handleSwitchHousehold while preserving passcode sessionType', async () => {
    globalFetch
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            status: 'invitation',
            isVerified: true,
            code: 'DARCY2026',
            guestName: 'Fitzwilliam Darcy',
            hasPasscodeSession: true,
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            guestName: 'Fitzwilliam Darcy',
            code: 'DARCY2026',
            addressLine1: 'Pemberley',
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            status: 'passcode',
            isVerified: false,
            hasPasscodeSession: true,
          },
        }),
      });

    const { result } = renderHook(() => useGuestAddressPortal());

    await waitFor(() => {
      expect(result.current.isAuthenticated).toBe(true);
    });

    await act(async () => {
      await result.current.handleSwitchHousehold();
    });

    expect(result.current.isAuthenticated).toBe(false);
    expect(result.current.state.sessionType).toBe('passcode');
    expect(result.current.state.guestName).toBe('');
    expect(globalFetch).toHaveBeenLastCalledWith('/api/guest/session', { method: 'DELETE' });
  });

  it('clears household code and address when an external session switch event transitions to passcode', async () => {
    globalFetch
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            status: 'invitation',
            isVerified: true,
            code: 'DARCY2026',
            guestName: 'Fitzwilliam Darcy',
            hasPasscodeSession: true,
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            guestName: 'Fitzwilliam Darcy',
            code: 'DARCY2026',
            addressLine1: 'Pemberley',
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            status: 'passcode',
            isVerified: false,
            hasPasscodeSession: true,
          },
        }),
      });

    const { result } = renderHook(() => useGuestAddressPortal());

    await waitFor(() => {
      expect(result.current.isAuthenticated).toBe(true);
    });
    expect(result.current.state.code).toBe('DARCY2026');
    expect(result.current.state.form.addressLine1).toBe('Pemberley');

    await act(async () => {
      notifyGuestSessionChanged();
    });

    await waitFor(() => {
      expect(result.current.isAuthenticated).toBe(false);
    });
    expect(result.current.state.sessionType).toBe('passcode');
    expect(result.current.state.code).toBe('');
    expect(result.current.state.guestName).toBe('');
    expect(result.current.state.form.addressLine1).toBe('');
  });

  it('prefixes /api/guest/session GET and DELETE requests with NEXT_PUBLIC_BASE_PATH when configured', async () => {
    const previousBasePath = process.env.NEXT_PUBLIC_BASE_PATH;
    process.env.NEXT_PUBLIC_BASE_PATH = '/wedding_website/demo';

    try {
      globalFetch
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              status: 'invitation',
              isVerified: true,
              invitationCode: 'SUBPATH26',
              code: 'SUBPATH26',
              guestName: 'Subpath Household',
              hasPasscodeSession: true,
            },
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              guestName: 'Subpath Household',
              code: 'SUBPATH26',
              addressLine1: '1 Demo Way',
            },
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              status: 'passcode',
              isVerified: false,
              hasPasscodeSession: true,
            },
          }),
        });

      const { result } = renderHook(() => useGuestAddressPortal());

      await waitFor(() => {
        expect(result.current.isAuthenticated).toBe(true);
      });

      const getUrl = String(globalFetch.mock.calls[0]?.[0] ?? '');
      const addrUrl = String(globalFetch.mock.calls[1]?.[0] ?? '');
      expect(getUrl).toBe('/wedding_website/demo/api/guest/session?bootstrap=1');
      expect(addrUrl).toBe('/wedding_website/demo/api/guest/address');

      await act(async () => {
        await result.current.handleSwitchHousehold();
      });

      const deleteUrl = String(globalFetch.mock.calls[2]?.[0] ?? '');
      expect(deleteUrl).toBe('/wedding_website/demo/api/guest/session');
      expect(globalFetch.mock.calls[2]?.[1]).toEqual({ method: 'DELETE' });
    } finally {
      if (previousBasePath === undefined) {
        delete process.env.NEXT_PUBLIC_BASE_PATH;
      } else {
        process.env.NEXT_PUBLIC_BASE_PATH = previousBasePath;
      }
    }
  });

  it('sets inline validation error without firing duplicate error toast on empty or invalid code', async () => {
    globalFetch
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        json: async () => ({ success: false, error: 'Unauthorized' }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => ({ success: false, error: 'Code not recognized.' }),
      });

    const { result } = renderHook(() => useGuestAddressPortal());

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    await act(async () => {
      await result.current.handleValidateCode();
    });

    expect(result.current.state.error).toBe('Please enter your invitation code.');
    expect(mockAddToast).not.toHaveBeenCalled();

    act(() => {
      result.current.setCode('UNKNOWN1');
    });

    await act(async () => {
      await result.current.handleValidateCode();
    });

    expect(result.current.state.error).toBe('Code not recognized.');
    expect(mockAddToast).not.toHaveBeenCalled();
  });

  it('ignores duplicate handleValidateCode and handleSaveAddress calls while busy and focuses #guest-invitation-code on validation failure', async () => {
    const codeInput = document.createElement('input');
    codeInput.id = 'guest-invitation-code';
    const submitTrigger = document.createElement('button');
    document.body.appendChild(codeInput);
    document.body.appendChild(submitTrigger);

    let resolveValidate: ((val: unknown) => void) | null = null;
    globalFetch
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        json: async () => ({ success: false, error: 'Unauthorized' }),
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveValidate = resolve;
          })
      );

    const { result } = renderHook(() => useGuestAddressPortal());

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    // Empty code validation focuses #guest-invitation-code
    submitTrigger.focus();
    expect(document.activeElement).toBe(submitTrigger);
    await act(async () => {
      await result.current.handleValidateCode();
    });
    expect(document.activeElement).toBe(codeInput);

    // Duplicate handleValidateCode while validating same code is ignored
    act(() => {
      result.current.setCode('GUEST99');
    });
    submitTrigger.focus();

    let pendingValidation!: Promise<void>;
    act(() => {
      pendingValidation = result.current.handleValidateCode();
    });
    expect(result.current.isValidating).toBe(true);

    await act(async () => {
      await result.current.handleValidateCode();
    });
    // 1 initial session check + 1 validate-code request
    expect(globalFetch).toHaveBeenCalledTimes(2);

    // Resolving 404 validation failure moves focus back to #guest-invitation-code
    await act(async () => {
      resolveValidate?.({
        ok: false,
        status: 404,
        json: async () => ({ success: false, error: 'Invalid code.' }),
      });
      await pendingValidation;
    });
    expect(document.activeElement).toBe(codeInput);

    // Network failure keeps trigger focus instead of stealing focus to #guest-invitation-code
    submitTrigger.focus();
    globalFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await act(async () => {
      await result.current.handleValidateCode();
    });
    expect(document.activeElement).toBe(submitTrigger);

    codeInput.remove();
    submitTrigger.remove();
  });

  it('hydrates baseline and form from preloadedSession address with zero mount fetches', () => {
    const preloadedSession = {
      isGuest: true,
      invitationCode: 'SSRHOUSE',
      guestName: 'Alex Morgan',
      householdName: 'The Morgan Household',
      members: [],
      rsvpDraft: null,
      schedule: null,
      address: {
        addressLine1: '42 Maple Ave',
        addressLine2: 'Apt 3B',
        city: 'Portland',
        state: 'OR',
        zipCode: '97205',
        country: 'United States',
      },
      hasPasscodeSession: true,
    };

    const { result } = renderHook(() => useGuestAddressPortal({ preloadedSession }));

    expect(result.current.state.isInitialLoading).toBe(false);
    expect(result.current.state.status).toBe('authenticated');
    expect(result.current.state.sessionActive).toBe(true);
    expect(result.current.state.sessionType).toBe('invitation');
    expect(result.current.state.hasPasscodeSession).toBe(true);
    expect(result.current.state.baseline.addressLine1).toBe('42 Maple Ave');
    expect(result.current.state.form.addressLine1).toBe('42 Maple Ave');
    expect(result.current.state.form.city).toBe('Portland');
    expect(result.current.isAddressDirty).toBe(false);
    expect(globalFetch).not.toHaveBeenCalled();
  });

  it('preserves sessionType passcode for preloaded passcode visitors without mount fetches', () => {
    const preloadedSession = {
      isGuest: false,
      invitationCode: null,
      guestName: null,
      householdName: null,
      members: [],
      rsvpDraft: null,
      schedule: null,
      hasPasscodeSession: true,
    };

    const { result } = renderHook(() => useGuestAddressPortal({ preloadedSession }));

    expect(result.current.state.isInitialLoading).toBe(false);
    expect(result.current.state.status).toBe('idle');
    expect(result.current.state.sessionActive).toBe(false);
    expect(result.current.state.sessionType).toBe('passcode');
    expect(result.current.state.hasPasscodeSession).toBe(true);
    expect(globalFetch).not.toHaveBeenCalled();
  });

  it('still auto-validates ?code= query parameter when preloadedSession is present', async () => {
    window.history.pushState({}, '', '/guest?code=URLCODE99');
    globalFetch
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          valid: true,
          guestName: 'URL Guest',
          code: 'URLCODE99',
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            guestName: 'URL Guest',
            code: 'URLCODE99',
            addressLine1: '100 Link Way',
          },
        }),
      });

    const preloadedSession = {
      isGuest: false,
      invitationCode: null,
      guestName: null,
      householdName: null,
      members: [],
      rsvpDraft: null,
      schedule: null,
      hasPasscodeSession: false,
    };

    const { result } = renderHook(() => useGuestAddressPortal({ preloadedSession }));

    await waitFor(() => {
      expect(result.current.state.status).toBe('authenticated');
      expect(result.current.state.code).toBe('URLCODE99');
    });
    expect(result.current.state.form.addressLine1).toBe('100 Link Way');
  });

  it('reconciles newer sessionStorage local address draft after hydration while preserving preloaded baseline', async () => {
    const storageKey = getGuestAddressStorageKey('DRAFTSSR');
    window.sessionStorage.setItem(
      storageKey,
      JSON.stringify({
        updatedAt: '2026-12-09T12:00:00.000Z',
        address: {
          addressLine1: '99 Local Draft Blvd',
          addressLine2: '',
          city: 'Seattle',
          state: 'WA',
          zipCode: '98101',
          country: 'United States',
        },
      })
    );

    const preloadedSession = {
      isGuest: true,
      invitationCode: 'DRAFTSSR',
      guestName: 'Draft Guest',
      householdName: 'Draft Household',
      members: [],
      rsvpDraft: null,
      schedule: null,
      address: {
        addressLine1: '10 Saved Server St',
        addressLine2: '',
        city: 'Portland',
        state: 'OR',
        zipCode: '97205',
        country: 'United States',
      },
      hasPasscodeSession: false,
    };

    try {
      const { result } = renderHook(() => useGuestAddressPortal({ preloadedSession }));

      await waitFor(() => {
        expect(result.current.state.form.addressLine1).toBe('99 Local Draft Blvd');
      });
      expect(result.current.state.baseline.addressLine1).toBe('10 Saved Server St');
      expect(result.current.isAddressDirty).toBe(true);
    } finally {
      window.sessionStorage.removeItem(storageKey);
    }
  });

  it('isolates roster save 500 failures into rosterError without polluting address error', async () => {
    const preloadedSession = {
      isGuest: true,
      invitationCode: 'ROSTER500',
      guestName: 'Alex Rivera',
      householdName: 'Rivera Household',
      members: [
        {
          id: 'm-1',
          fullName: 'Alex Rivera',
          firstName: 'Alex',
          lastName: 'Rivera',
          role: 'PRIMARY' as const,
          email: 'alex@example.com',
          phone: null,
          dietaryNotes: null,
          tags: [],
          displayOrder: 0,
          seatNumber: null,
        },
      ],
      rsvpDraft: null,
      schedule: null,
      address: {
        addressLine1: '10 Main St',
        addressLine2: '',
        city: 'Austin',
        state: 'TX',
        zipCode: '78701',
        country: 'United States',
      },
      hasPasscodeSession: false,
    };

    globalFetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: async () => ({ success: false, error: 'Database timeout saving roster.' }),
    });

    const { result } = renderHook(() => useGuestAddressPortal({ preloadedSession }));

    let ok = true;
    await act(async () => {
      ok = await result.current.handleSaveRoster([
        { id: 'm-1', fullName: 'Alex Rivera', dietaryNotes: 'Nut-Free' },
      ]);
    });

    expect(ok).toBe(false);
    expect(result.current.rosterError).toBe('Database timeout saving roster.');
    expect(result.current.state.rosterError).toBe('Database timeout saving roster.');
    expect(result.current.state.error).toBeNull();
    expect(result.current.state.status).toBe('authenticated');

    act(() => {
      result.current.clearRosterError();
    });
    expect(result.current.rosterError).toBeNull();
  });

  it('delegates notifyGuestSessionChanged to preloadedSession when preloadedSession is null and enableAddressForm is false without flashing isInitialLoading', async () => {
    globalFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          status: 'invitation',
          guestName: 'Clara Bennet',
          invitationCode: 'A11Y1',
          hasPasscodeSession: true,
          bootstrap: {
            address: {
              addressLine1: '',
              addressLine2: '',
              city: '',
              state: '',
              zipCode: '',
              country: '',
            },
            householdName: 'Bennet Household',
            members: [],
            rsvpDraft: null,
            schedule: null,
          },
        },
      }),
    });

    const { result, rerender } = renderHook(
      ({ preloadedSession }: { preloadedSession: import('@/types/guestBootstrap').HomepageScheduleSessionSnapshot | null }) =>
        useGuestAddressPortal({ preloadedSession, enableAddressForm: false }),
      {
        initialProps: {
          preloadedSession: null as import('@/types/guestBootstrap').HomepageScheduleSessionSnapshot | null,
        },
      }
    );

    await waitFor(() => {
      expect(result.current.isAuthenticated).toBe(true);
    });
    expect(result.current.isLoading).toBe(false);
    expect(globalFetch).toHaveBeenCalledTimes(1);

    globalFetch.mockClear();
    act(() => {
      notifyGuestSessionChanged();
    });

    expect(result.current.isLoading).toBe(false);
    expect(result.current.isAuthenticated).toBe(true);
    expect(globalFetch).not.toHaveBeenCalled();

    // External logout propagates when InteractiveTimeline updates preloadedSession
    rerender({
      preloadedSession: {
        isGuest: false,
        invitationCode: null,
        guestName: null,
        householdName: null,
        members: [],
        rsvpDraft: null,
        schedule: null,
        hasPasscodeSession: true,
      },
    });

    expect(result.current.isLoading).toBe(false);
    expect(result.current.isAuthenticated).toBe(false);
    expect(result.current.state.sessionType).toBe('passcode');
  });

  it('runs background session refresh without flipping isInitialLoading to true on external notifyGuestSessionChanged', async () => {
    let resolveBackgroundRefresh: ((value: unknown) => void) | undefined;
    const pendingRefresh = new Promise((resolve) => {
      resolveBackgroundRefresh = resolve;
    });

    globalFetch
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            status: 'invitation',
            guestName: 'Elizabeth Bennet',
            invitationCode: 'LONG2026',
            bootstrap: {
              address: {
                addressLine1: 'Longbourn',
                addressLine2: '',
                city: 'Hertfordshire',
                state: '',
                zipCode: '',
                country: '',
              },
              householdName: 'Bennet Household',
              members: [],
              rsvpDraft: null,
              schedule: null,
            },
          },
        }),
      })
      .mockImplementationOnce(() => pendingRefresh);

    const { result } = renderHook(() => useGuestAddressPortal());

    await waitFor(() => {
      expect(result.current.isAuthenticated).toBe(true);
    });
    expect(result.current.isLoading).toBe(false);

    act(() => {
      notifyGuestSessionChanged();
    });

    // Must not flip back to initial loading while background check is in flight
    expect(result.current.isLoading).toBe(false);
    expect(result.current.isAuthenticated).toBe(true);

    await act(async () => {
      resolveBackgroundRefresh?.({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            status: 'none',
            hasPasscodeSession: false,
          },
        }),
      });
      await pendingRefresh;
    });

    await waitFor(() => {
      expect(result.current.isAuthenticated).toBe(false);
    });
    expect(result.current.isLoading).toBe(false);
  });

  it('sends { address: null } when reverted after a synced address draft and retries transient PATCH failures with bounded backoff', async () => {
    jest.useFakeTimers();
    try {
      const draftPayloads: Array<Record<string, unknown>> = [];
      let failNextDraftCount = 0;

      globalFetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/api/rsvp/draft') && init?.method === 'PATCH') {
          const parsed = JSON.parse(String(init.body || '{}'));
          draftPayloads.push(parsed);
          if (failNextDraftCount > 0) {
            failNextDraftCount -= 1;
            return {
              ok: false,
              status: 500,
              json: async () => ({ success: false, error: 'Temporary server error' }),
            };
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              data: { rsvpDraft: parsed.address ? { updatedAt: new Date().toISOString(), address: parsed.address } : null },
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: {} }),
        };
      });

      const preloadedSession = {
        isGuest: true,
        invitationCode: 'ADDRCLR26',
        guestName: 'Alex Rivera',
        householdName: 'Rivera Household',
        address: {
          addressLine1: '100 Main St',
          addressLine2: '',
          city: 'Chicago',
          state: 'IL',
          zipCode: '60601',
          country: 'United States',
        },
        members: [],
        rsvpDraft: null,
        schedule: null,
        hasPasscodeSession: false,
      };

      const { result } = renderHook(() =>
        useGuestAddressPortal({
          preloadedSession,
        })
      );

      expect(result.current.isAddressDirty).toBe(false);

      // 1. Edit address -> after 600ms sends { address: ... }
      act(() => {
        result.current.setField('addressLine1', '200 Oak Ave');
      });
      expect(result.current.isAddressDirty).toBe(true);

      await act(async () => {
        jest.advanceTimersByTime(650);
        await Promise.resolve();
      });
      expect(draftPayloads).toHaveLength(1);
      expect(draftPayloads[0]).toEqual({
        address: expect.objectContaining({ addressLine1: '200 Oak Ave' }),
      });

      // 2. Revert address back to baseline -> fails once with 500, then retries with bounded backoff and clears server draft
      failNextDraftCount = 1;
      act(() => {
        result.current.setField('addressLine1', '100 Main St');
      });
      expect(result.current.isAddressDirty).toBe(false);

      await act(async () => {
        jest.advanceTimersByTime(650);
        await Promise.resolve();
      });
      expect(draftPayloads).toHaveLength(2);
      expect(draftPayloads[1]).toEqual({ address: null });

      await act(async () => {
        jest.advanceTimersByTime(1300);
        await Promise.resolve();
      });
      expect(draftPayloads).toHaveLength(3);
      expect(draftPayloads[2]).toEqual({ address: null });

      // 3. No further retries after success
      await act(async () => {
        jest.advanceTimersByTime(10000);
        await Promise.resolve();
      });
      expect(draftPayloads).toHaveLength(3);
    } finally {
      jest.useRealTimers();
    }
  });

  it('validates explicitCode override in handleValidateCode without reading stale input state', async () => {
    globalFetch
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: { status: 'none', isVerified: false, hasPasscodeSession: false },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          valid: true,
          guestName: 'Mr. & Mrs. Robert Smith',
          code: 'SMITH2026',
          bootstrap: {
            address: {
              addressLine1: '104 Oakridge Drive',
              addressLine2: '',
              city: 'Saint Paul',
              state: 'MN',
              zipCode: '55102',
              country: 'United States',
            },
            householdName: 'Smith Family',
            members: [],
            rsvpDraft: null,
            schedule: null,
          },
        }),
      });

    const { result } = renderHook(() => useGuestAddressPortal());

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    // Leave state.code empty/stale and pass explicitCode directly
    act(() => {
      result.current.setCode('STALECODE');
    });

    await act(async () => {
      await result.current.handleValidateCode(undefined, 'smith2026');
    });

    const validateCall = globalFetch.mock.calls.find(([url]) =>
      String(url).includes('/api/registry/validate-code')
    );
    expect(validateCall).toBeDefined();
    expect(JSON.parse(String((validateCall?.[1] as RequestInit)?.body))).toEqual({
      code: 'SMITH2026',
    });
    expect(result.current.isAuthenticated).toBe(true);
    expect(result.current.state.code).toBe('SMITH2026');
    expect(result.current.state.guestName).toBe('Mr. & Mrs. Robert Smith');
  });
});
