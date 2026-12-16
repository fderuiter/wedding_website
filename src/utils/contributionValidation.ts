/**
 * Zod-free client validator for gift contribution submissions.
 *
 * Mirrors `ContributionSchema` in `src/features/registry/schemas.ts` without
 * pulling `zod` into public `/registry` client chunks. Server-side validation
 * in `src/features/registry/api/contribute.ts` remains authoritative with
 * `ContributionSchema.safeParse`.
 */

import { validateOptionalContactEmail } from './contactValidation';
import {
  ADDRESS_LINE_MAX_LENGTH,
  CITY_MAX_LENGTH,
  COUNTRY_MAX_LENGTH,
  STATE_MAX_LENGTH,
  ZIP_CODE_MAX_LENGTH,
} from './invitationValidation';

interface ContributionValidationIssue {
  path: string[];
  message: string;
}

interface ValidatedContributionInput {
  itemId: string;
  name: string;
  purchaserName?: string;
  email?: string | null;
  amount: number;
  unitCount?: number | null;
  code?: string;
  message?: string | null;
  coverFee: boolean;
  transferConfirmed: boolean;
  paymentIntentId?: string;
  clientSecret?: string;
  retailerOrderNumber?: string;
  carrier?: string;
  trackingNumber?: string;
  addressLine1?: string;
  addressLine2?: string;
  city?: string;
  state?: string;
  zipCode?: string;
  country?: string;
}

type ContributionValidationResult =
  | { success: true; data: ValidatedContributionInput }
  | { success: false; error: { issues: ContributionValidationIssue[] } };

const MESSAGE_MAX_LENGTH = 1000;
const RETAILER_ORDER_NUMBER_MAX_LENGTH = 120;
const CARRIER_MAX_LENGTH = 100;
const TRACKING_NUMBER_MAX_LENGTH = 120;
const CONTRIBUTOR_NAME_MAX_LENGTH = 100;

function normalizeOptional(value?: string | null): string | undefined {
  return value && value.trim().length > 0 ? value.trim() : undefined;
}

function coerceNumber(value: unknown): number {
  if (typeof value === 'symbol') {
    return Number.NaN;
  }
  try {
    return Number(value);
  } catch {
    return Number.NaN;
  }
}

function validateOptionalTrimmedString(
  record: Record<string, unknown>,
  key: 'name' | 'purchaserName' | 'code' | 'paymentIntentId' | 'clientSecret',
  issues: ContributionValidationIssue[],
): { ok: boolean; value: string | undefined } {
  const raw = record[key];
  if (raw === undefined) {
    return { ok: true, value: undefined };
  }
  if (typeof raw !== 'string') {
    issues.push({
      path: [key],
      message: 'Invalid input: expected string.',
    });
    return { ok: false, value: undefined };
  }
  return { ok: true, value: raw.trim() };
}

function validateOptionalNullableTrimmedMaxString(
  record: Record<string, unknown>,
  key:
    | 'retailerOrderNumber'
    | 'carrier'
    | 'trackingNumber'
    | 'addressLine1'
    | 'addressLine2'
    | 'city'
    | 'state'
    | 'zipCode'
    | 'country',
  max: number,
  label: string,
  issues: ContributionValidationIssue[],
): { aborted: boolean; value: string | null | undefined } {
  const raw = record[key];
  if (raw === undefined) {
    return { aborted: false, value: undefined };
  }
  if (raw === null) {
    return { aborted: false, value: null };
  }
  if (raw === '') {
    return { aborted: false, value: '' };
  }
  if (typeof raw !== 'string') {
    issues.push({
      path: [key],
      message: `${label} must be under ${max} characters.`,
    });
    return { aborted: true, value: undefined };
  }
  const trimmed = raw.trim();
  if (trimmed.length > max) {
    issues.push({
      path: [key],
      message: `${label} must be under ${max} characters.`,
    });
    return { aborted: false, value: undefined };
  }
  return { aborted: false, value: trimmed };
}

function validateOptionalBooleanDefaultFalse(
  record: Record<string, unknown>,
  key: 'coverFee' | 'transferConfirmed',
  issues: ContributionValidationIssue[],
): { aborted: boolean; value: boolean } {
  const raw = record[key];
  if (raw === undefined) {
    return { aborted: false, value: false };
  }
  if (typeof raw !== 'boolean') {
    issues.push({
      path: [key],
      message: 'Invalid input: expected boolean.',
    });
    return { aborted: true, value: false };
  }
  return { aborted: false, value: raw };
}

