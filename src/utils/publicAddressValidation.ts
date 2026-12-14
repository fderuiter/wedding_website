/**
 * Zod-free client validator for the public `/guest/collect` mailing address form.
 *
 * Mirrors `PublicAddressCollectSchema` in `src/features/registry/schemas.ts`
 * without pulling `zod` or `@/features/registry` into the `/guest/collect`
 * client bundle. Server-side validation in `src/app/api/guest/address/public/route.ts`
 * remains authoritative with `PublicAddressCollectSchema.safeParse`.
 */

import {
  validateOptionalContactEmail,
  validateOptionalContactPhone,
} from './contactValidation';
import {
  ADDRESS_LINE_MAX_LENGTH,
  CITY_MAX_LENGTH,
  COUNTRY_MAX_LENGTH,
  GUEST_NAME_MAX_LENGTH,
  HOUSEHOLD_NAME_MAX_LENGTH,
  PHONE_MAX_LENGTH,
  STATE_MAX_LENGTH,
  ZIP_CODE_MAX_LENGTH,
} from './invitationValidation';

export type PublicAddressFieldKey =
  | 'guestName'
  | 'householdName'
  | 'email'
  | 'phone'
  | 'dietaryNotes'
  | 'addressLine1'
  | 'addressLine2'
  | 'city'
  | 'state'
  | 'zipCode'
  | 'country'
  | 'notes'
  | 'partner.fullName'
  | 'partner.email'
  | 'partner.phone'
  | 'partner.dietaryNotes'
  | `children.${number}.fullName`
  | `children.${number}.dietaryNotes`;

interface PublicPartnerCollectInput {
  fullName?: string | null;
  email?: string | null;
  phone?: string | null;
  dietaryNotes?: string | null;
}

interface PublicChildCollectInput {
  fullName?: string | null;
  dietaryNotes?: string | null;
}

interface PublicAddressCollectInput {
  guestName?: string | null;
  householdName?: string | null;
  email?: string | null;
  phone?: string | null;
  dietaryNotes?: string | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  state?: string | null;
  zipCode?: string | null;
  country?: string | null;
  notes?: string | null;
  partner?: PublicPartnerCollectInput | null;
  children?: PublicChildCollectInput[] | null;
  website?: string | null;
}

interface PublicAddressValidationResult {
  valid: boolean;
  fieldErrors: Partial<Record<PublicAddressFieldKey, string>>;
  rootError: string | null;
}

const DISALLOWED_PUBLIC_TEXT_PATTERN = /[<>]|\p{Cc}/u;
const PUBLIC_PHONE_PATTERN = /^\+?[\d\s().\/-]{7,30}$/;
const DIETARY_NOTES_MAX_LENGTH = 500;
const NOTES_MAX_LENGTH = 1000;
const MAX_CHILDREN_PER_SUBMISSION = 15;

function validateRequiredPublicText(
  value: unknown,
  max: number,
  label: string,
): string | null {
  if (typeof value !== 'string') {
    return `${label} is required.`;
  }
  if (DISALLOWED_PUBLIC_TEXT_PATTERN.test(value)) {
    return `${label} cannot contain HTML brackets or control characters.`;
  }
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > max) {
    return `${label} is required and must be under ${max} characters.`;
  }
  return null;
}

function validateOptionalPublicText(
  value: unknown,
  max: number,
  label: string,
  checkDisallowedChars = true,
): string | null {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  if (typeof value !== 'string') {
    return `${label} must be under ${max} characters.`;
  }
  if (checkDisallowedChars && DISALLOWED_PUBLIC_TEXT_PATTERN.test(value)) {
    return `${label} cannot contain HTML brackets or control characters.`;
  }
  if (value.trim().length > max) {
    return `${label} must be under ${max} characters.`;
  }
  return null;
}

function validateOptionalNullableEmail(value: unknown): string | null {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  if (typeof value !== 'string') {
    return 'Invalid email address.';
  }
  if (value.trim().length === 0) {
    return 'Invalid email address.';
  }
  return validateOptionalContactEmail(value);
}

function validateOptionalPublicPhone(value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    return 'Invalid phone number format.';
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.length > PHONE_MAX_LENGTH) {
    return `Phone number must be under ${PHONE_MAX_LENGTH} characters.`;
  }
  if (!PUBLIC_PHONE_PATTERN.test(trimmed)) {
    return 'Invalid phone number format.';
  }
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 7) {
    return 'Invalid phone number format.';
  }
  return null;
}

function validateOptionalPartnerPhone(value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    return 'Invalid phone number format.';
  }
  return validateOptionalContactPhone(value);
}

