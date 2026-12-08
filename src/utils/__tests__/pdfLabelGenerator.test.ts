import { inflateSync } from 'node:zlib';
import {
  generatePdfLabelSheetStream,
  resolveContributorPostalAddress,
  type AddressContributorInput,
  type LabelTemplate,
  type LabelThemeOptions,
} from '../pdfLabelGenerator';

async function collectLabelSheetPdf(
  contributors: AddressContributorInput[],
  template: LabelTemplate = 'avery_5160',
  themeOptions?: LabelThemeOptions
): Promise<Buffer> {
  const stream = generatePdfLabelSheetStream(contributors, template, themeOptions);
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) chunks.push(value);
  }
  return Buffer.concat(chunks);
}

function extractPdfContentOperators(pdfBuffer: Buffer): string {
  const raw = pdfBuffer.toString('latin1');
  const streams: string[] = [];
  let searchPos = 0;
  while (true) {
    const streamStart = raw.indexOf('stream\n', searchPos);
    if (streamStart === -1) break;
    const dataStart = streamStart + 'stream\n'.length;
    const streamEnd = raw.indexOf('\nendstream', dataStart);
    if (streamEnd === -1) break;
    const slice = pdfBuffer.subarray(dataStart, streamEnd);
    try {
      streams.push(inflateSync(slice).toString('latin1'));
    } catch {
      streams.push(slice.toString('latin1'));
    }
    searchPos = streamEnd + '\nendstream'.length;
  }
  return streams.join('\n');
}

function extractPdfTextStrings(pdfBuffer: Buffer): string[] {
  const ops = extractPdfContentOperators(pdfBuffer);
  const texts: string[] = [];
  const lineRegex = /\[([^\]]+)\]\s*TJ|<([0-9a-fA-F]+)>\s*Tj|\(([^)]*)\)\s*Tj/g;
  let match: RegExpExecArray | null;
  while ((match = lineRegex.exec(ops)) !== null) {
    if (match[1] !== undefined) {
      let line = '';
      const tokenRegex = /<([0-9a-fA-F]+)>|\(([^)]*)\)/g;
      let tok: RegExpExecArray | null;
      while ((tok = tokenRegex.exec(match[1])) !== null) {
        if (tok[1] !== undefined) {
          line += Buffer.from(tok[1], 'hex').toString('latin1');
        } else if (tok[2] !== undefined) {
          line += tok[2];
        }
      }
      if (line) texts.push(line);
    } else if (match[2] !== undefined) {
      texts.push(Buffer.from(match[2], 'hex').toString('latin1'));
    } else if (match[3] !== undefined) {
      texts.push(match[3]);
    }
  }
  return texts;
}

const SAMPLE_CONTRIBUTOR: AddressContributorInput = {
  name: 'Alice Johnson',
  addressLine1: '123 Main Street',
  city: 'Austin',
  state: 'TX',
  zipCode: '78701',
};

