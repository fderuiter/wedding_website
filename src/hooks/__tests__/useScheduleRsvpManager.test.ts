import { renderHook, act } from '@testing-library/react';
import { useScheduleRsvpManager } from '../useScheduleRsvpManager';

describe('useScheduleRsvpManager', () => {
  const sampleEvents = [
    {
      id: 'event-1',
      title: 'Ceremony',
      userRsvp: {
        status: 'pending' as const,
        plusOneCount: 0,
        dietaryNotes: '',
      },
    },
    {
      id: 'event-2',
      title: 'Reception',
      userRsvp: {
        status: 'attending' as const,
        plusOneCount: 1,
        plusOneNames: ['Jordan Taylor'],
        dietaryNotes: 'Vegetarian',
      },
    },
  ];

  beforeEach(() => {
    global.fetch = jest.fn();
  });

  afterEach(() => {
    jest.resetAllMocks();
  });

  it('initializes finite state machines and baselines accurately', () => {
    const { result } = renderHook(() =>
      useScheduleRsvpManager({ initialEvents: sampleEvents })
    );

    const event1 = result.current.getRsvpState('event-1');
    expect(event1.state).toBe('idle');
    expect(event1.isDirty).toBe(false);
    expect(event1.current.status).toBe('pending');
    expect(event1.baseline.status).toBe('pending');

    const event2 = result.current.getRsvpState('event-2');
    expect(event2.state).toBe('idle');
    expect(event2.isDirty).toBe(false);
    expect(event2.current.status).toBe('attending');
    expect(event2.current.plusOneCount).toBe(1);
    expect(event2.current.dietaryNotes).toBe('Vegetarian');

    expect(result.current.dirtyCount).toBe(0);
  });

  it('transitions state to dirty when user updates attendance or notes, and clears prior banners', () => {
    const { result } = renderHook(() =>
      useScheduleRsvpManager({ initialEvents: sampleEvents })
    );

    act(() => {
      result.current.updateRsvp('event-1', { status: 'attending' });
    });

    const event1 = result.current.getRsvpState('event-1');
    expect(event1.state).toBe('dirty');
    expect(event1.isDirty).toBe(true);
    expect(event1.current.status).toBe('attending');
    expect(result.current.dirtyCount).toBe(1);

    // Changing it back to baseline restores idle state
    act(() => {
      result.current.updateRsvp('event-1', { status: 'pending' });
    });
    expect(result.current.getRsvpState('event-1').state).toBe('idle');
    expect(result.current.getRsvpState('event-1').isDirty).toBe(false);
    expect(result.current.dirtyCount).toBe(0);
  });

  it('submits unified RSVP payload and synchronizes baseline state upon success', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        data: [
          {
            id: 'rsvp-1',
            subEventId: 'event-1',
            status: 'attending',
            plusOneCount: 2,
            dietaryNotes: 'No nuts',
          },
          {
            id: 'rsvp-2',
            subEventId: 'event-2',
            status: 'attending',
            plusOneCount: 1,
            dietaryNotes: 'Vegetarian',
          },
        ],
      }),
    });

    const { result } = renderHook(() =>
      useScheduleRsvpManager({ initialEvents: sampleEvents })
    );

    act(() => {
      result.current.updateRsvp('event-1', {
        status: 'attending',
        plusOneCount: 2,
        plusOneNames: ['Jordan Taylor', 'Morgan Reed'],
        dietaryNotes: 'No nuts',
      });
    });

    let receipt: Awaited<ReturnType<typeof result.current.submitAll>> = null;
    await act(async () => {
      receipt = await result.current.submitAll();
    });

    expect(receipt).not.toBeNull();
    expect(global.fetch).toHaveBeenCalledWith('/api/rsvp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rsvps: [
          {
            subEventId: 'event-1',
            status: 'attending',
            plusOneCount: 2,
            dietaryNotes: 'No nuts',
            plusOneNames: ['Jordan Taylor', 'Morgan Reed'],
          },
          {
            subEventId: 'event-2',
            status: 'attending',
            plusOneCount: 1,
            dietaryNotes: 'Vegetarian',
            plusOneNames: ['Jordan Taylor'],
          },
        ],
      }),
    });

    const event1 = result.current.getRsvpState('event-1');
    expect(event1.state).toBe('success');
    expect(event1.isDirty).toBe(false);
    expect(event1.baseline.status).toBe('attending');
    expect(event1.baseline.plusOneCount).toBe(2);
    expect(event1.baseline.dietaryNotes).toBe('No nuts');
    expect(event1.message).toBe('RSVP submitted successfully!');
    expect(result.current.liveMessage).toBe('Successfully saved RSVPs for 2 events.');
  });

  it('dispatches unified batch submissions conforming to SubEventRsvpBatchSubmissionSchema', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        data: [
          {
            id: 'rsvp-1',
            subEventId: 'event-1',
            status: 'attending',
            plusOneCount: 0,
            dietaryNotes: '',
          },
          {
            id: 'rsvp-2',
            subEventId: 'event-2',
            status: 'declined',
            plusOneCount: 0,
            dietaryNotes: '',
          },
        ],
      }),
    });

    const { result } = renderHook(() =>
      useScheduleRsvpManager({ initialEvents: sampleEvents })
    );

    act(() => {
      result.current.updateRsvp('event-1', { status: 'attending' });
      result.current.updateRsvp('event-2', { status: 'declined', plusOneCount: 0, dietaryNotes: '' });
    });

    expect(result.current.dirtyCount).toBe(2);

    let receipt: Awaited<ReturnType<typeof result.current.submitAll>> = null;
    await act(async () => {
      receipt = await result.current.submitAll();
    });

    expect(receipt).not.toBeNull();
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(global.fetch).toHaveBeenCalledWith('/api/rsvp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rsvps: [
          {
            subEventId: 'event-1',
            status: 'attending',
            plusOneCount: 0,
            dietaryNotes: '',
          },
          {
            subEventId: 'event-2',
            status: 'declined',
            plusOneCount: 0,
            dietaryNotes: '',
            plusOneNames: [],
          },
        ],
      }),
    });

    expect(result.current.dirtyCount).toBe(0);
    expect(result.current.getRsvpState('event-1').state).toBe('success');
    expect(result.current.getRsvpState('event-2').state).toBe('success');
    expect(result.current.liveMessage).toBe('Successfully saved RSVPs for 2 events.');
  });

  it('rolls back to error state and preserves user edits on submission failure', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: false,
      json: async () => ({
        success: false,
        error: 'Network timeout occurred.',
      }),
    });

    const { result } = renderHook(() =>
      useScheduleRsvpManager({ initialEvents: sampleEvents })
    );

    act(() => {
      result.current.updateRsvp('event-1', { status: 'attending', dietaryNotes: 'Halal' });
    });

    let receipt: Awaited<ReturnType<typeof result.current.submitAll>> = null;
    await act(async () => {
      receipt = await result.current.submitAll();
    });

    expect(receipt).toBeNull();
    expect(result.current.batchError).toBe('Network timeout occurred.');
    expect(result.current.batchErrorKind).toBe('server');
    expect(result.current.lastFailedSubmission).toEqual({ scope: 'all' });
    expect(result.current.liveMessage).toBe('Network timeout occurred.');

    const event1 = result.current.getRsvpState('event-1');
    expect(event1.state).toBe('error');
    expect(event1.error).toBe('Network timeout occurred.');
    // User pending edits are preserved
    expect(event1.current.status).toBe('attending');
    expect(event1.current.dietaryNotes).toBe('Halal');
    expect(event1.isDirty).toBe(true);
  });

  it('clears stale error and success messages when user makes a modification', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        data: [
          { id: 'rsvp-1', subEventId: 'event-1', status: 'attending', plusOneCount: 0, dietaryNotes: '' },
          { id: 'rsvp-2', subEventId: 'event-2', status: 'attending', plusOneCount: 1, dietaryNotes: 'Vegetarian' },
        ],
      }),
    });

    const { result } = renderHook(() =>
      useScheduleRsvpManager({ initialEvents: sampleEvents })
    );

    act(() => {
      result.current.updateRsvp('event-1', { status: 'attending' });
    });

    await act(async () => {
      await result.current.submitAll();
    });

    expect(result.current.getRsvpState('event-1').message).toBe('RSVP submitted successfully!');

    // User modifies note: stale message should immediately be cleared
    act(() => {
      result.current.updateRsvp('event-1', { dietaryNotes: 'Vegan only' });
    });

    const updated = result.current.getRsvpState('event-1');
    expect(updated.message).toBeNull();
    expect(updated.error).toBeNull();
    expect(updated.state).toBe('dirty');
  });

  it('excludes read-only fallback events from RSVP tracking and submitAll payloads', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        data: [{ id: 'r-live', subEventId: 'se-live', status: 'attending', plusOneCount: 0, dietaryNotes: '' }],
      }),
    });

    const { result } = renderHook(() =>
      useScheduleRsvpManager({
        initialEvents: [
          { id: 'cn-readonly', title: 'Read Only Event', isReadOnly: true, userRsvp: null },
          { id: 'se-live', title: 'Live Event', isReadOnly: false, userRsvp: null },
        ],
      })
    );

    act(() => {
      result.current.updateRsvp('cn-readonly', { status: 'attending' });
      result.current.updateRsvp('se-live', { status: 'attending' });
    });

    expect(result.current.eventsMap['cn-readonly']).toBeUndefined();
    expect(result.current.dirtyCount).toBe(1);

    let liveSubmitted: Awaited<ReturnType<typeof result.current.submitAll>> = null;
    await act(async () => {
      liveSubmitted = await result.current.submitAll();
    });
    expect(liveSubmitted).not.toBeNull();
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(global.fetch).toHaveBeenCalledWith('/api/rsvp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rsvps: [
          {
            subEventId: 'se-live',
            status: 'attending',
            plusOneCount: 0,
            dietaryNotes: '',
          },
        ],
      }),
    });
  });

  it('clamps plus-one updates to 0 when maxPlusOnes is 0', () => {
    const { result } = renderHook(() =>
      useScheduleRsvpManager({
        initialEvents: sampleEvents,
        maxPlusOnes: 0,
      })
    );

    act(() => {
      result.current.updateRsvp('event-1', { status: 'attending', plusOneCount: 2 });
    });

    expect(result.current.getRsvpState('event-1').current.plusOneCount).toBe(0);
  });

  it('allows plus-ones up to positive maxPlusOnes and blocks submitAll above limit', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        data: [
          { id: 'r1', subEventId: 'event-1', status: 'attending', plusOneCount: 2, dietaryNotes: '' },
          { id: 'r2', subEventId: 'event-2', status: 'attending', plusOneCount: 1, dietaryNotes: 'Vegetarian' },
        ],
      }),
    });

    const { result } = renderHook(() =>
      useScheduleRsvpManager({
        initialEvents: sampleEvents,
        maxPlusOnes: 2,
      })
    );

    // Valid submission at exact cap (2)
    act(() => {
      result.current.updateRsvp('event-1', {
        status: 'attending',
        plusOneCount: 2,
        plusOneNames: ['Jordan Taylor', 'Morgan Reed'],
      });
    });

    let ok: Awaited<ReturnType<typeof result.current.submitAll>> = null;
    await act(async () => {
      ok = await result.current.submitAll();
    });
    expect(ok).not.toBeNull();
    expect(global.fetch).toHaveBeenCalledTimes(1);

    // Exceeding cap (3) surfaces error and preserves unsaved input without hitting network
    act(() => {
      result.current.updateRsvp('event-1', {
        status: 'attending',
        plusOneCount: 3,
        plusOneNames: ['Jordan Taylor', 'Morgan Reed', 'Casey Kim'],
      });
    });

    let blocked: Awaited<ReturnType<typeof result.current.submitAll>> = null;
    await act(async () => {
      blocked = await result.current.submitAll();
    });
    expect(blocked).toBeNull();
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(result.current.getRsvpState('event-1').error).toBe(
      'Plus-one count (3) exceeds your allocated limit of 2.'
    );
    expect(result.current.getRsvpState('event-1').current.plusOneCount).toBe(3);
    expect(result.current.batchError).toBe('1 item needs attention: plus-one count in Ceremony.');
  });

  it('resets plusOneCount to 0 when declining even if maxPlusOnes was lowered below baseline plusOneCount', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        data: [{ id: 'r2', subEventId: 'event-2', status: 'declined', plusOneCount: 0, dietaryNotes: 'Vegetarian' }],
      }),
    });

    const { result } = renderHook(() =>
      useScheduleRsvpManager({
        initialEvents: [
          {
            id: 'event-2',
            title: 'Reception',
            userRsvp: { status: 'attending', plusOneCount: 2, dietaryNotes: 'Vegetarian' },
          },
        ],
        maxPlusOnes: 0,
      })
    );

    act(() => {
      result.current.updateRsvp('event-2', { status: 'declined' });
    });

    expect(result.current.getRsvpState('event-2').current.plusOneCount).toBe(0);

    let ok: Awaited<ReturnType<typeof result.current.submitAll>> = null;
    await act(async () => {
      ok = await result.current.submitAll();
    });

    expect(ok).not.toBeNull();
    expect(global.fetch).toHaveBeenCalledWith('/api/rsvp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rsvps: [
          {
            subEventId: 'event-2',
            status: 'declined',
            plusOneCount: 0,
            dietaryNotes: 'Vegetarian',
          },
        ],
      }),
    });
  });

  it('surfaces HTTP 403 closing message in polite liveMessage and invokes onRsvpClosed when cutoff expires while page stays open', async () => {
    const onRsvpClosed = jest.fn();
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: false,
      status: 403,
      json: async () => ({
        success: false,
        error: 'Online RSVPs closed at midnight. Please email couple@example.com.',
      }),
    });

    const { result } = renderHook(() =>
      useScheduleRsvpManager({ initialEvents: sampleEvents, onRsvpClosed })
    );

    act(() => {
      result.current.updateRsvp('event-1', { status: 'attending' });
    });

    let submitted: Awaited<ReturnType<typeof result.current.submitAll>> = null;
    await act(async () => {
      submitted = await result.current.submitAll();
    });

    expect(submitted).toBeNull();
    expect(result.current.liveMessage).toBe(
      'Online RSVPs closed at midnight. Please email couple@example.com.'
    );
    expect(onRsvpClosed).toHaveBeenCalledTimes(1);
    expect(onRsvpClosed).toHaveBeenCalledWith(
      'Online RSVPs closed at midnight. Please email couple@example.com.'
    );
  });

  it('blocks submitAll when attending guests omit required meal selections or required custom prompts, and clears them on declined', async () => {
    const dinnerEvents = [
      {
        id: 'event-dinner',
        title: 'Evening Reception',
        mealOptions: [
          { id: 'm-salmon', label: 'Herb Salmon', dietaryTags: ['gluten-free'] },
          { id: 'm-beef', label: 'Braised Beef', dietaryTags: [] },
        ],
        customQuestions: [
          {
            id: 'q-shuttle',
            prompt: 'Will you take the hotel shuttle?',
            type: 'choice' as const,
            required: true,
            options: ['Yes', 'No'],
          },
        ],
        userRsvp: {
          status: 'pending' as const,
          plusOneCount: 0,
          dietaryNotes: '',
        },
      },
    ];

    const { result } = renderHook(() =>
      useScheduleRsvpManager({
        initialEvents: dinnerEvents,
        maxPlusOnes: 2,
        defaultPlusOneNames: ['Jordan Taylor'],
      })
    );

    act(() => {
      result.current.updateRsvp('event-dinner', { status: 'attending', plusOneCount: 1 });
    });

    expect(result.current.getRsvpState('event-dinner').current.plusOneNames).toEqual([
      'Jordan Taylor',
    ]);

    let mealOk: Awaited<ReturnType<typeof result.current.submitAll>> = null;
    await act(async () => {
      mealOk = await result.current.submitAll();
    });
    expect(mealOk).toBeNull();
    expect(global.fetch).not.toHaveBeenCalled();
    expect(result.current.getRsvpState('event-dinner').error).toBe(
      'Please select an entrée option for all 2 attending guests.'
    );

    act(() => {
      result.current.updateRsvp('event-dinner', {
        mealSelections: ['m-salmon', 'm-beef'],
      });
    });

    let promptOk: Awaited<ReturnType<typeof result.current.submitAll>> = null;
    await act(async () => {
      promptOk = await result.current.submitAll();
    });
    expect(promptOk).toBeNull();
    expect(global.fetch).not.toHaveBeenCalled();
    expect(result.current.getRsvpState('event-dinner').error).toBe(
      'Please answer required question: "Will you take the hotel shuttle?".'
    );
    expect(result.current.batchError).toContain('Will you take the hotel shuttle?');

    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        data: [
          {
            subEventId: 'event-dinner',
            status: 'attending',
            plusOneCount: 1,
            dietaryNotes: '',
            mealSelections: ['m-salmon', 'm-beef'],
            customAnswers: { 'q-shuttle': 'Yes' },
            plusOneNames: ['Jordan Taylor'],
          },
        ],
      }),
    });

    act(() => {
      result.current.updateRsvp('event-dinner', {
        customAnswers: { 'q-shuttle': 'Yes' },
      });
    });

    let validOk: Awaited<ReturnType<typeof result.current.submitAll>> = null;
    await act(async () => {
      validOk = await result.current.submitAll();
    });
    expect(validOk).not.toBeNull();
    expect(global.fetch).toHaveBeenCalledWith('/api/rsvp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rsvps: [
          {
            subEventId: 'event-dinner',
            status: 'attending',
            plusOneCount: 1,
            dietaryNotes: '',
            mealSelections: ['m-salmon', 'm-beef'],
            customAnswers: { 'q-shuttle': 'Yes' },
            plusOneNames: ['Jordan Taylor'],
          },
        ],
      }),
    });

    act(() => {
      result.current.updateRsvp('event-dinner', { status: 'declined' });
    });
    const declinedState = result.current.getRsvpState('event-dinner').current;
    expect(declinedState.status).toBe('declined');
    expect(declinedState.plusOneCount).toBe(1);
    expect(declinedState.mealSelections).toEqual(['m-salmon', 'm-beef']);
    expect(declinedState.customAnswers).toEqual({ 'q-shuttle': 'Yes' });
    expect(declinedState.plusOneNames).toEqual(['Jordan Taylor']);

    // Submitting while declined strips hidden declined fields in the payload and clears them post-save
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        data: [
          {
            subEventId: 'event-dinner',
            status: 'declined',
            plusOneCount: 0,
            dietaryNotes: '',
            mealSelections: [],
            customAnswers: {},
            plusOneNames: [],
          },
        ],
      }),
    });
    await act(async () => {
      await result.current.submitAll();
    });
    expect(global.fetch).toHaveBeenLastCalledWith('/api/rsvp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rsvps: [
          {
            subEventId: 'event-dinner',
            status: 'declined',
            plusOneCount: 0,
            dietaryNotes: '',
            mealSelections: [],
            customAnswers: {},
            plusOneNames: [],
          },
        ],
      }),
    });
    const postSaveDeclinedState = result.current.getRsvpState('event-dinner').current;
    expect(postSaveDeclinedState.plusOneCount).toBe(0);
    expect(postSaveDeclinedState.mealSelections).toEqual([]);
    expect(postSaveDeclinedState.customAnswers).toEqual({});
    expect(postSaveDeclinedState.plusOneNames).toEqual([]);
  });

  it('rejects submitAll when status remains pending', async () => {
    const { result } = renderHook(() =>
      useScheduleRsvpManager({
        initialEvents: [
          {
            id: 'event-pending',
            title: 'Ceremony',
            userRsvp: { status: 'pending', plusOneCount: 0, dietaryNotes: '' },
          },
        ],
      })
    );

    act(() => {
      result.current.updateRsvp('event-pending', { dietaryNotes: 'Gluten-free' });
    });

    let ok: Awaited<ReturnType<typeof result.current.submitAll>> = null;
    await act(async () => {
      ok = await result.current.submitAll();
    });
    expect(ok).toBeNull();
    expect(result.current.getRsvpState('event-pending').error).toBe(
      'Please select Attending or Declined before saving.'
    );
    expect(result.current.batchError).toBe(
      '1 item needs attention: attendance response in Ceremony.'
    );
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('sends clearDietaryNotes: true when baseline dietary notes are intentionally cleared from pending or attending states', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        data: [
          { id: 'r1', subEventId: 'event-prefill', status: 'attending', plusOneCount: 0, dietaryNotes: '' },
          { id: 'r2', subEventId: 'event-attending', status: 'attending', plusOneCount: 1, dietaryNotes: '' },
        ],
      }),
    });

    const { result } = renderHook(() =>
      useScheduleRsvpManager({
        initialEvents: [
          {
            id: 'event-prefill',
            title: 'Ceremony',
            userRsvp: { status: 'pending', plusOneCount: 0, dietaryNotes: 'Peanut allergy' },
          },
          {
            id: 'event-attending',
            title: 'Reception',
            userRsvp: {
              status: 'attending',
              plusOneCount: 1,
              plusOneNames: ['Jordan Taylor'],
              dietaryNotes: 'No shellfish',
            },
          },
        ],
      })
    );

    act(() => {
      result.current.updateRsvp('event-prefill', { status: 'attending', dietaryNotes: '' });
      result.current.updateRsvp('event-attending', { dietaryNotes: '' });
    });

    await act(async () => {
      await result.current.submitAll();
    });

    expect(global.fetch).toHaveBeenCalledWith('/api/rsvp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rsvps: [
          {
            subEventId: 'event-prefill',
            status: 'attending',
            plusOneCount: 0,
            dietaryNotes: '',
            clearDietaryNotes: true,
          },
          {
            subEventId: 'event-attending',
            status: 'attending',
            plusOneCount: 1,
            dietaryNotes: '',
            clearDietaryNotes: true,
            plusOneNames: ['Jordan Taylor'],
          },
        ],
      }),
    });
  });

  it('shares companion full names across schedule cards and blocks blank companion names on meal events', async () => {
    const multiCardEvents = [
      {
        id: 'se-welcome',
        title: 'Welcome Drinks',
        mealOptions: [],
        customQuestions: [],
        userRsvp: { status: 'attending' as const, plusOneCount: 0, dietaryNotes: '' },
      },
      {
        id: 'se-dinner',
        title: 'Plated Reception',
        mealOptions: [{ id: 'm-1', label: 'Short Rib', dietaryTags: [] }],
        customQuestions: [],
        userRsvp: { status: 'pending' as const, plusOneCount: 0, dietaryNotes: '' },
      },
    ];

    const { result } = renderHook(() =>
      useScheduleRsvpManager({
        initialEvents: multiCardEvents,
        maxPlusOnes: 1,
      })
    );

    // Attending Plated Reception with +1 and meals selected, but blank companion name -> blocked
    act(() => {
      result.current.updateRsvp('se-dinner', {
        status: 'attending',
        plusOneCount: 1,
        mealSelections: ['m-1', 'm-1'],
        plusOneNames: [''],
      });
    });

    let dinnerOk: Awaited<ReturnType<typeof result.current.submitAll>> = null;
    await act(async () => {
      dinnerOk = await result.current.submitAll();
    });
    expect(dinnerOk).toBeNull();
    expect(result.current.getRsvpState('se-dinner').error).toMatch(/companion|plus-one/i);
    expect(global.fetch).not.toHaveBeenCalled();

    // Entering companion name on Welcome Drinks propagates to Plated Reception
    act(() => {
      result.current.updateRsvp('se-welcome', {
        status: 'attending',
        plusOneCount: 1,
        plusOneNames: ['Riley Companion'],
      });
    });

    expect(result.current.getRsvpState('se-dinner').current.plusOneNames).toEqual([
      'Riley Companion',
    ]);
  });

  it('populates per-field fieldErrors, clears them on updateRsvp, guards concurrent submitAll while isAnySubmitting, and suppresses duplicate liveMessage during inline alerts', async () => {
    const promptEvents = [
      {
        id: 'se-gala',
        title: 'Gala Dinner',
        mealOptions: [{ id: 'm-beef', label: 'Filet', dietaryTags: [] }],
        customQuestions: [
          {
            id: 'q-shuttle',
            prompt: 'Shuttle needed?',
            type: 'choice' as const,
            required: true,
            options: ['Yes', 'No'],
          },
        ],
        userRsvp: { status: 'pending' as const, plusOneCount: 0, dietaryNotes: '' },
      },
    ];

    const { result } = renderHook(() =>
      useScheduleRsvpManager({
        initialEvents: promptEvents,
        maxPlusOnes: 1,
      })
    );

    // Saving while status is still pending sets fieldErrors.status and suppresses duplicate liveMessage
    let pendingValid: Awaited<ReturnType<typeof result.current.submitAll>> = null;
    await act(async () => {
      pendingValid = await result.current.submitAll();
    });
    expect(pendingValid).toBeNull();
    expect(result.current.getRsvpState('se-gala').fieldErrors.status).toBe(
      'Please select Attending or Declined before saving.'
    );
    expect(result.current.liveMessage).toBeNull();

    act(() => {
      result.current.updateRsvp('se-gala', {
        status: 'attending',
        plusOneCount: 2,
      });
    });

    let valid: Awaited<ReturnType<typeof result.current.submitAll>> = null;
    await act(async () => {
      valid = await result.current.submitAll();
    });

    expect(valid).toBeNull();
    const galaErrorState = result.current.getRsvpState('se-gala');
    expect(galaErrorState.fieldErrors.plusOneCount).toMatch(/allocated limit of 1/i);
    expect(galaErrorState.fieldErrors['mealSelections.0']).toBe('Please select an entrée option.');
    expect(galaErrorState.fieldErrors['mealSelections.1']).toBe('Please select an entrée option.');
    expect(galaErrorState.fieldErrors['plusOneNames.0']).toMatch(/plus-one/i);
    expect(galaErrorState.fieldErrors['customAnswers.q-shuttle']).toMatch(/Shuttle needed\?/i);
    expect(result.current.liveMessage).toBeNull();

    // Updating the event clears stale fieldErrors
    act(() => {
      result.current.updateRsvp('se-gala', {
        plusOneCount: 1,
        plusOneNames: ['Alex Partner'],
        mealSelections: ['m-beef', 'm-beef'],
        customAnswers: { 'q-shuttle': 'Yes' },
      });
    });
    expect(result.current.getRsvpState('se-gala').fieldErrors).toEqual({});

    // Guard concurrent submitAll while in-flight
    let resolveInFlight: ((val: unknown) => void) | null = null;
    (global.fetch as jest.Mock).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveInFlight = resolve;
        })
    );

    let firstPromise!: ReturnType<typeof result.current.submitAll>;
    let duplicateAllResult: Awaited<ReturnType<typeof result.current.submitAll>> = null;

    act(() => {
      firstPromise = result.current.submitAll();
    });
    expect(result.current.isAnySubmitting).toBe(true);

    await act(async () => {
      duplicateAllResult = await result.current.submitAll();
    });

    expect(duplicateAllResult).toBeNull();
    expect(global.fetch).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveInFlight?.({
        ok: true,
        json: async () => ({
          success: true,
          data: [
            {
              id: 'rsvp-gala',
              subEventId: 'se-gala',
              status: 'attending',
              plusOneCount: 1,
              plusOneNames: ['Alex Partner'],
              mealSelections: ['m-beef', 'm-beef'],
              customAnswers: { 'q-shuttle': 'Yes' },
              dietaryNotes: '',
            },
          ],
        }),
      });
      await firstPromise;
    });

    expect(result.current.isAnySubmitting).toBe(false);
    expect(result.current.liveMessage).toBe('Successfully saved RSVPs for 1 event.');
  });

  it('skips setEventsMap and preserves memberRsvps references when syncHouseholdMembers receives non-companion edits, while propagating companion updates', async () => {
    const initialMembers = [
      {
        id: 'm-primary',
        fullName: 'Alex Rivera',
        role: 'PRIMARY' as const,
        email: 'alex@example.com',
        phone: null,
        dietaryNotes: 'Gluten-Free',
        tags: [],
        displayOrder: 0,
      },
      {
        id: 'm-spouse',
        fullName: 'Sam Rivera',
        role: 'PARTNER' as const,
        email: null,
        phone: null,
        dietaryNotes: '',
        tags: [],
        displayOrder: 1,
      },
      {
        id: 'm-plusone',
        fullName: 'Plus-One #1',
        role: 'PLUS_ONE' as const,
        email: null,
        phone: null,
        dietaryNotes: '',
        tags: [],
        displayOrder: 2,
      },
    ];

    const relationalEvents = [
      {
        id: 'se-welcome',
        title: 'Welcome Drinks',
        mealOptions: [],
        customQuestions: [],
        userRsvp: {
          status: 'attending' as const,
          plusOneCount: 0,
          dietaryNotes: '',
          memberRsvps: [
            {
              householdMemberId: 'm-primary',
              status: 'attending' as const,
              mealOptionId: '',
              dietaryNotes: '',
            },
            {
              householdMemberId: 'm-spouse',
              status: 'attending' as const,
              mealOptionId: '',
              dietaryNotes: '',
            },
            {
              householdMemberId: 'm-plusone',
              status: 'declined' as const,
              mealOptionId: '',
              dietaryNotes: '',
            },
          ],
        },
      },
      {
        id: 'se-dinner',
        title: 'Reception Dinner',
        mealOptions: [{ id: 'meal-1', label: 'Salmon', dietaryTags: [] }],
        customQuestions: [],
        userRsvp: {
          status: 'attending' as const,
          plusOneCount: 0,
          dietaryNotes: '',
          memberRsvps: [
            {
              householdMemberId: 'm-primary',
              status: 'attending' as const,
              mealOptionId: 'meal-1',
              dietaryNotes: '',
            },
            {
              householdMemberId: 'm-spouse',
              status: 'attending' as const,
              mealOptionId: 'meal-1',
              dietaryNotes: '',
            },
            {
              householdMemberId: 'm-plusone',
              status: 'declined' as const,
              mealOptionId: '',
              dietaryNotes: '',
            },
          ],
        },
      },
    ];

    let hookRenderCount = 0;
    const { result } = renderHook(() => {
      hookRenderCount += 1;
      return useScheduleRsvpManager({
        initialEvents: relationalEvents,
        householdMembers: initialMembers,
      });
    });

    const initialEventsMap = result.current.eventsMap;
    const initialWelcomeMemberRsvps = initialEventsMap['se-welcome'].current.memberRsvps;
    const initialDinnerMemberRsvps = initialEventsMap['se-dinner'].current.memberRsvps;
    const rendersBeforeNoopSync = hookRenderCount;

    // 1. Editing email, phone, standing dietaryNotes, or PRIMARY fullName is a no-op for eventsMap
    act(() => {
      result.current.syncHouseholdMembers([
        {
          ...initialMembers[0],
          fullName: 'Alexander Rivera',
          email: 'alexander@example.com',
          phone: '+1 555-0199',
          dietaryNotes: 'Severe peanut allergy',
        },
        {
          ...initialMembers[1],
          dietaryNotes: 'Vegan',
        },
        initialMembers[2],
      ]);
    });

    expect(hookRenderCount).toBe(rendersBeforeNoopSync);
    expect(result.current.eventsMap).toBe(initialEventsMap);
    expect(result.current.eventsMap['se-welcome'].current.memberRsvps).toBe(
      initialWelcomeMemberRsvps
    );
    expect(result.current.eventsMap['se-dinner'].current.memberRsvps).toBe(
      initialDinnerMemberRsvps
    );

    // 2. Updating event-level dietaryNotes in relational mode preserves memberRsvps array & untouched events
    act(() => {
      result.current.updateRsvp('se-welcome', { dietaryNotes: 'Mocktails please' });
    });
    expect(result.current.eventsMap['se-welcome'].current.memberRsvps).toBe(
      initialWelcomeMemberRsvps
    );
    expect(result.current.eventsMap['se-dinner']).toBe(initialEventsMap['se-dinner']);

    // 3. Updating one member RSVP row preserves sibling member row object references
    const spouseDinnerRowBefore = result.current.eventsMap['se-dinner'].current.memberRsvps?.[1];
    act(() => {
      result.current.updateMemberRsvp('se-dinner', 'm-plusone', {
        status: 'attending',
        mealOptionId: 'meal-1',
      });
    });
    expect(result.current.eventsMap['se-dinner'].current.memberRsvps?.[1]).toBe(
      spouseDinnerRowBefore
    );

    // 4. Updating PLUS_ONE fullName propagates companion fullName and preserves non-plus-one row references
    const primaryWelcomeRowBefore =
      result.current.eventsMap['se-welcome'].current.memberRsvps?.[0];
    act(() => {
      result.current.syncHouseholdMembers([
        {
          ...initialMembers[0],
          fullName: 'Alexander Rivera',
          email: 'alexander@example.com',
        },
        initialMembers[1],
        {
          ...initialMembers[2],
          fullName: 'Jordan Taylor',
        },
      ]);
    });

    expect(result.current.eventsMap['se-welcome'].current.memberRsvps?.[0]).toBe(
      primaryWelcomeRowBefore
    );
    expect(result.current.eventsMap['se-dinner'].current.plusOneNames).toEqual([
      'Sam Rivera',
      'Jordan Taylor',
    ]);
    expect(result.current.eventsMap['se-dinner'].current.memberRsvps?.[2]?.fullName).toBe(
      'Jordan Taylor'
    );
  });

  it('supports updateAllMembersRsvp to toggle all members attending/declined, strips meals on declined submission, and returns structured receipt payload with emailReceipt from submitAll', async () => {
    const members = [
      { id: 'm-1', fullName: 'Elena Rivera', role: 'PRIMARY' as const, displayOrder: 0 },
      { id: 'm-2', fullName: 'Marco Rivera', role: 'PARTNER' as const, displayOrder: 1 },
      { id: 'm-3', fullName: 'Sofia Rivera', role: 'CHILD' as const, displayOrder: 2 },
    ];

    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        data: [
          {
            id: 'rsvp-dinner',
            subEventId: 'se-dinner',
            status: 'attending',
            plusOneCount: 0,
            memberRsvps: [
              { householdMemberId: 'm-1', status: 'attending', mealOptionId: 'meal-salmon' },
              { householdMemberId: 'm-2', status: 'attending', mealOptionId: 'meal-risotto' },
              { householdMemberId: 'm-3', status: 'attending', mealOptionId: 'meal-pasta' },
            ],
          },
          {
            id: 'rsvp-brunch',
            subEventId: 'se-brunch',
            status: 'declined',
            plusOneCount: 0,
            memberRsvps: [
              { householdMemberId: 'm-1', status: 'declined', mealOptionId: '' },
              { householdMemberId: 'm-2', status: 'declined', mealOptionId: '' },
              { householdMemberId: 'm-3', status: 'declined', mealOptionId: '' },
            ],
          },
        ],
        emailReceipt: {
          status: 'sent',
          maskedEmail: 'e***a@example.com',
        },
      }),
    });

    const { result } = renderHook(() =>
      useScheduleRsvpManager({
        householdMembers: members,
        initialEvents: [
          {
            id: 'se-dinner',
            title: 'Wedding Reception',
            mealOptions: [
              { id: 'meal-salmon', label: 'Herb-Crusted Salmon', dietaryTags: [] },
              { id: 'meal-risotto', label: 'Wild Mushroom Risotto', dietaryTags: [] },
              { id: 'meal-pasta', label: 'Kids Pasta', dietaryTags: [] },
            ],
            userRsvp: null,
          },
          {
            id: 'se-brunch',
            title: 'Farewell Brunch',
            mealOptions: [{ id: 'meal-pancakes', label: 'Pancakes', dietaryTags: [] }],
            userRsvp: null,
          },
        ],
      })
    );

    // Bulk mark all attending on dinner
    act(() => {
      result.current.updateAllMembersRsvp('se-dinner', 'attending');
    });
    expect(
      result.current.getRsvpState('se-dinner').current.memberRsvps?.every((m) => m.status === 'attending')
    ).toBe(true);

    // Pick meals for attending members on dinner
    act(() => {
      result.current.updateMemberRsvp('se-dinner', 'm-1', { mealOptionId: 'meal-salmon' });
      result.current.updateMemberRsvp('se-dinner', 'm-2', { mealOptionId: 'meal-risotto' });
      result.current.updateMemberRsvp('se-dinner', 'm-3', { mealOptionId: 'meal-pasta' });
    });

    // Mark brunch attending with a meal, then bulk decline to verify meal is preserved in state until save
    act(() => {
      result.current.updateAllMembersRsvp('se-brunch', 'attending');
      result.current.updateMemberRsvp('se-brunch', 'm-1', { mealOptionId: 'meal-pancakes' });
      result.current.updateAllMembersRsvp('se-brunch', 'declined');
    });
    const brunchState = result.current.getRsvpState('se-brunch');
    expect(brunchState.current.status).toBe('declined');
    expect(brunchState.current.memberRsvps?.every((m) => m.status === 'declined')).toBe(true);
    expect(brunchState.current.memberRsvps?.[0]?.mealOptionId).toBe('meal-pancakes');

    let receipt = null as Awaited<ReturnType<typeof result.current.submitAll>>;
    await act(async () => {
      receipt = await result.current.submitAll();
    });

    const submittedBody = JSON.parse(
      ((global.fetch as jest.Mock).mock.calls[0]?.[1]?.body as string) ?? '{}'
    );
    const brunchPayload = submittedBody.rsvps.find(
      (r: { subEventId: string }) => r.subEventId === 'se-brunch'
    );
    expect(brunchPayload).toEqual(
      expect.objectContaining({
        subEventId: 'se-brunch',
        status: 'declined',
        mealSelections: [],
        memberRsvps: [
          expect.objectContaining({ householdMemberId: 'm-1', status: 'declined', mealOptionId: null }),
          expect.objectContaining({ householdMemberId: 'm-2', status: 'declined', mealOptionId: null }),
          expect.objectContaining({ householdMemberId: 'm-3', status: 'declined', mealOptionId: null }),
        ],
      })
    );
    expect(
      result.current
        .getRsvpState('se-brunch')
        .current.memberRsvps?.every((m) => m.status === 'declined' && m.mealOptionId === '')
    ).toBe(true);

    expect(receipt).not.toBeNull();
    const resolvedReceipt = receipt!;
    expect(resolvedReceipt.savedEventCount).toBe(2);
    expect(resolvedReceipt.emailReceipt).toEqual({
      status: 'sent',
      maskedEmail: 'e***a@example.com',
    });
    expect(resolvedReceipt.events).toEqual([
      expect.objectContaining({
        subEventId: 'se-dinner',
        title: 'Wedding Reception',
        attendingCount: 3,
        totalMembers: 3,
        mealLabels: ['Herb-Crusted Salmon', 'Wild Mushroom Risotto', 'Kids Pasta'],
      }),
      expect.objectContaining({
        subEventId: 'se-brunch',
        title: 'Farewell Brunch',
        attendingCount: 0,
        totalMembers: 3,
        mealLabels: [],
      }),
    ]);
    expect(result.current.lastReceipt).toEqual(resolvedReceipt);
  });

  it('requires real non-placeholder plusOneNames on non-meal scalar events and serializes them on submit', async () => {
    const nonMealEvents = [
      {
        id: 'se-ceremony',
        title: 'Garden Ceremony',
        mealOptions: [],
        userRsvp: null,
      },
    ];

    const { result } = renderHook(() =>
      useScheduleRsvpManager({
        initialEvents: nonMealEvents,
        maxPlusOnes: 1,
      })
    );

    // 1. Omitted plusOneNames fails client validation
    act(() => {
      result.current.updateRsvp('se-ceremony', {
        status: 'attending',
        plusOneCount: 1,
      });
    });

    let blocked: Awaited<ReturnType<typeof result.current.submitAll>> = null;
    await act(async () => {
      blocked = await result.current.submitAll();
    });
    expect(blocked).toBeNull();
    expect(global.fetch).not.toHaveBeenCalled();
    expect(result.current.getRsvpState('se-ceremony').fieldErrors['plusOneNames.0']).toMatch(
      /full name for this plus-one guest/i
    );

    // 2. Placeholder plusOneNames fails client validation
    act(() => {
      result.current.updateRsvp('se-ceremony', {
        plusOneNames: ['Plus-One #1'],
      });
    });

    await act(async () => {
      blocked = await result.current.submitAll();
    });
    expect(blocked).toBeNull();
    expect(global.fetch).not.toHaveBeenCalled();
    expect(result.current.getRsvpState('se-ceremony').fieldErrors['plusOneNames.0']).toMatch(
      /real full name instead of a placeholder/i
    );

    // 3. Real companion name passes validation and serializes plusOneNames
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        data: [
          {
            id: 'r-ceremony',
            subEventId: 'se-ceremony',
            status: 'attending',
            plusOneCount: 1,
            plusOneNames: ['Jordan Taylor'],
            dietaryNotes: '',
          },
        ],
      }),
    });

    act(() => {
      result.current.updateRsvp('se-ceremony', {
        plusOneNames: ['Jordan Taylor'],
      });
    });

    let receipt: Awaited<ReturnType<typeof result.current.submitAll>> = null;
    await act(async () => {
      receipt = await result.current.submitAll();
    });
    expect(receipt).not.toBeNull();
    expect(global.fetch).toHaveBeenCalledWith('/api/rsvp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rsvps: [
          {
            subEventId: 'se-ceremony',
            status: 'attending',
            plusOneCount: 1,
            dietaryNotes: '',
            plusOneNames: ['Jordan Taylor'],
          },
        ],
      }),
    });
  });

  it('preserves queued emailReceipt status from POST /api/rsvp responses', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        data: [
          {
            id: 'rsvp-1',
            subEventId: 'event-1',
            status: 'attending',
            plusOneCount: 0,
            dietaryNotes: '',
          },
        ],
        emailReceipt: {
          status: 'queued',
          maskedEmail: 'e***a@example.com',
        },
      }),
    });

    const { result } = renderHook(() =>
      useScheduleRsvpManager({ initialEvents: sampleEvents })
    );

    act(() => {
      result.current.updateRsvp('event-1', { status: 'attending' });
    });

    let receipt: Awaited<ReturnType<typeof result.current.submitAll>> = null;
    await act(async () => {
      receipt = await result.current.submitAll();
    });

    expect(receipt).not.toBeNull();
    expect(receipt!.emailReceipt).toEqual({
      status: 'queued',
      maskedEmail: 'e***a@example.com',
    });
  });

  it('builds a complete household receipt snapshot on submitSingle in relational mode and excludes unsaved dirty edits', async () => {
    const members = [
      { id: 'm-1', fullName: 'Alex Rivera', role: 'PRIMARY' as const },
      { id: 'm-2', fullName: 'Jordan Rivera', role: 'PARTNER' as const },
    ];

    const initialEvents = [
      {
        id: 'se-ceremony',
        title: 'Wedding Ceremony',
        mealOptions: [],
        userRsvp: {
          status: 'attending' as const,
          plusOneCount: 1,
          dietaryNotes: '',
          mealSelections: [],
          customAnswers: {},
          plusOneNames: [],
          memberRsvps: [
            { householdMemberId: 'm-1', status: 'attending' as const, mealOptionId: '', dietaryNotes: '' },
            { householdMemberId: 'm-2', status: 'attending' as const, mealOptionId: '', dietaryNotes: '' },
          ],
        },
      },
      {
        id: 'se-brunch',
        title: 'Farewell Brunch',
        mealOptions: [],
        userRsvp: null,
      },
      {
        id: 'se-afterparty',
        title: 'After Party',
        mealOptions: [],
        userRsvp: null,
      },
    ];

    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        data: [
          {
            id: 'rsvp-brunch',
            subEventId: 'se-brunch',
            status: 'declined',
            plusOneCount: 0,
            dietaryNotes: '',
            memberRsvps: [
              { householdMemberId: 'm-1', status: 'declined', mealOptionId: '', dietaryNotes: '' },
              { householdMemberId: 'm-2', status: 'declined', mealOptionId: '', dietaryNotes: '' },
            ],
          },
        ],
        emailReceipt: {
          status: 'sent',
          maskedEmail: 'a***x@example.com',
        },
      }),
    });

    const { result } = renderHook(() =>
      useScheduleRsvpManager({
        initialEvents,
        householdMembers: members,
      })
    );

    // Dirty se-brunch to declined (will be saved) AND dirty se-afterparty (unsaved!)
    act(() => {
      result.current.updateAllMembersRsvp('se-brunch', 'declined');
      result.current.updateAllMembersRsvp('se-afterparty', 'attending');
    });

    let ok = false;
    await act(async () => {
      ok = await result.current.submitSingle('se-brunch');
    });

    expect(ok).toBe(true);
    const receipt = result.current.lastReceipt;
    expect(receipt).not.toBeNull();
    expect(receipt!.submissionScope).toBe('single');
    expect(receipt!.updatedEventId).toBe('se-brunch');
    expect(receipt!.updatedEventTitle).toBe('Farewell Brunch');
    expect(receipt!.savedEventCount).toBe(2);
    expect(receipt!.skippedEventCount).toBe(1);
    expect(receipt!.events.map((e) => e.subEventId)).toEqual(['se-ceremony', 'se-brunch']);
    expect(receipt!.events[0]).toEqual(
      expect.objectContaining({
        subEventId: 'se-ceremony',
        status: 'attending',
        attendingCount: 2,
        totalMembers: 2,
      })
    );
    expect(receipt!.events[1]).toEqual(
      expect.objectContaining({
        subEventId: 'se-brunch',
        status: 'declined',
        attendingCount: 0,
        totalMembers: 2,
      })
    );
  });

  it('builds a complete household receipt snapshot on submitSingle in legacy mode with zero skipped when all events are saved', async () => {
    const legacyEvents = [
      {
        id: 'se-ceremony',
        title: 'Wedding Ceremony',
        mealOptions: [],
        userRsvp: {
          status: 'attending' as const,
          plusOneCount: 0,
          dietaryNotes: '',
          mealSelections: [],
          customAnswers: {},
          plusOneNames: [],
        },
      },
      {
        id: 'se-brunch',
        title: 'Farewell Brunch',
        mealOptions: [],
        userRsvp: null,
      },
    ];

    let resolveFetch!: (val: unknown) => void;
    (global.fetch as jest.Mock).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        })
    );

    const { result } = renderHook(() =>
      useScheduleRsvpManager({
        initialEvents: legacyEvents,
      })
    );

    // Dirty brunch to declined and submit single
    act(() => {
      result.current.updateRsvp('se-brunch', { status: 'declined' });
    });

    let submitPromise!: Promise<boolean>;
    act(() => {
      submitPromise = result.current.submitSingle('se-brunch');
    });

    // While submitSingle is in flight, make an unsaved dirty edit to se-ceremony
    act(() => {
      result.current.updateRsvp('se-ceremony', { status: 'declined' });
    });

    await act(async () => {
      resolveFetch({
        ok: true,
        json: async () => ({
          success: true,
          data: [
            {
              id: 'rsvp-brunch',
              subEventId: 'se-brunch',
              status: 'declined',
              plusOneCount: 0,
              dietaryNotes: '',
            },
          ],
          emailReceipt: null,
        }),
      });
      const ok = await submitPromise;
      expect(ok).toBe(true);
    });

    const receipt = result.current.lastReceipt;
    expect(receipt).not.toBeNull();
    expect(receipt!.submissionScope).toBe('single');
    expect(receipt!.updatedEventId).toBe('se-brunch');
    expect(receipt!.updatedEventTitle).toBe('Farewell Brunch');
    expect(receipt!.savedEventCount).toBe(2);
    expect(receipt!.skippedEventCount).toBe(0);
    // se-ceremony in the receipt must reflect its persisted 'attending' baseline, not the unsaved dirty 'declined' edit
    expect(receipt!.events).toEqual([
      expect.objectContaining({
        subEventId: 'se-ceremony',
        status: 'attending',
        attendingCount: 1,
      }),
      expect.objectContaining({
        subEventId: 'se-brunch',
        status: 'declined',
        attendingCount: 0,
      }),
    ]);
  });

  it('preserves relational member mealOptionId, dietaryNotes, and event customAnswers across Attending -> Declined -> Attending', () => {
    const members = [
      { id: 'm-1', fullName: 'Elena Rivera', role: 'PRIMARY' as const, displayOrder: 0 },
    ];
    const { result } = renderHook(() =>
      useScheduleRsvpManager({
        householdMembers: members,
        initialEvents: [
          {
            id: 'se-dinner',
            title: 'Reception Dinner',
            mealOptions: [{ id: 'meal-salmon', label: 'Salmon', dietaryTags: [] }],
            customQuestions: [
              { id: 'q-song', prompt: 'Song request', type: 'text', required: false, options: [] },
            ],
            userRsvp: null,
          },
        ],
      })
    );

    act(() => {
      result.current.updateMemberRsvp('se-dinner', 'm-1', {
        status: 'attending',
        mealOptionId: 'meal-salmon',
        dietaryNotes: 'No shellfish',
      });
      result.current.updateRsvp('se-dinner', {
        customAnswers: { 'q-song': 'September' },
      });
    });

    act(() => {
      result.current.updateMemberRsvp('se-dinner', 'm-1', { status: 'declined' });
    });

    expect(result.current.getRsvpState('se-dinner').current.status).toBe('declined');
    expect(result.current.getRsvpState('se-dinner').current.memberRsvps?.[0]).toEqual(
      expect.objectContaining({
        householdMemberId: 'm-1',
        status: 'declined',
        mealOptionId: 'meal-salmon',
        dietaryNotes: 'No shellfish',
      })
    );
    expect(result.current.getRsvpState('se-dinner').current.customAnswers).toEqual({
      'q-song': 'September',
    });

    // Toggling back to Attending restores all selections intact
    act(() => {
      result.current.updateMemberRsvp('se-dinner', 'm-1', { status: 'attending' });
    });

    const restored = result.current.getRsvpState('se-dinner').current;
    expect(restored.status).toBe('attending');
    expect(restored.memberRsvps?.[0]).toEqual(
      expect.objectContaining({
        householdMemberId: 'm-1',
        status: 'attending',
        mealOptionId: 'meal-salmon',
        dietaryNotes: 'No shellfish',
      })
    );
    expect(restored.customAnswers).toEqual({ 'q-song': 'September' });
  });

  it('preserves all household member meals, dietaryNotes, and customAnswers across All Declined -> All Attending', () => {
    const members = [
      { id: 'm-1', fullName: 'Elena Rivera', role: 'PRIMARY' as const, displayOrder: 0 },
      { id: 'm-2', fullName: 'Marco Rivera', role: 'PARTNER' as const, displayOrder: 1 },
    ];
    const { result } = renderHook(() =>
      useScheduleRsvpManager({
        householdMembers: members,
        initialEvents: [
          {
            id: 'se-dinner',
            title: 'Reception Dinner',
            mealOptions: [
              { id: 'meal-salmon', label: 'Salmon', dietaryTags: [] },
              { id: 'meal-risotto', label: 'Risotto', dietaryTags: [] },
            ],
            customQuestions: [
              { id: 'q-shuttle', prompt: 'Need shuttle?', type: 'text', required: false, options: [] },
            ],
            userRsvp: null,
          },
        ],
      })
    );

    act(() => {
      result.current.updateAllMembersRsvp('se-dinner', 'attending');
      result.current.updateMemberRsvp('se-dinner', 'm-1', {
        mealOptionId: 'meal-salmon',
        dietaryNotes: 'Dairy free',
      });
      result.current.updateMemberRsvp('se-dinner', 'm-2', {
        mealOptionId: 'meal-risotto',
        dietaryNotes: 'Nut allergy',
      });
      result.current.updateRsvp('se-dinner', {
        customAnswers: { 'q-shuttle': 'Yes please' },
      });
    });

    act(() => {
      result.current.updateAllMembersRsvp('se-dinner', 'declined');
    });
    expect(result.current.getRsvpState('se-dinner').current.status).toBe('declined');

    act(() => {
      result.current.updateAllMembersRsvp('se-dinner', 'attending');
    });

    const restored = result.current.getRsvpState('se-dinner').current;
    expect(restored.status).toBe('attending');
    expect(restored.memberRsvps).toEqual([
      expect.objectContaining({
        householdMemberId: 'm-1',
        status: 'attending',
        mealOptionId: 'meal-salmon',
        dietaryNotes: 'Dairy free',
      }),
      expect.objectContaining({
        householdMemberId: 'm-2',
        status: 'attending',
        mealOptionId: 'meal-risotto',
        dietaryNotes: 'Nut allergy',
      }),
    ]);
    expect(restored.customAnswers).toEqual({ 'q-shuttle': 'Yes please' });
  });

  it('preserves legacy plusOneCount, mealSelections, plusOneNames, and customAnswers across Attending -> Declined -> Attending', () => {
    const { result } = renderHook(() =>
      useScheduleRsvpManager({
        maxPlusOnes: 2,
        initialEvents: [
          {
            id: 'se-legacy',
            title: 'Legacy Dinner',
            mealOptions: [
              { id: 'm-salmon', label: 'Salmon', dietaryTags: [] },
              { id: 'm-beef', label: 'Beef', dietaryTags: [] },
            ],
            customQuestions: [
              { id: 'q-song', prompt: 'Song', type: 'text', required: false, options: [] },
            ],
            userRsvp: null,
          },
        ],
      })
    );

    act(() => {
      result.current.updateRsvp('se-legacy', {
        status: 'attending',
        plusOneCount: 1,
        mealSelections: ['m-salmon', 'm-beef'],
        plusOneNames: ['Jordan Taylor'],
        customAnswers: { 'q-song': 'Dancing Queen' },
      });
    });

    act(() => {
      result.current.updateRsvp('se-legacy', { status: 'declined' });
    });
    expect(result.current.getRsvpState('se-legacy').current.status).toBe('declined');

    act(() => {
      result.current.updateRsvp('se-legacy', { status: 'attending' });
    });

    const restored = result.current.getRsvpState('se-legacy').current;
    expect(restored.status).toBe('attending');
    expect(restored.plusOneCount).toBe(1);
    expect(restored.mealSelections).toEqual(['m-salmon', 'm-beef']);
    expect(restored.plusOneNames).toEqual(['Jordan Taylor']);
    expect(restored.customAnswers).toEqual({ 'q-song': 'Dancing Queen' });
  });

  it('reports isDirty as false when toggling a saved Declined RSVP to Attending, editing fields, and returning to Declined', () => {
    // 1. Relational mode
    const members = [
      { id: 'm-1', fullName: 'Elena Rivera', role: 'PRIMARY' as const, displayOrder: 0 },
    ];
    const { result: relResult } = renderHook(() =>
      useScheduleRsvpManager({
        householdMembers: members,
        initialEvents: [
          {
            id: 'se-rel',
            title: 'Dinner',
            mealOptions: [{ id: 'm-salmon', label: 'Salmon', dietaryTags: [] }],
            customQuestions: [
              { id: 'q-1', prompt: 'Song', type: 'text', required: false, options: [] },
            ],
            userRsvp: {
              status: 'declined',
              plusOneCount: 0,
              dietaryNotes: '',
              memberRsvps: [
                { householdMemberId: 'm-1', status: 'declined', mealOptionId: '', dietaryNotes: '' },
              ],
            },
          },
        ],
      })
    );

    expect(relResult.current.getRsvpState('se-rel').isDirty).toBe(false);

    act(() => {
      relResult.current.updateMemberRsvp('se-rel', 'm-1', {
        status: 'attending',
        mealOptionId: 'm-salmon',
        dietaryNotes: 'No dairy',
      });
      relResult.current.updateRsvp('se-rel', { customAnswers: { 'q-1': 'Hello' } });
    });
    expect(relResult.current.getRsvpState('se-rel').isDirty).toBe(true);

    act(() => {
      relResult.current.updateMemberRsvp('se-rel', 'm-1', { status: 'declined' });
    });
    expect(relResult.current.getRsvpState('se-rel').isDirty).toBe(false);
    expect(relResult.current.dirtyCount).toBe(0);

    // 2. Legacy mode
    const { result: legacyResult } = renderHook(() =>
      useScheduleRsvpManager({
        maxPlusOnes: 1,
        initialEvents: [
          {
            id: 'se-legacy',
            title: 'Brunch',
            mealOptions: [{ id: 'm-pancakes', label: 'Pancakes', dietaryTags: [] }],
            userRsvp: {
              status: 'declined',
              plusOneCount: 0,
              dietaryNotes: '',
              mealSelections: [],
              plusOneNames: [],
              customAnswers: {},
            },
          },
        ],
      })
    );

    expect(legacyResult.current.getRsvpState('se-legacy').isDirty).toBe(false);

    act(() => {
      legacyResult.current.updateRsvp('se-legacy', {
        status: 'attending',
        plusOneCount: 1,
        mealSelections: ['m-pancakes', 'm-pancakes'],
        plusOneNames: ['Sam Lee'],
        customAnswers: { 'q-1': 'Yes' },
      });
    });
    expect(legacyResult.current.getRsvpState('se-legacy').isDirty).toBe(true);

    act(() => {
      legacyResult.current.updateRsvp('se-legacy', { status: 'declined' });
    });
    expect(legacyResult.current.getRsvpState('se-legacy').isDirty).toBe(false);
    expect(legacyResult.current.dirtyCount).toBe(0);
  });

  it('clears hidden declined values from local state after successful save even when server returns empty data array, and preserves them across draft hydration while dirty', async () => {
    const members = [
      { id: 'm-1', fullName: 'Elena Rivera', role: 'PRIMARY' as const, displayOrder: 0 },
    ];
    const { result } = renderHook(() =>
      useScheduleRsvpManager({
        householdMembers: members,
        initialEvents: [
          {
            id: 'se-dinner',
            title: 'Dinner',
            mealOptions: [{ id: 'm-salmon', label: 'Salmon', dietaryTags: [] }],
            customQuestions: [
              { id: 'q-1', prompt: 'Song', type: 'text', required: false, options: [] },
            ],
            userRsvp: {
              status: 'attending',
              plusOneCount: 0,
              dietaryNotes: '',
              customAnswers: { 'q-1': 'September' },
              memberRsvps: [
                {
                  householdMemberId: 'm-1',
                  status: 'attending',
                  mealOptionId: 'm-salmon',
                  dietaryNotes: 'No nuts',
                },
              ],
            },
          },
        ],
      })
    );

    // Hydrate a dirty draft that has declined status alongside preserved selections
    act(() => {
      result.current.hydrateDraftEvents({
        'se-dinner': {
          status: 'declined',
          plusOneCount: 0,
          dietaryNotes: '',
          mealSelections: [],
          customAnswers: { 'q-1': 'September' },
          plusOneNames: [],
          memberRsvps: [
            {
              householdMemberId: 'm-1',
              status: 'declined',
              mealOptionId: 'm-salmon',
              dietaryNotes: 'No nuts',
            },
          ],
        },
      });
    });

    expect(result.current.getRsvpState('se-dinner').isDirty).toBe(true);
    expect(result.current.getRsvpState('se-dinner').current.memberRsvps?.[0]?.mealOptionId).toBe(
      'm-salmon'
    );
    expect(result.current.getRsvpState('se-dinner').current.customAnswers).toEqual({
      'q-1': 'September',
    });

    // Save the declined RSVP with empty data array returned from server
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ success: true, data: [] }),
    });

    let ok = false;
    await act(async () => {
      ok = await result.current.submitSingle('se-dinner');
    });
    expect(ok).toBe(true);

    // Post-save local state clears hidden declined values
    const saved = result.current.getRsvpState('se-dinner');
    expect(saved.isDirty).toBe(false);
    expect(saved.current.status).toBe('declined');
    expect(saved.current.customAnswers).toEqual({});
    expect(saved.current.memberRsvps?.[0]).toEqual(
      expect.objectContaining({
        householdMemberId: 'm-1',
        status: 'declined',
        mealOptionId: '',
        dietaryNotes: '',
      })
    );
  });

  it('tracks batchErrorKind and lastFailedSubmission across single server failures, validation errors, and closed RSVPs', async () => {
    const { result } = renderHook(() =>
      useScheduleRsvpManager({ initialEvents: sampleEvents })
    );

    // 1. Validation error sets batchErrorKind='validation' and keeps liveMessage null
    await act(async () => {
      await result.current.submitSingle('event-1');
    });
    expect(result.current.batchErrorKind).toBe('validation');
    expect(result.current.lastFailedSubmission).toBeNull();
    expect(result.current.liveMessage).toBeNull();

    // 2. Single-event server error sets batchErrorKind='server', records subEventId, and populates liveMessage
    act(() => {
      result.current.updateRsvp('event-1', { status: 'attending' });
    });
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: async () => ({ success: false, error: 'Temporary server outage.' }),
    });
    await act(async () => {
      await result.current.submitSingle('event-1');
    });
    expect(result.current.batchError).toBe('Temporary server outage.');
    expect(result.current.batchErrorKind).toBe('server');
    expect(result.current.lastFailedSubmission).toEqual({
      scope: 'single',
      subEventId: 'event-1',
    });
    expect(result.current.liveMessage).toBe('Temporary server outage.');

    // 3. HTTP 403 RSVP closed sets batchErrorKind='closed' and clears lastFailedSubmission
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: false,
      status: 403,
      json: async () => ({ success: false, error: 'RSVPs are now closed.' }),
    });
    await act(async () => {
      await result.current.submitSingle('event-1');
    });
    expect(result.current.batchErrorKind).toBe('closed');
    expect(result.current.lastFailedSubmission).toBeNull();
    expect(result.current.liveMessage).toBe('RSVPs are now closed.');
  });
});