export function validateContributionInput(input: unknown): ContributionValidationResult {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return {
      success: false,
      error: {
        issues: [{ path: [], message: 'Invalid request body.' }],
      },
    };
  }

  const record = input as Record<string, unknown>;
  const issues: ContributionValidationIssue[] = [];
  let abortedSuperRefine = false;

  const rawItemId = record.itemId;
  let itemId = '';
  if (typeof rawItemId !== 'string') {
    abortedSuperRefine = true;
    issues.push({
      path: ['itemId'],
      message: 'Missing or invalid itemId.',
    });
  } else if (rawItemId.length < 1) {
    issues.push({
      path: ['itemId'],
      message: 'Missing or invalid itemId.',
    });
  } else {
    itemId = rawItemId;
  }

  const nameResult = validateOptionalTrimmedString(record, 'name', issues);
  if (!nameResult.ok) abortedSuperRefine = true;
  const purchaserNameResult = validateOptionalTrimmedString(record, 'purchaserName', issues);
  if (!purchaserNameResult.ok) abortedSuperRefine = true;

  let email: string | null | undefined;
  const rawEmail = record.email;
  if (rawEmail === undefined) {
    email = undefined;
  } else if (rawEmail === null) {
    email = null;
  } else if (typeof rawEmail !== 'string') {
    abortedSuperRefine = true;
    issues.push({
      path: ['email'],
      message: 'Invalid email address.',
    });
  } else if (rawEmail === '') {
    email = '';
  } else if (rawEmail.trim().length === 0) {
    issues.push({
      path: ['email'],
      message: 'Invalid email address.',
    });
  } else {
    const trimmedEmail = rawEmail.trim();
    const emailErr = validateOptionalContactEmail(trimmedEmail);
    if (emailErr) {
      issues.push({
        path: ['email'],
        message: emailErr,
      });
    } else {
      email = trimmedEmail;
    }
  }

  const coercedAmount = coerceNumber(record.amount);
  let amount = 0;
  if (!Number.isFinite(coercedAmount)) {
    abortedSuperRefine = true;
    issues.push({
      path: ['amount'],
      message: 'Contribution amount must be a positive number.',
    });
  } else if (coercedAmount <= 0) {
    issues.push({
      path: ['amount'],
      message: 'Contribution amount must be a positive number.',
    });
  } else {
    amount = coercedAmount;
  }

  let unitCount: number | null | undefined;
  const rawUnitCount = record.unitCount;
  if (rawUnitCount === undefined) {
    unitCount = undefined;
  } else if (rawUnitCount === null) {
    unitCount = null;
  } else {
    const coercedUnitCount = coerceNumber(rawUnitCount);
    if (!Number.isSafeInteger(coercedUnitCount)) {
      abortedSuperRefine = true;
      issues.push({
        path: ['unitCount'],
        message: 'Unit count must be a positive integer.',
      });
    } else if (coercedUnitCount <= 0) {
      issues.push({
        path: ['unitCount'],
        message: 'Unit count must be a positive integer.',
      });
    } else {
      unitCount = coercedUnitCount;
    }
  }

  const codeResult = validateOptionalTrimmedString(record, 'code', issues);
  if (!codeResult.ok) abortedSuperRefine = true;

  let message: string | null | undefined;
  const rawMessage = record.message;
  if (rawMessage === undefined) {
    message = undefined;
  } else if (rawMessage === null) {
    message = null;
  } else if (typeof rawMessage !== 'string') {
    abortedSuperRefine = true;
    issues.push({
      path: ['message'],
      message: 'Personal note must be under 1000 characters.',
    });
  } else if (rawMessage.length > MESSAGE_MAX_LENGTH) {
    issues.push({
      path: ['message'],
      message: 'Personal note must be under 1000 characters.',
    });
  } else {
    message = rawMessage;
  }

  const coverFeeResult = validateOptionalBooleanDefaultFalse(record, 'coverFee', issues);
  if (coverFeeResult.aborted) abortedSuperRefine = true;
  const transferConfirmedResult = validateOptionalBooleanDefaultFalse(
    record,
    'transferConfirmed',
    issues,
  );
  if (transferConfirmedResult.aborted) abortedSuperRefine = true;

  const paymentIntentIdResult = validateOptionalTrimmedString(record, 'paymentIntentId', issues);
  if (!paymentIntentIdResult.ok) abortedSuperRefine = true;
  const clientSecretResult = validateOptionalTrimmedString(record, 'clientSecret', issues);
  if (!clientSecretResult.ok) abortedSuperRefine = true;

  const retailerOrderNumberResult = validateOptionalNullableTrimmedMaxString(
    record,
    'retailerOrderNumber',
    RETAILER_ORDER_NUMBER_MAX_LENGTH,
    'Retailer order number',
    issues,
  );
  if (retailerOrderNumberResult.aborted) abortedSuperRefine = true;
  const carrierResult = validateOptionalNullableTrimmedMaxString(
    record,
    'carrier',
    CARRIER_MAX_LENGTH,
    'Carrier',
    issues,
  );
  if (carrierResult.aborted) abortedSuperRefine = true;
  const trackingNumberResult = validateOptionalNullableTrimmedMaxString(
    record,
    'trackingNumber',
    TRACKING_NUMBER_MAX_LENGTH,
    'Tracking number',
    issues,
  );
  if (trackingNumberResult.aborted) abortedSuperRefine = true;
  const addressLine1Result = validateOptionalNullableTrimmedMaxString(
    record,
    'addressLine1',
    ADDRESS_LINE_MAX_LENGTH,
    'Address Line 1',
    issues,
  );
  if (addressLine1Result.aborted) abortedSuperRefine = true;
  const addressLine2Result = validateOptionalNullableTrimmedMaxString(
    record,
    'addressLine2',
    ADDRESS_LINE_MAX_LENGTH,
    'Address Line 2',
    issues,
  );
  if (addressLine2Result.aborted) abortedSuperRefine = true;
  const cityResult = validateOptionalNullableTrimmedMaxString(
    record,
    'city',
    CITY_MAX_LENGTH,
    'City',
    issues,
  );
  if (cityResult.aborted) abortedSuperRefine = true;
  const stateResult = validateOptionalNullableTrimmedMaxString(
    record,
    'state',
    STATE_MAX_LENGTH,
    'State',
    issues,
  );
  if (stateResult.aborted) abortedSuperRefine = true;
  const zipCodeResult = validateOptionalNullableTrimmedMaxString(
    record,
    'zipCode',
    ZIP_CODE_MAX_LENGTH,
    'Zip Code',
    issues,
  );
  if (zipCodeResult.aborted) abortedSuperRefine = true;
  const countryResult = validateOptionalNullableTrimmedMaxString(
    record,
    'country',
    COUNTRY_MAX_LENGTH,
    'Country',
    issues,
  );
  if (countryResult.aborted) abortedSuperRefine = true;

  if (!abortedSuperRefine) {
    const resolvedName = nameResult.value || purchaserNameResult.value;
    if (
      !resolvedName ||
      resolvedName.trim().length === 0 ||
      resolvedName.trim().length > CONTRIBUTOR_NAME_MAX_LENGTH
    ) {
      issues.push({
        path: ['name'],
        message: 'Name is required and must be under 100 characters.',
      });
    }
  }

  if (issues.length > 0) {
    return {
      success: false,
      error: { issues },
    };
  }

  const resolvedName = (nameResult.value || purchaserNameResult.value || '').trim();
  const data: ValidatedContributionInput = {
    itemId,
    name: resolvedName,
    ...(purchaserNameResult.value !== undefined
      ? { purchaserName: purchaserNameResult.value }
      : {}),
    ...(email !== undefined ? { email } : {}),
    amount,
    ...(unitCount !== undefined ? { unitCount } : {}),
    ...(codeResult.value !== undefined ? { code: codeResult.value } : {}),
    ...(message !== undefined ? { message } : {}),
    coverFee: coverFeeResult.value,
    transferConfirmed: transferConfirmedResult.value,
    ...(paymentIntentIdResult.value !== undefined
      ? { paymentIntentId: paymentIntentIdResult.value }
      : {}),
    ...(clientSecretResult.value !== undefined
      ? { clientSecret: normalizeOptional(clientSecretResult.value) }
      : {}),
    ...(retailerOrderNumberResult.value !== undefined
      ? { retailerOrderNumber: normalizeOptional(retailerOrderNumberResult.value) }
      : {}),
    ...(carrierResult.value !== undefined
      ? { carrier: normalizeOptional(carrierResult.value) }
      : {}),
    ...(trackingNumberResult.value !== undefined
      ? { trackingNumber: normalizeOptional(trackingNumberResult.value) }
      : {}),
    ...(addressLine1Result.value !== undefined
      ? { addressLine1: normalizeOptional(addressLine1Result.value) }
      : {}),
    ...(addressLine2Result.value !== undefined
      ? { addressLine2: normalizeOptional(addressLine2Result.value) }
      : {}),
    ...(cityResult.value !== undefined
      ? { city: normalizeOptional(cityResult.value) }
      : {}),
    ...(stateResult.value !== undefined
      ? { state: normalizeOptional(stateResult.value) }
      : {}),
    ...(zipCodeResult.value !== undefined
      ? { zipCode: normalizeOptional(zipCodeResult.value) }
      : {}),
    ...(countryResult.value !== undefined
      ? { country: normalizeOptional(countryResult.value) }
      : {}),
  };

  return {
    success: true,
    data,
  };
}
