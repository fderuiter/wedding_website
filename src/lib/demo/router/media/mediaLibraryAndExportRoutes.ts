import type { MediaDTO } from '@/features/media';
import { withBasePath } from '@/lib/basePath';
import { buildStoredZipBytes } from '@/lib/staticDemo/exporters';
import { escapeCsvCell } from '@/utils/csv';
import type { ArchetypeDataset, DemoPhotoRecord } from '../../demoSeed';
import {
  encodeDemoUploadedFile,
  getActiveArchetypeDataset,
  mutateActiveDataset,
  recordDemoAuditVersion,
} from '../../demoStore';
import {
  type DemoRouteContext,
  binaryResponse,
  buildPaginationHeaders,
  jsonResponse,
  nextDemoId,
  parseFormData,
  parseJsonBody,
} from '../http';
import { extractUploadedFiles } from './shared';

function enrichDemoMedia(dataset: ArchetypeDataset, item: MediaDTO): MediaDTO {
  const linked = dataset.photos.find((p) => p.mediaId === item.id || p.url === item.url);
  if (!linked) {
    return {
      ...item,
      publishToGallery: false,
    };
  }
  const publishToGallery = linked.status === 'APPROVED' && linked.isVisible !== false;
  return {
    ...item,
    publishToGallery,
    moderationStatus: linked.status,
    ...(linked.caption ? { caption: linked.caption } : {}),
    ...(linked.uploaderName ? { uploaderName: linked.uploaderName } : {}),
  };
}

function findDemoEntityBindings(dataset: ArchetypeDataset, mediaId: string): string[] {
  const groups: string[] = [];
  const partyNames = dataset.weddingParty
    .filter((m) => m.photoId === mediaId || m.photo?.id === mediaId)
    .map((m) => m.name);
  if (partyNames.length > 0) {
    groups.push(`WeddingPartyMember (${partyNames.join(', ')})`);
  }
  const attractionNames = dataset.attractions
    .filter((a) => a.imageId === mediaId || a.image?.id === mediaId)
    .map((a) => a.name);
  if (attractionNames.length > 0) {
    groups.push(`Attraction (${attractionNames.join(', ')})`);
  }
  const registryNames = dataset.registryItems
    .filter((r) => r.imageId === mediaId || r.image?.id === mediaId)
    .map((r) => r.name);
  if (registryNames.length > 0) {
    groups.push(`RegistryItem (${registryNames.join(', ')})`);
  }
  return groups;
}

