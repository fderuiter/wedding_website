import { withBasePath } from '@/lib/basePath';
import {
  getActiveAppConfig,
  pushAuditVersion,
  toPhotoDto,
} from '../../dtoMappers';
import { buildStoredZipBytes } from '../../exporters';
import {
  binaryResponse,
  errorJson,
  generateDemoId,
  readJsonBody,
  wrapMiddlewareJson,
} from '../../responseHelpers';
import { createCompactUploadThumbnail } from '../../svgAssets';
import type {
  NormalizedDemoRequest,
  StaticDemoSnapshot,
  StaticDemoStore,
} from '../../types';

function escapeStaticCsvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function enrichStaticDemoMedia(
  snapshot: StaticDemoSnapshot,
  item: StaticDemoSnapshot['media'][number],
) {
  const linked = snapshot.contentNode.find(
    (n) =>
      n.type.toUpperCase() === 'PHOTO' &&
      (n.data?.mediaId === item.id || n.data?.url === item.url),
  );
  if (!linked) {
    return {
      ...item,
      publishToGallery: false,
    };
  }
  const rawStatus = String(linked.data?.status ?? 'APPROVED').toUpperCase();
  const moderationStatus =
    rawStatus === 'PENDING' || rawStatus === 'REJECTED' ? rawStatus : 'APPROVED';
  const isVisible = linked.data?.isVisible !== false;
  const publishToGallery = moderationStatus === 'APPROVED' && isVisible;
  const caption =
    typeof linked.data?.caption === 'string' && linked.data.caption.trim()
      ? linked.data.caption.trim()
      : undefined;
  const uploaderName =
    typeof linked.data?.uploaderName === 'string' && linked.data.uploaderName.trim()
      ? linked.data.uploaderName.trim()
      : undefined;
  return {
    ...item,
    publishToGallery,
    moderationStatus,
    ...(caption ? { caption } : {}),
    ...(uploaderName ? { uploaderName } : {}),
  };
}

function findStaticDemoMediaBindings(
  snapshot: StaticDemoSnapshot,
  mediaId: string,
): string[] {
  const groups: string[] = [];
  const partyNames = snapshot.weddingPartyMember
    .filter((m) => m.photoId === mediaId)
    .map((m) => m.name);
  if (partyNames.length > 0) {
    groups.push(`WeddingPartyMember (${partyNames.join(', ')})`);
  }
  const attractionNames = snapshot.attraction
    .filter((a) => a.imageId === mediaId)
    .map((a) => a.name);
  if (attractionNames.length > 0) {
    groups.push(`Attraction (${attractionNames.join(', ')})`);
  }
  const registryNames = snapshot.registryItem
    .filter((r) => r.imageId === mediaId)
    .map((r) => r.name);
  if (registryNames.length > 0) {
    groups.push(`RegistryItem (${registryNames.join(', ')})`);
  }
  return groups;
}

