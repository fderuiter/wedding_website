import { NextRequest } from 'next/server';
import { apiJson } from '@/utils/apiResponse';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { ApiError } from '@/utils/ApiError';
import { parseJsonRequestBody } from '@/utils/contentType';
import {
  MergeInvitationCodesSchema,
  type MergeInvitationCodesDTO,
  InvitationCodeAdminService,
} from '@/features/registry';
import { formatZodError } from '@/utils/validation';

export const POST = withApiMiddleware(async (req: NextRequest) => {
  const body = await parseJsonRequestBody(req);

  const parseResult = MergeInvitationCodesSchema.safeParse(body);
  if (!parseResult.success) {
    throw new ApiError(400, `Validation Error: ${formatZodError(parseResult.error)}`);
  }

  const payload: MergeInvitationCodesDTO = parseResult.data;
  const service = new InvitationCodeAdminService();

  try {
    const mergeOptions =
      payload.targetTableId !== undefined ||
      payload.memberResolutions !== undefined ||
      payload.addressSourceId !== undefined ||
      payload.contactSourceId !== undefined
        ? {
          ...(payload.targetTableId !== undefined ? { targetTableId: payload.targetTableId } : {}),
          ...(payload.memberResolutions !== undefined
            ? { memberResolutions: payload.memberResolutions }
            : {}),
          ...(payload.addressSourceId !== undefined
            ? { addressSourceId: payload.addressSourceId }
            : {}),
          ...(payload.contactSourceId !== undefined
            ? { contactSourceId: payload.contactSourceId }
            : {}),
        }
        : undefined;

    if (payload.dryRun) {
      const preview = await service.previewMergeDuplicates(
        payload.primaryId,
        payload.secondaryIds,
        mergeOptions
      );
      return apiJson(preview, { status: 200 });
    }

    const result = mergeOptions
      ? await service.mergeDuplicates(payload.primaryId, payload.secondaryIds, 'Admin', mergeOptions)
      : await service.mergeDuplicates(payload.primaryId, payload.secondaryIds, 'Admin');
    return apiJson(result, { status: 200 });
  } catch (error: unknown) {
    if (error instanceof ApiError) throw error;
    if (error instanceof Error && error.message.includes('Validation Error:')) {
      throw new ApiError(400, error.message.replace('Validation Error: ', ''));
    }
    throw error;
  }
});