export async function handleDemoMediaLibraryAndExportRoutes(
  ctx: DemoRouteContext,
): Promise<Response | null> {
  const { url, path, method, init, rawInput } = ctx;

  if ((path === '/api/admin/upload' || path === '/api/admin/media') && method === 'POST') {
    const formData = await parseFormData(init, rawInput);
    const body = formData ? {} : await parseJsonBody(init, rawInput);
    const files = extractUploadedFiles(formData);
    const file = files[0] ?? new Blob(['admin-demo-upload'], { type: 'image/png' });

    const rawAlt = formData
      ? String(formData.get('altText') ?? formData.get('title') ?? '').trim()
      : String(body.altText ?? body.title ?? '').trim();
    const fallbackName = files[0]?.name ? files[0].name.replace(/\.[^.]+$/, '') : 'Uploaded Media';
    const altText = rawAlt || fallbackName;

    const encoded = await encodeDemoUploadedFile(file, altText);
    const now = new Date();
    const nowIso = now.toISOString();
    const mediaId = nextDemoId('demo-media');
    const photoId = `${mediaId}-photo`;

    const createdMedia: MediaDTO = {
      id: mediaId,
      url: encoded.url,
      altText,
      isDecorative: false,
      isSample: false,
      createdAt: now,
      updatedAt: now,
    };
    const createdPhoto: DemoPhotoRecord = {
      id: photoId,
      nodeId: photoId,
      mediaId,
      url: encoded.url,
      title: altText,
      caption: altText,
      altText,
      category: 'curated',
      source: 'curated',
      status: 'APPROVED',
      isVisible: true,
      isGuestUpload: false,
      sizeBytes: encoded.sizeBytes,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    mutateActiveDataset((current) => ({
      ...current,
      media: [createdMedia, ...current.media],
      photos: [createdPhoto, ...current.photos],
    }));

    recordDemoAuditVersion('Media', createdMedia.id, 'UPLOAD', `Uploaded media "${altText}"`, {
      id: createdMedia.id,
      url: encoded.persistentUrl,
      altText,
    });

    return jsonResponse(
      {
        success: true,
        ...createdMedia,
        data: createdMedia,
      },
      201,
    );
  }

  if (path === '/api/media') {
    if (method === 'GET') {
      const dataset = getActiveArchetypeDataset();
      const search = (url.searchParams.get('search') || '').trim().toLowerCase();
      const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1);
      const limit = Math.max(1, parseInt(url.searchParams.get('limit') || '24', 10) || 24);

      let items = dataset.media.map((m) => enrichDemoMedia(dataset, m));
      if (search) {
        items = items.filter(
          (m) =>
            (m.altText || '').toLowerCase().includes(search) ||
            m.url.toLowerCase().includes(search),
        );
      }

      const total = items.length;
      const totalPages = Math.max(1, Math.ceil(total / limit));
      const paged = items.slice((page - 1) * limit, page * limit);
      return jsonResponse(
        {
          data: paged,
          items: paged,
          total,
          page,
          limit,
          totalPages,
        },
        200,
        buildPaginationHeaders(total, page, limit),
      );
    }

    if (method === 'POST') {
      const body = await parseJsonBody(init, rawInput);
      const now = new Date();
      const nowIso = now.toISOString();
      const publishToGallery = Boolean(body.publishToGallery);
      const caption = typeof body.caption === 'string' ? body.caption.trim() : undefined;
      const uploaderName =
        typeof body.uploaderName === 'string' && body.uploaderName.trim()
          ? body.uploaderName.trim()
          : undefined;
      const mediaId = nextDemoId('demo-media');
      const resolvedUrl =
        typeof body.url === 'string' && body.url.trim()
          ? body.url.trim()
          : withBasePath('/images/placeholder.png');
      const altText = typeof body.altText === 'string' ? body.altText : 'Media Asset';
      const media: MediaDTO = {
        id: mediaId,
        url: resolvedUrl,
        altText,
        isDecorative: Boolean(body.isDecorative),
        isSample: false,
        publishToGallery,
        ...(publishToGallery ? { moderationStatus: 'APPROVED' as const } : {}),
        ...(caption ? { caption } : {}),
        ...(uploaderName ? { uploaderName } : {}),
        createdAt: now,
        updatedAt: now,
      };
      mutateActiveDataset((current) => ({
        ...current,
        media: [media, ...current.media],
        photos: publishToGallery
          ? [
            {
              id: `${mediaId}-photo`,
              nodeId: `${mediaId}-photo`,
              mediaId,
              url: resolvedUrl,
              title: caption || altText || 'Gallery Photo',
              caption: caption || altText || '',
              altText,
              category: 'curated',
              source: 'curated',
              status: 'APPROVED',
              isVisible: true,
              isGuestUpload: false,
              ...(uploaderName ? { uploaderName } : {}),
              createdAt: nowIso,
              updatedAt: nowIso,
            },
            ...current.photos,
          ]
          : current.photos,
      }));
      return jsonResponse({ success: true, data: media, ...media }, 201);
    }
  }

  if (path === '/api/media/export' && (method === 'GET' || method === 'POST')) {
    const dataset = getActiveArchetypeDataset();
    const parseParamList = (raw: unknown): string[] => {
      if (Array.isArray(raw)) {
        return raw.map((v) => String(v).trim()).filter(Boolean);
      }
      if (typeof raw === 'string' && raw.trim()) {
        return raw
          .split(',')
          .map((v) => v.trim())
          .filter(Boolean);
      }
      return [];
    };

    let isPreflight =
      url.searchParams.get('preflight') === '1' || url.searchParams.get('preflight') === 'true';
    let ids = parseParamList(url.searchParams.getAll('ids'));
    let urls = parseParamList(url.searchParams.getAll('urls'));
    let tag = (url.searchParams.get('tag') || '').trim();

    if (method === 'POST') {
      const body = await parseJsonBody(init, rawInput);
      if (body.preflight === true || body.preflight === '1' || body.preflight === 'true') {
        isPreflight = true;
      }
      if (body.ids !== undefined) {
        ids = parseParamList(body.ids);
      }
      if (body.urls !== undefined) {
        urls = parseParamList(body.urls);
      }
      if (typeof body.tag === 'string' && body.tag.trim()) {
        tag = body.tag.trim();
      }
    }

    const isEligiblePhoto = (p: DemoPhotoRecord): boolean => {
      if (p.status !== 'APPROVED') return false;
      if (p.isVisible === false) return false;
      if (p.isSample) return false;
      const linkedMedia = dataset.media.find((m) => m.id === p.mediaId);
      if (linkedMedia?.isSample) return false;
      return true;
    };

    const idSet = new Set(ids);
    const urlSet = new Set(urls);
    const selectedEntries: Array<{
      id: string;
      url: string;
      caption: string;
      uploaderName: string;
      originalFilename: string;
      createdAt: string;
    }> = [];
    const seenUrls = new Set<string>();

    const pushCandidate = (entry: {
      id: string;
      url: string;
      caption: string;
      uploaderName: string;
      originalFilename: string;
      createdAt: string;
    }) => {
      if (seenUrls.has(entry.url)) return;
      seenUrls.add(entry.url);
      selectedEntries.push(entry);
    };

    if (idSet.size > 0 || urlSet.size > 0) {
      for (const p of dataset.photos) {
        if (!isEligiblePhoto(p)) continue;
        if (idSet.has(p.id) || idSet.has(p.nodeId) || idSet.has(p.mediaId) || urlSet.has(p.url)) {
          pushCandidate({
            id: p.id,
            url: p.url,
            caption: p.caption || p.altText || '',
            uploaderName: p.uploaderName || '',
            originalFilename: `${p.id}.jpg`,
            createdAt: p.createdAt,
          });
        }
      }
      for (const m of dataset.media) {
        if (m.isSample) continue;
        if (!idSet.has(m.id) && !urlSet.has(m.url)) continue;
        const linkedPhoto = dataset.photos.find((p) => p.mediaId === m.id || p.url === m.url);
        if (linkedPhoto) {
          if (!isEligiblePhoto(linkedPhoto)) continue;
        } else if (findDemoEntityBindings(dataset, m.id).length > 0) {
          continue;
        }
        pushCandidate({
          id: m.id,
          url: m.url,
          caption: linkedPhoto?.caption || m.altText || '',
          uploaderName: linkedPhoto?.uploaderName || '',
          originalFilename: `${m.id}.jpg`,
          createdAt:
            m.createdAt instanceof Date ? m.createdAt.toISOString() : String(m.createdAt),
        });
      }
    } else if (tag.toLowerCase() === 'gallery') {
      for (const p of dataset.photos) {
        if (!isEligiblePhoto(p)) continue;
        pushCandidate({
          id: p.id,
          url: p.url,
          caption: p.caption || p.altText || '',
          uploaderName: p.uploaderName || '',
          originalFilename: `${p.id}.jpg`,
          createdAt: p.createdAt,
        });
      }
    } else if (tag.toLowerCase() === 'guest-upload') {
      for (const p of dataset.photos) {
        if (!isEligiblePhoto(p) || !p.isGuestUpload) continue;
        pushCandidate({
          id: p.id,
          url: p.url,
          caption: p.caption || p.altText || '',
          uploaderName: p.uploaderName || '',
          originalFilename: `${p.id}.jpg`,
          createdAt: p.createdAt,
        });
      }
    } else {
      for (const m of dataset.media) {
        if (m.isSample) continue;
        const linkedPhoto = dataset.photos.find((p) => p.mediaId === m.id || p.url === m.url);
        if (linkedPhoto) {
          if (!isEligiblePhoto(linkedPhoto)) continue;
        } else if (findDemoEntityBindings(dataset, m.id).length > 0) {
          continue;
        }
        pushCandidate({
          id: m.id,
          url: m.url,
          caption: linkedPhoto?.caption || m.altText || '',
          uploaderName: linkedPhoto?.uploaderName || '',
          originalFilename: `${m.id}.jpg`,
          createdAt:
            m.createdAt instanceof Date ? m.createdAt.toISOString() : String(m.createdAt),
        });
      }
    }

    const archiveFilename =
      idSet.size > 0 || urlSet.size > 0
        ? 'selected-photos.zip'
        : tag
          ? `photos-${tag}.zip`
          : 'wedding-media-export.zip';

    if (isPreflight) {
      if (selectedEntries.length === 0) {
        return jsonResponse(
          { success: false, error: 'No media items found matching export criteria' },
          404,
        );
      }
      return jsonResponse({
        success: true,
        data: {
          ready: true,
          count: selectedEntries.length,
          filename: archiveFilename,
        },
      });
    }

    if (selectedEntries.length === 0) {
      return jsonResponse(
        { success: false, error: 'No media items found matching export criteria' },
        404,
      );
    }

    const sanitizeToken = (val: string) =>
      val
        .replace(/[^a-zA-Z0-9 _-]/g, '')
        .trim()
        .replace(/\s+/g, '_');

    const encoder = new TextEncoder();
    const usedNames = new Set<string>();
    const zipEntries: Array<{ filename: string; data: Uint8Array }> = [];
    const manifestRows: Array<{
      filename: string;
      caption: string;
      uploaderName: string;
      originalFilename: string;
      createdAt: string;
    }> = [];

    selectedEntries.forEach((item, idx) => {
      const cleanCaption = sanitizeToken(item.caption).slice(0, 60);
      const cleanUploader = sanitizeToken(item.uploaderName).slice(0, 40);
      let stem = cleanCaption || `photo_${idx + 1}`;
      if (cleanCaption && cleanUploader && !stem.toLowerCase().includes(cleanUploader.toLowerCase())) {
        stem = `${cleanCaption}_by_${cleanUploader}`;
      }
      let entryName = `${stem}.jpg`;
      let suffix = 1;
      while (usedNames.has(entryName.toLowerCase())) {
        entryName = `${stem}_${suffix}.jpg`;
        suffix += 1;
      }
      usedNames.add(entryName.toLowerCase());
      zipEntries.push({
        filename: entryName,
        data: encoder.encode(item.url),
      });
      manifestRows.push({
        filename: entryName,
        caption: item.caption,
        uploaderName: item.uploaderName,
        originalFilename: item.originalFilename,
        createdAt: item.createdAt,
      });
    });

    const manifestJson = JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        totalPhotos: manifestRows.length,
        photos: manifestRows,
      },
      null,
      2,
    );
    const csvHeader = 'filename,caption,uploaderName,originalFilename,createdAt';
    const csvLines = [
      csvHeader,
      ...manifestRows.map((row) =>
        [
          escapeCsvCell(row.filename),
          escapeCsvCell(row.caption),
          escapeCsvCell(row.uploaderName),
          escapeCsvCell(row.originalFilename),
          escapeCsvCell(row.createdAt),
        ].join(','),
      ),
    ];

    zipEntries.push({ filename: 'manifest.json', data: encoder.encode(manifestJson) });
    zipEntries.push({ filename: 'manifest.csv', data: encoder.encode(`${csvLines.join('\n')}\n`) });

    const zipBytes = buildStoredZipBytes(zipEntries);
    return binaryResponse(zipBytes, 'application/zip', archiveFilename);
  }

  if (path.startsWith('/api/media/')) {
    const mediaId = decodeURIComponent(path.slice('/api/media/'.length));
    const activeDataset = getActiveArchetypeDataset();
    const existing = activeDataset.media.find((m) => m.id === mediaId);
    if (!existing) {
      return jsonResponse({ success: false, error: 'Media asset not found.' }, 404);
    }

    if (method === 'GET') {
      const enriched = enrichDemoMedia(activeDataset, existing);
      return jsonResponse({ success: true, data: enriched, ...enriched });
    }

    if (method === 'PUT' || method === 'PATCH') {
      const body = await parseJsonBody(init, rawInput);
      const now = new Date();
      const nowIso = now.toISOString();
      let updatedDto: MediaDTO = existing;

      mutateActiveDataset((current) => {
        const nextMediaItem: MediaDTO = {
          ...existing,
          ...(body.altText === null || typeof body.altText === 'string'
            ? { altText: body.altText }
            : {}),
          ...(typeof body.isDecorative === 'boolean' ? { isDecorative: body.isDecorative } : {}),
          ...(typeof body.url === 'string' && body.url.trim() ? { url: body.url.trim() } : {}),
          updatedAt: now,
        };

        const hasPublishToggle = typeof body.publishToGallery === 'boolean';
        const captionPatch =
          typeof body.caption === 'string' ? body.caption.trim() : undefined;
        const uploaderPatch =
          typeof body.uploaderName === 'string' ? body.uploaderName.trim() : undefined;

        const existingPhoto = current.photos.find(
          (p) => p.mediaId === mediaId || p.url === existing.url,
        );
        let nextPhotos = current.photos;

        if (existingPhoto) {
          nextPhotos = current.photos.map((p) => {
            if (p.id !== existingPhoto.id) return p;
            const nextStatus: DemoPhotoRecord['status'] = hasPublishToggle
              ? body.publishToGallery
                ? 'APPROVED'
                : p.status === 'PENDING'
                  ? 'PENDING'
                  : 'APPROVED'
              : p.status;
            const nextVisible = hasPublishToggle ? Boolean(body.publishToGallery) : p.isVisible;
            const nextCaption =
              captionPatch !== undefined
                ? captionPatch
                : nextMediaItem.altText ?? p.caption;
            const nextUploader =
              uploaderPatch !== undefined ? uploaderPatch || undefined : p.uploaderName;
            return {
              ...p,
              url: nextMediaItem.url,
              altText: nextMediaItem.altText || p.altText,
              caption: nextCaption,
              title: nextCaption || p.title,
              uploaderName: nextUploader,
              status: nextStatus,
              isVisible: nextVisible,
              updatedAt: nowIso,
            };
          });
        } else if (body.publishToGallery === true) {
          const newPhoto: DemoPhotoRecord = {
            id: `${mediaId}-photo`,
            nodeId: `${mediaId}-photo`,
            mediaId,
            url: nextMediaItem.url,
            title: captionPatch || nextMediaItem.altText || 'Gallery Photo',
            caption: captionPatch ?? nextMediaItem.altText ?? '',
            altText: nextMediaItem.altText || 'Gallery Photo',
            category: 'curated',
            source: 'curated',
            status: 'APPROVED',
            isVisible: true,
            isGuestUpload: false,
            ...(uploaderPatch ? { uploaderName: uploaderPatch } : {}),
            createdAt: nowIso,
            updatedAt: nowIso,
          };
          nextPhotos = [newPhoto, ...current.photos];
        }

        const nextDataset: ArchetypeDataset = {
          ...current,
          media: current.media.map((m) => (m.id === mediaId ? nextMediaItem : m)),
          photos: nextPhotos,
        };
        updatedDto = enrichDemoMedia(nextDataset, nextMediaItem);
        return nextDataset;
      });

      return jsonResponse({ success: true, data: updatedDto, ...updatedDto });
    }

    if (method === 'DELETE') {
      const bindings = findDemoEntityBindings(activeDataset, mediaId);
      if (bindings.length > 0) {
        return jsonResponse(
          {
            success: false,
            error: `Cannot delete media asset because it is currently assigned to ${bindings.join('; ')}. Unassign or replace the image first.`,
          },
          409,
        );
      }
      mutateActiveDataset((current) => ({
        ...current,
        media: current.media.filter((m) => m.id !== mediaId),
        photos: current.photos.filter((p) => p.mediaId !== mediaId && p.id !== mediaId),
      }));
      return jsonResponse({ success: true, deletedId: mediaId });
    }
  }

  return null;
}
