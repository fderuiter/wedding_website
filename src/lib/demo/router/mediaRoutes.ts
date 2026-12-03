import type { MediaDTO } from '@/features/media';
import { withBasePath } from '@/lib/basePath';
import { buildStoredZipBytes } from '@/lib/staticDemo/exporters';
import { escapeCsvCell } from '@/utils/csv';
import type { ArchetypeDataset, DemoPhotoRecord } from '../demoSeed';
import {
  encodeDemoUploadedFile,
  getActiveArchetypeDataset,
  getDemoState,
  mutateActiveDataset,
  recordDemoAuditVersion,
} from '../demoStore';
import {
  type DemoRouteContext,
  binaryResponse,
  buildPaginationHeaders,
  jsonResponse,
  nextDemoId,
  parseFormData,
  parseJsonBody,
} from './http';

let demoPhotoQrTokenVersion = 1;

function extractUploadedFiles(formData: FormData | null): File[] {
  if (!formData) return [];
  const collected: File[] = [];
  for (const key of ['file', 'files', 'photo', 'photos', 'image']) {
    const entries = formData.getAll(key);
    for (const entry of entries) {
      if (typeof Blob !== 'undefined' && entry instanceof Blob) {
        const fileObj =
          typeof File !== 'undefined' && entry instanceof File
            ? entry
            : new File([entry], 'upload.jpg', { type: entry.type || 'image/jpeg' });
        collected.push(fileObj);
      }
    }
  }
  return collected;
}