export function validatePublicAddressCollectInput(
  input: PublicAddressCollectInput,
): PublicAddressValidationResult {
  const fieldErrors: Partial<Record<PublicAddressFieldKey, string>> = {};
  let firstError: string | null = null;
  let arrayLevelError: string | null = null;

  const recordFieldError = (key: PublicAddressFieldKey, message: string | null) => {
    if (!message) return;
    if (!fieldErrors[key]) {
      fieldErrors[key] = message;
    }
    if (firstError === null) {
      firstError = message;
    }
  };

  const recordArrayError = (message: string | null) => {
    if (!message) return;
    if (arrayLevelError === null) {
      arrayLevelError = message;
    }
    if (firstError === null) {
      firstError = message;
    }
  };

  recordFieldError(
    'guestName',
    validateRequiredPublicText(input.guestName, GUEST_NAME_MAX_LENGTH, 'Guest name'),
  );
  recordFieldError('email', validateOptionalNullableEmail(input.email));
  recordFieldError('phone', validateOptionalPublicPhone(input.phone));
  recordFieldError(
    'dietaryNotes',
    validateOptionalPublicText(input.dietaryNotes, DIETARY_NOTES_MAX_LENGTH, 'Dietary notes'),
  );
  recordFieldError(
    'addressLine1',
    validateRequiredPublicText(input.addressLine1, ADDRESS_LINE_MAX_LENGTH, 'Street address'),
  );
  recordFieldError(
    'addressLine2',
    validateOptionalPublicText(input.addressLine2, ADDRESS_LINE_MAX_LENGTH, 'Address Line 2'),
  );
  recordFieldError(
    'city',
    validateRequiredPublicText(input.city, CITY_MAX_LENGTH, 'City'),
  );
  recordFieldError(
    'state',
    validateRequiredPublicText(input.state, STATE_MAX_LENGTH, 'State / Province'),
  );
  recordFieldError(
    'zipCode',
    validateRequiredPublicText(input.zipCode, ZIP_CODE_MAX_LENGTH, 'ZIP / Postal code'),
  );
  recordFieldError(
    'country',
    validateOptionalPublicText(input.country, COUNTRY_MAX_LENGTH, 'Country'),
  );
  recordFieldError(
    'householdName',
    validateOptionalPublicText(input.householdName, HOUSEHOLD_NAME_MAX_LENGTH, 'Household name'),
  );

  if (input.partner !== undefined && input.partner !== null) {
    recordFieldError(
      'partner.fullName',
      validateOptionalPublicText(input.partner.fullName, GUEST_NAME_MAX_LENGTH, 'Member name'),
    );
    recordFieldError('partner.email', validateOptionalNullableEmail(input.partner.email));
    recordFieldError('partner.phone', validateOptionalPartnerPhone(input.partner.phone));
    recordFieldError(
      'partner.dietaryNotes',
      validateOptionalPublicText(
        input.partner.dietaryNotes,
        DIETARY_NOTES_MAX_LENGTH,
        'Dietary notes',
      ),
    );
  }

  if (input.children !== undefined && input.children !== null) {
    if (!Array.isArray(input.children)) {
      recordArrayError('Please check your address details.');
    } else {
      if (input.children.length > MAX_CHILDREN_PER_SUBMISSION) {
        recordArrayError(`Maximum of ${MAX_CHILDREN_PER_SUBMISSION} children per submission.`);
      } else {
        for (let idx = 0; idx < input.children.length; idx++) {
          const child = input.children[idx];
          recordFieldError(
            `children.${idx}.fullName`,
            validateRequiredPublicText(child?.fullName, GUEST_NAME_MAX_LENGTH, 'Guest name'),
          );
          recordFieldError(
            `children.${idx}.dietaryNotes`,
            validateOptionalPublicText(
              child?.dietaryNotes,
              DIETARY_NOTES_MAX_LENGTH,
              'Dietary notes',
            ),
          );
        }
      }
    }
  }

  recordFieldError(
    'notes',
    validateOptionalPublicText(input.notes, NOTES_MAX_LENGTH, 'Notes', false),
  );

  if (firstError === null) {
    return { valid: true, fieldErrors: {}, rootError: null };
  }

  const fieldErrorCount = Object.keys(fieldErrors).length;
  let rootError: string | null = null;
  if (arrayLevelError !== null) {
    rootError = arrayLevelError;
  } else if (fieldErrorCount > 1) {
    rootError = 'Please correct the highlighted fields before submitting.';
  } else if (fieldErrorCount === 0) {
    rootError = firstError || 'Please check your address details.';
  }

  return {
    valid: false,
    fieldErrors,
    rootError,
  };
}