export async function handleMediaWorkflowRoutes(
  req: NormalizedDemoRequest,
  store: StaticDemoStore,
): Promise<Response | null> {
  const { method, pathname, searchParams, request } = req;

  // --- Admin File Upload & Media Library ---
  if ((pathname === '/api/admin/upload' || pathname === '/api/admin/media') && method === 'POST') {
    const contentType = request.headers.get('content-type') || '';
    let altText = 'Uploaded Image';
    let fileBlob: Blob | { name?: string } = { name: 'upload.jpg' };

    if (contentType.includes('multipart/form-data')) {
      try {
        const formData = await request.formData();
        const f = formData.get('file') ?? formData.get('files');
        const rawAlt = formData.get('altText') ?? formData.get('title');
        if (typeof rawAlt === 'string' && rawAlt.trim()) {
          altText = rawAlt.trim();
        }
        if (f && typeof f === 'object' && 'size' in f) {
          fileBlob = f as Blob;
          if ('name' in f && typeof f.name === 'string' && !rawAlt) {
            altText = f.name;
          }
        }
      } catch {
        fileBlob = { name: 'upload.jpg' };
      }
    } else {
      const body = await readJsonBody(request);
      if (typeof body.altText === 'string' && body.altText.trim()) {
        altText = body.altText.trim();
      }
    }

    const url = await createCompactUploadThumbnail(fileBlob, altText);
    const created = store.mutate((draft) => {
      const nowIso = new Date().toISOString();
      const media = {
        id: generateDemoId('media'),
        url,
        altText,
        isDecorative: false,
        isSample: false,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      draft.media.unshift(media);
      pushAuditVersion(draft, 'Media', media.id, media);
      return media;
    });

    return wrapMiddlewareJson(created, { status: 201 });
  }

  if (pathname === '/api/media') {
    if (method === 'GET') {
      const snapshot = store.getSnapshot();
      const rawPage = parseInt(searchParams.get('page') || '1', 10);
      const rawLimit = parseInt(searchParams.get('limit') || '20', 10);
      const page = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;
      const limit =
        Number.isFinite(rawLimit) && rawLimit >= 1
          ? Math.min(rawLimit, 100)
          : 20;
      const sorted = [...snapshot.media]
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((m) => enrichStaticDemoMedia(snapshot, m));
      const total = sorted.length;
      const totalPages = total === 0 ? 0 : Math.ceil(total / limit);
      const data = sorted.slice((page - 1) * limit, page * limit);
      return wrapMiddlewareJson({
        data,
        total,
        page,
        limit,
        totalPages,
      });
    }

    if (method === 'POST') {
      const body = await readJsonBody(request);
      const rawUrl = typeof body.url === 'string' ? body.url.trim() : '';
      if (!rawUrl) {
        return errorJson(400, 'Media URL is required');
      }
      const created = store.mutate((draft) => {
        const nowIso = new Date().toISOString();
        const publishToGallery = Boolean(body.publishToGallery);
        const caption = typeof body.caption === 'string' ? body.caption.trim() : '';
        const uploaderName =
          typeof body.uploaderName === 'string' ? body.uploaderName.trim() : '';
        const media = {
          id: generateDemoId('media'),
          url: rawUrl,
          altText: typeof body.altText === 'string' ? body.altText : null,
          isDecorative: Boolean(body.isDecorative),
          isSample: false,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        draft.media.unshift(media);
        if (publishToGallery) {
          draft.contentNode.unshift({
            id: generateDemoId('photo-node'),
            type: 'Photo',
            tags: ['gallery'],
            data: {
              mediaId: media.id,
              url: media.url,
              altText: media.altText || '',
              title: caption || media.altText || 'Gallery Photo',
              caption: caption || media.altText || '',
              ...(uploaderName ? { uploaderName } : {}),
              status: 'APPROVED',
              isVisible: true,
              publishToGallery: true,
              isSample: false,
            },
            createdAt: nowIso,
            updatedAt: nowIso,
          });
        }
        pushAuditVersion(draft, 'Media', media.id, media);
        return enrichStaticDemoMedia(draft, media);
      });
      return wrapMiddlewareJson(created, { status: 201 });
    }
  }

  if (pathname === '/api/media/export' && (method === 'GET' || method === 'POST')) {
    let body: Record<string, unknown> = {};
    if (method === 'POST') {
      body = await readJsonBody(request);
    }
    const isPreflight =
      body.preflight === true ||
      body.preflight === '1' ||
      searchParams.get('preflight') === '1' ||
      searchParams.get('preflight') === 'true';

    const rawIds =
      body.ids !== undefined
        ? Array.isArray(body.ids)
          ? body.ids
          : [body.ids]
        : searchParams.getAll('ids');
    const requestedIds = new Set(
      rawIds
        .flatMap((v) => String(v ?? '').split(','))
        .map((s) => s.trim())
        .filter(Boolean),
    );
    const rawUrls =
      body.urls !== undefined
        ? Array.isArray(body.urls)
          ? body.urls
          : [body.urls]
        : searchParams.getAll('urls');
    const requestedUrls = new Set(
      rawUrls
        .flatMap((v) => String(v ?? '').split(','))
        .map((s) => s.trim())
        .filter(Boolean),
    );
    const requestedTag =
      typeof body.tag === 'string' && body.tag.trim()
        ? body.tag.trim()
        : (searchParams.get('tag') || '').trim();

    const snapshot = store.getSnapshot();
    const blockedMediaIds = new Set<string>();
    const blockedUrls = new Set<string>();
    for (const m of snapshot.media) {
      if (m.isSample || findStaticDemoMediaBindings(snapshot, m.id).length > 0) {
        blockedMediaIds.add(m.id);
        blockedUrls.add(m.url);
      }
    }

    interface ExportCandidate {
      url: string;
      caption: string;
      uploaderName: string;
      originalFilename: string;
      createdAt: string;
    }

    const candidates: ExportCandidate[] = [];
    const seenUrls = new Set<string>();

    for (const node of snapshot.contentNode) {
      if (node.type.toUpperCase() !== 'PHOTO') continue;
      const data = node.data ?? {};
      const nodeUrl = typeof data.url === 'string' ? data.url.trim() : '';
      const nodeMediaId = typeof data.mediaId === 'string' ? data.mediaId.trim() : '';
      const status = String(data.status ?? 'APPROVED').toUpperCase();
      const isVisible = data.isVisible !== false && data.isVisible !== 'false';
      const isSample = data.isSample === true || data.isSample === 'true';
      const isGuestUpload = node.tags.includes('guest-upload');
      const publishOverride = data.publishToGallery === true || isGuestUpload;
      const linkedMedia = nodeMediaId
        ? snapshot.media.find((m) => m.id === nodeMediaId)
        : snapshot.media.find((m) => m.url === nodeUrl);
      const hasBlockingBinding =
        linkedMedia &&
        findStaticDemoMediaBindings(snapshot, linkedMedia.id).length > 0 &&
        !publishOverride;

      if (
        status === 'PENDING' ||
        status === 'REJECTED' ||
        !isVisible ||
        isSample ||
        linkedMedia?.isSample ||
        hasBlockingBinding
      ) {
        if (nodeMediaId) blockedMediaIds.add(nodeMediaId);
        if (nodeUrl) blockedUrls.add(nodeUrl);
        continue;
      }

      if (requestedTag && !node.tags.includes(requestedTag)) {
        continue;
      }

      if (requestedIds.size > 0 || requestedUrls.size > 0) {
        const matchesId =
          requestedIds.has(node.id) || (nodeMediaId ? requestedIds.has(nodeMediaId) : false);
        const matchesUrl = nodeUrl ? requestedUrls.has(nodeUrl) : false;
        if (!matchesId && !matchesUrl) continue;
      }

      if (!nodeUrl || seenUrls.has(nodeUrl)) continue;
      seenUrls.add(nodeUrl);
      candidates.push({
        url: nodeUrl,
        caption: typeof data.caption === 'string' ? data.caption.trim() : '',
        uploaderName: typeof data.uploaderName === 'string' ? data.uploaderName.trim() : '',
        originalFilename:
          typeof data.originalFilename === 'string' && data.originalFilename.trim()
            ? data.originalFilename.trim()
            : nodeUrl.split('/').pop() || 'photo.jpg',
        createdAt: node.createdAt,
      });
    }

    if (!requestedTag) {
      for (const m of snapshot.media) {
        if (m.isSample || blockedMediaIds.has(m.id) || blockedUrls.has(m.url)) continue;
        if (seenUrls.has(m.url)) continue;
        if (requestedIds.size > 0 || requestedUrls.size > 0) {
          if (!requestedIds.has(m.id) && !requestedUrls.has(m.url)) continue;
        }
        seenUrls.add(m.url);
        candidates.push({
          url: m.url,
          caption: m.altText ?? '',
          uploaderName: '',
          originalFilename: m.url.split('/').pop() || `media-${m.id}.jpg`,
          createdAt: m.createdAt,
        });
      }
      for (const rawUrl of requestedUrls) {
        if (seenUrls.has(rawUrl) || blockedUrls.has(rawUrl)) continue;
        seenUrls.add(rawUrl);
        candidates.push({
          url: rawUrl,
          caption: '',
          uploaderName: '',
          originalFilename: rawUrl.split('/').pop() || 'photo.jpg',
          createdAt: new Date().toISOString(),
        });
      }
    }

    if (isPreflight) {
      return wrapMiddlewareJson({ ready: true, count: candidates.length });
    }

    const sanitizeToken = (val: string) =>
      val
        .replace(/[^a-zA-Z0-9 _-]/g, '')
        .trim()
        .replace(/\s+/g, '_');

    const encoder = new TextEncoder();
    const usedNames = new Set<string>();
    const entries: Array<{ filename: string; data: Uint8Array }> = [];
    const manifestPhotos: Array<{
      filename: string;
      caption: string;
      uploaderName: string;
      originalFilename: string;
      createdAt: string;
    }> = [];

    candidates.slice(0, 50).forEach((item, index) => {
      const cleanCaption = sanitizeToken(item.caption).slice(0, 60);
      const cleanUploader = sanitizeToken(item.uploaderName).slice(0, 40);
      let stem = cleanCaption || `photo_${index + 1}`;
      if (
        cleanCaption &&
        cleanUploader &&
        !stem.toLowerCase().includes(cleanUploader.toLowerCase())
      ) {
        stem = `${cleanCaption}_by_${cleanUploader}`;
      }
      let filename = `${stem}.jpg`;
      let suffix = 1;
      while (usedNames.has(filename.toLowerCase())) {
        filename = `${stem}_${suffix}.jpg`;
        suffix += 1;
      }
      usedNames.add(filename.toLowerCase());
      entries.push({
        filename,
        data: encoder.encode(`URL: ${item.url}\nCaption: ${item.caption}\n`),
      });
      manifestPhotos.push({
        filename,
        caption: item.caption,
        uploaderName: item.uploaderName,
        originalFilename: item.originalFilename,
        createdAt: item.createdAt,
      });
    });

    entries.push({
      filename: 'manifest.json',
      data: encoder.encode(
        JSON.stringify(
          {
            exportedAt: new Date().toISOString(),
            totalPhotos: manifestPhotos.length,
            photos: manifestPhotos,
          },
          null,
          2,
        ),
      ),
    });
    const csvRows = [
      'filename,caption,uploaderName,originalFilename,createdAt',
      ...manifestPhotos.map((row) =>
        [
          escapeStaticCsvCell(row.filename),
          escapeStaticCsvCell(row.caption),
          escapeStaticCsvCell(row.uploaderName),
          escapeStaticCsvCell(row.originalFilename),
          escapeStaticCsvCell(row.createdAt),
        ].join(','),
      ),
    ];
    entries.push({
      filename: 'manifest.csv',
      data: encoder.encode(`${csvRows.join('\n')}\n`),
    });
    const zipBytes = buildStoredZipBytes(entries);
    return binaryResponse(zipBytes, 'application/zip', {
      'Content-Disposition': 'attachment; filename="wedding-media-export.zip"',
    });
  }

  const mediaIdMatch = pathname.match(/^\/api\/media\/([^/]+)$/);
  if (mediaIdMatch) {
    const mediaId = decodeURIComponent(mediaIdMatch[1]);
    if (method === 'GET') {
      const snapshot = store.getSnapshot();
      const found = snapshot.media.find((m) => m.id === mediaId);
      return found
        ? wrapMiddlewareJson(enrichStaticDemoMedia(snapshot, found))
        : errorJson(404, 'Media not found');
    }
    if (method === 'PUT' || method === 'PATCH') {
      const body = await readJsonBody(request);
      const updated = store.mutate((draft) => {
        const found = draft.media.find((m) => m.id === mediaId);
        if (!found) return null;
        const previousUrl = found.url;
        if (body.altText !== undefined) {
          found.altText = typeof body.altText === 'string' ? body.altText : null;
        }
        if (typeof body.isDecorative === 'boolean') {
          found.isDecorative = body.isDecorative;
        }
        if (typeof body.url === 'string' && body.url.trim()) {
          found.url = body.url.trim();
        }
        const nowIso = new Date().toISOString();
        found.updatedAt = nowIso;

        const linkedNode = draft.contentNode.find(
          (n) =>
            n.type.toUpperCase() === 'PHOTO' &&
            (n.data?.mediaId === mediaId || n.data?.url === previousUrl),
        );
        const hasPublishToggle = typeof body.publishToGallery === 'boolean';
        const captionPatch =
          typeof body.caption === 'string' ? body.caption.trim() : undefined;
        const uploaderPatch =
          typeof body.uploaderName === 'string' ? body.uploaderName.trim() : undefined;

        if (linkedNode) {
          const currentStatus = String(linkedNode.data?.status ?? 'APPROVED').toUpperCase();
          const nextStatus = hasPublishToggle
            ? body.publishToGallery
              ? 'APPROVED'
              : currentStatus === 'PENDING'
                ? 'PENDING'
                : 'APPROVED'
            : currentStatus;
          const nextVisible = hasPublishToggle
            ? Boolean(body.publishToGallery)
            : linkedNode.data?.isVisible !== false;
          linkedNode.data = {
            ...linkedNode.data,
            mediaId: found.id,
            url: found.url,
            altText: found.altText ?? linkedNode.data?.altText ?? '',
            ...(captionPatch !== undefined ? { caption: captionPatch } : {}),
            ...(uploaderPatch !== undefined ? { uploaderName: uploaderPatch } : {}),
            status: nextStatus,
            isVisible: nextVisible,
            publishToGallery: Boolean(nextStatus === 'APPROVED' && nextVisible),
          };
          linkedNode.updatedAt = nowIso;
        } else if (body.publishToGallery === true) {
          draft.contentNode.unshift({
            id: generateDemoId('photo-node'),
            type: 'Photo',
            tags: ['gallery'],
            data: {
              mediaId: found.id,
              url: found.url,
              altText: found.altText ?? '',
              title: captionPatch || found.altText || 'Gallery Photo',
              caption: captionPatch ?? found.altText ?? '',
              ...(uploaderPatch ? { uploaderName: uploaderPatch } : {}),
              status: 'APPROVED',
              isVisible: true,
              publishToGallery: true,
              isSample: false,
            },
            createdAt: nowIso,
            updatedAt: nowIso,
          });
        }

        pushAuditVersion(draft, 'Media', found.id, found);
        return enrichStaticDemoMedia(draft, found);
      });
      return updated ? wrapMiddlewareJson(updated) : errorJson(404, 'Media not found');
    }
    if (method === 'DELETE') {
      const snapshot = store.getSnapshot();
      const existing = snapshot.media.find((m) => m.id === mediaId);
      if (!existing) {
        return errorJson(404, 'Media not found');
      }
      const bindings = findStaticDemoMediaBindings(snapshot, mediaId);
      if (bindings.length > 0) {
        return errorJson(
          409,
          `Cannot delete media asset because it is currently assigned to ${bindings.join('; ')}. Unassign or replace the image first.`,
        );
      }
      store.mutate((draft) => {
        const idx = draft.media.findIndex((m) => m.id === mediaId);
        if (idx < 0) return false;
        const [del] = draft.media.splice(idx, 1);
        draft.contentNode = draft.contentNode.filter(
          (n) =>
            !(
              n.type.toUpperCase() === 'PHOTO' &&
              (n.data?.mediaId === mediaId || n.data?.url === del.url)
            ),
        );
        pushAuditVersion(draft, 'Media', mediaId, { deleted: true, previous: del });
        return true;
      });
      return wrapMiddlewareJson({ id: mediaId, deleted: true });
    }
  }

  // --- Photo Moderation & Admin Photo CRUD ---
  if (
    pathname === '/api/admin/photos/moderation' ||
    pathname === '/api/admin/photos/moderation/batch'
  ) {
    if (method === 'GET') {
      const snapshot = store.getSnapshot();
      const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10) || 1);
      const limit = Math.min(
        100,
        Math.max(1, parseInt(searchParams.get('limit') || '50', 10) || 50),
      );
      const pending = snapshot.contentNode
        .filter(
          (n) =>
            n.type.toUpperCase() === 'PHOTO' &&
            String(n.data?.status ?? '').toUpperCase() === 'PENDING',
        )
        .map((n) => toPhotoDto(snapshot, n));
      const total = pending.length;
      const totalPages = Math.max(1, Math.ceil(total / limit));
      const paged = pending.slice((page - 1) * limit, page * limit);
      return wrapMiddlewareJson(
        {
          success: true,
          pendingCount: total,
          count: paged.length,
          photos: paged,
          data: paged,
          pagination: { page, limit, total, totalPages },
        },
        {
          headers: {
            'X-Total-Count': String(total),
            'X-Page': String(page),
            'X-Limit': String(limit),
            'X-Total-Pages': String(totalPages),
          },
        },
      );
    }

    if (method === 'PATCH' || method === 'POST') {
      const body = await readJsonBody(request);
      const batchIdsRaw =
        body.ids ?? body.photoIds ?? body.nodeIds ?? (Array.isArray(body.id) ? body.id : null);
      const ids: string[] = Array.isArray(batchIdsRaw)
        ? batchIdsRaw.filter((x): x is string => typeof x === 'string')
        : typeof (body.id ?? body.nodeId ?? body.photoId) === 'string'
          ? [String(body.id ?? body.nodeId ?? body.photoId)]
          : [];

      if (ids.length === 0) {
        return errorJson(400, 'Photo identifier is required');
      }

      const rawAction = String(body.action ?? body.status ?? 'approve').toLowerCase();
      const isApprove = rawAction === 'approve' || rawAction === 'approved';
      const normalizedAction: 'approve' | 'reject' = isApprove ? 'approve' : 'reject';
      const captionOverride =
        typeof body.caption === 'string' ? body.caption.trim() : undefined;
      const uploaderOverride =
        typeof body.uploaderName === 'string' && body.uploaderName.trim()
          ? body.uploaderName.trim()
          : undefined;
      const pendingEditsMap =
        body.pendingEdits &&
        typeof body.pendingEdits === 'object' &&
        !Array.isArray(body.pendingEdits)
          ? (body.pendingEdits as Record<string, { caption?: unknown; uploaderName?: unknown }>)
          : {};

      const results: Array<{
        id: string;
        success: boolean;
        action: 'approve' | 'reject';
        error?: string;
      }> = [];

      const moderated = store.mutate((draft) => {
        const updated: Array<Record<string, unknown>> = [];
        const nowIso = new Date().toISOString();
        for (const targetId of ids) {
          const node = draft.contentNode.find(
            (n) =>
              n.type.toUpperCase() === 'PHOTO' &&
              (n.id === targetId || n.data?.mediaId === targetId),
          );
          if (!node) {
            results.push({
              id: targetId,
              success: false,
              action: normalizedAction,
              error: 'Photo not found',
            });
            continue;
          }
          const itemEdit = pendingEditsMap[targetId] ?? pendingEditsMap[node.id];
          const itemCaptionOverride =
            itemEdit && typeof itemEdit.caption === 'string'
              ? itemEdit.caption.trim()
              : captionOverride;
          const itemUploaderOverride =
            itemEdit && typeof itemEdit.uploaderName === 'string' && itemEdit.uploaderName.trim()
              ? itemEdit.uploaderName.trim()
              : uploaderOverride;
          const nextUploader =
            itemUploaderOverride ??
            (typeof node.data?.uploaderName === 'string'
              ? node.data.uploaderName
              : undefined);
          const nextCaption =
            itemCaptionOverride !== undefined
              ? itemCaptionOverride
              : typeof node.data?.caption === 'string'
                ? node.data.caption
                : undefined;
          node.data = {
            ...node.data,
            status: isApprove ? 'APPROVED' : 'REJECTED',
            isVisible: isApprove,
            ...(itemCaptionOverride !== undefined
              ? {
                caption: itemCaptionOverride,
                title:
                  itemCaptionOverride ||
                  (nextUploader ? `Photo by ${nextUploader}` : 'Wedding Photo'),
              }
              : {}),
            ...(itemUploaderOverride !== undefined
              ? { uploaderName: itemUploaderOverride }
              : {}),
            ...(nextCaption === '' && itemUploaderOverride !== undefined
              ? { title: `Photo by ${itemUploaderOverride}` }
              : {}),
          };
          node.updatedAt = nowIso;
          pushAuditVersion(draft, 'ContentNode', node.id, node);
          updated.push(toPhotoDto(draft, node));
          results.push({ id: targetId, success: true, action: normalizedAction });
        }
        return updated;
      });

      const succeededCount = results.filter((r) => r.success).length;
      const failedCount = results.length - succeededCount;

      return wrapMiddlewareJson({
        success: true,
        count: moderated.length,
        updatedCount: moderated.length,
        total: ids.length,
        succeededCount,
        failedCount,
        results,
        message: `Photo${moderated.length === 1 ? '' : 's'} ${isApprove ? 'approved' : 'rejected'} successfully`,
        data:
          pathname === '/api/admin/photos/moderation/batch'
            ? {
              count: moderated.length,
              updatedCount: moderated.length,
              total: ids.length,
              succeededCount,
              failedCount,
              results,
            }
            : ids.length === 1
              ? (moderated[0] ?? null)
              : moderated,
      });
    }
  }

  if (pathname === '/api/admin/photos/qr') {
    const origin = new URL(request.url).origin;
    const photosPath = withBasePath('/photos');
    if (method === 'GET') {
      const snapshot = store.getSnapshot();
      const cfg = getActiveAppConfig(snapshot);
      const tokenVersion = cfg.guestPhotoQrTokenVersion || 1;
      const autoApproveGuestPhotos = Boolean(cfg.autoApproveGuestPhotos);
      const activeUploadUrl = `${origin}${photosPath}?qr=demo-signed-qr-v${tokenVersion}`;
      const configuredBase = (cfg.baseUrl || origin).trim().replace(/\/+$/, '');
      const configuredUploadUrl = `${configuredBase}${photosPath}?qr=demo-signed-qr-v${tokenVersion}`;
      return wrapMiddlewareJson({
        success: true,
        uploadUrl: configuredUploadUrl,
        activeUploadUrl,
        configuredUploadUrl,
        tokenVersion,
        autoApproveGuestPhotos,
      });
    }

    if (method === 'POST') {
      const body = await readJsonBody(request);
      const hasRotate = body.action === 'rotate';
      const hasAutoApprove = typeof body.autoApproveGuestPhotos === 'boolean';
      if (!hasRotate && !hasAutoApprove) {
        return errorJson(400, 'Provide action="rotate" or autoApproveGuestPhotos boolean.');
      }

      const result = store.mutate((draft) => {
        const cfg = getActiveAppConfig(draft);
        if (hasRotate) {
          cfg.guestPhotoQrTokenVersion = (cfg.guestPhotoQrTokenVersion || 1) + 1;
        }
        if (hasAutoApprove) {
          cfg.autoApproveGuestPhotos = Boolean(body.autoApproveGuestPhotos);
        }
        cfg.updatedAt = new Date().toISOString();
        pushAuditVersion(draft, 'AppConfig', 'global', cfg);
        return {
          tokenVersion: cfg.guestPhotoQrTokenVersion || 1,
          autoApproveGuestPhotos: Boolean(cfg.autoApproveGuestPhotos),
          baseUrl: cfg.baseUrl,
        };
      });

      const activeUploadUrl = `${origin}${photosPath}?qr=demo-signed-qr-v${result.tokenVersion}`;
      const configuredBase = (result.baseUrl || origin).trim().replace(/\/+$/, '');
      const configuredUploadUrl = `${configuredBase}${photosPath}?qr=demo-signed-qr-v${result.tokenVersion}`;

      return wrapMiddlewareJson({
        success: true,
        uploadUrl: configuredUploadUrl,
        activeUploadUrl,
        configuredUploadUrl,
        tokenVersion: result.tokenVersion,
        autoApproveGuestPhotos: result.autoApproveGuestPhotos,
      });
    }
  }

  const adminPhotoMatch = pathname.match(/^\/api\/admin\/photos\/([^/]+)$/);
  if (adminPhotoMatch) {
    const photoId = decodeURIComponent(adminPhotoMatch[1]);
    if (method === 'PUT' || method === 'PATCH') {
      const body = await readJsonBody(request);
      const updated = store.mutate((draft) => {
        const node = draft.contentNode.find(
          (n) =>
            n.type.toUpperCase() === 'PHOTO' &&
            (n.id === photoId || n.data?.mediaId === photoId),
        );
        if (!node) return null;
        const nextStatus =
          body.status === 'APPROVED' || body.status === 'PENDING' || body.status === 'REJECTED'
            ? body.status
            : undefined;
        const nextVisible =
          typeof body.isVisible === 'boolean'
            ? body.isVisible
            : nextStatus === 'APPROVED'
              ? true
              : undefined;
        node.data = {
          ...node.data,
          ...(typeof body.caption === 'string' ? { caption: body.caption } : {}),
          ...(typeof body.altText === 'string' ? { altText: body.altText } : {}),
          ...(typeof body.title === 'string' ? { title: body.title } : {}),
          ...(typeof body.category === 'string' ? { category: body.category } : {}),
          ...(typeof body.uploaderName === 'string' && body.uploaderName.trim()
            ? { uploaderName: body.uploaderName.trim() }
            : {}),
          ...(nextStatus !== undefined ? { status: nextStatus } : {}),
          ...(nextVisible !== undefined ? { isVisible: nextVisible } : {}),
        };
        node.updatedAt = new Date().toISOString();
        pushAuditVersion(draft, 'ContentNode', node.id, node);
        return toPhotoDto(draft, node);
      });
      return updated ? wrapMiddlewareJson(updated) : errorJson(404, 'Photo not found');
    }

    if (method === 'DELETE') {
      const deleted = store.mutate((draft) => {
        const idx = draft.contentNode.findIndex(
          (n) =>
            n.type.toUpperCase() === 'PHOTO' &&
            (n.id === photoId || n.data?.mediaId === photoId),
        );
        if (idx < 0) return false;
        const [removed] = draft.contentNode.splice(idx, 1);
        pushAuditVersion(draft, 'ContentNode', removed.id, {
          deleted: true,
          previous: removed,
        });
        return true;
      });
      return deleted
        ? wrapMiddlewareJson({ id: photoId, deleted: true })
        : errorJson(404, 'Photo not found');
    }
  }

  return null;
}
