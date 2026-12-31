import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import pg from 'pg';
import {
  generateAdminCookieValue,
  generateGuestInviteSessionCookieValue,
  seedGuestAuthCookies,
} from './helpers/auth';

const CAPTURE_SCREENSHOTS = process.env.CAPTURE_PR_SCREENSHOTS === '1';
const E2E_DATABASE_URL =
  process.env.DATABASE_URL || 'postgresql://wedding:wedding123@localhost:5432/wedding_test?schema=public';

async function withPgClient<T>(fn: (_client: pg.Client) => Promise<T>): Promise<T> {
  const cleanUrl = E2E_DATABASE_URL.replace(/\?schema=[^&]+$/, '');
  const client = new pg.Client({ connectionString: cleanUrl });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

async function expectAxeClean(page: import('@playwright/test').Page, contextLabel: string) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .options({
      rules: {
        'label-content-name-mismatch': { enabled: true },
      },
    })
    .analyze();

  expect(
    results.violations,
    `Expected 0 axe violations on ${contextLabel}, found: ${JSON.stringify(results.violations, null, 2)}`
  ).toEqual([]);
}

test.describe('Focus Handoff & Semantic Accessibility Primitives', { tag: ['@a11y'] }, () => {
  let savedConfigRow: {
    emailProvider: string | null;
    smtpHost: string | null;
    smtpPort: number | null;
    smtpUser: string | null;
    showAddToCalendar: boolean | null;
    modules: unknown;
  } | null = null;

  test.beforeAll(async ({ request }) => {
    const adminCookie = generateAdminCookieValue();
    const headers = { Cookie: `admin_auth=${adminCookie}` };

    await withPgClient(async (client) => {
      const existing = await client.query(
        'SELECT "emailProvider", "smtpHost", "smtpPort", "smtpUser", "showAddToCalendar", "modules" FROM "AppConfig" WHERE "id" = $1',
        ['global']
      );
      if (existing.rows[0]) {
        savedConfigRow = existing.rows[0];
      }
      await client.query(
        `UPDATE "AppConfig"
         SET "emailProvider" = 'smtp',
             "smtpHost" = 'smtp.example.com',
             "smtpPort" = 587,
             "smtpUser" = NULL,
             "showAddToCalendar" = true,
             "modules" = COALESCE("modules"::jsonb, '{}'::jsonb) || '{"attractions": true, "addToCalendar": true}'::jsonb
         WHERE "id" = $1`,
        ['global']
      );
    });

    const res = await request.post('/api/admin/sample-data', {
      headers,
      data: {
        archetype: 'classic',
      },
    });
    expect(res.ok()).toBe(true);
  });

  test.afterAll(async ({ request }) => {
    const adminCookie = generateAdminCookieValue();
    const headers = { Cookie: `admin_auth=${adminCookie}` };
    await request.delete('/api/admin/sample-data', { headers });
    if (savedConfigRow) {
      await withPgClient(async (client) => {
        await client.query(
          `UPDATE "AppConfig"
           SET "emailProvider" = $2,
               "smtpHost" = $3,
               "smtpPort" = $4,
               "smtpUser" = $5,
               "showAddToCalendar" = $6,
               "modules" = $7
           WHERE "id" = $1`,
          [
            'global',
            savedConfigRow?.emailProvider ?? 'smtp',
            savedConfigRow?.smtpHost ?? null,
            savedConfigRow?.smtpPort ?? 587,
            savedConfigRow?.smtpUser ?? null,
            savedConfigRow?.showAddToCalendar ?? true,
            savedConfigRow?.modules ? JSON.stringify(savedConfigRow.modules) : null,
          ]
        );
      });
    }
  });

  test('verifies GuestSignInLinkRecovery focus handoff & lookup modes on /guest/login and GuestHelpModal single-scroll reflow at 320x256', async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    const page = await context.newPage();

    try {
      // 1. /guest/login #guest-help-drawer recovery focus handoff & mode toggle
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto('/guest/login', { waitUntil: 'domcontentloaded' });

      const helpTrigger = page.getByRole('button', { name: /Need help finding your code/i });
      await helpTrigger.click();

      const drawer = page.locator('#guest-help-drawer');
      await expect(drawer).toBeVisible();

      const emailModeBtn = drawer.getByTestId('recovery-mode-email');
      const nameModeBtn = drawer.getByTestId('recovery-mode-name');
      const recoveryInput = drawer.getByTestId('guest-recovery-identifier-input');
      const sendBtn = drawer.getByRole('button', { name: /Send Sign-In Link/i });

      await expect(emailModeBtn).toHaveAttribute('aria-pressed', 'true');
      await expect(recoveryInput).toHaveAttribute('type', 'email');
      await expect(recoveryInput).toHaveAttribute('autocomplete', 'email');

      // Client validation error keeps focus on inputRef
      await sendBtn.focus();
      await sendBtn.click();
      await expect(recoveryInput).toBeFocused();

      // HTTP 429 error keeps focus on inputRef
      let mockStatus = 429;
      await page.route('**/api/guest/recover', async (route) => {
        if (mockStatus === 429) {
          await route.fulfill({
            status: 429,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'Too many attempts. Please wait a moment.' }),
          });
          return;
        }
        if (mockStatus === 500) {
          await route.fulfill({
            status: 500,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'Temporary server error.' }),
          });
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true }),
        });
      });

      await recoveryInput.fill('guest@example.com');
      await sendBtn.focus();
      await sendBtn.click();
      await expect(drawer.getByText(/Too many attempts/i)).toBeVisible();
      await expect(recoveryInput).toBeFocused();

      // HTTP 500 error keeps focus on inputRef
      mockStatus = 500;
      await sendBtn.focus();
      await sendBtn.click();
      await expect(drawer.getByText(/Temporary server error/i)).toBeVisible();
      await expect(recoveryInput).toBeFocused();

      // Toggle to Full Guest Name mode -> type="text", autoComplete="name"
      await nameModeBtn.click();
      await expect(nameModeBtn).toHaveAttribute('aria-pressed', 'true');
      await expect(recoveryInput).toHaveAttribute('type', 'text');
      await expect(recoveryInput).toHaveAttribute('autocomplete', 'name');

      // Successful submit moves focus to reset button (NOT Close help drawer or document.body)
      mockStatus = 200;
      await recoveryInput.fill('Eleanor Vance');
      await sendBtn.focus();
      await sendBtn.click();

      const resetBtn = drawer.getByRole('button', { name: /Try another email or guest name/i });
      await expect(resetBtn).toBeVisible();
      await expect(resetBtn).toBeFocused();
      await expectAxeClean(page, '/guest/login help drawer confirmation');

      // Reset returns focus to remounted inputRef
      await resetBtn.click();
      await expect(drawer.getByTestId('guest-recovery-identifier-input')).toBeFocused();
      await page.unroute('**/api/guest/recover');

      // 2. /guest GuestHelpModal desktop + 320x256 single-scroll reflow
      await seedGuestAuthCookies(context);
      await page.setViewportSize({ width: 1280, height: 1040 });
      await page.goto('/guest', { waitUntil: 'domcontentloaded' });

      const needHelpBtn = page.getByRole('button', { name: /Need Help/i }).first();
      await needHelpBtn.click();

      const helpDialog = page.getByRole('dialog', { name: /Guest Help & Support/i });
      await expect(helpDialog).toBeVisible();
      await helpDialog.getByTestId('guest-recovery-identifier-input').focus();
      await expectAxeClean(page, '/guest GuestHelpModal desktop');

      if (CAPTURE_SCREENSHOTS) {
        await helpDialog.evaluate((dialogEl) => {
          const region = dialogEl.querySelector<HTMLElement>('[data-scroll-region]');
          if (region) region.scrollTop = 0;
        });
        await page.screenshot({
          path: '/tmp/guest-help-modal-recovery-modes.png',
        });
      }

      // Resize to 320x256 WCAG 1.4.10 reflow viewport with all 4 tabs present
      await page.setViewportSize({ width: 320, height: 256 });
      await helpDialog.evaluate((dialogEl) => {
        const region = dialogEl.querySelector<HTMLElement>('[data-scroll-region]');
        if (region) region.scrollTop = 0;
      });
      const tabs = helpDialog.getByRole('tab');
      expect(await tabs.count()).toBe(4);

      const scrollMetrics = await helpDialog.evaluate((dialogEl) => {
        const scrollRegions = dialogEl.querySelectorAll('[data-scroll-region]');
        const overflowPanes = Array.from(dialogEl.querySelectorAll<HTMLElement>('*')).filter(
          (el) => {
            if (el.hasAttribute('data-scroll-region')) return false;
            const overflowY = window.getComputedStyle(el).overflowY;
            return overflowY === 'auto' || overflowY === 'scroll';
          }
        );
        const outerRegion = scrollRegions[0] as HTMLElement | undefined;
        return {
          scrollRegionCount: scrollRegions.length,
          nestedOverflowPaneCount: overflowPanes.length,
          outerClientHeight: outerRegion?.clientHeight ?? 0,
          outerScrollHeight: outerRegion?.scrollHeight ?? 0,
          horizontalOverflow:
            document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
        };
      });

      expect(scrollMetrics.scrollRegionCount).toBe(1);
      expect(scrollMetrics.nestedOverflowPaneCount).toBe(0);
      expect(scrollMetrics.outerClientHeight).toBeGreaterThan(150);
      expect(scrollMetrics.outerScrollHeight).toBeGreaterThan(scrollMetrics.outerClientHeight);
      expect(scrollMetrics.horizontalOverflow).toBe(false);
      await expectAxeClean(page, '/guest GuestHelpModal at 320x256');

      if (CAPTURE_SCREENSHOTS) {
        await page.screenshot({
          path: '/tmp/guest-help-modal-320x256-reflow.png',
        });
      }
    } finally {
      await context.close();
    }
  });

  test('verifies HouseholdRsvpWorkspace party rail, read-only /#schedule + Respond to Events drawer focus restoration, and Switch Household focus handoff & polite status', async ({
    browser,
    request,
  }) => {
    test.setTimeout(120_000);
    const adminCookie = generateAdminCookieValue();

    // Create a dedicated multi-member household invitation code for deterministic roster & RSVP testing
    const runId = Date.now().toString(36).toUpperCase().slice(-4);
    const inviteCode = `A11Y${runId}`;
    const createInviteRes = await request.post('/api/admin/invitation-codes', {
      headers: { Cookie: `admin_auth=${adminCookie}` },
      data: {
        code: inviteCode,
        guestName: 'Clara & Thomas Bennet',
        householdName: 'The Bennet Household',
        email: 'clara.bennet@example.com',
        members: [
          {
            fullName: 'Clara Bennet',
            firstName: 'Clara',
            lastName: 'Bennet',
            role: 'PRIMARY',
            email: 'clara.bennet@example.com',
            dietaryNotes: 'Vegetarian',
          },
          {
            fullName: 'Thomas Bennet',
            firstName: 'Thomas',
            lastName: 'Bennet',
            role: 'PARTNER',
            email: 'thomas.bennet@example.com',
            dietaryNotes: '',
          },
        ],
      },
    });
    expect(createInviteRes.ok()).toBe(true);
    const createdInvitePayload = await createInviteRes.json();
    const createdInvite = createdInvitePayload.data ?? createdInvitePayload;

    const context = await browser.newContext({ reducedMotion: 'reduce' });
    await seedGuestAuthCookies(context);
    const inviteSessionToken = generateGuestInviteSessionCookieValue(
      inviteCode,
      'Clara & Thomas Bennet'
    );
    await context.addCookies([
      {
        name: 'guest_invite_session',
        value: inviteSessionToken,
        url: 'http://localhost:3000',
      },
      {
        name: 'guest_invite_session',
        value: inviteSessionToken,
        url: 'http://127.0.0.1:3000',
      },
    ]);

    const page = await context.newPage();

    try {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto('/guest', { waitUntil: 'domcontentloaded' });

      // 1. Unified HouseholdRsvpWorkspace party rail & Save Party Details focus handoff
      const partyRail = page.getByTestId('household-party-rail');
      await expect(partyRail).toBeVisible();

      const firstDietaryInput = partyRail.locator('input[id^="party-dietary-"]').first();
      await expect(firstDietaryInput).toBeVisible();
      await firstDietaryInput.fill('Vegetarian, Nut-Free');

      const saveRosterBtn = page.getByTestId('save-party-roster-button');
      await expect(saveRosterBtn).toBeVisible();
      await saveRosterBtn.focus();
      await saveRosterBtn.click();

      await expect(saveRosterBtn).toHaveCount(0);
      await expect(firstDietaryInput).toBeFocused();
      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);

      await expectAxeClean(page, '/guest unified HouseholdRsvpWorkspace');

      // 2. Home /#schedule read-only timeline, unique Add to Calendar accessible names, & Respond to Events drawer focus restoration
      await page.goto('/', { waitUntil: 'domcontentloaded' });
      const respondBtn = page.getByTestId('schedule-respond-to-events-button');
      await expect(respondBtn).toBeVisible();

      const calendarLabels = await page
        .locator('button[aria-label^="Add to Calendar: "]')
        .evaluateAll((els) => els.map((el) => el.getAttribute('aria-label') || ''));
      expect(calendarLabels.length).toBeGreaterThan(1);
      expect(new Set(calendarLabels).size).toBe(calendarLabels.length);

      await expectAxeClean(page, '/ homepage with read-only schedule timeline');

      await respondBtn.focus();
      await respondBtn.click();

      const drawerDialog = page.getByRole('dialog', { name: 'Household Event RSVPs' });
      await expect(drawerDialog).toBeVisible();
      await expect(drawerDialog.getByTestId('household-rsvp-workspace')).toBeVisible();

      if (CAPTURE_SCREENSHOTS) {
        await page.screenshot({
          path: '/tmp/schedule-household-rsvp-row-headers.png',
        });
      }

      // Toggle all attendee statuses in the drawer workspace to Declined and submit all RSVPs cleanly
      const declineRadios = drawerDialog.getByRole('radio', { name: 'Declined' });
      const declineCount = await declineRadios.count();
      expect(declineCount).toBeGreaterThan(0);
      for (let i = 0; i < declineCount; i += 1) {
        await declineRadios.nth(i).click();
      }

      const submitAllBtn = drawerDialog.getByTestId('rsvp-workspace-submit-all');
      await expect(submitAllBtn).toBeVisible();
      await submitAllBtn.focus();
      await submitAllBtn.click();

      await expect(drawerDialog.getByTestId('rsvp-workspace-success-banner')).toBeVisible();
      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);

      // Escape closes the clean drawer and restores focus to Respond to Events trigger
      await page.keyboard.press('Escape');
      await expect(drawerDialog).toHaveCount(0);
      await expect(respondBtn).toBeFocused();

      // 3. Navbar Switch Household on /schedule -> polite status + focus inside header (Guest Portal link)
      const navbarSwitchBtn = page.getByTestId('navbar-switch-household-button');
      await expect(navbarSwitchBtn).toBeVisible();
      await navbarSwitchBtn.focus();
      await navbarSwitchBtn.click();

      await expect(navbarSwitchBtn).toHaveCount(0);
      await expect(
        page.locator('[role="status"]').filter({ hasText: /Switched out of household/i }).first()
      ).toBeAttached();
      const focusedInsideHeader = await page.evaluate(() => {
        const header = document.querySelector('header[aria-label="Site header"]');
        return Boolean(
          document.activeElement &&
            document.activeElement !== document.body &&
            header?.contains(document.activeElement)
        );
      });
      expect(focusedInsideHeader).toBe(true);

      // 4. GuestPortalClient Switch Household on /guest -> polite status + focus on default lookup input (#guest-full-name-input)
      // Step 3's Switch Household (DELETE /api/guest/session) incremented InvitationCode.sessionVersion from 1 to 2,
      // revoking the initial sv: 1 cookie; mint a fresh sv: 2 token to re-enter the household portal.
      const reauthenticatedInviteSessionToken = generateGuestInviteSessionCookieValue(
        inviteCode,
        'Clara & Thomas Bennet',
        { sv: 2 }
      );
      await context.addCookies([
        {
          name: 'guest_invite_session',
          value: reauthenticatedInviteSessionToken,
          url: 'http://localhost:3000',
        },
        {
          name: 'guest_invite_session',
          value: reauthenticatedInviteSessionToken,
          url: 'http://127.0.0.1:3000',
        },
      ]);
      await page.goto('/guest', { waitUntil: 'domcontentloaded' });
      const portalSwitchBtn = page
        .locator('main')
        .getByRole('button', { name: /Switch Household/i });
      await expect(portalSwitchBtn).toBeVisible();
      await portalSwitchBtn.focus();
      await portalSwitchBtn.click();

      const fullNameInput = page.locator('#guest-full-name-input');
      await expect(fullNameInput).toBeVisible();
      await expect(fullNameInput).toBeFocused();

      const enterInviteCodeTab = page.getByRole('tab', { name: /Enter Invite Code/i });
      await expect(enterInviteCodeTab).toBeVisible();
      await enterInviteCodeTab.click();
      await expect(page.locator('#guest-invitation-code')).toBeVisible();
    } finally {
      await context.close();
      if (createdInvite?.id) {
        await request.delete(`/api/admin/invitation-codes/${createdInvite.id}`, {
          headers: { Cookie: `admin_auth=${adminCookie}` },
        });
      }
    }
  });

  test('verifies /guest/collect focus handoff & polite status and /things-to-do semantic <article> cards, contextual links, and live statuses', async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const context = await browser.newContext({
      reducedMotion: 'reduce',
      permissions: ['clipboard-read', 'clipboard-write'],
    });
    await seedGuestAuthCookies(context);
    const page = await context.newPage();

    try {
      // 1. /guest/collect focus handoff + LiveStatusRegion
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto('/guest/collect', { waitUntil: 'domcontentloaded' });

      const collectStatus = page.getByTestId('address-collect-status');
      await expect(collectStatus).toHaveAttribute('role', 'status');

      const addPartnerBtn = page.getByTestId('collect-add-partner-button');
      await addPartnerBtn.focus();
      await addPartnerBtn.click();
      await expect(page.locator('#partner-fullName')).toBeFocused();
      await expect(collectStatus).toContainText(/partner or spouse section added/i);

      await page.getByRole('button', { name: /Remove Partner/i }).click();
      await expect(page.getByTestId('collect-add-partner-button')).toBeFocused();

      const addChildBtn = page.getByTestId('collect-add-child-button');
      await addChildBtn.focus();
      await addChildBtn.click();
      await expect(page.getByLabel('Child #1 Full Name')).toBeFocused();

      await page.getByRole('button', { name: 'Remove Child #1' }).click();
      await expect(page.getByTestId('collect-add-child-button')).toBeFocused();

      // Mock POST /api/guest/address/public so test leaves zero non-sample guest records behind
      await page.route('**/api/guest/address/public', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            message: 'Address submitted successfully.',
          }),
        });
      });

      await page.locator('input[name="guestName"]').fill('Oliver & Maya Sterling');
      await page.locator('input[name="addressLine1"]').fill('42 Crescent Gardens');
      await page.locator('input[name="city"]').fill('Napa');
      await page.locator('input[name="state"]').fill('CA');
      await page.locator('input[name="zipCode"]').fill('94559');
      await page.getByRole('button', { name: /Submit Address/i }).click();

      const submitAnotherBtn = page.getByRole('button', { name: /Submit Another Address/i });
      await expect(submitAnotherBtn).toBeVisible();
      await expect(submitAnotherBtn).toBeFocused();
      await expect(collectStatus).toContainText(/Mailing address submitted successfully/i);

      await submitAnotherBtn.click();
      await expect(page.locator('input[name="guestName"]')).toBeFocused();
      await expect(collectStatus).toContainText(/Mailing address form reset/i);
      await page.unroute('**/api/guest/address/public');

      // 2. /things-to-do <article> cards, contextual links, filter count status, and promo code copy status
      await page.goto('/things-to-do', { waitUntil: 'domcontentloaded' });

      const cards = page.locator('main article');
      await expect(cards.first()).toBeVisible();
      expect(await cards.count()).toBeGreaterThan(1);

      // Verify external links expose unique attraction-contextualized accessible names
      const externalLinkNames = await page
        .locator('main article a[target="_blank"]')
        .evaluateAll((anchors) =>
          anchors.map((a) => (a.textContent || '').replace(/\s+/g, ' ').trim())
        );
      expect(externalLinkNames.length).toBeGreaterThan(1);
      expect(new Set(externalLinkNames).size).toBe(externalLinkNames.length);
      for (const linkText of externalLinkNames) {
        expect(linkText).toMatch(
          /^(Book Hotel Block|Check Standard Rates \(Block Expired\)|Website|Directions) for .+ \(opens in a new tab\)$/
        );
      }

      // Category filter announces count via LiveStatusRegion
      const categoryCheckboxes = page.locator(
        '[role="group"][aria-label*="Filter"] [role="checkbox"], [role="group"][aria-label*="Filter"] input[type="checkbox"]'
      );
      if ((await categoryCheckboxes.count()) > 0) {
        await categoryCheckboxes.first().click();
        const filterStatus = page.getByTestId('things-to-do-filter-status');
        await expect(filterStatus).toHaveAttribute('role', 'status');
        await expect(filterStatus).toContainText(/Showing \d+ attraction/i);
        await categoryCheckboxes.first().click();
      }

      // Copy promo code announces polite status
      const copyBtn = page.getByRole('button', { name: /^Copy Code/ }).first();
      await expect(copyBtn).toBeVisible();
      await copyBtn.click();
      await expect(
        page
          .locator('main article [role="status"]')
          .filter({ hasText: /Promo code .+ copied to clipboard/i })
          .first()
      ).toBeAttached();

      await expectAxeClean(page, '/things-to-do semantic attraction cards');

      if (CAPTURE_SCREENSHOTS) {
        await page.setViewportSize({ width: 1440, height: 1080 });
        await copyBtn.evaluate((el) => {
          const card = el.closest('article');
          card?.scrollIntoView({ block: 'center' });
        });
        await page.screenshot({
          path: '/tmp/things-to-do-semantic-cards.png',
        });
      }
    } finally {
      await context.close();
    }
  });
});
