import { NextRequest } from 'next/server';
import { apiData } from '@/utils/apiResponse';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { SeatingTableAdminService } from '@/features/seating';
import { AssignSeatSchema } from '@/features/seating';
import { ApiError } from '@/utils/ApiError';
import { parseJsonRequestBody } from '@/utils/contentType';

export const POST = withApiMiddleware(async (request: NextRequest) => {
  const body = await parseJsonRequestBody(request);
  const parsed = AssignSeatSchema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(400, 'Invalid payload: ' + parsed.error.issues.map(i => i.message).join(', '));
  }

  const seatingService = new SeatingTableAdminService();

  try {
    if ('invitationCodeIds' in parsed.data) {
      const { invitationCodeIds, tableId, sourceTableId, action } = parsed.data;
      const result = await seatingService.assignSeatsBatch(invitationCodeIds, tableId, {
        action,
        ...(sourceTableId ? { sourceTableId } : {}),
      });
      return apiData(result);
    }

    if ('assignments' in parsed.data) {
      const { assignments, action } = parsed.data;
      const result = await seatingService.restoreSeatAssignments(assignments, {
        action,
      });
      return apiData(result);
    }

    const {
      invitationCodeId,
      tableId,
      seatNumber,
      memberId,
      companionIndex,
      scope,
      swapWithSeatNumber,
    } = parsed.data;
    const hasAssignOptions =
      memberId !== undefined ||
      companionIndex !== undefined ||
      scope !== undefined ||
      swapWithSeatNumber !== undefined;
    const result = hasAssignOptions
      ? await seatingService.assignSeat(invitationCodeId, tableId, seatNumber, 'Admin', {
        memberId,
        companionIndex,
        scope,
        swapWithSeatNumber,
      })
      : await seatingService.assignSeat(invitationCodeId, tableId, seatNumber);
    return apiData(result);
  } catch (error: any) {
    if (error.message?.includes('Validation Error:')) {
      throw new ApiError(400, error.message);
    }
    throw error;
  }
});
