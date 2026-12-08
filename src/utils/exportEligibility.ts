export type ExportBlockReason =
  | 'sample'
  | 'pending'
  | 'rejected'
  | 'hidden'
  | 'entity_bound'
  | 'missing_url';

export interface MediaExportEligibilityResult {
  exportEligible: boolean;
  exportBlockReason: ExportBlockReason | null;
}

export interface LinkedPhotoNodeForExport {
  tags?: readonly string[] | null;
  data?: Record<string, unknown> | null;
}

export function isEligibleExportPhotoNodeData(
  data: Record<string, unknown> | null | undefined
): boolean {
  if (!data || typeof data !== 'object') return false;
  const status = typeof data.status === 'string' ? data.status.toUpperCase() : undefined;
  if (status === 'PENDING' || status === 'REJECTED') return false;
  if (data.isVisible === false || data.isVisible === 'false') return false;
  if (data.isSample === true || data.isSample === 'true') return false;
  return true;
}

export function isPhotoNodeAllowedForMediaExport(
  node: LinkedPhotoNodeForExport,
  media: { isSample?: boolean | null; isEntityBound?: boolean | null } | null | undefined
): boolean {
  if (!media) return true;
  if (media.isSample === true) return false;
  const isPublishedToGallery = node.data?.publishToGallery === true;
  const isGuestUpload = Array.isArray(node.tags) && node.tags.includes('guest-upload');
  if (isPublishedToGallery || isGuestUpload) return true;
  return !media.isEntityBound;
}

/**
 * Evaluates whether a media asset is eligible for inclusion in a ZIP photo export,
 * mirroring the backend export route's exact eligibility contract.
 */
export function evaluateMediaExportEligibility(input: {
  url?: string | null;
  isSample?: boolean | null;
  isEntityBound?: boolean | null;
  linkedNodes?: readonly LinkedPhotoNodeForExport[];
}): MediaExportEligibilityResult {
  if (!input.url || typeof input.url !== 'string' || !input.url.trim()) {
    return { exportEligible: false, exportBlockReason: 'missing_url' };
  }

  if (input.isSample === true) {
    return { exportEligible: false, exportBlockReason: 'sample' };
  }

  const nodes = input.linkedNodes ?? [];
  if (nodes.length > 0) {
    const hasEligibleNode = nodes.some(
      (node) =>
        isEligibleExportPhotoNodeData(node.data) &&
        isPhotoNodeAllowedForMediaExport(node, {
          isSample: input.isSample,
          isEntityBound: input.isEntityBound,
        })
    );
    if (hasEligibleNode) {
      return { exportEligible: true, exportBlockReason: null };
    }

    let hasPending = false;
    let hasHidden = false;
    let hasRejected = false;
    let hasSampleNode = false;

    for (const node of nodes) {
      const data = node.data;
      if (!data || typeof data !== 'object') continue;
      if (data.isSample === true || data.isSample === 'true') {
        hasSampleNode = true;
      }
      const status = typeof data.status === 'string' ? data.status.toUpperCase() : undefined;
      if (status === 'PENDING') {
        hasPending = true;
      } else if (status === 'REJECTED') {
        hasRejected = true;
      } else if (data.isVisible === false || data.isVisible === 'false') {
        hasHidden = true;
      }
    }

    if (hasSampleNode) {
      return { exportEligible: false, exportBlockReason: 'sample' };
    }
    if (hasPending) {
      return { exportEligible: false, exportBlockReason: 'pending' };
    }
    if (hasHidden) {
      return { exportEligible: false, exportBlockReason: 'hidden' };
    }
    if (hasRejected) {
      return { exportEligible: false, exportBlockReason: 'rejected' };
    }
    if (input.isEntityBound) {
      return { exportEligible: false, exportBlockReason: 'entity_bound' };
    }
    return { exportEligible: false, exportBlockReason: 'hidden' };
  }

  if (input.isEntityBound) {
    return { exportEligible: false, exportBlockReason: 'entity_bound' };
  }

  return { exportEligible: true, exportBlockReason: null };
}

export function formatExportBlockReasonLabel(reason: ExportBlockReason | null | undefined): string {
  switch (reason) {
    case 'sample':
      return 'Sample asset excluded from ZIP export';
    case 'pending':
      return 'Pending moderation — approve before exporting';
    case 'rejected':
      return 'Rejected asset excluded from ZIP export';
    case 'hidden':
      return 'Hidden from gallery — excluded from ZIP export';
    case 'entity_bound':
      return 'Bound to site content (party, attraction, or registry) — excluded from ZIP export';
    case 'missing_url':
      return 'Missing asset URL — excluded from ZIP export';
    default:
      return 'Excluded from ZIP export';
  }
}
