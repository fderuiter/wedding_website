import { GET } from '../route';
import { NextRequest } from 'next/server';
import { getGuestInviteSession } from '@/core/auth/guestInviteSession';
import { subEventService } from '@/features/sub-events';
import { getAppConfig } from '@/lib/config';
import { ApiError } from '@/utils/ApiError';

jest.mock('@/core/auth/guestInviteSession');
jest.mock('@/features/sub-events/service');
jest.mock('@/lib/config');

describe('GET /api/schedule/[id]/ics Route', () => {
  const mockGetGuestInviteSession = getGuestInviteSession as jest.MockedFunction<typeof getGuestInviteSession>;
  const mockGetSubEventByIdForGuest = subEventService.getSubEventByIdForGuest as jest.MockedFunction<typeof subEventService.getSubEventByIdForGuest>;
  const mockGetAppConfig = getAppConfig as jest.MockedFunction<typeof getAppConfig>;

  beforeEach(() => {
    jest.clearAllMocks();
    mockGetAppConfig.mockResolvedValue({
      timezone: 'America/New_York',
    } as any);
  });

  it('returns valid RFC 5545 .ics calendar content for a public sub-event', async () => {
    mockGetGuestInviteSession.mockResolvedValue(null);
    mockGetSubEventByIdForGuest.mockResolvedValue({
      id: 'se-ceremony',
      title: 'Main Ceremony',
      description: 'The wedding ceremony',
      startTime: '2026-06-20T15:00:00.000Z',
      endTime: '2026-06-20T16:00:00.000Z',
      locationName: 'Grace Church',
      location: '123 Church St',
      category: 'Ceremony',
      isPrivate: false,
      attireRules: 'Formal Black Tie Optional',
      userRsvp: null,
    });

    const req = new NextRequest('http://localhost:3000/api/schedule/se-ceremony/ics');
    const res = await GET(req, { params: Promise.resolve({ id: 'se-ceremony' }) });

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/calendar; charset=utf-8');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="Main Ceremony.ics"');

    const icsContent = await res.text();
    expect(icsContent).toContain('BEGIN:VCALENDAR');
    expect(icsContent).toContain('VERSION:2.0');
    expect(icsContent).toContain('BEGIN:VTIMEZONE');
    expect(icsContent).toContain('TZID:America/New_York');
    expect(icsContent).toContain('BEGIN:VEVENT');
    expect(icsContent).toContain('SUMMARY:Main Ceremony');
    expect(icsContent).toContain('DTSTART;TZID=America/New_York:20260620T110000');
    expect(icsContent).toContain('DTEND;TZID=America/New_York:20260620T120000');
    expect(icsContent).toContain('LOCATION:Grace Church\\, 123 Church St');
    expect(icsContent).toContain('Attire: Formal Black Tie Optional');
    expect(icsContent).toContain('END:VEVENT');
    expect(icsContent).toContain('END:VCALENDAR');

    expect(mockGetSubEventByIdForGuest).toHaveBeenCalledWith('se-ceremony', undefined);
  });

  it('returns valid .ics for private sub-event when accessed by authorized guest session', async () => {
    mockGetGuestInviteSession.mockResolvedValue({
      code: 'VIPGUEST',
      guestName: 'Alice Smith',
    });
    mockGetSubEventByIdForGuest.mockResolvedValue({
      id: 'se-rehearsal',
      title: 'Rehearsal Dinner',
      description: 'Private bridal party rehearsal dinner',
      startTime: '2026-06-19T18:00:00.000Z',
      endTime: '2026-06-19T21:00:00.000Z',
      locationName: 'The River Club',
      isPrivate: true,
      attireRules: 'Cocktail',
      userRsvp: { status: 'attending', plusOneCount: 1, dietaryNotes: '' },
    });

    const req = new NextRequest('http://localhost:3000/api/schedule/se-rehearsal/ics');
    const res = await GET(req, { params: { id: 'se-rehearsal' } });

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/calendar; charset=utf-8');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="Rehearsal Dinner.ics"');

    const icsContent = await res.text();
    expect(icsContent).toContain('SUMMARY:Rehearsal Dinner');
    expect(icsContent).toContain('LOCATION:The River Club');
    expect(mockGetSubEventByIdForGuest).toHaveBeenCalledWith('se-rehearsal', 'VIPGUEST');
  });

  it('returns generic 404 Not Found for unauthorized access to private sub-event without leaking title', async () => {
    mockGetGuestInviteSession.mockResolvedValue(null);
    mockGetSubEventByIdForGuest.mockRejectedValue(
      new ApiError(404, 'Sub-event not found.')
    );

    const req = new NextRequest('http://localhost:3000/api/schedule/se-rehearsal/ics');
    const res = await GET(req, { params: Promise.resolve({ id: 'se-rehearsal' }) });

    expect(res.status).toBe(404);
    const json = await res.json();
    expect(json.success).toBe(false);
    expect(json.error).toBe('Sub-event not found.');
    expect(json.error).not.toContain('Rehearsal Dinner');
  });

  it('returns 404 Not Found when sub-event does not exist', async () => {
    mockGetGuestInviteSession.mockResolvedValue(null);
    mockGetSubEventByIdForGuest.mockRejectedValue(
      new ApiError(404, 'Sub-event not found.')
    );

    const req = new NextRequest('http://localhost:3000/api/schedule/non-existent/ics');
    const res = await GET(req, { params: Promise.resolve({ id: 'non-existent' }) });

    expect(res.status).toBe(404);
    const json = await res.json();
    expect(json.success).toBe(false);
    expect(json.error).toBe('Sub-event not found.');
  });

  it('sanitizes quotes in event title for Content-Disposition header', async () => {
    mockGetGuestInviteSession.mockResolvedValue(null);
    mockGetSubEventByIdForGuest.mockResolvedValue({
      id: 'se-fun',
      title: 'The "Grand" Gala',
      startTime: '2026-06-20T19:00:00.000Z',
      endTime: '2026-06-20T23:00:00.000Z',
      isPrivate: false,
    });

    const req = new NextRequest('http://localhost:3000/api/schedule/se-fun/ics');
    const res = await GET(req, { params: { id: 'se-fun' } });

    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="The Grand Gala.ics"');
  });

  it('localizes DTSTART and DTEND across America/Chicago daylight shifts and UTC midnight rollovers', async () => {
    mockGetGuestInviteSession.mockResolvedValue(null);
    mockGetAppConfig.mockResolvedValue({
      timezone: 'America/Chicago',
    } as any);

    mockGetSubEventByIdForGuest.mockResolvedValueOnce({
      id: 'se-evening',
      title: 'Evening Reception',
      startTime: '2026-09-20T00:00:00.000Z',
      endTime: '2026-09-20T04:00:00.000Z',
      isPrivate: false,
    });

    const summerRes = await GET(
      new NextRequest('http://localhost:3000/api/schedule/se-evening/ics'),
      { params: Promise.resolve({ id: 'se-evening' }) }
    );
    const summerIcs = await summerRes.text();
    expect(summerIcs).toContain('TZID:America/Chicago');
    expect(summerIcs).toContain('DTSTART;TZID=America/Chicago:20260919T190000');
    expect(summerIcs).toContain('DTEND;TZID=America/Chicago:20260919T230000');

    mockGetSubEventByIdForGuest.mockResolvedValueOnce({
      id: 'se-winter',
      title: 'Winter Brunch',
      startTime: '2026-12-19T17:00:00.000Z',
      endTime: '2026-12-19T19:00:00.000Z',
      isPrivate: false,
    });

    const winterRes = await GET(
      new NextRequest('http://localhost:3000/api/schedule/se-winter/ics'),
      { params: Promise.resolve({ id: 'se-winter' }) }
    );
    const winterIcs = await winterRes.text();
    expect(winterIcs).toContain('DTSTART;TZID=America/Chicago:20261219T110000');
    expect(winterIcs).toContain('DTEND;TZID=America/Chicago:20261219T130000');
  });

  it('falls back to UTC when app config contains an invalid timezone', async () => {
    mockGetGuestInviteSession.mockResolvedValue(null);
    mockGetAppConfig.mockResolvedValue({
      timezone: 'Invalid/Timezone',
    } as any);
    mockGetSubEventByIdForGuest.mockResolvedValue({
      id: 'se-fallback',
      title: 'Fallback Ceremony',
      startTime: '2026-09-19T16:00:00.000Z',
      endTime: '2026-09-19T17:00:00.000Z',
      isPrivate: false,
    });

    const res = await GET(
      new NextRequest('http://localhost:3000/api/schedule/se-fallback/ics'),
      { params: Promise.resolve({ id: 'se-fallback' }) }
    );
    expect(res.status).toBe(200);
    const icsContent = await res.text();
    expect(icsContent).toContain('TZID:UTC');
    expect(icsContent).toContain('DTSTART;TZID=UTC:20260919T160000');
    expect(icsContent).toContain('DTEND;TZID=UTC:20260919T170000');
  });

  it('returns 404 Not Found when showAddToCalendar or modules.addToCalendar is disabled', async () => {
    mockGetAppConfig.mockResolvedValueOnce({
      timezone: 'America/Chicago',
      showAddToCalendar: false,
    } as any);

    const disabledFlagRes = await GET(
      new NextRequest('http://localhost:3000/api/schedule/se-ceremony/ics'),
      { params: Promise.resolve({ id: 'se-ceremony' }) }
    );
    expect(disabledFlagRes.status).toBe(404);
    expect(mockGetSubEventByIdForGuest).not.toHaveBeenCalled();

    mockGetAppConfig.mockResolvedValueOnce({
      timezone: 'America/Chicago',
      showAddToCalendar: true,
      modules: { addToCalendar: false },
    } as any);

    const disabledModuleRes = await GET(
      new NextRequest('http://localhost:3000/api/schedule/se-ceremony/ics'),
      { params: Promise.resolve({ id: 'se-ceremony' }) }
    );
    expect(disabledModuleRes.status).toBe(404);
    expect(mockGetSubEventByIdForGuest).not.toHaveBeenCalled();
  });

  it('returns 422 Unprocessable Entity when startTime is missing or endTime precedes startTime', async () => {
    mockGetGuestInviteSession.mockResolvedValue(null);
    mockGetSubEventByIdForGuest.mockResolvedValueOnce({
      id: 'se-brunch',
      title: 'Farewell Brunch',
      startTime: null,
      endTime: null,
      isPrivate: false,
      attireRules: 'Casual',
    });

    const missingStartRes = await GET(
      new NextRequest('http://localhost:3000/api/schedule/se-brunch/ics'),
      { params: Promise.resolve({ id: 'se-brunch' }) }
    );
    expect(missingStartRes.status).toBe(422);
    const missingStartJson = await missingStartRes.json();
    expect(missingStartJson.success).toBe(false);
    expect(missingStartJson.error).toBe(
      'Calendar export is unavailable until a start time is scheduled.'
    );

    mockGetSubEventByIdForGuest.mockResolvedValueOnce({
      id: 'se-inverted',
      title: 'Inverted Event',
      startTime: '2026-09-20T18:00:00.000Z',
      endTime: '2026-09-20T15:00:00.000Z',
      isPrivate: false,
    });

    const invertedRes = await GET(
      new NextRequest('http://localhost:3000/api/schedule/se-inverted/ics'),
      { params: Promise.resolve({ id: 'se-inverted' }) }
    );
    expect(invertedRes.status).toBe(422);
    const invertedJson = await invertedRes.json();
    expect(invertedJson.success).toBe(false);
    expect(invertedJson.error).toBe('Calendar export has an invalid end time.');
  });

  it('strips control characters and falls back to event.ics when sanitized title is empty', async () => {
    mockGetGuestInviteSession.mockResolvedValue(null);
    mockGetSubEventByIdForGuest.mockResolvedValueOnce({
      id: 'se-empty-title',
      title: '"\r\n\t"',
      startTime: '2026-06-20T19:00:00.000Z',
      endTime: '2026-06-20T21:00:00.000Z',
      isPrivate: false,
    });

    const res = await GET(
      new NextRequest('http://localhost:3000/api/schedule/se-empty-title/ics'),
      { params: { id: 'se-empty-title' } }
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="event.ics"');
  });
});
