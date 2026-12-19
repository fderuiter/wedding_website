import {
  downloadBlob,
  downloadExportBlob,
  parseDispositionFilename,
  triggerAnchorDownload,
  triggerNativeExportDownload,
} from '../exportDownload';

describe('downloadExportBlob', () => {
  const originalFetch = global.fetch;
  const originalBasePath = process.env.NEXT_PUBLIC_BASE_PATH;
  const originalCreateObjectURL = window.URL.createObjectURL;
  const originalRevokeObjectURL = window.URL.revokeObjectURL;

  beforeEach(() => {
    jest.restoreAllMocks();
    process.env.NEXT_PUBLIC_BASE_PATH = '';
  });

  afterEach(() => {
    Object.defineProperty(window.URL, 'createObjectURL', {
      value: originalCreateObjectURL,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(window.URL, 'revokeObjectURL', {
      value: originalRevokeObjectURL,
      configurable: true,
      writable: true,
    });
  });

  afterAll(() => {
    global.fetch = originalFetch;
    process.env.NEXT_PUBLIC_BASE_PATH = originalBasePath;
  });

  it('prefixes NEXT_PUBLIC_BASE_PATH, parses Content-Disposition filename, marks link with staticDemoBypass, and revokes object URL', async () => {
    process.env.NEXT_PUBLIC_BASE_PATH = '/wedding_website/demo';

    const mockCreateObjectURL = jest.fn(() => 'blob:http://localhost/export-1');
    const mockRevokeObjectURL = jest.fn();
    Object.defineProperty(window.URL, 'createObjectURL', {
      value: mockCreateObjectURL,
      configurable: true,
    });
    Object.defineProperty(window.URL, 'revokeObjectURL', {
      value: mockRevokeObjectURL,
      configurable: true,
    });

    const createdLinks: HTMLAnchorElement[] = [];
    const origCreateElement = document.createElement.bind(document);
    jest.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
      const el = origCreateElement(tagName);
      if (tagName.toLowerCase() === 'a') {
        createdLinks.push(el as HTMLAnchorElement);
      }
      return el;
    });
    const clickSpy = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    global.fetch = jest.fn().mockResolvedValueOnce(
      new Response('col1,col2\nval1,val2\n', {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="guests-2026.csv"',
        },
      })
    );

    const result = await downloadExportBlob('/api/admin/invitation-codes/export', 'fallback.csv');

    expect(global.fetch).toHaveBeenCalledWith(
      '/wedding_website/demo/api/admin/invitation-codes/export'
    );
    expect(result.filename).toBe('guests-2026.csv');
    expect(mockCreateObjectURL).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(createdLinks).toHaveLength(1);
    expect(createdLinks[0].download).toBe('guests-2026.csv');
    expect(createdLinks[0].dataset.staticDemoBypass).toBe('true');
    expect(mockRevokeObjectURL).toHaveBeenCalledWith('blob:http://localhost/export-1');
  });

  it('supports RFC 5987 UTF-8 filename* parameter and falls back when absent', async () => {
    const clickSpy = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(
        new Response('pdf', {
          status: 200,
          headers: {
            'Content-Type': 'application/pdf',
            'Content-Disposition': "attachment; filename*=UTF-8''seating%20chart.pdf",
          },
        })
      )
      .mockResolvedValueOnce(
        new Response('ics', {
          status: 200,
          headers: { 'Content-Type': 'text/calendar' },
        })
      );

    const first = await downloadExportBlob('/api/admin/seating/export?format=pdf', 'fallback.pdf');
    expect(first.filename).toBe('seating chart.pdf');

    const second = await downloadExportBlob('/api/schedule/evt-1/ics', 'ceremony.ics');
    expect(second.filename).toBe('ceremony.ics');

    clickSpy.mockRestore();
  });

  it('throws extracted server error message without triggering anchor download on non-2xx responses', async () => {
    const clickSpy = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    global.fetch = jest.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Unauthorized export request.' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    await expect(
      downloadExportBlob('/api/admin/maintenance/export', 'backup.json')
    ).rejects.toThrow('Unauthorized export request.');
    expect(clickSpy).not.toHaveBeenCalled();

    clickSpy.mockRestore();
  });

  it('falls back to blob:download anchor click when URL.createObjectURL is unavailable', async () => {
    Object.defineProperty(window.URL, 'createObjectURL', {
      value: undefined,
      configurable: true,
      writable: true,
    });

    const createdLinks: HTMLAnchorElement[] = [];
    const origCreateElement = document.createElement.bind(document);
    jest.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
      const el = origCreateElement(tagName);
      if (tagName.toLowerCase() === 'a') {
        createdLinks.push(el as HTMLAnchorElement);
      }
      return el;
    });
    const clickSpy = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    global.fetch = jest.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Content-Disposition': 'attachment; filename="wedding-backup.json"',
        },
      })
    );

    const result = await downloadExportBlob('/api/admin/maintenance/export', 'backup.json');

    expect(result.filename).toBe('wedding-backup.json');
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(createdLinks).toHaveLength(1);
    expect(createdLinks[0].href).toBe('blob:download');
    expect(createdLinks[0].download).toBe('wedding-backup.json');
    expect(createdLinks[0].dataset.staticDemoBypass).toBe('true');
    expect(document.body.contains(createdLinks[0])).toBe(false);

    clickSpy.mockRestore();
  });

  it('sends both ids and fallback urls in preflight JSON and hidden form inputs via triggerNativeExportDownload', async () => {
    let submittedFields: Array<{ name: string; value: string }> = [];
    const submitSpy = jest
      .spyOn(HTMLFormElement.prototype, 'submit')
      .mockImplementation(function (this: HTMLFormElement) {
        submittedFields = Array.from(this.querySelectorAll('input')).map((el) => ({
          name: el.name,
          value: el.value,
        }));
      });

    global.fetch = jest.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, data: { ready: true, count: 2 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    await triggerNativeExportDownload({
      url: '/api/media/export',
      filename: 'selected-photos.zip',
      payload: {
        ids: ['node-1'],
        urls: ['/uploads/legacy-curated.jpg'],
      },
    });

    expect(global.fetch).toHaveBeenCalledWith(
      '/api/media/export',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          ids: ['node-1'],
          urls: ['/uploads/legacy-curated.jpg'],
          filename: 'selected-photos.zip',
          preflight: true,
        }),
      })
    );

    expect(submittedFields).toEqual([
      { name: 'ids', value: 'node-1' },
      { name: 'urls', value: '/uploads/legacy-curated.jpg' },
      { name: 'filename', value: 'selected-photos.zip' },
    ]);

    submitSpy.mockRestore();
  });

  it('parses JSON error reasons on POST and GET preflight 404 failures in triggerNativeExportDownload', async () => {
    const submitSpy = jest
      .spyOn(HTMLFormElement.prototype, 'submit')
      .mockImplementation(() => {});
    const clickSpy = jest
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ error: 'No eligible wedding photos matched the selected items.' }),
          {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
          }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ message: 'No eligible wedding photos found for export.' }),
          {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
          }
        )
      );

    await expect(
      triggerNativeExportDownload({
        url: '/api/media/export',
        filename: 'selected-media.zip',
        payload: { ids: ['sample-1'] },
      })
    ).rejects.toThrow('No eligible wedding photos matched the selected items.');

    await expect(
      triggerNativeExportDownload({
        url: '/api/media/export',
        filename: 'media-export.zip',
      })
    ).rejects.toThrow('No eligible wedding photos found for export.');

    expect(submitSpy).not.toHaveBeenCalled();
    expect(clickSpy).not.toHaveBeenCalled();

    submitSpy.mockRestore();
    clickSpy.mockRestore();
  });
});

