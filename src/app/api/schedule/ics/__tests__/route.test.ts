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
      timezone: 'America/Chicago',
      weddingDate: new Date('2027-05-16T01:00:00.000Z'), // 2027-05-15 in America/Chicago
      showAddToCalendar: true,
      modules: { addToCalendar: true },
    } as any);
  });

  it('returns multi-event .ics with public sub-events, attire rules, and venue-localized untimed dates for unauthenticated visitors', async () => {
    mockGetGuestInviteSession.mockResolvedValue(null);
    mockGetScheduleForGuest.mockResolvedValue([
      {
        id: 'se-ceremony',
        title: 'Main Ceremony',
        description: 'Exchange of vows',
        startTime: '2027-05-15T21:00:00.000Z',
        endTime: '2027-05-15T22:00:00.000Z',
        locationName: 'Grace Chapel',
        location: '100 Main St',
        isPrivate: false,
        isReadOnly: false,
        attireRules: 'Black Tie Optional',
        userRsvp: null,
      },
      {
        id: 'se-brunch',
        title: 'Farewell Brunch',
        description: 'Casual morning send-off',
        startTime: null,
        endTime: null,
        locationName: 'Garden Terrace',
        isPrivate: false,
        isReadOnly: false,
        attireRules: 'Casual',
        userRsvp: null,
      },
    ]);

    const req = new NextRequest('http://localhost:3000/api/schedule/ics');
    const res = await GET(req, {});

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/calendar; charset=utf-8');
    expect(res.headers.get('content-disposition')).toBe(
      'attachment; filename="wedding-weekend-schedule.ics"'
    );

    const icsContent = await res.text();
    expect(icsContent).toContain('BEGIN:VCALENDAR');
    expect((icsContent.match(/BEGIN:VTIMEZONE/g) || []).length).toBe(1);
    expect((icsContent.match(/BEGIN:VEVENT/g) || []).length).toBe(2);
    expect(icsContent).toContain('SUMMARY:Main Ceremony');
    expect(icsContent).toContain('DTSTART;TZID=America/Chicago:20270515T160000');
    expect(icsContent).toContain('DTEND;TZID=America/Chicago:20270515T170000');
    expect(icsContent).toContain('Attire: Black Tie Optional');
    expect(icsContent).toContain('SUMMARY:Farewell Brunch');
    expect(icsContent).toContain('DTSTART;TZID=America/Chicago:20270515T120000');
    expect(icsContent).toContain('DTEND;TZID=America/Chicago:20270515T130000');
    expect(icsContent).toContain('Attire: Casual');
    expect(icsContent).not.toContain('20260620');
    expect(mockGetScheduleForGuest).toHaveBeenCalledWith(undefined);
  });

  it('includes authorized private sub-events when accessed with a verified guest session', async () => {
    mockGetGuestInviteSession.mockResolvedValue({
      code: 'VIPHOUSEHOLD',
      guestName: 'Jordan Taylor',
    });
    mockGetScheduleForGuest.mockResolvedValue([
      {
        id: 'se-rehearsal',
        title: 'Rehearsal Dinner',
        description: 'Private family dinner',
        startTime: '2027-05-14T23:00:00.000Z',
        endTime: '2027-05-15T02:00:00.000Z',
        locationName: 'River Club',
        isPrivate: true,
        isReadOnly: false,
        attireRules: 'Cocktail Attire',
        userRsvp: null,
      },
      {
        id: 'se-ceremony',
        title: 'Main Ceremony',
        startTime: '2027-05-15T21:00:00.000Z',
        endTime: '2027-05-15T22:00:00.000Z',
        isPrivate: false,
        isReadOnly: false,
        attireRules: 'Formal',
        userRsvp: null,
      },
    ]);

    const req = new NextRequest('http://localhost:3000/api/schedule/ics');
    const res = await GET(req, {});

    expect(res.status).toBe(200);
    const icsContent = await res.text();
    expect(icsContent).toContain('SUMMARY:Rehearsal Dinner');
    expect(icsContent).toContain('Attire: Cocktail Attire');
    expect(icsContent).toContain('SUMMARY:Main Ceremony');
    expect(mockGetScheduleForGuest).toHaveBeenCalledWith('VIPHOUSEHOLD');
  });

  it('returns 404 Not Found when showAddToCalendar or modules.addToCalendar is disabled', async () => {
    mockGetAppConfig.mockResolvedValueOnce({
      timezone: 'America/Chicago',
      showAddToCalendar: false,
      modules: { addToCalendar: true },
    } as any);

    const resDisabledFlag = await GET(new NextRequest('http://localhost:3000/api/schedule/ics'), {});
    expect(resDisabledFlag.status).toBe(404);
    expect(mockGetScheduleForGuest).not.toHaveBeenCalled();

    mockGetAppConfig.mockResolvedValueOnce({
      timezone: 'America/Chicago',
      showAddToCalendar: true,
      modules: { addToCalendar: false },
    } as any);

    const resDisabledModule = await GET(
      new NextRequest('http://localhost:3000/api/schedule/ics'),
      {}
    );
    expect(resDisabledModule.status).toBe(404);
    expect(mockGetScheduleForGuest).not.toHaveBeenCalled();
  });
});
