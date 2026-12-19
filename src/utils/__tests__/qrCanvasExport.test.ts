import { exportQrCanvasToPng } from '../qrCanvasExport';

describe('exportQrCanvasToPng', () => {
  const originalGetContext = HTMLCanvasElement.prototype.getContext;
  const originalToDataURL = HTMLCanvasElement.prototype.toDataURL;

  beforeEach(() => {
    jest.restoreAllMocks();
  });

  afterEach(() => {
    HTMLCanvasElement.prototype.getContext = originalGetContext;
    HTMLCanvasElement.prototype.toDataURL = originalToDataURL;
  });

  it('renders a 512x512 white-background PNG with imageSmoothingEnabled=false and downloads it', () => {
    const mockCtx = {
      fillStyle: '',
      imageSmoothingEnabled: true,
      fillRect: jest.fn(),
      drawImage: jest.fn(),
    };

    HTMLCanvasElement.prototype.getContext = jest.fn(
      () => mockCtx as unknown as RenderingContext
    ) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    const toDataURLMock = jest.fn(() => 'data:image/png;base64,qrPngData');
    HTMLCanvasElement.prototype.toDataURL = toDataURLMock;

    const createdCanvases: HTMLCanvasElement[] = [];
    const createdLinks: HTMLAnchorElement[] = [];
    const origCreateElement = document.createElement.bind(document);
    const sourceCanvas = origCreateElement('canvas');

    jest.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
      const el = origCreateElement(tagName);
      if (tagName.toLowerCase() === 'canvas') {
        createdCanvases.push(el as HTMLCanvasElement);
      } else if (tagName.toLowerCase() === 'a') {
        createdLinks.push(el as HTMLAnchorElement);
      }
      return el;
    });
    const clickSpy = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    exportQrCanvasToPng(sourceCanvas, 'qr-PEMBERLEY26.png');

    expect(createdCanvases).toHaveLength(1);
    expect(createdCanvases[0].width).toBe(512);
    expect(createdCanvases[0].height).toBe(512);
    expect(mockCtx.fillStyle).toBe('#ffffff');
    expect(mockCtx.fillRect).toHaveBeenCalledWith(0, 0, 512, 512);
    expect(mockCtx.imageSmoothingEnabled).toBe(false);
    expect(mockCtx.drawImage).toHaveBeenCalledWith(sourceCanvas, 0, 0, 512, 512);
    expect(toDataURLMock).toHaveBeenCalledWith('image/png');

    expect(createdLinks).toHaveLength(1);
    const link = createdLinks[0];
    expect(link.href).toBe('data:image/png;base64,qrPngData');
    expect(link.download).toBe('qr-PEMBERLEY26.png');
    expect(link.dataset.staticDemoBypass).toBe('true');
    expect(link.style.display).toBe('none');
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(document.body.contains(link)).toBe(false);
  });

  it('supports a custom square export size', () => {
    const mockCtx = {
      fillStyle: '',
      imageSmoothingEnabled: true,
      fillRect: jest.fn(),
      drawImage: jest.fn(),
    };
    HTMLCanvasElement.prototype.getContext = jest.fn(
      () => mockCtx as unknown as RenderingContext
    ) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.toDataURL = jest.fn(() => 'data:image/png;base64,customSize');

    const createdCanvases: HTMLCanvasElement[] = [];
    const origCreateElement = document.createElement.bind(document);
    const sourceCanvas = origCreateElement('canvas');

    jest.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
      const el = origCreateElement(tagName);
      if (tagName.toLowerCase() === 'canvas') {
        createdCanvases.push(el as HTMLCanvasElement);
      }
      return el;
    });
    jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    exportQrCanvasToPng(sourceCanvas, 'qr-hd.png', 1024);

    expect(createdCanvases[0].width).toBe(1024);
    expect(createdCanvases[0].height).toBe(1024);
    expect(mockCtx.fillRect).toHaveBeenCalledWith(0, 0, 1024, 1024);
    expect(mockCtx.drawImage).toHaveBeenCalledWith(sourceCanvas, 0, 0, 1024, 1024);
  });

  it('throws when the 2D canvas context is unavailable', () => {
    HTMLCanvasElement.prototype.getContext = jest.fn(
      () => null
    ) as unknown as typeof HTMLCanvasElement.prototype.getContext;

    const sourceCanvas = document.createElement('canvas');
    expect(() => exportQrCanvasToPng(sourceCanvas, 'qr.png')).toThrow(
      'Canvas 2D context unavailable'
    );
  });

  it('removes the temporary anchor element when click throws', () => {
    const mockCtx = {
      fillStyle: '',
      imageSmoothingEnabled: true,
      fillRect: jest.fn(),
      drawImage: jest.fn(),
    };
    HTMLCanvasElement.prototype.getContext = jest.fn(
      () => mockCtx as unknown as RenderingContext
    ) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.toDataURL = jest.fn(() => 'data:image/png;base64,failClick');

    const createdLinks: HTMLAnchorElement[] = [];
    const origCreateElement = document.createElement.bind(document);
    const sourceCanvas = origCreateElement('canvas');

    jest.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
      const el = origCreateElement(tagName);
      if (tagName.toLowerCase() === 'a') {
        createdLinks.push(el as HTMLAnchorElement);
      }
      return el;
    });
    jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
      throw new Error('Download click failed');
    });

    expect(() => exportQrCanvasToPng(sourceCanvas, 'qr.png')).toThrow('Download click failed');
    expect(createdLinks).toHaveLength(1);
    expect(document.body.contains(createdLinks[0])).toBe(false);
  });
});
