/** @jest-environment node */

import fs from 'fs';
import path from 'path';
import PDFDocument from 'pdfkit';
import { generateAveryCardsPdf, generateSeatingChartPdf } from '../pdf.service';
import { computeSeatPosition, resolveSeatAssignments } from '../seatLayout';
import { SeatingTableDTO } from '../schemas';
import { InvitationCodeDTO } from '@/features/registry';

describe('pdf.service - generateSeatingChartPdf', () => {
  const mockTables: SeatingTableDTO[] = [
    {
      id: 'table-1',
      name: 'Table 1 (Round)',
      shape: 'round',
      capacity: 8,
      x: 50,
      y: 50,
      width: 120,
      height: 120,
      rotation: 0,
      isSample: false,
      invitationCodes: [
        {
          id: 'guest-1',
          guestName: 'Alice Johnson',
          code: 'INV100',
          seatNumber: 1,
          dietaryNotes: 'Vegetarian',
        } as InvitationCodeDTO,
        {
          id: 'guest-2',
          guestName: 'Bob Smith',
          code: 'INV101',
          seatNumber: 2,
        } as InvitationCodeDTO,
      ],
    },
    {
      id: 'table-2',
      name: 'Table 2 (Rectangular)',
      shape: 'rectangular',
      capacity: 4,
      x: 250,
      y: 50,
      width: 160,
      height: 100,
      rotation: 0,
      isSample: false,
      invitationCodes: [],
    },
  ];

  const mockUnassignedGuests: InvitationCodeDTO[] = [
    {
      id: 'guest-3',
      guestName: 'Charlie Brown',
      code: 'INV102',
      dietaryNotes: 'Gluten Free',
    } as InvitationCodeDTO,
  ];

  it('generates a valid PDF buffer with PDF magic bytes', async () => {
    const pdfBuffer = await generateSeatingChartPdf(mockTables, mockUnassignedGuests, {
      siteTitle: 'Sarah & David Wedding',
      weddingDate: 'October 25, 2026',
    });

    expect(Buffer.isBuffer(pdfBuffer)).toBe(true);
    expect(pdfBuffer.length).toBeGreaterThan(500);

    // PDF files start with %PDF-
    const header = pdfBuffer.slice(0, 5).toString('ascii');
    expect(header).toBe('%PDF-');
  });

  it('handles empty tables and guest arrays gracefully', async () => {
    const pdfBuffer = await generateSeatingChartPdf([], [], {
      siteTitle: 'Empty Event Seating',
    });

    expect(Buffer.isBuffer(pdfBuffer)).toBe(true);
    expect(pdfBuffer.length).toBeGreaterThan(300);

    const header = pdfBuffer.slice(0, 5).toString('ascii');
    expect(header).toBe('%PDF-');
  });

  it('handles over-capacity tables', async () => {
    const overCapacityTable: SeatingTableDTO = {
      id: 'table-over',
      name: 'VIP Table',
      shape: 'round',
      capacity: 2,
      x: 10,
      y: 10,
      width: 100,
      height: 100,
      rotation: 0,
      isSample: false,
      invitationCodes: [
        { id: 'g1', guestName: 'Guest 1', code: 'C1', seatNumber: 1 } as InvitationCodeDTO,
        { id: 'g2', guestName: 'Guest 2', code: 'C2', seatNumber: 2 } as InvitationCodeDTO,
        { id: 'g3', guestName: 'Guest 3', code: 'C3', seatNumber: 3 } as InvitationCodeDTO,
      ],
    };

    const pdfBuffer = await generateSeatingChartPdf([overCapacityTable], []);
    expect(Buffer.isBuffer(pdfBuffer)).toBe(true);
    expect(pdfBuffer.slice(0, 5).toString('ascii')).toBe('%PDF-');
  });

  it('handles out-of-order explicit seat numbers and fallback guests without seat numbers', async () => {
    const tableWithComplexSeats: SeatingTableDTO = {
      id: 'table-complex',
      name: 'Head Table',
      shape: 'rectangular',
      capacity: 10,
      x: 100,
      y: 100,
      width: 200,
      height: 100,
      rotation: 0,
      isSample: false,
      invitationCodes: [
        { id: 'g10', guestName: 'Explicit Seat 10', code: 'C10', seatNumber: 10 } as InvitationCodeDTO,
        { id: 'g3', guestName: 'Explicit Seat 3', code: 'C3', seatNumber: 3 } as InvitationCodeDTO,
        { id: 'gUnassignedSeat', guestName: 'Fallback Positional Guest', code: 'CFALLBACK' } as InvitationCodeDTO,
      ],
    };

    const pdfBuffer = await generateSeatingChartPdf([tableWithComplexSeats], []);
    expect(Buffer.isBuffer(pdfBuffer)).toBe(true);
    expect(pdfBuffer.slice(0, 5).toString('ascii')).toBe('%PDF-');
  });

  it('renders large capacity tables efficiently with indexed seat lookup map', async () => {
    const largeGuests: InvitationCodeDTO[] = Array.from({ length: 150 }, (_, idx) => ({
      id: `g-${idx + 1}`,
      guestName: `Guest ${idx + 1}`,
      code: `CODE${idx + 1}`,
      seatNumber: idx + 1,
    })) as InvitationCodeDTO[];

    const largeTable: SeatingTableDTO = {
      id: 'table-large',
      name: 'Grand Ballroom Table',
      shape: 'round',
      capacity: 150,
      x: 0,
      y: 0,
      width: 500,
      height: 500,
      rotation: 0,
      isSample: false,
      invitationCodes: largeGuests,
    };

    const startTime = Date.now();
    const pdfBuffer = await generateSeatingChartPdf([largeTable], []);
    const duration = Date.now() - startTime;

    expect(Buffer.isBuffer(pdfBuffer)).toBe(true);
    expect(pdfBuffer.slice(0, 5).toString('ascii')).toBe('%PDF-');
    expect(duration).toBeLessThan(5000); // Should execute quickly in linear time
  });

  it('renders 1-sided head and sweetheart tables with dietary restriction indicators', async () => {
    const oneSidedTables: SeatingTableDTO[] = [
      {
        id: 'tbl-head',
        name: 'Head Table',
        shape: 'head',
        capacity: 6,
        x: 80,
        y: 60,
        width: 240,
        height: 80,
        rotation: 0,
        isSample: false,
        invitationCodes: [
          {
            id: 'g1',
            guestName: 'Taylor Morgan',
            code: 'BRIDE1',
            seatNumber: 1,
            dietaryNotes: 'Gluten-Free, Dairy-Free',
          } as InvitationCodeDTO,
        ],
      },
      {
        id: 'tbl-sweet',
        name: 'Sweetheart Table',
        shape: 'sweetheart',
        capacity: 2,
        x: 360,
        y: 60,
        width: 140,
        height: 80,
        rotation: 0,
        isSample: false,
        invitationCodes: [
          {
            id: 'g2',
            guestName: 'Jordan Lee',
            code: 'GROOM1',
            seatNumber: 1,
          } as InvitationCodeDTO,
        ],
      },
    ];

    const pdfBuffer = await generateSeatingChartPdf(oneSidedTables, []);
    expect(Buffer.isBuffer(pdfBuffer)).toBe(true);
    expect(pdfBuffer.slice(0, 5).toString('ascii')).toBe('%PDF-');
    expect(pdfBuffer.length).toBeGreaterThan(600);
  });

  describe('Unified seat layout, PDF schematic non-duplication, and 24x24px target contracts', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('resolves sparse explicit seat numbers without array-index duplication and places unnumbered guests into open seats', () => {
      const guests: InvitationCodeDTO[] = [
        { id: 'bride', guestName: 'Bride', code: 'B1', seatNumber: 2 } as InvitationCodeDTO,
        { id: 'groom', guestName: 'Groom', code: 'G1', seatNumber: 3 } as InvitationCodeDTO,
      ];

      const sparseMap = resolveSeatAssignments(guests, 8);
      expect(sparseMap.size).toBe(2);
      expect(sparseMap.get(1)).toBeUndefined();
      expect(sparseMap.get(2)?.id).toBe('bride');
      expect(sparseMap.get(3)?.id).toBe('groom');

      const mixedMap = resolveSeatAssignments(
        [
          ...guests,
          { id: 'bestman', guestName: 'Best Man', code: 'BM1', seatNumber: null } as InvitationCodeDTO,
        ],
        8
      );
      expect(mixedMap.get(1)?.id).toBe('bestman');
      expect(mixedMap.get(2)?.id).toBe('bride');
      expect(mixedMap.get(3)?.id).toBe('groom');
    });

    it('computes symmetric 4-edge rectangular seat positions and 1-sided head/sweetheart top-edge positions', () => {
      const coords = Array.from({ length: 8 }, (_, idx) =>
        computeSeatPosition({
          shape: 'rectangular',
          seatNumber: idx + 1,
          capacity: 8,
          width: 250,
          height: 100,
          offset: 16,
        })
      );

      // Top edge: seats 1, 2 at 1/3 and 2/3 of 250
      expect(coords[0].x).toBeCloseTo(250 / 3, 5);
      expect(coords[0].y).toBe(-16);
      expect(coords[1].x).toBeCloseTo((250 * 2) / 3, 5);
      expect(coords[1].y).toBe(-16);

      // Right edge: seats 3, 4 at 1/3 and 2/3 of 100
      expect(coords[2].x).toBe(266);
      expect(coords[2].y).toBeCloseTo(100 / 3, 5);
      expect(coords[3].x).toBe(266);
      expect(coords[3].y).toBeCloseTo((100 * 2) / 3, 5);

      // Bottom edge: seats 5, 6 at 2/3 and 1/3 of 250
      expect(coords[4].x).toBeCloseTo((250 * 2) / 3, 5);
      expect(coords[4].y).toBe(116);
      expect(coords[5].x).toBeCloseTo(250 / 3, 5);
      expect(coords[5].y).toBe(116);

      // Left edge: seats 7, 8 at 2/3 and 1/3 of 100
      expect(coords[6].x).toBe(-16);
      expect(coords[6].y).toBeCloseTo((100 * 2) / 3, 5);
      expect(coords[7].x).toBe(-16);
      expect(coords[7].y).toBeCloseTo(100 / 3, 5);

      // 1-sided head table places all seats evenly along the single top edge
      const headCoords = Array.from({ length: 4 }, (_, idx) =>
        computeSeatPosition({
          shape: 'head',
          seatNumber: idx + 1,
          capacity: 4,
          width: 250,
          height: 90,
          offset: 18,
        })
      );
      expect(headCoords).toEqual([
        { x: 50, y: -18 },
        { x: 100, y: -18 },
        { x: 150, y: -18 },
        { x: 200, y: -18 },
      ]);
    });

    it('draws only occupied seats as filled dots in generateSeatingChartPdf when seats 2 and 3 are occupied on an 8-seat table', async () => {
      const drawnCircles: Array<{ x: number; y: number; r: number; fill?: string }> = [];
      const originalCircle = PDFDocument.prototype.circle;
      const originalFillAndStroke = PDFDocument.prototype.fillAndStroke;
      let pendingCircle: { x: number; y: number; r: number; fill?: string } | null = null;

      jest.spyOn(PDFDocument.prototype, 'circle').mockImplementation(function (
        this: PDFKit.PDFDocument,
        ...args: unknown[]
      ) {
        const [x, y, r] = args as [number, number, number];
        pendingCircle = { x, y, r };
        drawnCircles.push(pendingCircle);
        return originalCircle.call(this, x, y, r);
      });

      jest.spyOn(PDFDocument.prototype, 'fillAndStroke').mockImplementation(function (
        this: PDFKit.PDFDocument,
        ...args: unknown[]
      ) {
        const [fillColor, strokeColor] = args as [
          PDFKit.Mixins.ColorValue | undefined,
          PDFKit.Mixins.ColorValue | undefined,
        ];
        if (pendingCircle && typeof fillColor === 'string') {
          pendingCircle.fill = fillColor;
          pendingCircle = null;
        }
        return originalFillAndStroke.call(this, fillColor, strokeColor);
      });

      const headTable: SeatingTableDTO = {
        id: 'head-sparse',
        name: 'Head Table',
        shape: 'rectangular',
        capacity: 8,
        x: 275,
        y: 40,
        width: 250,
        height: 100,
        rotation: 0,
        isSample: false,
        invitationCodes: [
          {
            id: 'g-bride',
            guestName: 'Bride',
            code: 'BRIDE',
            seatNumber: 2,
            dietaryNotes: 'Gluten-Free',
          } as InvitationCodeDTO,
          {
            id: 'g-groom',
            guestName: 'Groom',
            code: 'GROOM',
            seatNumber: 3,
          } as InvitationCodeDTO,
        ],
      };

      const pdfBuffer = await generateSeatingChartPdf([headTable], []);
      expect(pdfBuffer.slice(0, 5).toString('ascii')).toBe('%PDF-');

      // 8 table seat dots + 3 legend dots (Assigned Seat, Available Seat, Dietary Restriction) = 11 circles total
      expect(drawnCircles).toHaveLength(11);
      const seatCircles = drawnCircles.slice(0, 8);
      const occupiedBlueSeats = seatCircles.filter((c) => c.fill === '#0284c7');
      const occupiedDietarySeats = seatCircles.filter((c) => c.fill === '#047857');
      const emptySeats = seatCircles.filter((c) => c.fill === '#ffffff');

      expect(occupiedDietarySeats).toHaveLength(1);
      expect(occupiedBlueSeats).toHaveLength(1);
      expect(emptySeats).toHaveLength(6);
      // Seat 1 (index 0) must be empty (#ffffff), while Seat 2 (index 1, dietary) and Seat 3 (index 2, assigned) are filled
      expect(seatCircles[0].fill).toBe('#ffffff');
      expect(seatCircles[1].fill).toBe('#047857');
      expect(seatCircles[2].fill).toBe('#0284c7');
    });

    it('enforces >= 24x24px target classes and per-guest unassign labels in floorplan and inspector source', () => {
      const canvasSrc = fs.readFileSync(
        path.resolve(__dirname, '../components/FloorplanCanvas.tsx'),
        'utf8'
      );
      const pageSrc = fs.readFileSync(
        path.resolve(__dirname, '../../../app/admin/dashboard/seating-chart/SeatingChartClient.tsx'),
        'utf8'
      );

      expect(canvasSrc).toContain('w-7 h-7 rounded-full');
      expect(canvasSrc).toContain('min-w-7 min-h-6');
      expect(pageSrc).toContain('min-w-6 min-h-6');
      expect(pageSrc).toContain('aria-label={`Unassign ${guest.guestName}`}');
    });

    it('strips secret guest.code values, renders zero-capacity landmarks without seat circles, and includes per-table meal totals and Avery cards', async () => {
      const tablesWithLandmarksAndMeals: SeatingTableDTO[] = [
        {
          id: 'tbl-meals',
          name: 'Orchard Table',
          shape: 'round',
          capacity: 6,
          x: 60,
          y: 60,
          width: 130,
          height: 130,
          rotation: 0,
          isSample: false,
          invitationCodes: [
            {
              id: 'g-orchard-1',
              guestName: 'Elena Gilbert',
              code: 'SECRET-ELENA-01',
              seatNumber: 1,
              plusOneSeatNumbers: [2],
              plusOneAllocations: 1,
              partyTags: [],
              isSample: false,
              dietaryNotes: 'Vegetarian',
              used: true,
              extraFields: {
                attending: true,
                plusOneNames: ['Damon Salvatore'],
                mealSelections: [
                  { attendeeName: 'Elena Gilbert', mealOptionLabel: 'Wild Mushroom Risotto', dietaryTags: ['vegetarian'] },
                  { attendeeName: 'Damon Salvatore', mealOptionLabel: 'Braised Short Rib' },
                ],
              },
            },
          ],
        },
        {
          id: 'lm-cake',
          name: 'Wedding Cake Display',
          shape: 'cake',
          capacity: 0,
          x: 260,
          y: 80,
          width: 90,
          height: 90,
          rotation: 0,
          isSample: false,
          invitationCodes: [],
        },
      ];

      const unassignedWithSecret: InvitationCodeDTO[] = [
        {
          id: 'g-unassigned-sec',
          guestName: 'Bonnie Bennett',
          code: 'SECRET-BONNIE-02',
          dietaryNotes: 'Gluten-Free',
        } as InvitationCodeDTO,
      ];

      const decodePdf = (buf: Buffer): string => {
        const raw = buf.toString('latin1');
        const hexDecoded = Array.from(raw.matchAll(/<([0-9a-fA-F]+)>/g))
          .map((m) => Buffer.from(m[1], 'hex').toString('latin1'))
          .join('');
        return `${raw}\n${hexDecoded}`;
      };

      const chartPdf = await generateSeatingChartPdf(tablesWithLandmarksAndMeals, unassignedWithSecret, {
        siteTitle: 'Orchard Reception',
      });
      const chartText = decodePdf(chartPdf);
      expect(chartText).toContain('Elena Gilbert');
      expect(chartText).toContain('Damon Salvatore');
      expect(chartText).toContain('Wild Mushroom Risotto: 1');
      expect(chartText).toContain('Braised Short Rib: 1');
      expect(chartText).not.toContain('SECRET-ELENA-01');
      expect(chartText).not.toContain('SECRET-BONNIE-02');

      const placeCardsPdf = await generateAveryCardsPdf(tablesWithLandmarksAndMeals, 'place-cards', {
        siteTitle: 'Orchard Reception',
      });
      const placeCardsText = decodePdf(placeCardsPdf);
      expect(placeCardsText).toContain('Elena Gilbert');
      expect(placeCardsText).toContain('Damon Salvatore');
      expect(placeCardsText).toContain('Orchard Table');
      expect(placeCardsText).toContain('Wild Mushroom Risotto');
      expect(placeCardsText).not.toContain('SECRET-ELENA-01');

      const escortCardsPdf = await generateAveryCardsPdf(tablesWithLandmarksAndMeals, 'escort-cards', {
        siteTitle: 'Orchard Reception',
      });
      const escortCardsText = decodePdf(escortCardsPdf);
      expect(escortCardsText).toContain('Damon Salvatore');
      expect(escortCardsText).toContain('Elena Gilbert');
      expect(escortCardsText).toContain('Orchard Table');
      expect(escortCardsText).not.toContain('SECRET-ELENA-01');
    });

    it('renders companion names, entrée selections, [KIDS] badge, and custom answers into PDF roster rows', async () => {
      const renderedTexts: string[] = [];
      const originalText = PDFDocument.prototype.text;

      const textSpy = jest.spyOn(PDFDocument.prototype, 'text').mockImplementation(function (
        this: PDFKit.PDFDocument,
        ...args: unknown[]
      ) {
        if (typeof args[0] === 'string') {
          renderedTexts.push(args[0]);
        }
        return (originalText as (...a: unknown[]) => PDFKit.PDFDocument).apply(this, args);
      });

      try {
        const enrichedTable: SeatingTableDTO = {
          id: 'tbl-meals',
          name: 'Reception Table 1',
          shape: 'round',
          capacity: 4,
          x: 50,
          y: 50,
          width: 120,
          height: 120,
          rotation: 0,
          isSample: false,
          invitationCodes: [
            {
              id: 'g-pdf-rich',
              guestName: 'Elena Gilbert',
              code: 'ELENA01',
              seatNumber: 1,
              dietaryNotes: 'No shellfish',
              extraFields: {
                attendanceStatus: 'attending',
                plusOneNames: ['Damon Salvatore', 'Bonnie Bennett'],
                dietaryTags: ['kids'],
                mealSummary: 'Reception - Elena Gilbert: Herb Salmon; Bonnie Bennett: Kids Pasta (kids)',
                customAnswersSummary: 'Reception - Shuttle?: Yes',
              },
            } as unknown as InvitationCodeDTO,
          ],
        };

        const pdfBuffer = await generateSeatingChartPdf([enrichedTable], []);
        expect(pdfBuffer.slice(0, 5).toString('ascii')).toBe('%PDF-');

        const combinedText = renderedTexts.join('\n');
        expect(combinedText).toContain('Damon Salvatore (Elena Gilbert +1)');
        expect(combinedText).toContain('Bonnie Bennett (Elena Gilbert +2)');
        expect(combinedText).toContain('[KIDS, DIET] No shellfish');
        expect(combinedText).toContain('Meals: Reception - Elena Gilbert: Herb Salmon');
        expect(combinedText).toContain('Responses: Reception - Shuttle?: Yes');
        expect(combinedText).not.toContain('ELENA01');
      } finally {
        textSpy.mockRestore();
      }
    });

    it('renders contiguous companion seat dots and party attendee headcount in generateSeatingChartPdf', async () => {
      const drawnCircles: Array<{ x: number; y: number; r: number; fill?: string }> = [];
      const renderedTexts: string[] = [];
      const originalCircle = PDFDocument.prototype.circle;
      const originalFillAndStroke = PDFDocument.prototype.fillAndStroke;
      const originalText = PDFDocument.prototype.text;
      let pendingCircle: { x: number; y: number; r: number; fill?: string } | null = null;

      jest.spyOn(PDFDocument.prototype, 'circle').mockImplementation(function (
        this: PDFKit.PDFDocument,
        ...args: unknown[]
      ) {
        const [x, y, r] = args as [number, number, number];
        pendingCircle = { x, y, r };
        drawnCircles.push(pendingCircle);
        return originalCircle.call(this, x, y, r);
      });

      jest.spyOn(PDFDocument.prototype, 'fillAndStroke').mockImplementation(function (
        this: PDFKit.PDFDocument,
        ...args: unknown[]
      ) {
        const [fillColor, strokeColor] = args as [
          PDFKit.Mixins.ColorValue | undefined,
          PDFKit.Mixins.ColorValue | undefined,
        ];
        if (pendingCircle && typeof fillColor === 'string') {
          pendingCircle.fill = fillColor;
          pendingCircle = null;
        }
        return originalFillAndStroke.call(this, fillColor, strokeColor);
      });

      jest.spyOn(PDFDocument.prototype, 'text').mockImplementation(function (
        this: PDFKit.PDFDocument,
        ...args: unknown[]
      ) {
        if (typeof args[0] === 'string') {
          renderedTexts.push(args[0]);
        }
        return (originalText as (...a: unknown[]) => PDFKit.PDFDocument).apply(this, args);
      });

      try {
        const coupleTable: SeatingTableDTO = {
          id: 'tbl-pdf-couple',
          name: 'Couple Table',
          shape: 'round',
          capacity: 4,
          x: 120,
          y: 120,
          width: 120,
          height: 120,
          rotation: 0,
          isSample: false,
          invitationCodes: [
            {
              id: 'g-pdf-couple',
              guestName: 'Jordan Taylor',
              code: 'PDFCPL',
              seatNumber: 1,
              used: true,
              isSample: false,
              partyTags: [],
              plusOneAllocations: 1,
              extraFields: {
                attending: true,
                plusOneCount: 1,
                plusOneNames: ['Morgan Taylor'],
              },
            } as InvitationCodeDTO,
          ],
        };

        const unassignedCouple = [
          {
            id: 'u-pdf-couple',
            guestName: 'Alex Rivera',
            code: 'PDFU1',
            used: false,
            isSample: false,
            partyTags: [],
            plusOneAllocations: 1,
          } as InvitationCodeDTO,
        ];

        await generateSeatingChartPdf([coupleTable], unassignedCouple);

        // 1 round table circle + 4 seat dots + 3 legend dots = 8 circles; Seats 1 and 2 are both filled (#0284c7)
        expect(drawnCircles).toHaveLength(8);
        const seatCircles = drawnCircles.slice(1, 5);
        expect(seatCircles[0].fill).toBe('#0284c7');
        expect(seatCircles[1].fill).toBe('#0284c7');
        expect(seatCircles[2].fill).toBe('#ffffff');
        expect(seatCircles[3].fill).toBe('#ffffff');

        const joined = renderedTexts.join(' | ');
        expect(joined).toContain('2/4 seats');
        expect(joined).toContain('Seat 1 | Jordan Taylor');
        expect(joined).toContain('Seat 2 | Morgan Taylor (Jordan Taylor +1)');
        expect(joined).toContain('Unassigned Guests (2)');
      } finally {
        jest.restoreAllMocks();
      }
    });

    it('scales 50-seat round and rectangular table schematics so all 50 perimeter seats render cleanly', async () => {
      const drawnCircles: Array<{ x: number; y: number; r: number }> = [];
      const drawnRects: Array<{ x: number; y: number; w: number; h: number }> = [];

      const originalCircle = PDFDocument.prototype.circle;
      const originalRoundedRect = PDFDocument.prototype.roundedRect;

      jest.spyOn(PDFDocument.prototype, 'circle').mockImplementation(function (
        this: PDFKit.PDFDocument,
        ...args: unknown[]
      ) {
        const [x, y, r] = args as [number, number, number];
        drawnCircles.push({ x, y, r });
        return (originalCircle as (...a: unknown[]) => PDFKit.PDFDocument).apply(this, args);
      });
      jest.spyOn(PDFDocument.prototype, 'roundedRect').mockImplementation(function (
        this: PDFKit.PDFDocument,
        ...args: unknown[]
      ) {
        const [x, y, w, h] = args as [number, number, number, number];
        drawnRects.push({ x, y, w, h });
        return (originalRoundedRect as (...a: unknown[]) => PDFKit.PDFDocument).apply(this, args);
      });

      try {
        const galaRound50: SeatingTableDTO = {
          id: 'tbl-round-50',
          name: 'Grand Gala Round 50',
          shape: 'round',
          capacity: 50,
          x: 80,
          y: 80,
          width: 120,
          height: 120,
          rotation: 0,
          isSample: false,
          invitationCodes: [],
        };
        const banquetRect50: SeatingTableDTO = {
          id: 'tbl-rect-50',
          name: 'Grand Banquet 50',
          shape: 'rectangular',
          capacity: 50,
          x: 900,
          y: 80,
          width: 250,
          height: 100,
          rotation: 30,
          isSample: false,
          invitationCodes: [],
        };

        const pdfBuffer = await generateSeatingChartPdf([galaRound50, banquetRect50], []);
        expect(pdfBuffer.slice(0, 5).toString('ascii')).toBe('%PDF-');

        // 1 round table outline + 50 round seats + 50 rect seats + 3 legend dots = 104 circles
        expect(drawnCircles).toHaveLength(104);
        for (const circle of drawnCircles) {
          expect(circle.r).toBeGreaterThan(0);
          expect(Number.isFinite(circle.x)).toBe(true);
          expect(Number.isFinite(circle.y)).toBe(true);
        }
        // Rectangular table roundedRect width exceeds unscaled 100px height aspect
        const tableRect = drawnRects[drawnRects.length - 1];
        expect(tableRect.w).toBeGreaterThan(tableRect.h);
      } finally {
        jest.restoreAllMocks();
      }
    });

    it('applies doc.rotate around rotated rectangular tables and landmarks while keeping table names, capacities, and landmark labels upright', async () => {
      const rotationCalls: Array<{ angle: number; origin?: [number, number] }> = [];
      const textStates: Array<{ text: string; rotationDepth: number }> = [];
      let activeRotationDepth = 0;

      const originalSave = PDFDocument.prototype.save;
      const originalRestore = PDFDocument.prototype.restore;
      const originalRotate = PDFDocument.prototype.rotate;
      const originalText = PDFDocument.prototype.text;
      const depthStack: boolean[] = [];

      jest.spyOn(PDFDocument.prototype, 'save').mockImplementation(function (
        this: PDFKit.PDFDocument
      ) {
        depthStack.push(false);
        return originalSave.call(this);
      });

      jest.spyOn(PDFDocument.prototype, 'rotate').mockImplementation(function (
        this: PDFKit.PDFDocument,
        ...args: unknown[]
      ) {
        const [angle, options] = args as [number, { origin?: [number, number] } | undefined];
        rotationCalls.push({ angle, origin: options?.origin });
        if (depthStack.length > 0 && !depthStack[depthStack.length - 1]) {
          depthStack[depthStack.length - 1] = true;
          activeRotationDepth += 1;
        }
        return (originalRotate as (...a: unknown[]) => PDFKit.PDFDocument).apply(this, args);
      });

      jest.spyOn(PDFDocument.prototype, 'restore').mockImplementation(function (
        this: PDFKit.PDFDocument
      ) {
        const hadRotation = depthStack.pop();
        if (hadRotation) {
          activeRotationDepth = Math.max(0, activeRotationDepth - 1);
        }
        return originalRestore.call(this);
      });

      jest.spyOn(PDFDocument.prototype, 'text').mockImplementation(function (
        this: PDFKit.PDFDocument,
        ...args: unknown[]
      ) {
        if (typeof args[0] === 'string') {
          textStates.push({ text: args[0], rotationDepth: activeRotationDepth });
        }
        return (originalText as (...a: unknown[]) => PDFKit.PDFDocument).apply(this, args);
      });

      try {
        const rotatedRectTable: SeatingTableDTO = {
          id: 'tbl-rot-90',
          name: 'Rotated Banquet',
          shape: 'rectangular',
          capacity: 6,
          x: 150,
          y: 120,
          width: 200,
          height: 90,
          rotation: 90,
          isSample: false,
          invitationCodes: [
            {
              id: 'g-rot-1',
              guestName: 'Nora Vance',
              seatNumber: 1,
              isSample: false,
            } as InvitationCodeDTO,
          ],
        };
        const rotatedLandmark: SeatingTableDTO = {
          id: 'lm-rot-45',
          name: 'Angled Stage',
          shape: 'dj',
          capacity: 0,
          x: 420,
          y: 120,
          width: 180,
          height: 80,
          rotation: 45,
          isSample: false,
          invitationCodes: [],
        };

        const pdfBuffer = await generateSeatingChartPdf([rotatedRectTable, rotatedLandmark], []);
        expect(pdfBuffer.slice(0, 5).toString('ascii')).toBe('%PDF-');

        expect(rotationCalls).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              angle: 45,
              origin: [expect.any(Number), expect.any(Number)],
            }),
            expect.objectContaining({
              angle: 90,
              origin: [expect.any(Number), expect.any(Number)],
            }),
          ])
        );

        const uprightTableTitle = textStates.find((t) => t.text === 'Rotated Banquet');
        const uprightCapacity = textStates.find((t) => t.text === '1/6 seats');
        const uprightLandmarkTitle = textStates.find((t) => t.text === 'Angled Stage');
        expect(uprightTableTitle?.rotationDepth).toBe(0);
        expect(uprightCapacity?.rotationDepth).toBe(0);
        expect(uprightLandmarkTitle?.rotationDepth).toBe(0);
      } finally {
        jest.restoreAllMocks();
      }
    });

    it('sorts escort-cards by parsed surname first, then given name, table name, and seat number while excluding sample records', async () => {
      const renderedTexts: string[] = [];
      const originalText = PDFDocument.prototype.text;

      jest.spyOn(PDFDocument.prototype, 'text').mockImplementation(function (
        this: PDFKit.PDFDocument,
        ...args: unknown[]
      ) {
        if (typeof args[0] === 'string') {
          renderedTexts.push(args[0]);
        }
        return (originalText as (...a: unknown[]) => PDFKit.PDFDocument).apply(this, args);
      });

      try {
        const escortTables: SeatingTableDTO[] = [
          {
            id: 'tbl-b',
            name: 'Willow Table',
            shape: 'round',
            capacity: 6,
            x: 100,
            y: 100,
            width: 120,
            height: 120,
            rotation: 0,
            isSample: false,
            invitationCodes: [
              {
                id: 'g-zimmerman',
                guestName: 'Aaron Zimmerman',
                seatNumber: 1,
                isSample: false,
              } as InvitationCodeDTO,
              {
                id: 'g-adams-zoe',
                guestName: 'Zoe Adams',
                seatNumber: 2,
                isSample: false,
              } as InvitationCodeDTO,
              {
                id: 'g-adams-ben-w',
                guestName: 'Ben Adams Jr.',
                seatNumber: 3,
                isSample: false,
              } as InvitationCodeDTO,
            ],
          },
          {
            id: 'tbl-a',
            name: 'Alder Table',
            shape: 'round',
            capacity: 6,
            x: 300,
            y: 100,
            width: 120,
            height: 120,
            rotation: 0,
            isSample: false,
            invitationCodes: [
              {
                id: 'g-adams-ben-a',
                guestName: 'Ben Adams Jr.',
                seatNumber: 4,
                isSample: false,
              } as InvitationCodeDTO,
              {
                id: 'g-sample-card',
                guestName: 'AAA Sample',
                seatNumber: 1,
                isSample: true,
              } as InvitationCodeDTO,
            ],
          },
        ];

        const pdfBuffer = await generateAveryCardsPdf(escortTables, 'escort-cards');
        expect(pdfBuffer.slice(0, 5).toString('ascii')).toBe('%PDF-');

        expect(renderedTexts).not.toContain('AAA Sample');

        const firstBenIdx = renderedTexts.indexOf('Ben Adams Jr.');
        const secondBenIdx = renderedTexts.indexOf('Ben Adams Jr.', firstBenIdx + 1);
        const zoeIdx = renderedTexts.indexOf('Zoe Adams');
        const aaronIdx = renderedTexts.indexOf('Aaron Zimmerman');

        expect(firstBenIdx).toBeGreaterThanOrEqual(0);
        expect(secondBenIdx).toBeGreaterThan(firstBenIdx);
        expect(zoeIdx).toBeGreaterThan(secondBenIdx);
        expect(aaronIdx).toBeGreaterThan(zoeIdx);

        // Alder Table precedes Willow Table for identical surname + given name tie
        const alderIdx = renderedTexts.indexOf('Alder Table (Seat 4)');
        const willowIdx = renderedTexts.indexOf('Willow Table (Seat 3)');
        expect(alderIdx).toBeGreaterThanOrEqual(0);
        expect(willowIdx).toBeGreaterThan(alderIdx);
      } finally {
        jest.restoreAllMocks();
      }
    });

    it('marks chairs 3 and 5 in PDF schematics from HouseholdMember.seatNumber and renders solo-attending unassigned relational companions without declined members', async () => {
      const drawnCircles: Array<{ x: number; y: number; r: number; fill?: string }> = [];
      const renderedTexts: string[] = [];
      const originalCircle = PDFDocument.prototype.circle;
      const originalFillAndStroke = PDFDocument.prototype.fillAndStroke;
      const originalText = PDFDocument.prototype.text;
      let pendingCircle: { x: number; y: number; r: number; fill?: string } | null = null;

      jest.spyOn(PDFDocument.prototype, 'circle').mockImplementation(function (
        this: PDFKit.PDFDocument,
        ...args: unknown[]
      ) {
        const [x, y, r] = args as [number, number, number];
        pendingCircle = { x, y, r };
        drawnCircles.push(pendingCircle);
        return originalCircle.call(this, x, y, r);
      });

      jest.spyOn(PDFDocument.prototype, 'fillAndStroke').mockImplementation(function (
        this: PDFKit.PDFDocument,
        ...args: unknown[]
      ) {
        const [fillColor, strokeColor] = args as [
          PDFKit.Mixins.ColorValue | undefined,
          PDFKit.Mixins.ColorValue | undefined,
        ];
        if (pendingCircle && typeof fillColor === 'string') {
          pendingCircle.fill = fillColor;
          pendingCircle = null;
        }
        return originalFillAndStroke.call(this, fillColor, strokeColor);
      });

      jest.spyOn(PDFDocument.prototype, 'text').mockImplementation(function (
        this: PDFKit.PDFDocument,
        ...args: unknown[]
      ) {
        if (typeof args[0] === 'string') {
          renderedTexts.push(args[0]);
        }
        return (originalText as (...a: unknown[]) => PDFKit.PDFDocument).apply(this, args);
      });

      try {
        const relationalTable: SeatingTableDTO = {
          id: 'tbl-pdf-rel',
          name: 'Magnolia Table',
          shape: 'rectangular',
          capacity: 8,
          x: 120,
          y: 100,
          width: 240,
          height: 100,
          rotation: 0,
          isSample: false,
          invitationCodes: [
            {
              id: 'g-pdf-rel-seated',
              guestName: 'Declined Primary',
              code: 'SECRET-PDF-REL-1',
              seatNumber: 1,
              used: true,
              isSample: false,
              dietaryNotes: 'Stale Primary Shellfish',
              members: [
                {
                  id: 'hm-dec',
                  fullName: 'Declined Primary',
                  role: 'PRIMARY',
                  displayOrder: 0,
                  seatNumber: 1,
                  dietaryNotes: 'Stale Primary Shellfish',
                  tags: [],
                },
                {
                  id: 'hm-partner',
                  fullName: 'Solo Attending Partner',
                  role: 'PARTNER',
                  displayOrder: 1,
                  seatNumber: 3,
                  dietaryNotes: 'Gluten-Free',
                  tags: [],
                },
                {
                  id: 'hm-child',
                  fullName: 'Attending Child',
                  role: 'CHILD',
                  displayOrder: 2,
                  seatNumber: 5,
                  dietaryNotes: null,
                  tags: [],
                },
              ],
              subEventRsvps: [
                {
                  id: 'ser-1',
                  subEventId: 'se-rec',
                  status: 'attending',
                  subEvent: {
                    id: 'se-rec',
                    title: 'Reception',
                    mealOptions: [
                      { id: 'opt-steak', label: 'Filet Mignon', dietaryTags: [] },
                      { id: 'opt-salmon', label: 'Herb Salmon', dietaryTags: ['gluten-free'] },
                      { id: 'opt-kids', label: 'Kids Pasta', dietaryTags: ['kids'] },
                    ],
                  },
                  memberRsvps: [
                    { householdMemberId: 'hm-dec', status: 'declined', mealOptionId: 'opt-steak' },
                    { householdMemberId: 'hm-partner', status: 'attending', mealOptionId: 'opt-salmon' },
                    { householdMemberId: 'hm-child', status: 'attending', mealOptionId: 'opt-kids' },
                  ],
                },
              ],
            } as unknown as InvitationCodeDTO,
          ],
        };

        const relationalUnassigned: InvitationCodeDTO[] = [
          {
            id: 'g-pdf-rel-unassigned',
            guestName: 'Declined Host',
            code: 'SECRET-PDF-REL-2',
            used: true,
            isSample: false,
            dietaryNotes: 'Stale Host Peanut',
            extraFields: {
              customAnswersSummary: 'Reception - Song?: Golden Hour',
            },
            members: [
              {
                id: 'hm-u-dec',
                fullName: 'Declined Host',
                role: 'PRIMARY',
                displayOrder: 0,
                seatNumber: null,
                dietaryNotes: 'Stale Host Peanut',
                tags: [],
              },
              {
                id: 'hm-u-solo',
                fullName: 'Solo Companion',
                role: 'PLUS_ONE',
                displayOrder: 1,
                seatNumber: null,
                dietaryNotes: 'Vegan',
                tags: [],
              },
            ],
            subEventRsvps: [
              {
                id: 'ser-2',
                subEventId: 'se-rec',
                status: 'attending',
                subEvent: {
                  id: 'se-rec',
                  title: 'Reception',
                  mealOptions: [
                    { id: 'opt-steak', label: 'Filet Mignon', dietaryTags: [] },
                    { id: 'opt-risotto', label: 'Wild Mushroom Risotto', dietaryTags: ['vegan'] },
                  ],
                },
                memberRsvps: [
                  { householdMemberId: 'hm-u-dec', status: 'declined', mealOptionId: 'opt-steak' },
                  { householdMemberId: 'hm-u-solo', status: 'attending', mealOptionId: 'opt-risotto' },
                ],
              },
            ],
          } as unknown as InvitationCodeDTO,
        ];

        const pdfBuffer = await generateSeatingChartPdf([relationalTable], relationalUnassigned);
        expect(pdfBuffer.slice(0, 5).toString('ascii')).toBe('%PDF-');

        // 8 rectangular table seats + 3 legend dots = 11 circles; only seats 3 (idx 2) and 5 (idx 4) are occupied
        expect(drawnCircles).toHaveLength(11);
        const seatCircles = drawnCircles.slice(0, 8);
        expect(seatCircles[0].fill).toBe('#ffffff');
        expect(seatCircles[1].fill).toBe('#ffffff');
        expect(seatCircles[2].fill).toBe('#047857');
        expect(seatCircles[3].fill).toBe('#ffffff');
        expect(seatCircles[4].fill).toBe('#047857');
        expect(seatCircles[5].fill).toBe('#ffffff');
        expect(seatCircles[6].fill).toBe('#ffffff');
        expect(seatCircles[7].fill).toBe('#ffffff');

        const joined = renderedTexts.join('\n');
        expect(joined).toContain('2/8 seats');
        expect(joined).toContain('Seat 3');
        expect(joined).toContain('Solo Attending Partner');
        expect(joined).toContain('Seat 5');
        expect(joined).toContain('Attending Child');
        expect(joined).toContain('Unassigned Guests (1)');
        expect(joined).toContain('Solo Companion');
        expect(joined).toContain('Wild Mushroom Risotto');
        expect(joined).toContain('[VG] Vegan');
        expect(joined).toContain('Responses: Reception - Song?: Golden Hour');
        expect(joined).not.toContain('Declined Primary');
        expect(joined).not.toContain('Declined Host');
        expect(joined).not.toContain('Filet Mignon');
        expect(joined).not.toContain('SECRET-PDF-REL-1');
        expect(joined).not.toContain('SECRET-PDF-REL-2');

        renderedTexts.length = 0;
        await generateAveryCardsPdf([relationalTable], 'place-cards');
        const placeText = renderedTexts.join('\n');
        expect(placeText).toContain('Solo Attending Partner');
        expect(placeText).toContain('Attending Child');
        expect(placeText).not.toContain('Declined Primary');
      } finally {
        jest.restoreAllMocks();
      }
    });
  });
});
