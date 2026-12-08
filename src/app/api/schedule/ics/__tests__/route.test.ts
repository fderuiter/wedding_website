import { GET } from '../route';
import { NextRequest } from 'next/server';
import { getGuestInviteSession } from '@/core/auth/guestInviteSession';
import { subEventService } from '@/features/sub-events';
import { getAppConfig } from '@/lib/config';

jest.mock('@/core/auth/guestInviteSession');
jest.mock('@/features/sub-events/service');
jest.mock('@/lib/config');

describe('GET /api/schedule/ics Route', () => {
  const mockGetGuestInviteSession = getGuestInviteSession as jest.MockedFunction<
    typeof getGuestInviteSession
  >;
  const mockGetScheduleForGuest = subEventService.getScheduleForGuest as jest.MockedFunction<
    typeof subEventService.getScheduleForGuest
  >;
  const mockGetAppConfig = getAppConfig as jest.MockedFunction<typeof getAppConfig>;

  beforeEach(() => {
    jest.clearAllMocks();
    mockGetAppConfig.mockResolvedValue({
      timezone: 'America/New_York',
      showAddToCalendar: true,
      modules: { addToCalendar: true },
    } as never);
  });

  it('returns multi-event RFC 5545 .ics with deterministic UIDs and deduplicated VTIMEZONE for scope=all', async () => {
    mockGetGuestInviteSession.mockResolvedValue(null);
    mockGetScheduleForGuest.mockResolvedValue([
      {
        id: 'se-ceremony',
        title: 'Wedding Ceremony',
        description: 'Vows in the conservatory',
        startTime: '2026-06-20T15:00:00.000Z',
        endTime: '2026-06-20T16:00:00.000Z',
        locationName: 'Glasshouse Conservatory',
        location: '123 Meadow Ln',
        category: 'Ceremony',
        isPrivate: false,
        attireRules: 'Formal',
        userRsvp: null,
      },
      {
        id: 'se-reception',
        title: 'Evening Reception',
        description: 'Dinner and dancing',
        startTime: '2026-06-20T21:00:00.000Z',
        endTime: '2026-06-21T02:00:00.000Z',
        locationName: 'Grand Ballroom',
        location: '456 River Rd',
        category: 'Reception',
        isPrivate: false,
        attireRules: null,
        userRsvp: null,
      },
    ] as never);

    const req = new NextRequest('http://localhost:3000/api/schedule/ics?scope=all');
    const res = await GET(req);

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/calendar; charset=utf-8');
    expect(res.headers.get('content-disposition')).toBe(
      'attachment; filename="wedding-schedule.ics"'
    );

    const ics = await res.text();
    expect(ics).toContain('BEGIN:VCALENDAR');
    expect(ics).toContain('END:VCALENDAR');
    expect((ics.match(/BEGIN:VEVENT/g) || []).length).toBe(2);
    expect((ics.match(/BEGIN:VTIMEZONE/g) || []).length).toBe(1);
    expect(ics.indexOf('BEGIN:VTIMEZONE')).toBeLessThan(ics.indexOf('BEGIN:VEVENT'));
    expect(ics).toContain('UID:se-ceremony@wedding-schedule.ics');
    expect(ics).toContain('UID:se-reception@wedding-schedule.ics');
    expect(ics).toContain('DTSTART;TZID=America/New_York:20260620T110000');
    expect(ics).toContain('DTEND;TZID=America/New_York:20260620T120000');
    expect(ics).toContain('DTSTART;TZID=America/New_York:20260620T170000');
    expect(ics).toContain('DTEND;TZID=America/New_York:20260620T220000');
    expect(mockGetScheduleForGuest).toHaveBeenCalledWith(undefined);
  });

  it('defaults to scope=all when scope query parameter is omitted', async () => {
    mockGetGuestInviteSession.mockResolvedValue(null);
    mockGetScheduleForGuest.mockResolvedValue([
      {
        id: 'se-ceremony',
        title: 'Wedding Ceremony',
        startTime: '2026-06-20T15:00:00.000Z',
        endTime: '2026-06-20T16:00:00.000Z',
        isPrivate: false,
        userRsvp: null,
      },
    ] as never);

    const req = new NextRequest('http://localhost:3000/api/schedule/ics');
    const res = await GET(req);

    expect(res.status).toBe(200);
    expect((await res.text()).match(/BEGIN:VEVENT/g)?.length).toBe(1);
  });

  it('returns 401 when scope=attending is requested without a guest invite session', async () => {
    mockGetGuestInviteSession.mockResolvedValue(null);

    const req = new NextRequest('http://localhost:3000/api/schedule/ics?scope=attending');
    const res = await GET(req);

    expect(res.status).toBe(401);
    const json = await res.json();
    expect(json.success).toBe(false);
    expect(mockGetScheduleForGuest).not.toHaveBeenCalled();
  });

  it('filters to confirmed attending events (including per-member RSVPs) for scope=attending', async () => {
    mockGetGuestInviteSession.mockResolvedValue({
      code: 'VIP2026',
      guestName: 'Alex & Jordan',
    } as never);
    mockGetScheduleForGuest.mockResolvedValue([
      {
        id: 'se-rehearsal',
        title: 'Rehearsal Dinner',
        startTime: '2026-06-19T22:00:00.000Z',
        endTime: '2026-06-20T00:00:00.000Z',
        isPrivate: true,
        userRsvp: {
          status: 'declined',
          memberRsvps: [
            { householdMemberId: 'm1', status: 'attending' },
            { householdMemberId: 'm2', status: 'declined' },
          ],
        },
      },
      {
        id: 'se-ceremony',
        title: 'Wedding Ceremony',
        startTime: '2026-06-20T15:00:00.000Z',
        endTime: '2026-06-20T16:00:00.000Z',
        isPrivate: false,
        userRsvp: { status: 'attending' },
      },
      {
        id: 'se-brunch',
        title: 'Farewell Brunch',
        startTime: '2026-06-21T14:00:00.000Z',
        endTime: '2026-06-21T16:00:00.000Z',
        isPrivate: false,
        userRsvp: { status: 'declined' },
      },
    ] as never);

    const req = new NextRequest('http://localhost:3000/api/schedule/ics?scope=attending');
    const res = await GET(req);

    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBe(
      'attachment; filename="my-attending-events.ics"'
    );
    const ics = await res.text();
    expect((ics.match(/BEGIN:VEVENT/g) || []).length).toBe(2);
    expect(ics).toContain('SUMMARY:Rehearsal Dinner');
    expect(ics).toContain('SUMMARY:Wedding Ceremony');
    expect(ics).not.toContain('SUMMARY:Farewell Brunch');
    expect(mockGetScheduleForGuest).toHaveBeenCalledWith('VIP2026');
  });

  it('returns 422 when scope=attending has zero confirmed attending events', async () => {
    mockGetGuestInviteSession.mockResolvedValue({
      code: 'VIP2026',
      guestName: 'Alex & Jordan',
    } as never);
    mockGetScheduleForGuest.mockResolvedValue([
      {
        id: 'se-ceremony',
        title: 'Wedding Ceremony',
        startTime: '2026-06-20T15:00:00.000Z',
        endTime: '2026-06-20T16:00:00.000Z',
        isPrivate: false,
        userRsvp: { status: 'declined' },
      },
    ] as never);

    const req = new NextRequest('http://localhost:3000/api/schedule/ics?scope=attending');
    const res = await GET(req);

    expect(res.status).toBe(422);
    const json = await res.json();
    expect(json.success).toBe(false);
  });

  it('skips events with missing startTime or endTime before startTime when at least one valid event exists', async () => {
    mockGetGuestInviteSession.mockResolvedValue(null);
    mockGetScheduleForGuest.mockResolvedValue([
      {
        id: 'se-tbd',
        title: 'TBD Event',
        startTime: null,
        endTime: null,
        isPrivate: false,
        userRsvp: null,
      },
      {
        id: 'se-inverted',
        title: 'Inverted Event',
        startTime: '2026-06-20T18:00:00.000Z',
        endTime: '2026-06-20T17:00:00.000Z',
        isPrivate: false,
        userRsvp: null,
      },
      {
        id: 'se-valid',
        title: 'Valid Ceremony',
        startTime: '2026-06-20T15:00:00.000Z',
        endTime: '2026-06-20T16:00:00.000Z',
        isPrivate: false,
        userRsvp: null,
      },
    ] as never);

    const req = new NextRequest('http://localhost:3000/api/schedule/ics?scope=all');
    const res = await GET(req);

    expect(res.status).toBe(200);
    const ics = await res.text();
    expect((ics.match(/BEGIN:VEVENT/g) || []).length).toBe(1);
    expect(ics).toContain('SUMMARY:Valid Ceremony');
    expect(ics).not.toContain('SUMMARY:TBD Event');
    expect(ics).not.toContain('SUMMARY:Inverted Event');
  });

  it('returns 422 when zero events have valid start times', async () => {
    mockGetGuestInviteSession.mockResolvedValue(null);
    mockGetScheduleForGuest.mockResolvedValue([
      {
        id: 'se-tbd',
        title: 'TBD Event',
        startTime: null,
        endTime: null,
        isPrivate: false,
        userRsvp: null,
      },
    ] as never);

    const req = new NextRequest('http://localhost:3000/api/schedule/ics');
    const res = await GET(req);

    expect(res.status).toBe(422);
  });

  it('returns 404 when showAddToCalendar is false or addToCalendar module is disabled', async () => {
    mockGetAppConfig.mockResolvedValueOnce({
      timezone: 'UTC',
      showAddToCalendar: false,
      modules: { addToCalendar: true },
    } as never);
    const res1 = await GET(new NextRequest('http://localhost:3000/api/schedule/ics'));
    expect(res1.status).toBe(404);

    mockGetAppConfig.mockResolvedValueOnce({
      timezone: 'UTC',
      showAddToCalendar: true,
      modules: { addToCalendar: false },
    } as never);
    const res2 = await GET(new NextRequest('http://localhost:3000/api/schedule/ics'));
    expect(res2.status).toBe(404);
  });

  it('returns 400 for an invalid scope parameter', async () => {
    const res = await GET(new NextRequest('http://localhost:3000/api/schedule/ics?scope=invalid'));
    expect(res.status).toBe(400);
  });
});
