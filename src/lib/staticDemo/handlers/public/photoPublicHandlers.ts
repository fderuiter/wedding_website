import { withBasePath } from '@/lib/basePath';
import {
  PHOTOS_INITIAL_PAGE_LIMIT,
  PHOTOS_MAX_PAGE_LIMIT,
  decodePhotoCursor,
  encodePhotoCursor,
} from '@/utils/photoPagination';
import { validateSingleGuestPhotoFile } from '@/utils/validationPrimitives';
import { getActiveAppConfig, toPhotoDto } from '../../dtoMappers';
import {
  errorJson,
  generateDemoId,
  readJsonBody,
  wrapMiddlewareJson,
} from '../../responseHelpers';
import { createCompactUploadThumbnail } from '../../svgAssets';
import type {
  DemoContentNodeRecord,
  NormalizedDemoRequest,
  StaticDemoStore,
} from '../../types';

export async function handlePhotoPublicRoutes(
  req: NormalizedDemoRequest,
  store: StaticDemoStore,
): Promise<Response | null> {
  const { method, pathname, searchParams, request } = req;

  if (pathname === '/api/photos' && method === 'GET') {
    const snapshot = store.getSnapshot();
    const sinceParam = searchParams.get('since');
    const includeQr = searchParams.get('includeQr')?.trim().toLowerCase() !== 'false';
    let sinceTime: number | undefined;
    if (sinceParam) {
      const parsed = new Date(sinceParam).getTime();
      if (Number.isNaN(parsed)) {
        return errorJson(
          400,
          'Invalid "since" parameter. Must be a valid ISO 8601 date string.',
        );
      }
      sinceTime = parsed;
    }

    const categoryFilter = searchParams.get('category')?.trim().toLowerCase();
    const cursorParam = searchParams.get('cursor')?.trim();
    const decodedCursor = cursorParam ? decodePhotoCursor(cursorParam) : null;
    if (cursorParam && !decodedCursor) {
      return errorJson(400, 'Invalid "cursor" parameter.');
    }
    const hasExplicitPagination =
      searchParams.has('page') || searchParams.has('limit') || Boolean(cursorParam) || Boolean(categoryFilter && categoryFilter !== 'all');
    const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10) || 1);

    const allApprovedPhotos = snapshot.contentNode
      .filter((node) => {
        if (node.type.toUpperCase() !== 'PHOTO') return false;
        const st = String(node.data?.status ?? 'APPROVED').toUpperCase();
        if (st === 'PENDING' || st === 'REJECTED') return false;
        if (node.data?.isVisible === false) return false;
        return true;
      })
      .sort((a, b) => {
        const diff = b.createdAt.localeCompare(a.createdAt);
        return diff !== 0 ? diff : a.id === b.id ? 0 : b.id > a.id ? 1 : -1;
      })
      .map((node) => toPhotoDto(snapshot, node));

    const counts = {
      curated: allApprovedPhotos.filter((p) => !p.isGuestUpload).length,
      guest: allApprovedPhotos.filter((p) => Boolean(p.isGuestUpload)).length,
    };

    const allPhotos =
      categoryFilter && categoryFilter !== 'all'
        ? allApprovedPhotos.filter((photo) => {
          const cat = photo.isGuestUpload ? 'guest' : 'curated';
          return cat === categoryFilter;
        })
        : allApprovedPhotos;

    const activeIds =
      sinceTime !== undefined
        ? allApprovedPhotos.map((photo) => String(photo.id))
        : undefined;

    let matchedPhotos =
      sinceTime !== undefined
        ? allPhotos.filter((photo) => {
          const rawTimestamp =
            typeof photo.updatedAt === 'string' && photo.updatedAt
              ? photo.updatedAt
              : typeof photo.createdAt === 'string'
                ? photo.createdAt
                : '';
          const updatedMs = new Date(rawTimestamp).getTime();
          return !Number.isNaN(updatedMs) && updatedMs > sinceTime;
        })
        : allPhotos;

    if (decodedCursor && sinceTime === undefined) {
      const cursorMs = decodedCursor.createdAt.getTime();
      matchedPhotos = matchedPhotos.filter((photo) => {
        const createdMs =
          typeof photo.createdAt === 'string' ? new Date(photo.createdAt).getTime() : NaN;
        if (Number.isNaN(createdMs)) return false;
        return (
          createdMs < cursorMs ||
          (createdMs === cursorMs && String(photo.id) < decodedCursor.id)
        );
      });
    }

    const total = matchedPhotos.length;
    const rawLimitParam = searchParams.get('limit');
    const defaultLimit = cursorParam || categoryFilter ? PHOTOS_INITIAL_PAGE_LIMIT : 50;
    const limit = hasExplicitPagination
      ? Math.min(
        PHOTOS_MAX_PAGE_LIMIT,
        Math.max(1, parseInt(rawLimitParam || String(defaultLimit), 10) || defaultLimit)
      )
      : Math.max(1, total);
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const paged = hasExplicitPagination
      ? decodedCursor
        ? matchedPhotos.slice(0, limit)
        : matchedPhotos.slice((page - 1) * limit, page * limit)
      : matchedPhotos;
    const hasMore = hasExplicitPagination
      ? decodedCursor
        ? matchedPhotos.length > limit
        : page < totalPages
      : false;
    const lastPaged = paged[paged.length - 1];
    const nextCursor =
      hasMore && lastPaged
        ? encodePhotoCursor({
          id: String(lastPaged.id ?? ''),
          createdAt: typeof lastPaged.createdAt === 'string' ? lastPaged.createdAt : null,
        })
        : null;

    const basePayload = {
      success: true,
      data: paged,
      photos: paged,
      ...(activeIds !== undefined ? { activeIds } : {}),
      counts,
      nextCursor,
      total,
      page,
      limit,
      totalPages,
      hasMore,
    };

    if (!includeQr) {
      return wrapMiddlewareJson(basePayload);
    }

    const cfg = getActiveAppConfig(snapshot);
    const tokenVersion = cfg.guestPhotoQrTokenVersion || 1;
    const origin = new URL(request.url).origin;
    const photosPath = withBasePath('/photos');
    const activeUploadUrl = `${origin}${photosPath}?qr=demo-signed-qr-v${tokenVersion}`;
    const configuredBase = (cfg.baseUrl || origin).trim().replace(/\/+$/, '');
    const configuredUploadUrl = `${configuredBase}${photosPath}?qr=demo-signed-qr-v${tokenVersion}`;

    return wrapMiddlewareJson({
      ...basePayload,
      uploadUrl: configuredUploadUrl,
      activeUploadUrl,
      configuredUploadUrl,
      tokenVersion,
    });
  }

  if (
    (pathname === '/api/photos/upload' ||
      pathname === '/api/guest/photos/upload') &&
    method === 'POST'
  ) {
    const contentType = request.headers.get('content-type') || '';
    let uploaderName = store.getSnapshot().guestSession?.guestName || 'Guest';
    let caption = '';
    let rawCaptions: string[] = [];
    const files: Array<Blob | { name?: string }> = [];
    const filenames: string[] = [];

    if (contentType.includes('multipart/form-data')) {
      try {
        const formData = await request.formData();
        const rawUploader = formData.get('uploaderName');
        const rawCaption = formData.get('caption');
        if (typeof rawUploader === 'string' && rawUploader.trim()) {
          uploaderName = rawUploader.trim();
        }
        if (typeof rawCaption === 'string' && rawCaption.trim()) {
          caption = rawCaption.trim();
        }
        rawCaptions = formData
          .getAll('captions')
          .map((entry) => (typeof entry === 'string' ? entry.trim() : ''));
        const multiFiles = [
          ...formData.getAll('files'),
          ...formData.getAll('file'),
        ];
        for (const item of multiFiles) {
          if (item && typeof item === 'object' && 'size' in item) {
            files.push(item as Blob);
            filenames.push(
              'name' in item && typeof item.name === 'string'
                ? item.name
                : 'upload.jpg',
            );
          }
        }
      } catch {
        files.push({ name: 'upload.jpg' });
        filenames.push('upload.jpg');
      }
    } else {
      const body = await readJsonBody(request);
      if (typeof body.uploaderName === 'string' && body.uploaderName.trim()) {
        uploaderName = body.uploaderName.trim();
      }
      if (typeof body.caption === 'string' && body.caption.trim()) {
        caption = body.caption.trim();
      }
      files.push({ name: 'upload.jpg' });
      filenames.push('upload.jpg');
    }

    if (files.length === 0) {
      return errorJson(400, 'Please select at least one photo to upload.');
    }

    const validEntries: Array<{
      index: number;
      file: Blob | { name?: string };
      filename: string;
      caption: string;
      thumbnail: string;
    }> = [];
    const failedItems: Array<{
      index: number;
      filename: string;
      code: string;
      error: string;
      recoveryHint: string;
    }> = [];

    for (let i = 0; i < files.length; i += 1) {
      const candidate = files[i];
      const fname = filenames[i] || `photo-${i + 1}.jpg`;
      const itemCaption = (i < rawCaptions.length ? rawCaptions[i] : '') || caption;
      const isRealFile = typeof File !== 'undefined' && candidate instanceof File;
      if (isRealFile) {
        const validation = validateSingleGuestPhotoFile(candidate, i);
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
        if (candidate.size === 0) {
          failedItems.push({
            index: i,
            filename: fname,
            code: 'CORRUPT_IMAGE',
            error: `${fname} appears to be empty or corrupted and could not be decoded.`,
            recoveryHint: 'Re-export or choose a different photo under 10 MB and try again.',
          });
          continue;
        }
      }
      const label = itemCaption || fname || `Photo ${i + 1}`;
      const thumbnail = await createCompactUploadThumbnail(candidate, label);
      validEntries.push({
        index: i,
        file: candidate,
        filename: fname,
        caption: itemCaption,
        thumbnail,
      });
    }

    if (validEntries.length === 0) {
      const firstFail = failedItems[0];
      return wrapMiddlewareJson(
        {
          success: false,
          partial: false,
          uploadedCount: 0,
          failedCount: failedItems.length,
          error: firstFail?.error || 'Photo upload failed.',
          failed: failedItems,
          results: failedItems.map((f) => ({ ok: false, status: 'FAILED' as const, ...f })),
        },
        { status: 400 },
      );
    }

    const createdByIndex = new Map<number, Record<string, unknown>>();
    const createdItems = store.mutate((draft) => {
      const nowIso = new Date().toISOString();
      const autoApproved = Boolean(getActiveAppConfig(draft).autoApproveGuestPhotos);
      const nextStatus = autoApproved ? 'APPROVED' : 'PENDING';
      return validEntries.map((entry) => {
        const mediaId = generateDemoId('media-guest');
        const nodeId = generateDemoId('photo-guest');
        const publicTitle = entry.caption || `Photo by ${uploaderName}`;
        draft.media.unshift({
          id: mediaId,
          url: entry.thumbnail,
          altText: publicTitle,
          isDecorative: false,
          isSample: false,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        const newNode: DemoContentNodeRecord = {
          id: nodeId,
          type: 'Photo',
          tags: ['gallery', 'guest-upload'],
          data: {
            mediaId,
            url: entry.thumbnail,
            isVisible: autoApproved,
            status: nextStatus,
            title: publicTitle,
            altText: publicTitle,
            category: 'Guest',
            uploaderName,
            caption: entry.caption,
            originalFilename: entry.filename,
            isSample: false,
          },
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        draft.contentNode.unshift(newNode);
        const created = {
          id: mediaId,
          url: entry.thumbnail,
          altText: publicTitle,
          title: publicTitle,
          uploaderName,
          caption: entry.caption,
          originalFilename: entry.filename,
          createdAt: nowIso,
          nodeId,
          status: nextStatus,
          isVisible: autoApproved,
          autoApproved,
          message: autoApproved
            ? 'Photo uploaded and published to the live gallery.'
            : 'Photo submitted successfully. It will be reviewed by the couple before appearing in the gallery.',
        };
        createdByIndex.set(entry.index, created);
        return created;
      });
    });

    const isPartial = failedItems.length > 0;
    const results = files.map((_, idx) => {
      const created = createdByIndex.get(idx);
      if (created) {
        return {
          index: idx,
          filename: filenames[idx] || `photo-${idx + 1}.jpg`,
          ok: true,
          status: (created.status as 'APPROVED' | 'PENDING') || 'PENDING',
          data: created,
          photo: created,
        };
      }
      const fail = failedItems.find((f) => f.index === idx)!;
      return {
        ok: false,
        status: 'FAILED' as const,
        ...fail,
      };
    });

    return wrapMiddlewareJson(
      {
        success: true,
        partial: isPartial,
        uploadedCount: createdItems.length,
        failedCount: failedItems.length,
        failed: failedItems,
        results,
        photos: createdItems,
        data: createdItems,
      },
      { status: isPartial ? 207 : 201 },
    );
  }

  return null;
}