describe('triggerAnchorDownload', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
  });

  it('creates a hidden anchor with staticDemoBypass, optional aria-label, clicks it, and removes it', () => {
    const createdLinks: HTMLAnchorElement[] = [];
    const origCreateElement = document.createElement.bind(document);
    jest.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
      const el = origCreateElement(tagName);
      if (tagName.toLowerCase() === 'a') {
        createdLinks.push(el as HTMLAnchorElement);
      }
      return el;
    });
    const clickSpy = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    triggerAnchorDownload('blob:http://localhost/file-1', 'guests.csv', {
      ariaLabel: 'Download Guest List',
    });

    expect(createdLinks).toHaveLength(1);
    const link = createdLinks[0];
    expect(link.href).toBe('blob:http://localhost/file-1');
    expect(link.download).toBe('guests.csv');
    expect(link.dataset.staticDemoBypass).toBe('true');
    expect(link.getAttribute('aria-label')).toBe('Download Guest List');
    expect(link.style.display).toBe('none');
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(document.body.contains(link)).toBe(false);
  });

  it('omits staticDemoBypass when explicitly set to false', () => {
    const createdLinks: HTMLAnchorElement[] = [];
    const origCreateElement = document.createElement.bind(document);
    jest.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
      const el = origCreateElement(tagName);
      if (tagName.toLowerCase() === 'a') {
        createdLinks.push(el as HTMLAnchorElement);
      }
      return el;
    });
    jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    triggerAnchorDownload('/api/media/export?filename=photos.zip', 'photos.zip', {
      staticDemoBypass: false,
    });

    expect(createdLinks).toHaveLength(1);
    expect(createdLinks[0].dataset.staticDemoBypass).toBeUndefined();
    expect(document.body.contains(createdLinks[0])).toBe(false);
  });

  it('removes the temporary anchor in finally when click throws', () => {
    const createdLinks: HTMLAnchorElement[] = [];
    const origCreateElement = document.createElement.bind(document);
    jest.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
      const el = origCreateElement(tagName);
      if (tagName.toLowerCase() === 'a') {
        createdLinks.push(el as HTMLAnchorElement);
      }
      return el;
    });
    jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
      throw new Error('Click blocked');
    });

    expect(() =>
      triggerAnchorDownload('data:image/png;base64,abc', 'qr.png')
    ).toThrow('Click blocked');

    expect(createdLinks).toHaveLength(1);
    expect(document.body.contains(createdLinks[0])).toBe(false);
  });
});

