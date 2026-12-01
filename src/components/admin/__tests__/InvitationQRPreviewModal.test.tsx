import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { axe, toHaveNoViolations } from 'jest-axe';
import { InvitationQRPreviewModal } from '../InvitationQRPreviewModal';

expect.extend(toHaveNoViolations);

const mockAddToast = jest.fn();
jest.mock('@/components/ui/ToastProvider', () => ({
  useToast: () => ({
    addToast: mockAddToast,
  }),
}));

describe('InvitationQRPreviewModal Component', () => {
  const sampleGuest = {
    id: 'guest-1',
    guestName: 'Elizabeth Bennet',
    code: 'PEMBERLEY26',
    householdName: 'Bennet Household',
    partyGroup: 'Bridal Party',
    plusOneFirstName: 'Fitzwilliam',
    plusOneLastName: 'Darcy',
  };

  const defaultProps = {
    isOpen: true,
    onClose: jest.fn(),
    guest: sampleGuest,
  };

  beforeAll(() => {
    HTMLCanvasElement.prototype.toDataURL = jest.fn(() => 'data:image/png;base64,mockData');
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('renders nothing when guest is null', () => {
    const { container } = render(
      <InvitationQRPreviewModal isOpen={true} onClose={jest.fn()} guest={null} />
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('renders guest name, plus-one, household, and code when open', () => {
    render(<InvitationQRPreviewModal {...defaultProps} />);

    expect(screen.getByTestId('qr-modal-guest-name')).toHaveTextContent('Elizabeth Bennet');
    expect(screen.getByText(/Fitzwilliam Darcy/)).toBeInTheDocument();
    expect(screen.getByText(/Bennet Household/)).toBeInTheDocument();
    expect(screen.getByText('PEMBERLEY26')).toBeInTheDocument();
  });

  it('displays the personalized guest portal URL in an accessible input and describes RSVPs and address', () => {
    render(<InvitationQRPreviewModal {...defaultProps} />);

    const urlInput = screen.getByLabelText(
      'Personalized Guest Portal URL (RSVP & Address)'
    ) as HTMLInputElement;
    expect(urlInput).toBeInTheDocument();
    expect(urlInput.value).toContain('/guest?code=PEMBERLEY26');
    expect(
      screen.getByText(/Scan to open personalized RSVP & mailing address portal/i)
    ).toBeInTheDocument();
  });

  it('renders the high contrast QR code canvas with accessible label', () => {
    render(<InvitationQRPreviewModal {...defaultProps} />);

    const canvas = screen.getByLabelText('Personalized QR code for Elizabeth Bennet');
    expect(canvas).toBeInTheDocument();
  });

  it('copies personalized RSVP link to clipboard, updates live accessible name to Copied, and passes jest-axe', async () => {
    const originalClipboard = navigator.clipboard;
    const writeTextMock = jest.fn().mockResolvedValue(undefined);
    Object.assign(navigator, {
      clipboard: {
        writeText: writeTextMock,
      },
    });

    render(<InvitationQRPreviewModal {...defaultProps} />);

    const dialog = screen.getByRole('dialog', { name: 'Guest Invitation QR Preview' });
    const codeBadge = screen.getByText('PEMBERLEY26');
    expect(codeBadge).toHaveClass('text-red-700');
    expect(codeBadge).toHaveClass('dark:text-red-300');
    expect(
      await axe(dialog, { rules: { 'label-content-name-mismatch': { enabled: true } } })
    ).toHaveNoViolations();

    const copyBtn = screen.getByRole('button', {
      name: 'Copy personalized RSVP and address portal URL',
    });
    fireEvent.click(copyBtn);

    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith(expect.stringContaining('/guest?code=PEMBERLEY26'));
      expect(
        screen.getByRole('button', {
          name: 'Copied personalized RSVP and address portal URL',
        })
      ).toBeInTheDocument();
      expect(mockAddToast).toHaveBeenCalledWith(
        'Personalized RSVP & address portal link copied to clipboard!',
        'success'
      );
    });

    expect(
      await axe(dialog, { rules: { 'label-content-name-mismatch': { enabled: true } } })
    ).toHaveNoViolations();

    Object.assign(navigator, { clipboard: originalClipboard });
  });

  it('triggers 512x512 PNG download named qr-<code>.png when clicking Download PNG', () => {
    render(<InvitationQRPreviewModal {...defaultProps} />);

    const appendChildSpy = jest.spyOn(document.body, 'appendChild');
    const removeChildSpy = jest.spyOn(document.body, 'removeChild');

    const downloadBtn = screen.getByRole('button', { name: 'Download PNG QR code image' });
    fireEvent.click(downloadBtn);

    expect(appendChildSpy).toHaveBeenCalled();
    const appendedElement = appendChildSpy.mock.calls[appendChildSpy.mock.calls.length - 1][0] as HTMLAnchorElement;
    expect(appendedElement.download).toBe('qr-PEMBERLEY26.png');
    expect(mockAddToast).toHaveBeenCalledWith('Downloaded qr-PEMBERLEY26.png', 'success');

    appendChildSpy.mockRestore();
    removeChildSpy.mockRestore();
  });

  it('keeps #ffffff QR background and >= 4.5:1 module contrast in dark mode for modal preview and 512x512 PNG export', async () => {
    const { ThemeProvider } = await import('@/components/ThemeProvider');
    const { getContrastRatio, hexToRgb } = await import('@/lib/theme/stylesheet');

    const fillStyles: string[] = [];
    const originalGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = jest.fn(function () {
      const ctx = {
        _fillStyle: '',
        set fillStyle(val: string) {
          this._fillStyle = val;
          fillStyles.push(val);
        },
        get fillStyle() {
          return this._fillStyle;
        },
        fillRect: jest.fn(),
        clearRect: jest.fn(),
        drawImage: jest.fn(),
        scale: jest.fn(),
        imageSmoothingEnabled: true,
      };
      return ctx as unknown as RenderingContext;
    }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

    try {
      render(
        <ThemeProvider
          initialThemeMode="dark"
          config={{
            themePreset: 'romantic',
            colorPrimary: '#f472b6',
          }}
        >
          <InvitationQRPreviewModal {...defaultProps} />
        </ThemeProvider>
      );

      const qrCanvas = screen.getByLabelText('Personalized QR code for Elizabeth Bennet');
      expect(qrCanvas).toBeInTheDocument();

      // First fillStyle in qrcode.react canvas is background (#ffffff), second is foreground modules
      const normalizedFills = fillStyles.map((s) => s.toLowerCase());
      expect(normalizedFills).toContain('#ffffff');
      const moduleColors = normalizedFills.filter(
        (c) => /^#[0-9a-f]{6}$/i.test(c) && c !== '#ffffff'
      );
      expect(moduleColors.length).toBeGreaterThan(0);
      for (const fg of moduleColors) {
        expect(getContrastRatio(hexToRgb(fg), hexToRgb('#ffffff'))).toBeGreaterThanOrEqual(4.5);
      }

      fillStyles.length = 0;
      fireEvent.click(screen.getByRole('button', { name: 'Download PNG QR code image' }));
      expect(fillStyles.map((s) => s.toLowerCase())).toContain('#ffffff');
    } finally {
      HTMLCanvasElement.prototype.getContext = originalGetContext;
    }
  });

  it('resolves personalized QR portal URL from AppConfig.baseUrl when configured', async () => {
    const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
    const queryClient = new QueryClient();
    queryClient.setQueryData(['admin-settings', 'global'], {
      baseUrl: 'https://celebrate.example.org/',
    });
    queryClient.setQueryData(['admin-profiles-list'], []);

    render(
      <QueryClientProvider client={queryClient}>
        <InvitationQRPreviewModal {...defaultProps} />
      </QueryClientProvider>
    );

    const urlInput = screen.getByLabelText(
      'Personalized Guest Portal URL (RSVP & Address)'
    ) as HTMLInputElement;
    expect(urlInput.value).toBe('https://celebrate.example.org/guest?code=PEMBERLEY26');
  });

  it('combines AppConfig.baseUrl with NEXT_PUBLIC_BASE_PATH without duplicating subpath prefixes', async () => {
    const prevBasePath = process.env.NEXT_PUBLIC_BASE_PATH;
    process.env.NEXT_PUBLIC_BASE_PATH = '/wedding_website/demo';
    try {
      const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
      const queryClient = new QueryClient();
      queryClient.setQueryData(['admin-settings', 'global'], {
        baseUrl: 'https://celebrate.example.org/wedding_website/demo/',
      });
      queryClient.setQueryData(['admin-profiles-list'], []);

      render(
        <QueryClientProvider client={queryClient}>
          <InvitationQRPreviewModal {...defaultProps} />
        </QueryClientProvider>
      );

      const urlInput = screen.getByLabelText(
        'Personalized Guest Portal URL (RSVP & Address)'
      ) as HTMLInputElement;
      expect(urlInput.value).toBe(
        'https://celebrate.example.org/wedding_website/demo/guest?code=PEMBERLEY26'
      );
    } finally {
      if (prevBasePath === undefined) {
        delete process.env.NEXT_PUBLIC_BASE_PATH;
      } else {
        process.env.NEXT_PUBLIC_BASE_PATH = prevBasePath;
      }
    }
  });
});
