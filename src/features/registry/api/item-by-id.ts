import { NextRequest } from 'next/server';
import { registryService } from '../service';
import { RegistryItemBaseSchema } from '../schemas';
import { apiData } from '@/utils/apiResponse';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { ApiError } from '@/utils/ApiError';
import { createValidatedRoute } from '@/utils/createValidatedRoute';
import { isAdminRequest } from '@/core/auth/auth.server';
import { getAppConfig } from '@/lib/config';
import { isFeatureEnabled } from '@/lib/modules';
import { maskRegistryItem, sanitizeRegistryItem } from '../lib/masking';
import { projectGuestRegistryItem } from '../lib/groupGiftingProjection';

async function assertRegistryEnabled() {
  const config = await getAppConfig();
  if (!isFeatureEnabled('registry', config.modules)) {
    throw new ApiError(404, "Feature 'registry' is disabled");
  }
  return config;
}

export const GET = withApiMiddleware(async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  const config = await assertRegistryEnabled();
  const { id } = await params;
  const isAdmin = await isAdminRequest(request);
  const item = await registryService.getItemById(id, { includeContributors: isAdmin });

  if (!item) {
    throw new ApiError(404, 'Item not found');
  }

  if (!isAdmin) {
    const groupGiftingEnabled = isFeatureEnabled('groupGifting', config.modules);
    const projectedItem = projectGuestRegistryItem(item, groupGiftingEnabled);
    if (!projectedItem) {
      throw new ApiError(404, 'Item not found');
    }
    return apiData(maskRegistryItem(projectedItem));
  }
  return apiData(sanitizeRegistryItem(item));
});

const validatedPutHandler = createValidatedRoute({
  schema: RegistryItemBaseSchema,
  handler: async (_request: NextRequest, { params, body }: { params: { id: string }, body: any }) => {
    const { id } = params;
    const updatedData = body;
    const isFund =
      updatedData.itemType === 'CASH_FUND' || updatedData.itemType === 'EXPERIENCE_FUND';

    const updatedItem = await registryService.updateItem(id, {
      ...updatedData,
      imageUrl: updatedData.imageUrl === null ? undefined : updatedData.imageUrl,
      isGroupGift: isFund ? true : Boolean(updatedData.isGroupGift),
      ...(isFund ? { quantity: 1 } : {}),
    });

    return apiData({ message: 'Item updated successfully', item: updatedItem });
  }
});

export const PUT = withApiMiddleware(async (request: NextRequest, context: { params: Promise<{ id: string }> | { id: string } }) => {
  await assertRegistryEnabled();
  return validatedPutHandler(request, context);
});

export const DELETE = withApiMiddleware(async (_request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  await assertRegistryEnabled();
  const { id } = await params;
  await registryService.deleteItem(id);
  return apiData({ message: 'Item deleted successfully' });
});