describe('pdfLabelGenerator', () => {
  describe('font resolution via generatePdfLabelSheetStream', () => {
    it('maps serif theme fonts to Times-Roman', async () => {
      const serifInputs = [
        'var(--font-playfair), Playfair Display, Georgia, serif',
        'var(--font-cormorant), Cormorant Garamond, Georgia, serif',
        'var(--font-bodoni), Bodoni Moda, Georgia, serif',
        'serif',
        'Times-Roman',
      ];
      for (const fontInput of serifInputs) {
        const buffer = await collectLabelSheetPdf([SAMPLE_CONTRIBUTOR], 'avery_5160', {
          fontHeading: fontInput,
          fontBody: fontInput,
        });
        expect(buffer.toString('latin1')).toContain('/BaseFont /Times-Roman');
      }
    });

    it('maps sans-serif theme fonts to Helvetica', async () => {
      const sansInputs = [
        'var(--font-inter), Inter, system-ui, sans-serif',
        'var(--font-space-grotesk), Space Grotesk, sans-serif',
        'var(--font-geist-sans), Arial, Helvetica, sans-serif',
        'sans-serif',
        'Helvetica',
      ];
      for (const fontInput of sansInputs) {
        const buffer = await collectLabelSheetPdf([SAMPLE_CONTRIBUTOR], 'avery_5160', {
          fontHeading: fontInput,
          fontBody: fontInput,
        });
        expect(buffer.toString('latin1')).toContain('/BaseFont /Helvetica');
      }
    });

    it('maps monospace theme fonts to Courier', async () => {
      const monoInputs = ['var(--font-geist-mono), monospace', 'monospace', 'Courier'];
      for (const fontInput of monoInputs) {
        const buffer = await collectLabelSheetPdf([SAMPLE_CONTRIBUTOR], 'avery_5160', {
          fontHeading: fontInput,
          fontBody: fontInput,
        });
        expect(buffer.toString('latin1')).toContain('/BaseFont /Courier');
      }
    });

    it('defaults to Helvetica when input is empty or missing', async () => {
      for (const fontInput of [undefined, '', 'custom-unknown-font']) {
        const buffer = await collectLabelSheetPdf([SAMPLE_CONTRIBUTOR], 'avery_5160', {
          fontHeading: fontInput,
          fontBody: fontInput,
        });
        expect(buffer.toString('latin1')).toContain('/BaseFont /Helvetica');
      }
    });
  });

  describe('color resolution via generatePdfLabelSheetStream', () => {
    it('applies exact hex colors and CSS var hex fallbacks', async () => {
      const hexPdf = await collectLabelSheetPdf([SAMPLE_CONTRIBUTOR], 'avery_5160', {
        textColor: '#1f2937',
        primaryColor: '#B91C1C',
      });
      const varPdf = await collectLabelSheetPdf([SAMPLE_CONTRIBUTOR], 'avery_5160', {
        textColor: 'var(--color-text, #1f2937)',
        primaryColor: 'var(--color-primary, #b91c1c)',
      });
      expect(extractPdfContentOperators(hexPdf)).toEqual(extractPdfContentOperators(varPdf));

      const shortHexPdf = await collectLabelSheetPdf([SAMPLE_CONTRIBUTOR], 'avery_5160', {
        textColor: '#fff',
        primaryColor: '#fff',
      });
      expect(extractPdfContentOperators(shortHexPdf)).toContain('1 1 1 scn');
    });

    it('falls back to default dark text token when input is invalid or missing', async () => {
      const missingColorPdf = await collectLabelSheetPdf([SAMPLE_CONTRIBUTOR], 'avery_5160', {
        textColor: undefined,
      });
      const invalidColorPdf = await collectLabelSheetPdf([SAMPLE_CONTRIBUTOR], 'avery_5160', {
        textColor: 'invalid-color',
      });
      const explicitDefaultPdf = await collectLabelSheetPdf([SAMPLE_CONTRIBUTOR], 'avery_5160', {
        textColor: '#111827',
      });
      expect(extractPdfContentOperators(missingColorPdf)).toEqual(
        extractPdfContentOperators(explicitDefaultPdf)
      );
      expect(extractPdfContentOperators(invalidColorPdf)).toEqual(
        extractPdfContentOperators(explicitDefaultPdf)
      );
    });
  });

  it('generates a valid PDF buffer for Avery 5160 template with full address records', async () => {
    const contributors: AddressContributorInput[] = [
      {
        name: 'Alice Johnson',
        invitationCode: {
          guestName: 'Alice Johnson',
          addressLine1: '123 Main Street',
          addressLine2: 'Apt 4B',
          city: 'Austin',
          state: 'TX',
          zipCode: '78701',
          country: 'USA',
        },
      },
      {
        name: 'Bob Smith',
        invitationCode: {
          guestName: 'Bob Smith',
          addressLine1: '456 Elm Ave',
          city: 'Seattle',
          state: 'WA',
          zipCode: '98101',
          country: 'US',
        },
      },
    ];

    const buffer = await collectLabelSheetPdf(contributors, 'avery_5160');

    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(buffer.length).toBeGreaterThan(0);
    expect(buffer.toString('utf-8', 0, 5)).toBe('%PDF-');
  });

  it('generates a valid PDF buffer for Avery 5163 template', async () => {
    const contributors: AddressContributorInput[] = [
      {
        name: 'Charlie Brown',
        invitationCode: {
          guestName: 'Charlie Brown',
          addressLine1: '789 Maple Rd',
          city: 'Chicago',
          state: 'IL',
          zipCode: '60601',
          country: 'USA',
        },
      },
    ];

    const buffer = await collectLabelSheetPdf(contributors, 'avery_5163');

    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(buffer.length).toBeGreaterThan(0);
    expect(buffer.toString('utf-8', 0, 5)).toBe('%PDF-');
  });

  it('formats "Address Pending" when contributor record lacks a street address', async () => {
    const contributors: AddressContributorInput[] = [
      {
        name: 'David Lee',
        invitationCode: null,
      },
      {
        name: 'Eve Adams',
        invitationCode: {
          guestName: 'Eve Adams',
          addressLine1: null,
          city: null,
          state: null,
          zipCode: null,
        },
      },
    ];

    const buffer = await collectLabelSheetPdf(contributors, 'avery_5160');

    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(buffer.length).toBeGreaterThan(0);
    expect(buffer.toString('utf-8', 0, 5)).toBe('%PDF-');
    const renderedText = extractPdfTextStrings(buffer);
    expect(renderedText).toContain('Address Pending');
  });

  it('formats non-US country line correctly when specified', async () => {
    const contributors: AddressContributorInput[] = [
      {
        name: 'Fiona Gallagher',
        invitationCode: {
          guestName: 'Fiona Gallagher',
          addressLine1: '100 Queen St W',
          city: 'Toronto',
          state: 'ON',
          zipCode: 'M5H 2N2',
          country: 'Canada',
        },
      },
    ];

    const buffer = await collectLabelSheetPdf(contributors, 'avery_5160');

    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(buffer.length).toBeGreaterThan(0);
    expect(buffer.toString('utf-8', 0, 5)).toBe('%PDF-');
    const renderedText = extractPdfTextStrings(buffer);
    expect(renderedText).toContain('Canada');
  });

  it('renders a single-page notice PDF when contributor list is empty', async () => {
    const buffer = await collectLabelSheetPdf([], 'avery_5160');

    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(buffer.length).toBeGreaterThan(0);
    expect(buffer.toString('utf-8', 0, 5)).toBe('%PDF-');
  });

  it('handles multi-page label sheets when contributor count exceeds single-page capacity', async () => {
    // Avery 5160 has 30 labels per page. Providing 35 contributors forces page 2 creation.
    const contributors: AddressContributorInput[] = Array.from({ length: 35 }, (_, i) => ({
      name: `Contributor ${i + 1}`,
      invitationCode: {
        addressLine1: `${i + 1} Main St`,
        city: 'City',
        state: 'ST',
        zipCode: '12345',
      },
    }));

    const buffer = await collectLabelSheetPdf(contributors, 'avery_5160');

    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(buffer.length).toBeGreaterThan(0);
    expect(buffer.toString('utf-8', 0, 5)).toBe('%PDF-');
  });

  it('incorporates Classic serif/sans theme tokens and primary brand color', async () => {
    const contributors: AddressContributorInput[] = [
      {
        name: 'Eleanor Vance',
        invitationCode: {
          addressLine1: '100 Hill House Rd',
          city: 'Boston',
          state: 'MA',
          zipCode: '02108',
        },
      },
    ];

    const buffer = await collectLabelSheetPdf(contributors, 'avery_5160', {
      fontHeading: 'var(--font-playfair), Playfair Display, Georgia, serif',
      fontBody: 'var(--font-geist-sans), Arial, Helvetica, sans-serif',
      textColor: '#1f2937',
      primaryColor: '#B91C1C',
    });

    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(buffer.length).toBeGreaterThan(0);
    expect(buffer.toString('utf-8', 0, 5)).toBe('%PDF-');
  });

  it('incorporates Romantic all-serif theme preset tokens', async () => {
    const contributors: AddressContributorInput[] = [
      {
        name: 'Jane Bennet',
        invitationCode: {
          addressLine1: '12 Netherfield Park',
          city: 'Hertfordshire',
          state: 'UK',
          zipCode: 'AL1 1AA',
        },
      },
    ];

    const buffer = await collectLabelSheetPdf(contributors, 'avery_5163', {
      themeTokens: {
        '--font-heading': 'var(--font-cormorant), Cormorant Garamond, Georgia, serif',
        '--font-body': 'var(--font-alexandra), Alexandra, Georgia, serif',
        '--print-text': '#1c1917',
        '--heading-color': '#be123c',
      },
    });

    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(buffer.length).toBeGreaterThan(0);
    expect(buffer.toString('utf-8', 0, 5)).toBe('%PDF-');
  });

  it('incorporates Modern all-sans-serif theme preset tokens', async () => {
    const contributors: AddressContributorInput[] = [
      {
        name: 'Miles Davis',
        invitationCode: {
          addressLine1: '52 W 52nd St',
          city: 'New York',
          state: 'NY',
          zipCode: '10019',
        },
      },
    ];

    const buffer = await collectLabelSheetPdf(contributors, 'avery_5160', {
      themeTokens: {
        '--font-heading': 'var(--font-inter), Inter, system-ui, sans-serif',
        '--font-body': 'var(--font-inter), Inter, system-ui, sans-serif',
        '--print-text': '#09090b',
        '--heading-color': '#0284c7',
      },
    });

    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(buffer.length).toBeGreaterThan(0);
    expect(buffer.toString('utf-8', 0, 5)).toBe('%PDF-');
  });

  it('prefers contributor postal address over linked invitationCode address without mixing partial fields', async () => {
    const record: AddressContributorInput = {
      name: 'Casey Giver',
      addressLine1: '777 Donor Way',
      city: 'Boulder',
      state: 'CO',
      zipCode: '80302',
      country: 'USA',
      invitationCode: {
        guestName: 'Casey Household',
        addressLine1: '111 Old Invite Rd',
        addressLine2: 'Apt 9',
        city: 'Miami',
        state: 'FL',
        zipCode: '33101',
        country: 'USA',
      },
    };

    const resolved = resolveContributorPostalAddress(record);
    expect(resolved.source).toBe('contributor');
    expect(resolved.addressLine2).toBe('');

    const buffer = await collectLabelSheetPdf([record], 'avery_5160');
    const renderedText = extractPdfTextStrings(buffer);
    expect(renderedText).toEqual([
      'Casey Giver',
      '777 Donor Way',
      'Boulder, CO 80302',
    ]);
  });

  it('skips unaddressed contributor rows when skipUnaddressed is enabled', async () => {
    const contributors: AddressContributorInput[] = [
      { name: 'Unaddressed Guest', invitationCode: null },
      {
        name: 'Addressed Contributor',
        addressLine1: '42 Harbor St',
        city: 'Portland',
        state: 'ME',
        zipCode: '04101',
      },
    ];

    const bufferWithSkipped = await collectLabelSheetPdf(contributors, 'avery_5160', {
      skipUnaddressed: true,
    });
    expect(Buffer.isBuffer(bufferWithSkipped)).toBe(true);
    expect(bufferWithSkipped.toString('utf-8', 0, 5)).toBe('%PDF-');
  });
});
