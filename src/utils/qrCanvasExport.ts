import { triggerAnchorDownload } from '@/utils/exportDownload';

/**
 * Renders a source QR canvas onto a square white-background PNG canvas
 * (default 512x512) with crisp module edges and triggers a browser download.
 */
export function exportQrCanvasToPng(
  sourceCanvas: HTMLCanvasElement,
  filename: string,
  size = 512
): void {
  const exportCanvas = document.createElement('canvas');
  exportCanvas.width = size;
  exportCanvas.height = size;
  const ctx = exportCanvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context unavailable');
  }

  // Fill white background for maximum contrast compatibility on external viewer apps
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size, size);

  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(sourceCanvas, 0, 0, size, size);

  const dataUrl = exportCanvas.toDataURL('image/png');
  triggerAnchorDownload(dataUrl, filename);
}
