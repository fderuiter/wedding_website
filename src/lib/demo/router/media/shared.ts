import type { DemoPhotoRecord } from '../../demoSeed';

let demoPhotoQrTokenVersion = 1;

export function getDemoPhotoQrTokenVersion(): number {
  return demoPhotoQrTokenVersion;
}

export function incrementDemoPhotoQrTokenVersion(): number {
  demoPhotoQrTokenVersion += 1;
  return demoPhotoQrTokenVersion;
}

function defaultExtensionForMime(mime: string): string {
  const normalized = mime.toLowerCase();
  if (normalized === 'image/png') return 'png';
  if (normalized === 'image/webp') return 'webp';
  if (normalized === 'image/heic' || normalized === 'image/heif') return 'heic';
  return 'jpg';
}

export function extractUploadedFiles(formData: FormData | null): File[] {
  if (!formData) return [];
  const collected: File[] = [];
  for (const key of ['file', 'files', 'photo', 'photos', 'image']) {
    const entries = formData.getAll(key);
    for (const entry of entries) {
      if (typeof Blob !== 'undefined' && entry instanceof Blob) {
        const mimeType = entry.type || 'image/jpeg';
        const ext = defaultExtensionForMime(mimeType);
        const fileObj =
          typeof File !== 'undefined' && entry instanceof File
            ? entry
            : new File([entry], `upload.${ext}`, { type: mimeType });
        collected.push(fileObj);
      }
    }
  }
  return collected;
}

export function toModerationDto(photo: DemoPhotoRecord) {
  return {
    id: photo.id,
    nodeId: photo.nodeId,
    mediaId: photo.mediaId,
    url: photo.url,
    title: photo.title,
    caption: photo.caption,
    altText: photo.altText,
    uploaderName: photo.uploaderName ?? 'Wedding Guest',
    originalFilename: `${photo.id}.jpg`,
    status: photo.status,
    isVisible: photo.isVisible,
    createdAt: photo.createdAt,
    updatedAt: photo.updatedAt,
    data: {
      mediaId: photo.mediaId,
      url: photo.url,
      title: photo.title,
      caption: photo.caption,
      altText: photo.altText,
      uploaderName: photo.uploaderName ?? 'Wedding Guest',
      status: photo.status,
      isVisible: photo.isVisible,
    },
  };
}
