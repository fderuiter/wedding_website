import {
  extractSnapshotSummaryLabel,
  isBatchSummaryEntityId,
  isSnapshotRestorable,
  sanitizeDemoVersionData,
  shouldIncludeSnapshotData,
  toSnapshotSummaryData,
} from '@/utils/versionSnapshots';
import {
  buildDemoDatabaseBackup,
  getActiveArchetypeDataset,
  importDemoDatabaseBackup,
  restoreDemoAuditVersion,
} from '../../demoStore';
import {
  type DemoRouteContext,
  binaryResponse,
  jsonResponse,
  parseFormData,
  parseJsonBody,
} from '../http';

export async function handleDemoMaintenanceWorkflowRoutes(
  ctx: DemoRouteContext,
): Promise<Response | null> {
  const { url, path, method, init, rawInput } = ctx;

  // 10. Audit Version History & Snapshot Restore
  if (path === '/api/admin/versions' && method === 'GET') {
    const dataset = getActiveArchetypeDataset();
    const entityType = (url.searchParams.get('entityType') || '').trim();
    const entityId = (url.searchParams.get('entityId') || '').trim();
    const includeData = shouldIncludeSnapshotData(
      url.searchParams.get('includeData'),
      entityId,
    );
    const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1);
    const limit = Math.min(
      100,
      Math.max(1, parseInt(url.searchParams.get('limit') || '50', 10) || 50),
    );

    const filtered = dataset.snapshotVersions.filter((v) => {
      if (entityType && v.entityType !== entityType) return false;
      if (entityId && v.entityId !== entityId) return false;
      return true;
    });

    const total = filtered.length;
    const totalPages = limit > 0 ? Math.ceil(total / limit) : 0;
    const items = filtered.slice((page - 1) * limit, page * limit).map((v) => ({
      id: v.id,
      entityType: v.entityType,
      entityId: v.entityId,
      action: v.action,
      summary: v.summary,
      author: v.createdBy,
      createdBy: v.createdBy,
      createdAt: v.createdAt,
      restorable: isSnapshotRestorable(v.entityType, v.entityId),
      summaryLabel: extractSnapshotSummaryLabel(
        v.entityType,
        v.entityId,
        v.data,
        v.summary,
      ),
      data: includeData
        ? sanitizeDemoVersionData(v.data, v.entityType)
        : toSnapshotSummaryData(v.data, v.action),
    }));

    const pagination = {
      total,
      totalCount: total,
      page,
      currentPage: page,
      limit,
      pageSize: limit,
      totalPages,
      isPaginated: true,
    };

    return jsonResponse({
      success: true,
      items,
      pagination,
      data: {
        items,
        pagination,
      },
    });
  }

  const versionRestoreMatch = path.match(/^\/api\/admin\/versions\/([^/]+)\/restore$/);
  if (versionRestoreMatch && method === 'POST') {
    const versionId = decodeURIComponent(versionRestoreMatch[1]);
    const dataset = getActiveArchetypeDataset();
    const targetVersion = dataset.snapshotVersions.find((v) => v.id === versionId);
    if (targetVersion && isBatchSummaryEntityId(targetVersion.entityId)) {
      return jsonResponse(
        {
          success: false,
          error: 'Batch operation snapshots cannot be restored as a single record',
        },
        400,
      );
    }
    const restored = restoreDemoAuditVersion(versionId);
    if (!restored) {
      return jsonResponse({ success: false, error: 'Snapshot version not found.' }, 404);
    }
    return jsonResponse({
      success: true,
      restored,
      data: { restored },
    });
  }

  // 11. Database Maintenance Export & Import
  if (path === '/api/admin/maintenance/export' && method === 'GET') {
    const backup = buildDemoDatabaseBackup();
    const jsonBytes = JSON.stringify(backup, null, 2);
    return binaryResponse(
      jsonBytes,
      'application/json; charset=utf-8',
      `wedding-backup-${new Date().toISOString().slice(0, 10)}.json`,
    );
  }

  if (path === '/api/admin/maintenance/import' && method === 'POST') {
    const formData = await parseFormData(init, rawInput);
    let rawBackup: Record<string, unknown> | null = null;

    if (formData) {
      const uploadedFile = formData.get('file') ?? formData.get('backup');
      if (typeof Blob !== 'undefined' && uploadedFile instanceof Blob) {
        try {
          const text = await uploadedFile.text();
          const parsed: unknown = JSON.parse(text);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            rawBackup = parsed as Record<string, unknown>;
          }
        } catch {
          return jsonResponse({ success: false, error: 'Invalid backup JSON file.' }, 400);
        }
      }
    } else {
      const body = await parseJsonBody(init, rawInput);
      if (Object.keys(body).length > 0) {
        rawBackup =
          body.backup && typeof body.backup === 'object' && !Array.isArray(body.backup)
            ? (body.backup as Record<string, unknown>)
            : body;
      }
    }

    if (!rawBackup) {
      return jsonResponse({ success: false, error: 'Backup payload is required.' }, 400);
    }

    // Validate full v2.0 backup files against DatabaseBackupSchema when schemaVersion is present
    if ('schemaVersion' in rawBackup || 'version' in rawBackup) {
      const { DatabaseBackupSchema, reviveDates } = await import('@/utils/backupValidation');
      const revived = reviveDates(rawBackup);
      const validation = DatabaseBackupSchema.safeParse(revived);
      if (!validation.success) {
        return jsonResponse(
          {
            success: false,
            error: validation.error.issues[0]?.message || 'Backup schema validation failed.',
          },
          400,
        );
      }
    }

    const result = importDemoDatabaseBackup(rawBackup);
    return jsonResponse({
      success: true,
      ...result,
      data: result,
    });
  }

  return null;
}
