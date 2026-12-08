import { dispatchDemoApiRequest } from '../demoApiHandler';
import {
  mutateActiveDataset,
  resetDemoState,
  setDemoGuestSession,
  setDemoPersona,
  setDemoRuntimeActive,
  updateDemoConfigOverrides,
} from '../demoStore';

describe('demo runtime guest session and auth routes', () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetDemoState();
    setDemoRuntimeActive(true);
  });

  afterEach(() => {
    setDemoRuntimeActive(false);
    resetDemoState();
    window.localStorage.clear();
  });

  it('enforces PASSCODE_AND_NAME gating, matches accented/hyphenated names, and preserves hasPasscodeSession on DELETE /api/guest/session', async () => {
    setDemoPersona('guest');
    setDemoGuestSession(null);
    updateDemoConfigOverrides({ rsvpAccessMode: 'PASSCODE_AND_NAME' });
    mutateActiveDataset((current) => ({
      ...current,
      guests: [
        ...current.guests,
        {
          ...current.guests[0]!,
          id: 'demo-accent-1',
          code: 'GARCIA2026',
          guestName: 'José García',
          householdName: 'García Household',
          email: 'jose@example.org',
        },
        {
          ...current.guests[0]!,
          id: 'demo-hyphen-1',
          code: 'AMSMITH2026',
          guestName: 'Anne-Marie Smith',
          householdName: 'Smith Household',
          email: 'anne-marie@example.org',
        },
      ],
    }));

    // Unauthenticated lookup returns 401 under PASSCODE_AND_NAME
    const unauthRes = await dispatchDemoApiRequest('http://localhost/api/guest/name-lookup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'Jose Garcia' }),
    });
    expect(unauthRes?.status).toBe(401);

    // Sign in with shared passcode
    const loginRes = await dispatchDemoApiRequest('http://localhost/api/guest/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'WEDDING2026' }),
    });
    expect(loginRes?.status).toBe(200);

    // Accented name lookup succeeds
    const accentRes = await dispatchDemoApiRequest('http://localhost/api/guest/name-lookup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'Jose Garcia' }),
    });
    expect(accentRes?.status).toBe(200);
    const accentJson = await accentRes!.json();
    expect(accentJson.code).toBe('GARCIA2026');

    // DELETE /api/guest/session preserves hasPasscodeSession
    const deleteRes = await dispatchDemoApiRequest('http://localhost/api/guest/session', {
      method: 'DELETE',
    });
    expect(deleteRes?.status).toBe(200);
    const deleteJson = await deleteRes!.json();
    expect(deleteJson.status).toBe('passcode');
    expect(deleteJson.hasPasscodeSession).toBe(true);

    // Hyphenated name lookup succeeds under retained passcode session
    const hyphenRes = await dispatchDemoApiRequest('http://localhost/api/guest/name-lookup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'Anne Marie Smith' }),
    });
    expect(hyphenRes?.status).toBe(200);
    const hyphenJson = await hyphenRes!.json();
    expect(hyphenJson.code).toBe('AMSMITH2026');
  });
});
