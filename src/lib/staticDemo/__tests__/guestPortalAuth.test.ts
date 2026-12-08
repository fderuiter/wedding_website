/**
 * @jest-environment node
 */

import { createStaticDemoRouter } from '../router';
import { createDemoStore } from '../store';

describe('Static Demo Guest Portal Auth & Name Lookup', () => {
  it('enforces PASSCODE_AND_NAME gating, matches accented/hyphenated names, and retains passcode session on DELETE /api/guest/session', async () => {
    const store = createDemoStore({ storage: null, initialArchetype: 'classic' });
    store.mutate((draft) => {
      draft.isAdminAuthenticated = false;
      draft.guestSession = null;
      if (draft.appConfig[0]) {
        draft.appConfig[0].rsvpAccessMode = 'PASSCODE_AND_NAME';
      }
      const nowIso = new Date().toISOString();
      draft.invitationCode.push(
        {
          ...draft.invitationCode[0]!,
          id: 'inv-accent-demo',
          code: 'GARCIA2026',
          guestName: 'José García',
          householdName: 'García Household',
          email: 'jose@example.org',
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        {
          ...draft.invitationCode[0]!,
          id: 'inv-hyphen-demo',
          code: 'AMSMITH2026',
          guestName: 'Anne-Marie Smith',
          householdName: 'Smith Household',
          email: 'anne-marie@example.org',
          createdAt: nowIso,
          updatedAt: nowIso,
        }
      );
    });
    const router = createStaticDemoRouter({ store, mode: 'browser' });

    // Unauthenticated name lookup is rejected with 401 under PASSCODE_AND_NAME
    const unauthRes = await router('http://localhost:3000/api/guest/name-lookup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'Jose Garcia' }),
    });
    expect(unauthRes?.status).toBe(401);

    // Sign in with shared passcode
    const loginRes = await router('http://localhost:3000/api/guest/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'WEDDING2026' }),
    });
    expect(loginRes?.status).toBe(200);

    // Accented name lookup succeeds
    const accentRes = await router('http://localhost:3000/api/guest/name-lookup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'Jose Garcia' }),
    });
    expect(accentRes?.status).toBe(200);
    const accentJson = await accentRes!.json();
    expect(accentJson.code).toBe('GARCIA2026');

    // DELETE /api/guest/session downgrades back to passcode session instead of clearing to null
    const deleteRes = await router('http://localhost:3000/api/guest/session', {
      method: 'DELETE',
    });
    expect(deleteRes?.status).toBe(200);
    const deleteJson = await deleteRes!.json();
    expect(deleteJson.data.status).toBe('passcode');
    expect(deleteJson.data.hasPasscodeSession).toBe(true);

    // Subsequent hyphenated name lookup still succeeds under retained passcode session
    const hyphenRes = await router('http://localhost:3000/api/guest/name-lookup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'Anne Marie Smith' }),
    });
    expect(hyphenRes?.status).toBe(200);
    const hyphenJson = await hyphenRes!.json();
    expect(hyphenJson.code).toBe('AMSMITH2026');
  });
});
