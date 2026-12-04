export interface GuestPhotoUploadResponseItem {
  id: string;
  url?: string;
  altText: string | null;
  title: string;
  uploaderName?: string;
  caption?: string;
  originalFilename?: string;
  createdAt?: string | Date;
  nodeId: string;
  status: 'APPROVED' | 'PENDING';
  isVisible: boolean;
  message: string;
}

export interface GuestPhotoUploadFailedItem {
  index: number;
  filename: string;
  status: 'FAILED';
  code: string;
  error: string;
  canonicalError: string;
  recoveryHint: string;
}

export type GuestPhotoBatchItemResult =
  | {
    index: number;
    filename: string;
    ok: true;
    status: 'APPROVED' | 'PENDING';
    idempotencyKey?: string;
    deduplicated?: boolean;
    data: GuestPhotoUploadResponseItem;
  }
  | {
    index: number;
    filename: string;
    ok: false;
    status: 'FAILED';
    idempotencyKey?: string;
    code: string;
    error: string;
    recoveryHint: string;
  };

export type SanitizeStageOutcome =
  | {
    kind: 'cached';
    index: number;
    filename: string;
    idempotencyKey: string;
    promise: Promise<GuestPhotoUploadResponseItem>;
  }
  | {
    kind: 'ready';
    index: number;
    filename: string;
    originalFilename?: string;
    itemCaption?: string;
    idempotencyKey?: string;
    sanitizedFile: File;
  }
  | {
    kind: 'failed';
    idempotencyKey?: string;
    failure: GuestPhotoUploadFailedItem;
  };

export type PersistStageOutcome =
  | {
    ok: true;
    index: number;
    filename: string;
    idempotencyKey?: string;
    deduplicated?: boolean;
    item: GuestPhotoUploadResponseItem;
  }
  | {
    ok: false;
    idempotencyKey?: string;
    failure: GuestPhotoUploadFailedItem;
  };
