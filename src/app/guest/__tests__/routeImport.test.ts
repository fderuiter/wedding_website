/**
 * @jest-environment node
 */

import GuestAddressPage, { metadata } from '../page';
import GuestPortalClient from '../GuestPortalClient';

describe('Guest route module import (src/app/guest/page.tsx)', () => {
  const originalStaticExport = process.env.NEXT_PUBLIC_STATIC_EXPORT;

  afterEach(() => {
    if (originalStaticExport === undefined) {
      delete process.env.NEXT_PUBLIC_STATIC_EXPORT;
    } else {
      process.env.NEXT_PUBLIC_STATIC_EXPORT = originalStaticExport;
    }
  });

  it('imports the server route module without circular dependency initialization errors', () => {
    expect(typeof GuestAddressPage).toBe('function');
    expect(metadata).toBeDefined();
    expect(metadata.title).toContain('Guest RSVP & Address Portal');
  });

  it('renders GuestPortalClient cleanly in static export mode', async () => {
    process.env.NEXT_PUBLIC_STATIC_EXPORT = 'true';
    const element = await GuestAddressPage();
    expect(element.type).toBe(GuestPortalClient);
  });
});