function toModerationDto(photo: DemoPhotoRecord) {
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

export async function handleMediaAndPhotoRoutes(
  ctx: DemoRouteContext
): Promise<Response | null> {
  const { url, path, method, init, rawInput } = ctx;

  // 1. Guest & Public Photo Uploads (FormData <=512KB base64 / >512KB blob URL)
  if (
    (path === '/api/guest/photos/upload' || path === '/api/photos/upload') &&
    method === 'POST'
  ) {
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

    if (files.length > 0) {
      for (let i = 0; i < files.length; i += 1) {
        const file = files[i];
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
        createdPhotos.push({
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
        });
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
      createdPhotos.push({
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
      });
    }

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
      rawUploader
    );

    const primary = createdPhotos[0];
    return jsonResponse(
      {
        success: true,
        status: initialStatus,
        autoApproved: autoApprove,
        photo: primary,
        photos: createdPhotos,
        uploadedCount: createdPhotos.length,
        data: createdPhotos.length > 1 ? createdPhotos : primary,
      },
      201
    );
  }

  // 2. Admin File Upload
  if ((path === '/api/admin/upload' || path === '/api/admin/media') && method === 'POST') {
    const formData = await parseFormData(init, rawInput);
    const body = formData ? {} : await parseJsonBody(init, rawInput);
    const files = extractUploadedFiles(formData);
    const file = files[0] ?? new Blob(['admin-demo-upload'], { type: 'image/png' });

    const rawAlt = formData
      ? String(formData.get('altText') ?? formData.get('title') ?? '').trim()
      : String(body.altText ?? body.title ?? '').trim();
    const fallbackName =
      files[0]?.name ? files[0].name.replace(/\.[^.]+$/, '') : 'Uploaded Media';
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
      201
    );
  }

  // 3. Media Library CRUD & ZIP Export
  const enrichDemoMedia = (dataset: ArchetypeDataset, item: MediaDTO): MediaDTO => {
    const linked = dataset.photos.find(
      (p) => p.mediaId === item.id || p.url === item.url
    );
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
  };

  const findDemoEntityBindings = (dataset: ArchetypeDataset, mediaId: string): string[] => {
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
  };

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
            m.url.toLowerCase().includes(search)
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
        buildPaginationHeaders(total, page, limit)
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
          404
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
        404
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
      2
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
        ].join(',')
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
          (p) => p.mediaId === mediaId || p.url === existing.url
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
          409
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

  // 4. Admin Photo Moderation & QR Management
  if (path === '/api/admin/photos/moderation') {
    if (method === 'GET') {
      const statusParam = (url.searchParams.get('status') || 'PENDING').trim().toUpperCase();
      const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1);
      const limit = Math.min(
        100,
        Math.max(1, parseInt(url.searchParams.get('limit') || '50', 10) || 50)
      );
      const allPhotos = getActiveArchetypeDataset()
        .photos.filter((p) => (statusParam === 'ALL' ? true : p.status === statusParam))
        .map(toModerationDto);
      const total = allPhotos.length;
      const totalPages = Math.max(1, Math.ceil(total / limit));
      const paged = allPhotos.slice((page - 1) * limit, page * limit);
      return jsonResponse(
        {
          success: true,
          items: paged,
          photos: paged,
          pendingCount: total,
          count: paged.length,
          total,
          data: paged,
          pagination: { page, limit, total, totalPages },
        },
        200,
        buildPaginationHeaders(total, page, limit)
      );
    }

    if (method === 'PATCH' || method === 'POST') {
      const body = await parseJsonBody(init, rawInput);
      const targetId = String(body.id ?? body.photoId ?? '').trim();
      const action = String(body.action ?? body.status ?? 'approve')
        .trim()
        .toLowerCase();
      if (!targetId) {
        return jsonResponse({ success: false, error: 'Photo ID is required.' }, 400);
      }

      const nowIso = new Date().toISOString();
      let updatedPhoto: DemoPhotoRecord | null = null;
      let rejected = false;

      mutateActiveDataset((current) => {
        if (action === 'reject' || action === 'rejected' || action === 'delete') {
          const target = current.photos.find((p) => p.id === targetId || p.nodeId === targetId);
          if (!target) return current;
          rejected = true;
          return {
            ...current,
            photos: current.photos.filter((p) => p.id !== target.id),
            media: current.media.filter((m) => m.id !== target.mediaId),
          };
        }

        const nextStatus: DemoPhotoRecord['status'] =
          action === 'pending' ? 'PENDING' : 'APPROVED';
        const nextPhotos = current.photos.map((p) => {
          if (p.id !== targetId && p.nodeId !== targetId) return p;
          updatedPhoto = {
            ...p,
            status: nextStatus,
            isVisible: nextStatus === 'APPROVED',
            ...(typeof body.caption === 'string' ? { caption: body.caption } : {}),
            ...(typeof body.uploaderName === 'string' ? { uploaderName: body.uploaderName } : {}),
            updatedAt: nowIso,
          };
          return updatedPhoto;
        });
        return {
          ...current,
          photos: nextPhotos,
        };
      });

      if (!updatedPhoto && !rejected) {
        return jsonResponse({ success: false, error: 'Photo not found.' }, 404);
      }

      recordDemoAuditVersion(
        'Photo',
        targetId,
        rejected ? 'REJECT' : 'APPROVE',
        rejected ? `Rejected guest photo ${targetId}` : `Approved guest photo ${targetId}`,
        { id: targetId, action }
      );

      return jsonResponse({
        success: true,
        id: targetId,
        action,
        photo: updatedPhoto ? toModerationDto(updatedPhoto) : null,
        data: {
          id: targetId,
          action,
          photo: updatedPhoto ? toModerationDto(updatedPhoto) : null,
        },
      });
    }
  }

  if (
    path === '/api/admin/photos/moderation/batch' &&
    (method === 'POST' || method === 'PATCH')
  ) {
    const body = await parseJsonBody(init, rawInput);
    const ids = Array.isArray(body.ids)
      ? body.ids.filter((id): id is string => typeof id === 'string')
      : [];
    const action = String(body.action ?? 'approve')
      .trim()
      .toLowerCase();
    const pendingEditsMap =
      body.pendingEdits && typeof body.pendingEdits === 'object' && !Array.isArray(body.pendingEdits)
        ? (body.pendingEdits as Record<string, { caption?: unknown; uploaderName?: unknown }>)
        : {};
    const idSet = new Set(ids);
    const nowIso = new Date().toISOString();
    let count = 0;

    const matchedIds = new Set<string>();
    const results: Array<{
      id: string;
      success: boolean;
      action: 'approve' | 'reject';
      error?: string;
    }> = [];
    const normalizedAction: 'approve' | 'reject' =
      action === 'reject' || action === 'delete' ? 'reject' : 'approve';

    mutateActiveDataset((current) => {
      if (normalizedAction === 'reject') {
        const removedMediaIds = new Set<string>();
        const remaining = current.photos.filter((p) => {
          if (idSet.has(p.id) || idSet.has(p.nodeId)) {
            count += 1;
            matchedIds.add(idSet.has(p.id) ? p.id : p.nodeId);
            removedMediaIds.add(p.mediaId);
            return false;
          }
          return true;
        });
        return {
          ...current,
          photos: remaining,
          media: current.media.filter((m) => !removedMediaIds.has(m.id)),
        };
      }
      return {
        ...current,
        photos: current.photos.map((p) => {
          if (!idSet.has(p.id) && !idSet.has(p.nodeId)) return p;
          count += 1;
          matchedIds.add(idSet.has(p.id) ? p.id : p.nodeId);
          const edit = pendingEditsMap[p.id] ?? pendingEditsMap[p.nodeId];
          const nextCaption =
            edit && typeof edit.caption === 'string' ? edit.caption.trim() : p.caption;
          const nextUploader =
            edit && typeof edit.uploaderName === 'string'
              ? edit.uploaderName.trim()
              : p.uploaderName;
          return {
            ...p,
            status: 'APPROVED',
            isVisible: true,
            caption: nextCaption,
            uploaderName: nextUploader,
            ...(nextCaption ? { title: nextCaption, altText: nextCaption } : {}),
            updatedAt: nowIso,
          };
        }),
      };
    });

    for (const id of ids) {
      if (matchedIds.has(id)) {
        results.push({ id, success: true, action: normalizedAction });
      } else {
        results.push({
          id,
          success: false,
          action: normalizedAction,
          error: 'Photo not found',
        });
      }
    }

    const succeededCount = results.filter((r) => r.success).length;
    const failedCount = results.length - succeededCount;

    return jsonResponse({
      success: true,
      count,
      updatedCount: count,
      total: ids.length,
      succeededCount,
      failedCount,
      results,
      data: {
        count,
        updatedCount: count,
        total: ids.length,
        succeededCount,
        failedCount,
        results,
      },
    });
  }

  if (path === '/api/admin/photos/qr') {
    if (method === 'POST') {
      const body = await parseJsonBody(init, rawInput);
      if (typeof body.autoApproveGuestPhotos === 'boolean') {
        const nextAuto = body.autoApproveGuestPhotos;
        mutateActiveDataset((current) => ({
          ...current,
          siteConfig: {
            ...current.siteConfig,
            autoApproveGuestPhotos: nextAuto,
          },
        }));
      }
      if (body.action === 'rotate') {
        demoPhotoQrTokenVersion += 1;
      }
    }
    if (method === 'GET' || method === 'POST') {
      const dataset = getActiveArchetypeDataset();
      const autoApprove = Boolean(dataset.siteConfig.autoApproveGuestPhotos);
      const activeUploadUrl = `${url.origin}${withBasePath('/photos')}?tab=guest&v=${demoPhotoQrTokenVersion}`;
      const configuredBase = (dataset.siteConfig.baseUrl || url.origin).trim().replace(/\/+$/, '');
      const configuredUploadUrl = `${configuredBase}${withBasePath('/photos')}?tab=guest&v=${demoPhotoQrTokenVersion}`;
      return jsonResponse({
        success: true,
        uploadUrl: configuredUploadUrl,
        activeUploadUrl,
        configuredUploadUrl,
        tokenVersion: demoPhotoQrTokenVersion,
        autoApproveGuestPhotos: autoApprove,
        data: {
          uploadUrl: configuredUploadUrl,
          activeUploadUrl,
          configuredUploadUrl,
          tokenVersion: demoPhotoQrTokenVersion,
          autoApproveGuestPhotos: autoApprove,
        },
      });
    }
  }

  if (path.startsWith('/api/admin/photos/')) {
    const photoId = decodeURIComponent(path.slice('/api/admin/photos/'.length));
    const existing = getActiveArchetypeDataset().photos.find(
      (p) => p.id === photoId || p.nodeId === photoId
    );
    if (!existing) {
      return jsonResponse({ success: false, error: 'Photo not found.' }, 404);
    }

    if (method === 'PATCH' || method === 'PUT') {
      const body = await parseJsonBody(init, rawInput);
      const nextStatus =
        body.status === 'APPROVED' || body.status === 'PENDING' || body.status === 'REJECTED'
          ? body.status
          : existing.status;
      const nextVisible =
        typeof body.isVisible === 'boolean'
          ? body.isVisible
          : nextStatus === 'APPROVED'
            ? true
            : existing.isVisible;
      const updated: DemoPhotoRecord = {
        ...existing,
        ...(typeof body.caption === 'string' ? { caption: body.caption } : {}),
        ...(typeof body.title === 'string' ? { title: body.title } : {}),
        ...(typeof body.altText === 'string' ? { altText: body.altText } : {}),
        isVisible: nextVisible,
        status: nextStatus,
        updatedAt: new Date().toISOString(),
      };
      mutateActiveDataset((current) => ({
        ...current,
        photos: current.photos.map((p) => (p.id === existing.id ? updated : p)),
      }));
      return jsonResponse({ success: true, data: updated, photo: updated });
    }

    if (method === 'DELETE') {
      mutateActiveDataset((current) => ({
        ...current,
        photos: current.photos.filter((p) => p.id !== existing.id),
      }));
      return jsonResponse({ success: true, deletedId: existing.id });
    }
  }

  return null;
}
