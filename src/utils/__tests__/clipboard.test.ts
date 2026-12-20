import { copyTextToClipboard } from '../clipboard';

describe('copyTextToClipboard', () => {
  const originalClipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const originalExecCommand = document.execCommand;

  beforeEach(() => {
    jest.restoreAllMocks();
  });

  afterEach(() => {
    if (originalClipboardDescriptor) {
      Object.defineProperty(navigator, 'clipboard', originalClipboardDescriptor);
    } else {
      Object.defineProperty(navigator, 'clipboard', {
        value: undefined,
        configurable: true,
        writable: true,
      });
    }
    document.execCommand = originalExecCommand;
    document.body.innerHTML = '';
  });

  it('copies text using navigator.clipboard.writeText when available', async () => {
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
      writable: true,
    });
    const execCommand = jest.fn().mockReturnValue(true);
    document.execCommand = execCommand;

    const result = await copyTextToClipboard('Hello wedding guests');

    expect(result).toBe(true);
    expect(writeText).toHaveBeenCalledWith('Hello wedding guests');
    expect(execCommand).not.toHaveBeenCalled();
    expect(document.querySelector('textarea')).toBeNull();
  });

  it('falls back to document.execCommand("copy") when navigator.clipboard is missing', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: undefined,
      configurable: true,
      writable: true,
    });

    const createdTextareas: HTMLTextAreaElement[] = [];
    const origCreateElement = document.createElement.bind(document);
    jest.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
      const el = origCreateElement(tagName);
      if (tagName.toLowerCase() === 'textarea') {
        createdTextareas.push(el as HTMLTextAreaElement);
      }
      return el;
    });

    const execCommand = jest.fn().mockReturnValue(true);
    document.execCommand = execCommand;

    const result = await copyTextToClipboard('742 Evergreen Terrace');

    expect(result).toBe(true);
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(createdTextareas).toHaveLength(1);
    expect(createdTextareas[0].value).toBe('742 Evergreen Terrace');
    expect(createdTextareas[0].hasAttribute('readonly')).toBe(true);
    expect(document.body.contains(createdTextareas[0])).toBe(false);
  });

  it('falls back to document.execCommand("copy") when navigator.clipboard.writeText rejects', async () => {
    const writeText = jest.fn().mockRejectedValue(new Error('Permission denied'));
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
      writable: true,
    });

    const execCommand = jest.fn().mockReturnValue(true);
    document.execCommand = execCommand;

    const result = await copyTextToClipboard('@happy-couple');

    expect(result).toBe(true);
    expect(writeText).toHaveBeenCalledWith('@happy-couple');
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(document.querySelector('textarea')).toBeNull();
  });

  it('preserves focus on the previously focused element during the textarea fallback', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    document.execCommand = jest.fn().mockReturnValue(true);

    const button = document.createElement('button');
    button.textContent = 'Copy address';
    document.body.appendChild(button);
    button.focus();
    expect(document.activeElement).toBe(button);

    const result = await copyTextToClipboard('742 Evergreen Terrace');

    expect(result).toBe(true);
    expect(document.activeElement).toBe(button);
  });

  it('removes the temporary textarea in finally even when document.execCommand throws', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: jest.fn().mockRejectedValue(new Error('Clipboard unavailable')) },
      configurable: true,
      writable: true,
    });

    const createdTextareas: HTMLTextAreaElement[] = [];
    const origCreateElement = document.createElement.bind(document);
    jest.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
      const el = origCreateElement(tagName);
      if (tagName.toLowerCase() === 'textarea') {
        createdTextareas.push(el as HTMLTextAreaElement);
      }
      return el;
    });

    document.execCommand = jest.fn().mockImplementation(() => {
      throw new Error('execCommand failed');
    });

    const result = await copyTextToClipboard('Receipt text');

    expect(result).toBe(false);
    expect(createdTextareas).toHaveLength(1);
    expect(document.body.contains(createdTextareas[0])).toBe(false);
    expect(document.querySelector('textarea')).toBeNull();
  });

  it('returns false when both navigator.clipboard and document.execCommand fail', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: jest.fn().mockRejectedValue(new Error('Denied')) },
      configurable: true,
      writable: true,
    });
    document.execCommand = jest.fn().mockReturnValue(false);

    const result = await copyTextToClipboard('Fallback false');

    expect(result).toBe(false);
    expect(document.querySelector('textarea')).toBeNull();
  });

  it('returns false without throwing when document.body or execCommand is unavailable (SSR / non-DOM)', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: undefined,
      configurable: true,
      writable: true,
    });

    const bodySpy = jest.spyOn(document, 'body', 'get').mockReturnValue(null as unknown as HTMLElement);
    const resultWithoutBody = await copyTextToClipboard('SSR text');
    expect(resultWithoutBody).toBe(false);
    bodySpy.mockRestore();

    Object.defineProperty(document, 'execCommand', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    const resultWithoutExecCommand = await copyTextToClipboard('No execCommand');
    expect(resultWithoutExecCommand).toBe(false);
  });
});
