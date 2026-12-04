import type { MediaDTO } from '@/features/media';
import { validateSingleGuestPhotoFile } from '@/utils/validationPrimitives';
import type { DemoPhotoRecord } from '../../demoSeed';
import {
  encodeDemoUploadedFile,
  getActiveArchetypeDataset,
  getDemoState,
  mutateActiveDataset,
  recordDemoAuditVersion,
} from '../../demoStore';
import {
  type DemoRouteContext,
  jsonResponse,
  nextDemoId,
  parseFormData,
  parseJsonBody,
} from '../http';
import { extractUploadedFiles } from './shared';

const demoUploadIdempotencyCache = new Map<string, DemoPhotoRecord>();

export async function handleDemoGuestPhotoUploadRoutes(
  ctx: DemoRouteContext,
): Promise<Response | null> {
  const { path, method, init, rawInput } = ctx;

  if (
    (path !== '/api/guest/photos/upload' && path !== '/api/photos/upload') ||
    method !== 'POST'
  ) {
    return null;
  }

  const formData = await parseFormData(init, rawInput);
  const body = formData ? {} : await parseJsonBody(init, rawInput);
  const files = extractUploadedFiles(formData);

  const session = getDemoState().guestSession;
  const rawUploader =
    (formData ? String(formData.get('uploaderName') ?? '') : String(body.uploaderName ?? ''))
      .trim() ||
    session?.guestName ||
    'Wedding Guest';
  const rawCaption = (
    formData ? String(formData.get('caption') ?? '') : String(body.caption ?? '')
  ).trim();
  const rawCaptions = formData
    ? formData.getAll('captions').map((entry) => String(entry ?? '').trim())
    : Array.isArray(body.captions)
      ? body.captions.map((entry: unknown) => String(entry ?? '').trim())
      : [];
  const rawIdempotencyKeys = formData
    ? formData.getAll('idempotencyKeys').map((entry) => String(entry ?? '').trim())
    : Array.isArray(body.idempotencyKeys)
      ? body.idempotencyKeys.map((entry: unknown) => String(entry ?? '').trim())
      : [];

  if (files.length === 0 && typeof body.url !== 'string' && !formData) {
    return jsonResponse({ success: false, error: 'Please attach at least one photo file.' }, 400);
  }

  const activeDataset = getActiveArchetypeDataset();
  const autoApprove = Boolean(activeDataset.siteConfig.autoApproveGuestPhotos);
  const initialStatus: DemoPhotoRecord['status'] = autoApprove ? 'APPROVED' : 'PENDING';
  const now = new Date();
  const nowIso = now.toISOString();

  const createdPhotos: DemoPhotoRecord[] = [];
  const createdMedia: MediaDTO[] = [];
  const uploadedByIndex = new Map<number, DemoPhotoRecord>();
  const failedItems: Array<{
    index: number;
    filename: string;
    code: string;
    error: string;
    recoveryHint: string;
  }> = [];

  if (files.length > 0) {
    for (let i = 0; i < files.length; i += 1) {
      const file = files[i];
      const fname = file.name || `photo-${i + 1}.jpg`;
      const idemKey = rawIdempotencyKeys[i] || '';
      if (idemKey && demoUploadIdempotencyCache.has(idemKey)) {
        uploadedByIndex.set(i, demoUploadIdempotencyCache.get(idemKey)!);
        continue;
      }
      const validation = validateSingleGuestPhotoFile(file, i);
      if (!validation.ok) {
        failedItems.push({
          index: i,
          filename: validation.filename,
          code: validation.code,
          error: validation.error,
          recoveryHint: validation.recoveryHint,
        });
        continue;
      }
      if (file.size === 0) {
        failedItems.push({
          index: i,
          filename: fname,
          code: 'CORRUPT_IMAGE',
          error: `${fname} appears to be empty or corrupted and could not be decoded.`,
          recoveryHint: 'Re-export or choose a different photo under 10 MB and try again.',
        });
        continue;
      }
      const title = file.name ? file.name.replace(/\.[^.]+$/, '') : `Guest Upload ${i + 1}`;
      const itemCaption = (i < rawCaptions.length ? rawCaptions[i] : '') || rawCaption;
      const encoded = await encodeDemoUploadedFile(file, title);
      const photoId = nextDemoId('demo-guest-photo');
      const mediaId = `${photoId}-media`;
      createdMedia.push({
        id: mediaId,
        url: encoded.url,
        altText: itemCaption || `${title} uploaded by ${rawUploader}`,
        isDecorative: false,
        isSample: false,
        createdAt: now,
        updatedAt: now,
      });
      const record: DemoPhotoRecord = {
        id: photoId,
        nodeId: photoId,
        mediaId,
        url: encoded.url,
        title: itemCaption || title,
        caption: itemCaption || `Shared by ${rawUploader}`,
        altText: itemCaption || `${title} uploaded by ${rawUploader}`,
        category: 'guest',
        source: 'guest-upload',
        status: initialStatus,
        isVisible: autoApprove,
        isGuestUpload: true,
        uploaderName: rawUploader,
        sizeBytes: encoded.sizeBytes,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      createdPhotos.push(record);
      uploadedByIndex.set(i, record);
      if (idemKey) {
        demoUploadIdempotencyCache.set(idemKey, record);
      }
    }
  } else {
    const fallbackTitle = String(body.title ?? 'Guest Photo').trim() || 'Guest Photo';
    const fallbackBlob = new Blob(['demo-image'], { type: 'image/png' });
    const encoded =
      typeof body.url === 'string' && body.url.trim()
        ? {
          url: body.url.trim(),
          persistentUrl: body.url.trim(),
          isSessionBlob: body.url.trim().startsWith('blob:'),
          sizeBytes: 128,
          mimeType: 'image/png',
        }
        : await encodeDemoUploadedFile(fallbackBlob, fallbackTitle);
    const photoId = nextDemoId('demo-guest-photo');
    const mediaId = `${photoId}-media`;
    createdMedia.push({
      id: mediaId,
      url: encoded.url,
      altText: rawCaption || `${fallbackTitle} uploaded by ${rawUploader}`,
      isDecorative: false,
      isSample: false,
      createdAt: now,
      updatedAt: now,
    });
    const record: DemoPhotoRecord = {
      id: photoId,
      nodeId: photoId,
      mediaId,
      url: encoded.url,
      title: fallbackTitle,
      caption: rawCaption || `Shared by ${rawUploader}`,
      altText: rawCaption || `${fallbackTitle} uploaded by ${rawUploader}`,
      category: 'guest',
      source: 'guest-upload',
      status: initialStatus,
      isVisible: autoApprove,
      isGuestUpload: true,
      uploaderName: rawUploader,
      sizeBytes: encoded.sizeBytes,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    createdPhotos.push(record);
    uploadedByIndex.set(0, record);
  }

  const allSucceededPhotos =
    files.length > 0 ? Array.from(uploadedByIndex.values()) : createdPhotos;

  if (allSucceededPhotos.length === 0) {
    const firstFail = failedItems[0];
    return jsonResponse(
      {
        success: false,
        partial: false,
        uploadedCount: 0,
        failedCount: failedItems.length,
        error: firstFail?.error || 'Photo upload failed.',
        failed: failedItems,
        results: failedItems.map((f) => ({ ok: false, status: 'FAILED' as const, ...f })),
      },
      400,
    );
  }

  if (createdPhotos.length > 0) {
    mutateActiveDataset((current) => ({
      ...current,
      media: [...createdMedia, ...current.media],
      photos: [...createdPhotos, ...current.photos],
    }));

    recordDemoAuditVersion(
      'Photo',
      createdPhotos[0].id,
      'UPLOAD',
      `Guest ${rawUploader} uploaded ${createdPhotos.length} photo(s) (${initialStatus})`,
      { count: createdPhotos.length, status: initialStatus },
      rawUploader,
    );
  }

  const isPartial = failedItems.length > 0;
  const totalRequested = files.length > 0 ? files.length : 1;
  const results = Array.from({ length: totalRequested }, (_, idx) => {
    const uploaded = uploadedByIndex.get(idx);
    if (uploaded) {
      return {
        index: idx,
        filename: files[idx]?.name || `photo-${idx + 1}.jpg`,
        ok: true,
        status: initialStatus,
        data: uploaded,
        photo: uploaded,
      };
    }
    const fail = failedItems.find((f) => f.index === idx)!;
    return {
      ok: false,
      status: 'FAILED' as const,
      ...fail,
    };
  });

  const primary = allSucceededPhotos[0];
  return jsonResponse(
    {
      success: true,
      partial: isPartial,
      status: initialStatus,
      autoApproved: autoApprove,
      photo: primary,
      photos: allSucceededPhotos,
      uploadedCount: allSucceededPhotos.length,
      failedCount: failedItems.length,
      failed: failedItems,
      results,
      data: allSucceededPhotos.length > 1 ? allSucceededPhotos : primary,
    },
    isPartial ? 207 : 201,
  );
}
