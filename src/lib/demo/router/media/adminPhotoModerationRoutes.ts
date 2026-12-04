import { withBasePath } from '@/lib/basePath';
import type { DemoPhotoRecord } from '../../demoSeed';
import {
  getActiveArchetypeDataset,
  mutateActiveDataset,
  recordDemoAuditVersion,
} from '../../demoStore';
import {
  type DemoRouteContext,
  buildPaginationHeaders,
  jsonResponse,
  parseJsonBody,
} from '../http';
import {
  getDemoPhotoQrTokenVersion,
  incrementDemoPhotoQrTokenVersion,
  toModerationDto,
} from './shared';

export async function handleDemoAdminPhotoModerationRoutes(
  ctx: DemoRouteContext,
): Promise<Response | null> {
  const { url, path, method, init, rawInput } = ctx;

  if (path === '/api/admin/photos/moderation') {
    if (method === 'GET') {
      const statusParam = (url.searchParams.get('status') || 'PENDING').trim().toUpperCase();
      const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1);
      const limit = Math.min(
        100,
        Math.max(1, parseInt(url.searchParams.get('limit') || '50', 10) || 50),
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
        buildPaginationHeaders(total, page, limit),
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
        { id: targetId, action },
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
        incrementDemoPhotoQrTokenVersion();
      }
    }
    if (method === 'GET' || method === 'POST') {
      const dataset = getActiveArchetypeDataset();
      const autoApprove = Boolean(dataset.siteConfig.autoApproveGuestPhotos);
      const tokenVersion = getDemoPhotoQrTokenVersion();
      const activeUploadUrl = `${url.origin}${withBasePath('/photos')}?tab=guest&v=${tokenVersion}`;
      const configuredBase = (dataset.siteConfig.baseUrl || url.origin).trim().replace(/\/+$/, '');
      const configuredUploadUrl = `${configuredBase}${withBasePath('/photos')}?tab=guest&v=${tokenVersion}`;
      return jsonResponse({
        success: true,
        uploadUrl: configuredUploadUrl,
        activeUploadUrl,
        configuredUploadUrl,
        tokenVersion,
        autoApproveGuestPhotos: autoApprove,
        data: {
          uploadUrl: configuredUploadUrl,
          activeUploadUrl,
          configuredUploadUrl,
          tokenVersion,
          autoApproveGuestPhotos: autoApprove,
        },
      });
    }
  }

  if (path.startsWith('/api/admin/photos/')) {
    const photoId = decodeURIComponent(path.slice('/api/admin/photos/'.length));
    const existing = getActiveArchetypeDataset().photos.find(
      (p) => p.id === photoId || p.nodeId === photoId,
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
