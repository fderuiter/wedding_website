import { z } from 'zod';
// eslint-disable-next-line no-restricted-imports
import { createMediaAssociationSchema } from '@/features/media/schemas';
import { safeUrlSchema, coordinateSchema, deriveAdminInputSchema } from '@/utils/validationPrimitives';
import { isValidDateOnly } from '@/utils/zonedDateTime';
import { parseHotelCutoffDate } from '@/utils/hotelCutoff';

const attractionCutoffDateSchema = z
  .string()
  .nullable()
  .transform((val) => {
    if (val === null) return null;
    const trimmed = val.trim();
    if (!trimmed) return null;
    return parseHotelCutoffDate(trimmed) ?? trimmed;
  })
  .refine(
    (val) => val === null || isValidDateOnly(val),
    { message: 'Cutoff date must be a valid YYYY-MM-DD date' }
  )
  .optional();

export const AttractionSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  category: z.string(),
  website: safeUrlSchema,
  directions: z.string(),
  latitude: coordinateSchema,
  longitude: coordinateSchema,
  isVisible: z.boolean(),
  promoCode: z.string().nullable().optional(),
  bookingUrl: safeUrlSchema,
  roomRate: z.string().nullable().optional(),
  cutoffDate: attractionCutoffDateSchema,
  shuttleInfo: z.string().nullable().optional(),
  isSample: z.boolean().default(false),
  createdAt: z.date(),
  updatedAt: z.date(),
}).extend(createMediaAssociationSchema('image').shape);

export const AttractionCreateInputSchema = deriveAdminInputSchema(AttractionSchema, false).omit({
  image: true,
});
export const AttractionInputSchema = deriveAdminInputSchema(AttractionSchema, true).omit({
  image: true,
});

export type AttractionDTO = z.infer<typeof AttractionSchema>;