describe('downloadBlob', () => {
  const originalCreateObjectURL = window.URL.createObjectURL;
  const originalRevokeObjectURL = window.URL.revokeObjectURL;

  beforeEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  afterEach(() => {
    Object.defineProperty(window.URL, 'createObjectURL', {
      value: originalCreateObjectURL,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(window.URL, 'revokeObjectURL', {
      value: originalRevokeObjectURL,
      configurable: true,
      writable: true,
    });
    jest.useRealTimers();
  });

  it('returns false without throwing when URL.createObjectURL is unavailable', () => {
    Object.defineProperty(window.URL, 'createObjectURL', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    const clickSpy = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const result = downloadBlob(new Blob(['hello'], { type: 'text/plain' }), 'hello.txt');

    expect(result).toBe(false);
    expect(clickSpy).not.toHaveBeenCalled();
  });

  it('cleans up anchor and revokes object URL in finally even when click throws', () => {
    const mockCreateObjectURL = jest.fn(() => 'blob:http://localhost/fail-click');
    const mockRevokeObjectURL = jest.fn();
    Object.defineProperty(window.URL, 'createObjectURL', {
      value: mockCreateObjectURL,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(window.URL, 'revokeObjectURL', {
      value: mockRevokeObjectURL,
      configurable: true,
      writable: true,
    });

    const createdLinks: HTMLAnchorElement[] = [];
    const origCreateElement = document.createElement.bind(document);
    jest.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
      const el = origCreateElement(tagName);
      if (tagName.toLowerCase() === 'a') {
        createdLinks.push(el as HTMLAnchorElement);
      }
      return el;
    });
    jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
      throw new Error('Simulated click failure');
    });

    expect(() =>
      downloadBlob(new Blob(['a,b'], { type: 'text/csv' }), 'rows.csv')
    ).toThrow('Simulated click failure');

    expect(createdLinks).toHaveLength(1);
    expect(document.body.contains(createdLinks[0])).toBe(false);
    expect(mockRevokeObjectURL).toHaveBeenCalledWith('blob:http://localhost/fail-click');
  });

  it('delays object URL revocation when revokeDelayMs is provided', () => {
    jest.useFakeTimers();

    const mockCreateObjectURL = jest.fn(() => 'blob:http://localhost/delayed');
    const mockRevokeObjectURL = jest.fn();
    Object.defineProperty(window.URL, 'createObjectURL', {
      value: mockCreateObjectURL,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(window.URL, 'revokeObjectURL', {
      value: mockRevokeObjectURL,
      configurable: true,
      writable: true,
    });
    jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const started = downloadBlob(new Blob(['demo'], { type: 'application/octet-stream' }), 'demo.dat', {
      revokeDelayMs: 1500,
    });

    expect(started).toBe(true);
    expect(mockRevokeObjectURL).not.toHaveBeenCalled();

    jest.advanceTimersByTime(1499);
    expect(mockRevokeObjectURL).not.toHaveBeenCalled();

    jest.advanceTimersByTime(1);
    expect(mockRevokeObjectURL).toHaveBeenCalledWith('blob:http://localhost/delayed');
  });

  it('ignores errors thrown by URL.revokeObjectURL', () => {
    const mockCreateObjectURL = jest.fn(() => 'blob:http://localhost/revoke-err');
    const mockRevokeObjectURL = jest.fn(() => {
      throw new Error('Revoke failed');
    });
    Object.defineProperty(window.URL, 'createObjectURL', {
      value: mockCreateObjectURL,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(window.URL, 'revokeObjectURL', {
      value: mockRevokeObjectURL,
      configurable: true,
      writable: true,
    });
    jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    expect(() =>
      downloadBlob(new Blob(['csv'], { type: 'text/csv' }), 'safe.csv')
    ).not.toThrow();
    expect(mockRevokeObjectURL).toHaveBeenCalledWith('blob:http://localhost/revoke-err');
  });
});

describe('parseDispositionFilename', () => {
  it('decodes RFC 5987 UTF-8 filename* values', () => {
    expect(
      parseDispositionFilename("attachment; filename*=UTF-8''seating%20chart%20%E2%9C%93.pdf")
    ).toBe('seating chart ✓.pdf');
  });

  it('falls back to quoted filename when RFC 5987 decoding fails', () => {
    expect(
      parseDispositionFilename("attachment; filename*=UTF-8''%E0%A4%A; filename=\"fallback.csv\"")
    ).toBe('fallback.csv');
  });

  it('parses quoted and unquoted filename parameters', () => {
    expect(parseDispositionFilename('attachment; filename="guests-2026.csv"')).toBe(
      'guests-2026.csv'
    );
    expect(parseDispositionFilename('attachment; filename=ceremony.ics')).toBe('ceremony.ics');
  });

  it('returns null when header is empty or lacks a filename', () => {
    expect(parseDispositionFilename(null)).toBeNull();
    expect(parseDispositionFilename(undefined)).toBeNull();
    expect(parseDispositionFilename('')).toBeNull();
    expect(parseDispositionFilename('attachment')).toBeNull();
  });
});
