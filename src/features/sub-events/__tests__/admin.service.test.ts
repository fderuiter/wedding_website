import { SubEventAdminService } from '../admin.service';

describe('SubEventAdminService', () => {
  let service: SubEventAdminService;
  let mockPrismaClient: any;

  beforeEach(() => {
    mockPrismaClient = {
      subEvent: {
        findUnique: jest.fn(),
        findMany: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
      snapshotVersion: {
        create: jest.fn().mockResolvedValue({ id: 'snap-1' }),
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
    };
    mockPrismaClient.$transaction = jest.fn((cb: any) => cb(mockPrismaClient));

    service = new SubEventAdminService();
    service.repo.client = mockPrismaClient;
  });

  describe('create', () => {
    it('creates a sub-event with parsed startTime and endTime Date objects', async () => {
      mockPrismaClient.subEvent.create.mockImplementation(({ data }: any) =>
        Promise.resolve({ id: 'se-1', ...data })
      );

      const created = await service.create({
        title: '  Rehearsal Dinner  ',
        startTime: '2026-09-18T18:00:00.000Z',
        endTime: '2026-09-18T21:00:00.000Z',
        locationName: 'Sunset Bistro',
        isPrivate: true,
      });

      expect(created.title).toBe('Rehearsal Dinner');
      expect(mockPrismaClient.subEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          title: 'Rehearsal Dinner',
          startTime: new Date('2026-09-18T18:00:00.000Z'),
          endTime: new Date('2026-09-18T21:00:00.000Z'),
          locationName: 'Sunset Bistro',
          isPrivate: true,
        }),
      });
    });

    it('coerces empty or null startTime and endTime to null', async () => {
      mockPrismaClient.subEvent.create.mockImplementation(({ data }: any) =>
        Promise.resolve({ id: 'se-2', ...data })
      );

      await service.create({
        title: 'Welcome Drinks',
        startTime: '',
        endTime: null,
        isPrivate: false,
      });

      expect(mockPrismaClient.subEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          title: 'Welcome Drinks',
          startTime: null,
          endTime: null,
        }),
      });
    });

    it('rejects when title is empty', async () => {
      await expect(
        service.create({ title: '   ', isPrivate: true })
      ).rejects.toThrow('Validation Error: Title is required.');
    });

    it('rejects when endTime precedes startTime', async () => {
      await expect(
        service.create({
          title: 'Rehearsal Dinner',
          startTime: '2026-09-18T20:00:00.000Z',
          endTime: '2026-09-18T18:00:00.000Z',
          isPrivate: true,
        })
      ).rejects.toThrow('Validation Error: End time cannot precede start time.');

      expect(mockPrismaClient.subEvent.create).not.toHaveBeenCalled();
    });
  });

  describe('update', () => {
    it('updates schedule fields and allows clearing times to null', async () => {
      mockPrismaClient.subEvent.update.mockImplementation(({ where, data }: any) =>
        Promise.resolve({ id: where.id, ...data })
      );

      const updated = await service.update('se-1', {
        title: 'Updated Dinner',
        startTime: '2026-09-18T19:00:00.000Z',
        endTime: null,
      });

      expect(updated.title).toBe('Updated Dinner');
      expect(mockPrismaClient.subEvent.update).toHaveBeenCalledWith({
        where: { id: 'se-1' },
        data: {
          title: 'Updated Dinner',
          startTime: new Date('2026-09-18T19:00:00.000Z'),
          endTime: null,
        },
      });
    });

    it('rejects update when endTime precedes startTime in payload', async () => {
      await expect(
        service.update('se-1', {
          title: 'Updated Dinner',
          startTime: '2026-09-18T21:00:00.000Z',
          endTime: '2026-09-18T19:00:00.000Z',
        })
      ).rejects.toThrow('Validation Error: End time cannot precede start time.');

      expect(mockPrismaClient.subEvent.update).not.toHaveBeenCalled();
    });

    it('rejects partial update when endTime precedes existing startTime', async () => {
      mockPrismaClient.subEvent.findUnique.mockResolvedValue({
        id: 'se-1',
        title: 'Rehearsal Dinner',
        startTime: new Date('2026-09-18T19:00:00.000Z'),
        endTime: null,
        isPrivate: true,
      });

      await expect(
        service.update('se-1', {
          endTime: '2026-09-18T17:30:00.000Z',
        })
      ).rejects.toThrow('Validation Error: End time cannot precede start time.');

      expect(mockPrismaClient.subEvent.update).not.toHaveBeenCalled();
    });
  });

  describe('mealOptions and customQuestions JSONB validation', () => {
    it('validates, trims, and persists structured mealOptions and customQuestions', async () => {
      mockPrismaClient.subEvent.create.mockImplementation(({ data }: any) =>
        Promise.resolve({ id: 'se-meals', ...data })
      );

      const created = await service.create({
        title: 'Evening Reception',
        isPrivate: false,
        mealOptions: [
          {
            id: 'meal-salmon',
            label: '  Herb-Crusted Salmon  ',
            description: '  Lemon dill butter  ',
            dietaryTags: ['Gluten-Free', 'gluten-free', 'dairy-free'],
          },
        ],
        customQuestions: [
          {
            id: 'q-shuttle',
            prompt: '  Will you take the hotel shuttle?  ',
            type: 'choice',
            required: true,
            options: ['  Yes, round-trip  ', 'No, driving'],
          },
          {
            id: 'q-song',
            prompt: 'Song request',
            type: 'text',
            required: false,
            options: ['ignored for text'],
          },
        ],
      } as any);

      expect(created.mealOptions).toEqual([
        {
          id: 'meal-salmon',
          label: 'Herb-Crusted Salmon',
          description: 'Lemon dill butter',
          dietaryTags: ['gluten-free', 'dairy-free'],
        },
      ]);
      expect(created.customQuestions).toEqual([
        {
          id: 'q-shuttle',
          prompt: 'Will you take the hotel shuttle?',
          type: 'choice',
          required: true,
          options: ['Yes, round-trip', 'No, driving'],
        },
        {
          id: 'q-song',
          prompt: 'Song request',
          type: 'text',
          required: false,
          options: [],
        },
      ]);
    });

    it('rejects duplicate meal option IDs', async () => {
      await expect(
        service.create({
          title: 'Evening Reception',
          mealOptions: [
            { id: 'dup-id', label: 'Beef', dietaryTags: [] },
            { id: 'dup-id', label: 'Chicken', dietaryTags: [] },
          ],
        } as any)
      ).rejects.toThrow(/Duplicate meal option ID/i);
    });

    it('rejects multiple-choice questions with zero options', async () => {
      await expect(
        service.create({
          title: 'Evening Reception',
          customQuestions: [
            {
              id: 'q-invalid',
              prompt: 'Pick a shuttle time',
              type: 'choice',
              required: true,
              options: [],
            },
          ],
        } as any)
      ).rejects.toThrow(/at least one option/i);
    });

    it('rejects meal options with empty labels', async () => {
      await expect(
        service.update('se-1', {
          mealOptions: [{ id: 'm-1', label: '   ', dietaryTags: [] }],
        } as any)
      ).rejects.toThrow(/Meal option label is required/i);
    });

    it('migrates renamed choice answers and refreshes InvitationCode RSVP projections transactionally on update and delete', async () => {
      const updatedSubEventRecord = {
        id: 'se-1',
        title: 'Evening Reception',
        mealOptions: [
          { id: 'm-salmon', label: 'Citrus Salmon', dietaryTags: ['dairy-free'] },
          { id: 'm-kids', label: 'Kids Mac & Cheese', dietaryTags: ['kids'] },
        ],
        customQuestions: [
          {
            id: 'q-shuttle',
            prompt: 'Shuttle pickup?',
            type: 'choice',
            required: true,
            options: ['Grand Lobby 4:30pm', 'Self-drive'],
          },
        ],
      };

      mockPrismaClient.subEventRsvp = {
        findMany: jest
          .fn()
          // 1st call: admin.service.update queries existing RSVPs for subEventId='se-1'
          .mockResolvedValueOnce([
            {
              id: 'rsvp-1',
              invitationCodeId: 'inv-1',
              subEventId: 'se-1',
              status: 'attending',
              plusOneCount: 1,
              dietaryNotes: 'No dairy',
              mealSelections: ['m-salmon', 'm-kids'],
              customAnswers: { 'q-shuttle': 'Hotel Lobby 4pm' },
              plusOneNames: ['Sam Child'],
            },
          ])
          // 2nd call: syncInvitationCodeFromDbRsvps queries updated RSVPs with subEvent included
          .mockResolvedValueOnce([
            {
              id: 'rsvp-1',
              invitationCodeId: 'inv-1',
              subEventId: 'se-1',
              status: 'attending',
              plusOneCount: 1,
              dietaryNotes: 'No dairy',
              mealSelections: ['m-salmon', 'm-kids'],
              customAnswers: { 'q-shuttle': 'Grand Lobby 4:30pm' },
              plusOneNames: ['Sam Child'],
              subEvent: updatedSubEventRecord,
            },
          ])
          // 3rd call: admin.service.delete queries affected invitationCodeIds before deleting se-1
          .mockResolvedValueOnce([{ invitationCodeId: 'inv-1' }])
          // 4th call: syncInvitationCodeFromDbRsvps queries remaining RSVPs after se-1 cascaded
          .mockResolvedValueOnce([]),
        update: jest.fn().mockResolvedValue({}),
      };
      mockPrismaClient.invitationCode = {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'inv-1',
            guestName: 'Alex Parent',
            used: true,
            usedAt: new Date('2026-06-01T00:00:00.000Z'),
            plusOneAllocations: 1,
            plusOneFirstName: 'Sam',
            plusOneLastName: 'Child',
            dietaryNotes: 'No dairy',
            extraFields: { attendanceStatus: 'attending', mealSummary: 'Stale summary' },
          },
        ]),
        update: jest.fn().mockImplementation(({ where, data }: any) =>
          Promise.resolve({ id: where.id, ...data })
        ),
      };
      mockPrismaClient.subEvent.update.mockImplementation(({ where, data }: any) =>
        Promise.resolve({ id: where.id, ...data })
      );

      await service.update('se-1', {
        title: 'Evening Reception',
        mealOptions: [
          { id: 'm-salmon', label: 'Citrus Salmon', dietaryTags: ['dairy-free'] },
          { id: 'm-kids', label: 'Kids Mac & Cheese', dietaryTags: ['kids'] },
        ],
        customQuestions: [
          {
            id: 'q-shuttle',
            prompt: 'Shuttle pickup?',
            type: 'choice',
            required: true,
            options: ['Grand Lobby 4:30pm', 'Self-drive'],
          },
        ],
        choiceRenames: {
          'q-shuttle': {
            'Hotel Lobby 4pm': 'Grand Lobby 4:30pm',
          },
        },
      } as any);

      expect(mockPrismaClient.subEvent.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'se-1' },
          data: expect.not.objectContaining({ choiceRenames: expect.anything() }),
        })
      );
      expect(mockPrismaClient.subEventRsvp.update).toHaveBeenCalledWith({
        where: { id: 'rsvp-1' },
        data: {
          customAnswers: { 'q-shuttle': 'Grand Lobby 4:30pm' },
        },
      });
      expect(mockPrismaClient.invitationCode.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'inv-1' },
          data: expect.objectContaining({
            extraFields: expect.objectContaining({
              mealSummary:
                'Alex Parent: Citrus Salmon (dairy-free); Sam Child: Kids Mac & Cheese (kids)',
              customAnswersSummary: 'Shuttle pickup?: Grand Lobby 4:30pm',
            }),
          }),
        })
      );

      // Deleting the sub-event resyncs affected invitations excluding the deleted sub-event
      mockPrismaClient.invitationCode.update.mockClear();
      mockPrismaClient.subEvent.delete.mockResolvedValue({ id: 'se-1' });

      await service.delete('se-1');
      expect(mockPrismaClient.subEvent.delete).toHaveBeenCalledWith({ where: { id: 'se-1' } });
      expect(mockPrismaClient.invitationCode.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'inv-1' },
          data: expect.objectContaining({
            used: false,
            extraFields: {},
          }),
        })
      );
    });

    it('skips SubEventRsvp queries and InvitationCode resyncs when title, mealOptions, and customQuestions match existing configuration', async () => {
      mockPrismaClient.subEvent.findUnique.mockResolvedValue({
        id: 'se-1',
        title: 'Evening Reception',
        description: 'Old description',
        locationName: 'Old Hall',
        location: '100 Main St',
        category: 'Reception',
        startTime: new Date('2026-09-18T18:00:00.000Z'),
        endTime: new Date('2026-09-18T22:00:00.000Z'),
        isPrivate: false,
        mealOptions: [
          {
            id: 'm-salmon',
            label: 'Citrus Salmon',
            description: 'Lemon butter',
            dietaryTags: ['dairy-free', 'gluten-free'],
          },
        ],
        customQuestions: [
          {
            id: 'q-shuttle',
            prompt: 'Shuttle pickup?',
            type: 'choice',
            required: true,
            options: ['Hotel Lobby 4pm', 'Self-drive'],
          },
        ],
      });
      mockPrismaClient.subEvent.update.mockImplementation(({ where, data }: any) =>
        Promise.resolve({ id: where.id, ...data })
      );
      mockPrismaClient.subEventRsvp = {
        findMany: jest.fn(),
        update: jest.fn(),
      };
      mockPrismaClient.invitationCode = {
        findMany: jest.fn(),
        update: jest.fn(),
      };

      await service.update('se-1', {
        title: '  Evening Reception  ',
        description: 'Updated parking instructions',
        locationName: 'Grand Ballroom',
        location: '200 Ocean Ave',
        category: 'Dinner',
        startTime: '2026-09-18T18:30:00.000Z',
        endTime: '2026-09-18T23:00:00.000Z',
        isPrivate: true,
        mealOptions: [
          {
            id: 'm-salmon',
            label: '  Citrus Salmon  ',
            description: '  Lemon butter  ',
            dietaryTags: ['Dairy-Free', 'Gluten-Free'],
          },
        ],
        customQuestions: [
          {
            id: 'q-shuttle',
            prompt: '  Shuttle pickup?  ',
            type: 'choice',
            required: true,
            options: ['  Hotel Lobby 4pm  ', 'Self-drive'],
          },
        ],
      });

      expect(mockPrismaClient.subEvent.update).toHaveBeenCalledTimes(1);
      expect(mockPrismaClient.subEventRsvp.findMany).not.toHaveBeenCalled();
      expect(mockPrismaClient.subEventRsvp.update).not.toHaveBeenCalled();
      expect(mockPrismaClient.invitationCode.findMany).not.toHaveBeenCalled();
      expect(mockPrismaClient.invitationCode.update).not.toHaveBeenCalled();
    });

    it('trims attireRules up to 300 characters and rejects >300-character attireRules or endTime without startTime', async () => {
      const { SubEventSchema, SubEventInputSchema, SubEventUpdateInputSchema } = await import(
        '../schemas'
      );

      const validInput = SubEventInputSchema.parse({
        title: 'Farewell Brunch',
        attireRules: '  Smart Casual  ',
      });
      expect(validInput.attireRules).toBe('Smart Casual');

      expect(
        SubEventSchema.safeParse({
          id: 'se-end-only',
          title: 'Broken Event',
          startTime: null,
          endTime: '2026-09-20T18:00:00.000Z',
        }).success
      ).toBe(false);

      expect(
        SubEventInputSchema.safeParse({
          title: 'Broken Event',
          endTime: '2026-09-20T18:00:00.000Z',
        }).success
      ).toBe(false);

      expect(
        SubEventUpdateInputSchema.safeParse({
          startTime: '',
          endTime: '2026-09-20T18:00:00.000Z',
        }).success
      ).toBe(false);

      expect(
        SubEventInputSchema.safeParse({
          title: 'Too Long Attire',
          attireRules: 'x'.repeat(301),
        }).success
      ).toBe(false);

      mockPrismaClient.subEvent.create.mockImplementation(({ data }: any) =>
        Promise.resolve({ id: 'se-created', ...data })
      );
      await service.create({
        title: '  Harbor Welcome  ',
        attireRules: '  Cocktail Attire  ',
      } as any);
      expect(mockPrismaClient.subEvent.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            title: 'Harbor Welcome',
            attireRules: 'Cocktail Attire',
          }),
        })
      );

      await expect(
        service.create({
          title: 'End Only Event',
          startTime: null,
          endTime: '2026-09-20T18:00:00.000Z',
        } as any)
      ).rejects.toThrow('Start time is required when an end time is provided.');

      await expect(
        service.create({
          title: 'Oversized Attire',
          attireRules: 'a'.repeat(301),
        } as any)
      ).rejects.toThrow('Dress code / attire cannot exceed 300 characters.');

      // Partial update setting endTime when existing DB row has startTime = null
      mockPrismaClient.subEvent.findUnique.mockResolvedValue({
        id: 'se-unscheduled',
        title: 'Farewell Brunch',
        startTime: null,
        endTime: null,
        isPrivate: false,
        mealOptions: [],
        customQuestions: [],
      });
      await expect(
        service.update('se-unscheduled', {
          endTime: '2026-09-20T18:00:00.000Z',
        })
      ).rejects.toThrow('Start time is required when an end time is provided.');
    });

    it('prunes deleted question IDs, removed choices, removed meal IDs, and InvitationCode.rsvpDraft on update', async () => {
      mockPrismaClient.subEvent.findUnique.mockResolvedValue({
        id: 'se-1',
        title: 'Evening Reception',
        isPrivate: false,
        mealOptions: [
          { id: 'm-salmon', label: 'Salmon', dietaryTags: [] },
          { id: 'm-beef', label: 'Beef', dietaryTags: [] },
        ],
        customQuestions: [
          {
            id: 'q-shuttle',
            prompt: 'Shuttle?',
            type: 'choice',
            required: false,
            options: ['5:30 PM', '6:00 PM'],
          },
          {
            id: 'q-deleted',
            prompt: 'Old question?',
            type: 'text',
            required: false,
            options: [],
          },
        ],
      });

      const rsvpUpdates: any[] = [];
      const memberMealUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
      const invCodeUpdates: any[] = [];

      mockPrismaClient.subEventRsvp = {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'rsvp-1',
            invitationCodeId: 'inv-1',
            customAnswers: {
              'q-shuttle': '6:00 PM',
              'q-deleted': 'Legacy reply',
            },
            mealSelections: ['m-salmon', 'm-beef'],
          },
        ]),
        update: jest.fn().mockImplementation((args: any) => {
          rsvpUpdates.push(args);
          return Promise.resolve({ id: args.where.id });
        }),
      };
      mockPrismaClient.subEventMemberRsvp = {
        updateMany: memberMealUpdateMany,
      };
      mockPrismaClient.invitationCode = {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'inv-1',
            extraFields: {
              rsvpDraft: {
                updatedAt: '2026-08-01T00:00:00.000Z',
                events: {
                  'se-1': {
                    status: 'attending',
                    mealSelections: ['m-salmon', 'm-beef'],
                    customAnswers: {
                      'q-shuttle': '6:00 PM',
                      'q-deleted': 'Draft legacy reply',
                    },
                    memberRsvps: [
                      {
                        householdMemberId: 'hm-1',
                        status: 'attending',
                        mealOptionId: 'm-beef',
                      },
                    ],
                  },
                },
              },
            },
          },
        ]),
        update: jest.fn().mockImplementation((args: any) => {
          invCodeUpdates.push(args);
          return Promise.resolve({ id: args.where.id });
        }),
      };
      mockPrismaClient.subEvent.update.mockImplementation(({ where, data }: any) =>
        Promise.resolve({ id: where.id, ...data })
      );

      // Remove m-beef, remove '6:00 PM' choice, and delete q-deleted
      await service.update('se-1', {
        mealOptions: [{ id: 'm-salmon', label: 'Salmon', dietaryTags: [] }],
        customQuestions: [
          {
            id: 'q-shuttle',
            prompt: 'Shuttle?',
            type: 'choice',
            required: false,
            options: ['5:30 PM'],
          },
        ],
      } as any);

      // SubEventRsvp row had deleted question, removed choice, and removed meal pruned
      expect(rsvpUpdates).toContainEqual({
        where: { id: 'rsvp-1' },
        data: {
          customAnswers: {},
          mealSelections: ['m-salmon'],
        },
      });

      // SubEventMemberRsvp cleared removed mealOptionId
      expect(memberMealUpdateMany).toHaveBeenCalledWith({
        where: {
          subEventRsvpId: { in: ['rsvp-1'] },
          mealOptionId: { not: null, notIn: ['m-salmon'] },
        },
        data: { mealOptionId: null },
      });

      // InvitationCode.extraFields.rsvpDraft pruned deleted question, removed choice, and removed meal
      expect(invCodeUpdates).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            where: { id: 'inv-1' },
            data: expect.objectContaining({
              extraFields: expect.objectContaining({
                rsvpDraft: expect.objectContaining({
                  events: expect.objectContaining({
                    'se-1': expect.objectContaining({
                      mealSelections: ['m-salmon', ''],
                      customAnswers: {},
                      memberRsvps: [
                        expect.objectContaining({
                          householdMemberId: 'hm-1',
                          mealOptionId: null,
                        }),
                      ],
                    }),
                  }),
                }),
              }),
            }),
          }),
        ])
      );
    });

    it('batches multiple mutated raw draft updates into a single UNNEST $executeRaw call with JSONB containment lookup', async () => {
      mockPrismaClient.subEvent.findUnique.mockResolvedValue({
        id: 'se-1',
        title: 'Evening Reception',
        isPrivate: false,
        mealOptions: [{ id: 'm-salmon', label: 'Salmon', dietaryTags: [] }],
        customQuestions: [
          {
            id: 'q-shuttle',
            prompt: 'Shuttle?',
            type: 'choice',
            required: false,
            options: ['5:30 PM', '6:00 PM'],
          },
        ],
      });
      mockPrismaClient.subEvent.update.mockImplementation(({ where, data }: any) =>
        Promise.resolve({ id: where.id, ...data })
      );

      const queryCalls: Array<{ sql: string; values: unknown[] }> = [];
      const executeCalls: Array<{ sql: string; values: unknown[] }> = [];

      mockPrismaClient.$queryRaw = jest.fn().mockImplementation((query: any) => {
        const sql = Array.isArray(query?.strings) ? query.strings.join('?') : String(query);
        queryCalls.push({ sql, values: Array.isArray(query?.values) ? query.values : [] });
        if (sql.includes('SELECT "id", "extraFields"')) {
          return Promise.resolve([
            {
              id: 'inv-1',
              extraFields: {
                rsvpDraft: {
                  updatedAt: '2026-08-01T00:00:00.000Z',
                  events: { 'se-1': { status: 'attending', customAnswers: { 'q-shuttle': '6:00 PM' } } },
                },
              },
            },
            {
              id: 'inv-2',
              extraFields: {
                rsvpDraft: {
                  updatedAt: '2026-08-01T00:00:00.000Z',
                  events: { 'se-1': { status: 'attending', customAnswers: { 'q-shuttle': '5:30 PM' } } },
                },
              },
            },
            {
              id: 'inv-3',
              extraFields: {
                rsvpDraft: {
                  updatedAt: '2026-08-01T00:00:00.000Z',
                  events: { 'se-1': { status: 'attending', customAnswers: { 'q-shuttle': '6:00 PM' } } },
                },
              },
            },
          ]);
        }
        return Promise.resolve([]);
      });
      mockPrismaClient.$executeRaw = jest.fn().mockImplementation((query: any) => {
        const sql = Array.isArray(query?.strings) ? query.strings.join('?') : String(query);
        executeCalls.push({ sql, values: Array.isArray(query?.values) ? query.values : [] });
        return Promise.resolve(2);
      });

      await service.update('se-1', {
        customQuestions: [
          {
            id: 'q-shuttle',
            prompt: 'Shuttle?',
            type: 'choice',
            required: false,
            options: ['5:30 PM'],
          },
        ],
      } as any);

      const draftLookupCall = queryCalls.find((c) => c.sql.includes('SELECT "id", "extraFields"'));
      expect(draftLookupCall).toBeDefined();
      expect(draftLookupCall!.sql).toContain('"extraFields" @>');
      expect(draftLookupCall!.values).toContain(
        JSON.stringify({ rsvpDraft: { events: { 'se-1': {} } } })
      );

      expect(executeCalls).toHaveLength(1);
      expect(executeCalls[0].sql).toContain('FROM UNNEST(');
      expect(executeCalls[0].sql).toContain('::text[]');
      expect(executeCalls[0].sql).toContain('::jsonb[]');
      expect(executeCalls[0].values).toContainEqual(['inv-1', 'inv-3']);
    });

    it('skips bulk draft $executeRaw UPDATE when no returned drafts mutate', async () => {
      mockPrismaClient.subEvent.findUnique.mockResolvedValue({
        id: 'se-1',
        title: 'Evening Reception',
        isPrivate: false,
        mealOptions: [],
        customQuestions: [
          {
            id: 'q-shuttle',
            prompt: 'Shuttle?',
            type: 'choice',
            required: false,
            options: ['5:30 PM', '6:00 PM'],
          },
        ],
      });
      mockPrismaClient.subEvent.update.mockImplementation(({ where, data }: any) =>
        Promise.resolve({ id: where.id, ...data })
      );
      mockPrismaClient.$queryRaw = jest.fn().mockImplementation((query: any) => {
        const sql = Array.isArray(query?.strings) ? query.strings.join('?') : String(query);
        if (sql.includes('SELECT "id", "extraFields"')) {
          return Promise.resolve([
            {
              id: 'inv-1',
              extraFields: {
                rsvpDraft: {
                  updatedAt: '2026-08-01T00:00:00.000Z',
                  events: { 'se-1': { status: 'attending', customAnswers: { 'q-shuttle': '5:30 PM' } } },
                },
              },
            },
          ]);
        }
        return Promise.resolve([]);
      });
      mockPrismaClient.$executeRaw = jest.fn().mockResolvedValue(0);

      await service.update('se-1', {
        customQuestions: [
          {
            id: 'q-shuttle',
            prompt: 'Shuttle?',
            type: 'choice',
            required: false,
            options: ['5:30 PM'],
          },
        ],
      } as any);

      expect(mockPrismaClient.$executeRaw).not.toHaveBeenCalled();
    });

    it('runs ORM fallback draft updates in bounded concurrent batches', async () => {
      mockPrismaClient.subEvent.findUnique.mockResolvedValue({
        id: 'se-1',
        title: 'Evening Reception',
        isPrivate: false,
        mealOptions: [],
        customQuestions: [
          {
            id: 'q-shuttle',
            prompt: 'Shuttle?',
            type: 'choice',
            required: false,
            options: ['5:30 PM', '6:00 PM'],
          },
        ],
      });
      mockPrismaClient.subEvent.update.mockImplementation(({ where, data }: any) =>
        Promise.resolve({ id: where.id, ...data })
      );
      mockPrismaClient.subEventRsvp = {
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn(),
      };

      const invites = Array.from({ length: 60 }, (_, idx) => ({
        id: `inv-batch-${idx + 1}`,
        extraFields: {
          rsvpDraft: {
            updatedAt: '2026-08-01T00:00:00.000Z',
            events: {
              'se-1': {
                status: 'attending',
                customAnswers: {
                  'q-shuttle': idx < 55 ? '6:00 PM' : '5:30 PM',
                },
              },
            },
          },
        },
      }));

      let inFlight = 0;
      let maxInFlight = 0;
      const updatedIds: string[] = [];

      mockPrismaClient.invitationCode = {
        findMany: jest.fn().mockResolvedValue(invites),
        update: jest.fn().mockImplementation(async ({ where }: any) => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise((resolve) => setTimeout(resolve, 5));
          updatedIds.push(where.id);
          inFlight -= 1;
          return { id: where.id };
        }),
      };

      await service.update('se-1', {
        customQuestions: [
          {
            id: 'q-shuttle',
            prompt: 'Shuttle?',
            type: 'choice',
            required: false,
            options: ['5:30 PM'],
          },
        ],
      } as any);

      expect(updatedIds).toHaveLength(55);
      expect(maxInFlight).toBeGreaterThan(1);
      expect(maxInFlight).toBeLessThanOrEqual(25);
    });
  });
});
