import {
  validateSingleCsvRow,
  combineFirstAndLastName,
  type ParsedCsvRow,
  type ColumnMappingOptions,
  type EditableCsvRow,
  type FailedCsvExportRow,
} from '@/utils/csv';
import type { DryRunValidationSummary } from '@/features/registry';
import {
  normalizeGuestPhone,
  normalizeInvitationCode,
  normalizePartyTags,
  sanitizeGuestPhoneInput,
  validateGuestPhone,
  type BatchInvitationCodeRecord,
  type InvitationCollisionStrategy,
} from '@/utils/invitationValidation';

export type EditableRow = EditableCsvRow;

interface CsvImportPersistedState {
  step: 1 | 2 | 3 | 4;
  fileName: string;
  csvHeaders: string[];
  rawRows: Record<string, string>[];
  guestNameCol: string;
  guestFirstNameCol: string;
  guestLastNameCol: string;
  codeCol: string;
  emailCol: string;
  phoneCol: string;
  addressLine1Col: string;
  addressLine2Col: string;
  cityCol: string;
  stateCol: string;
  zipCodeCol: string;
  countryCol: string;
  dietaryNotesCol: string;
  plusOneCol: string;
  plusOneNameCol: string;
  plusOneFirstNameCol: string;
  plusOneLastNameCol: string;
  householdNameCol: string;
  partyGroupCol: string;
  partyTagsCol: string;
  selectedExtraCols: string[];
  groupByHousehold: boolean;
  collisionStrategy: InvitationCollisionStrategy;
  editableRows: EditableRow[];
  failedRows: FailedCsvExportRow[];
  failedRowsDownloaded: boolean;
  importSummary?: {
    total: number;
    imported: number;
    skipped: number;
    updated: number;
    invalidSkipped?: number;
  } | null;
}

export type CsvImportDraftPayload = Omit<CsvImportPersistedState, 'rawRows'>;

export const DRAFT_STORAGE_KEY = 'csv_import_wizard_draft';
export const RAW_ROWS_STORAGE_KEY = 'csv_import_wizard_raw_rows';
export const DRAFT_SAVE_DEBOUNCE_MS = 300;
export const STEP_3_PAGE_SIZE = 50;

const initialCsvImportState: CsvImportPersistedState = {
  step: 1,
  fileName: '',
  csvHeaders: [],
  rawRows: [],
  guestNameCol: '',
  guestFirstNameCol: '',
  guestLastNameCol: '',
  codeCol: '',
  emailCol: '',
  phoneCol: '',
  addressLine1Col: '',
  addressLine2Col: '',
  cityCol: '',
  stateCol: '',
  zipCodeCol: '',
  countryCol: '',
  dietaryNotesCol: '',
  plusOneCol: '',
  plusOneNameCol: '',
  plusOneFirstNameCol: '',
  plusOneLastNameCol: '',
  householdNameCol: '',
  partyGroupCol: '',
  partyTagsCol: '',
  selectedExtraCols: [],
  groupByHousehold: false,
  collisionStrategy: 'skip',
  editableRows: [],
  failedRows: [],
  failedRowsDownloaded: false,
  importSummary: null,
};

export type CsvColumnMappingField = Extract<keyof CsvImportPersistedState, `${string}Col`>;

interface ColumnMappingDescriptor {
  id: string;
  label: string;
  field: CsvColumnMappingField;
  emptyOptionLabel: string;
}

export const STEP_2_COLUMN_DESCRIPTORS: readonly ColumnMappingDescriptor[] = [
  { id: 'map-guest-name', label: 'Guest Name Column (Required)', field: 'guestNameCol', emptyOptionLabel: '-- Select Column --' },
  { id: 'map-guest-first-name', label: 'Guest First Name Column (Optional)', field: 'guestFirstNameCol', emptyOptionLabel: '-- Unmapped --' },
  { id: 'map-guest-last-name', label: 'Guest Last Name Column (Optional)', field: 'guestLastNameCol', emptyOptionLabel: '-- Unmapped --' },
  { id: 'map-invitation-code', label: 'Invitation Code Column (Optional)', field: 'codeCol', emptyOptionLabel: '-- Auto-Generate Blank Codes --' },
  { id: 'map-email', label: 'Email Address Column (Optional)', field: 'emailCol', emptyOptionLabel: '-- Unmapped --' },
  { id: 'map-phone', label: 'Phone Number Column (Optional)', field: 'phoneCol', emptyOptionLabel: '-- Unmapped --' },
  { id: 'map-dietary-notes', label: 'Dietary Notes / Allergies (Optional)', field: 'dietaryNotesCol', emptyOptionLabel: '-- Unmapped --' },
  { id: 'map-address-line1', label: 'Address Line 1 Column (Optional)', field: 'addressLine1Col', emptyOptionLabel: '-- Unmapped --' },
  { id: 'map-address-line2', label: 'Address Line 2 Column (Optional)', field: 'addressLine2Col', emptyOptionLabel: '-- Unmapped --' },
  { id: 'map-city', label: 'City Column (Optional)', field: 'cityCol', emptyOptionLabel: '-- Unmapped --' },
  { id: 'map-state', label: 'State / Province Column (Optional)', field: 'stateCol', emptyOptionLabel: '-- Unmapped --' },
  { id: 'map-zip-code', label: 'ZIP / Postal Code Column (Optional)', field: 'zipCodeCol', emptyOptionLabel: '-- Unmapped --' },
  { id: 'map-country', label: 'Country Column (Optional)', field: 'countryCol', emptyOptionLabel: '-- Unmapped --' },
  { id: 'map-plus-ones', label: 'Plus-One Allocations Column (Optional)', field: 'plusOneCol', emptyOptionLabel: '-- Default to 0 --' },
  { id: 'map-plus-one-name', label: 'Plus-One Name Column (Optional)', field: 'plusOneNameCol', emptyOptionLabel: '-- Unmapped --' },
  { id: 'map-plus-one-first-name', label: 'Plus-One First Name Column (Optional)', field: 'plusOneFirstNameCol', emptyOptionLabel: '-- Unmapped --' },
  { id: 'map-plus-one-last-name', label: 'Plus-One Last Name Column (Optional)', field: 'plusOneLastNameCol', emptyOptionLabel: '-- Unmapped --' },
  { id: 'map-household-name', label: 'Household Name Column (Optional)', field: 'householdNameCol', emptyOptionLabel: '-- Unmapped --' },
  { id: 'map-party-group', label: 'Party Side / Group Column (Optional)', field: 'partyGroupCol', emptyOptionLabel: '-- Unmapped --' },
  { id: 'map-party-tags', label: 'Party Tags Column (Optional)', field: 'partyTagsCol', emptyOptionLabel: '-- Unmapped --' },
];

const EDITABLE_MAPPING: ColumnMappingOptions = {
  guestNameCol: 'GuestNameField',
  codeCol: 'CodeField',
  emailCol: 'EmailField',
  phoneCol: 'PhoneField',
  addressLine1Col: 'AddressLine1Field',
  addressLine2Col: 'AddressLine2Field',
  cityCol: 'CityField',
  stateCol: 'StateField',
  zipCodeCol: 'ZipCodeField',
  countryCol: 'CountryField',
  dietaryNotesCol: 'DietaryNotesField',
  plusOneCol: 'PlusOneField',
  plusOneFirstNameCol: 'PlusOneFirstNameField',
  plusOneLastNameCol: 'PlusOneLastNameField',
  householdNameCol: 'HouseholdNameField',
  partyGroupCol: 'PartyGroupField',
  partyTagsCol: 'PartyTagsField',
};

const HOISTED_EDITABLE_MAPPED_COLS = new Set([
  'GuestNameField',
  'CodeField',
  'EmailField',
  'PhoneField',
  'AddressLine1Field',
  'AddressLine2Field',
  'CityField',
  'StateField',
  'ZipCodeField',
  'CountryField',
  'DietaryNotesField',
  'PlusOneField',
  'PlusOneFirstNameField',
  'PlusOneLastNameField',
  'HouseholdNameField',
  'PartyGroupField',
  'PartyTagsField',
]);

function toRowRecord(r: EditableRow): Record<string, string> {
  const rowObj: Record<string, string> = {
    GuestNameField: r.guestName,
    CodeField: r.code,
    EmailField: r.email,
    PhoneField: r.phone || '',
    AddressLine1Field: r.addressLine1,
    AddressLine2Field: r.addressLine2,
    CityField: r.city,
    StateField: r.state,
    ZipCodeField: r.zipCode,
    CountryField: r.country,
    DietaryNotesField: r.dietaryNotes,
    PlusOneField: r.plusOneAllocations,
    PlusOneFirstNameField: r.plusOneFirstName,
    PlusOneLastNameField: r.plusOneLastName,
    HouseholdNameField: r.householdName,
    PartyGroupField: r.partyGroup,
    PartyTagsField: r.partyTags,
  };
  if (r.extraFields) {
    Object.entries(r.extraFields).forEach(([k, v]) => {
      if (k !== 'phone' && k !== 'plusOneNames' && typeof v === 'string') {
        rowObj[k] = v;
      }
    });
  }
  return rowObj;
}

function validateEditableWizardRow(
  r: EditableRow,
  idx: number,
  mapping: ColumnMappingOptions,
  freqMap: Map<string, number>,
  dbSet: Set<string>
): ParsedCsvRow {
  const validated = validateSingleCsvRow(
    toRowRecord(r),
    idx,
    mapping,
    freqMap,
    dbSet,
    HOISTED_EDITABLE_MAPPED_COLS
  );
  if (Array.isArray(r.extraFields?.plusOneNames) && r.extraFields.plusOneNames.length > 0) {
    validated.extraFields = {
      ...(validated.extraFields || {}),
      plusOneNames: r.extraFields.plusOneNames,
    };
  }
  if (Array.isArray(r.members) && r.members.length > 0) {
    validated.members = r.members;
  }
  return validated;
}

export function computeFullValidation(rows: EditableRow[], extraCols: string[], dbSet: Set<string>) {
  const freqMap = new Map<string, number>();
  rows.forEach((r) => {
    const rawCode = normalizeInvitationCode(r.code);
    if (rawCode) {
      freqMap.set(rawCode, (freqMap.get(rawCode) || 0) + 1);
    }
  });

  const mapping: ColumnMappingOptions = {
    ...EDITABLE_MAPPING,
    extraCols,
  };

  const parsed = rows.map((r, idx) =>
    validateEditableWizardRow(r, idx, mapping, freqMap, dbSet)
  );

  return { parsed, freqMap };
}

export function buildBatchImportPayload(
  rows: EditableRow[],
  collisionStrategy: InvitationCollisionStrategy
): { records: BatchInvitationCodeRecord[]; collisionStrategy: InvitationCollisionStrategy } {
  return {
    records: rows.map((r) => {
      const rawAlloc = (r.plusOneAllocations || '').trim();
      const parsedAlloc =
        rawAlloc === ''
          ? undefined
          : /^\d+$/.test(rawAlloc)
            ? parseInt(rawAlloc, 10)
            : (rawAlloc as unknown as number);

      const recordExtra: Record<string, unknown> = {};
      if (r.extraFields) {
        for (const [k, v] of Object.entries(r.extraFields)) {
          if (k === 'phone') continue;
          if (k === 'plusOneNames' && Array.isArray(v)) {
            const cleaned = v.map((item) => item.trim()).filter(Boolean);
            if (cleaned.length > 0) {
              recordExtra.plusOneNames = cleaned;
            }
          } else if (typeof v === 'string' && v.trim() !== '') {
            recordExtra[k] = v.trim();
          }
        }
      }

      const rawPhone = sanitizeGuestPhoneInput(
        r.phone ?? (typeof r.extraFields?.phone === 'string' ? r.extraFields.phone : '')
      );
      if (rawPhone) {
        const phoneErr = validateGuestPhone(rawPhone);
        recordExtra.phone = phoneErr ? rawPhone : (normalizeGuestPhone(rawPhone) ?? rawPhone);
      }

      return {
        guestName: r.guestName,
        code: r.code || undefined,
        email: r.email || undefined,
        addressLine1: r.addressLine1 || undefined,
        addressLine2: r.addressLine2 || undefined,
        city: r.city || undefined,
        state: r.state || undefined,
        zipCode: r.zipCode || undefined,
        country: r.country || undefined,
        dietaryNotes: r.dietaryNotes || undefined,
        plusOneAllocations: parsedAlloc,
        plusOneFirstName: r.plusOneFirstName.trim() || undefined,
        plusOneLastName: r.plusOneLastName.trim() || undefined,
        householdName: r.householdName.trim() || undefined,
        partyGroup: r.partyGroup.trim() || undefined,
        partyTags: r.partyTags ? normalizePartyTags(r.partyTags) : undefined,
        extraFields: Object.keys(recordExtra).length > 0 ? recordExtra : undefined,
        ...(Array.isArray(r.members) && r.members.length > 0
          ? {
            members: r.members.map((m, idx) =>
              idx === 0 && r.guestName.trim()
                ? {
                  ...m,
                  fullName: r.guestName.trim(),
                  email: r.email.trim() || m.email || null,
                }
                : m
            ),
          }
          : {}),
      };
    }),
    collisionStrategy,
  };
}

export type ExtendedParsedCsvRow = ParsedCsvRow & {
  isDuplicate?: boolean;
  existingGuestName?: string | null;
  actionOutcome?: 'create' | 'update' | 'skip' | 'reject' | 'invalid';
};

export type EditableField =
  | 'guestName'
  | 'code'
  | 'email'
  | 'phone'
  | 'addressLine1'
  | 'addressLine2'
  | 'city'
  | 'state'
  | 'zipCode'
  | 'country'
  | 'dietaryNotes'
  | 'plusOneAllocations'
  | 'plusOneFirstName'
  | 'plusOneLastName'
  | 'householdName'
  | 'partyGroup'
  | 'partyTags';

export interface WizardState extends CsvImportPersistedState {
  isValidating: boolean;
  validationSeq: number;
  serverSummary: DryRunValidationSummary | null;
  validatedRows: ExtendedParsedCsvRow[];
  statusFilter: 'all' | 'valid' | 'invalid' | 'duplicate' | 'update' | 'skip';
  codeFrequencyMap: Map<string, number>;
  isSubmitting: boolean;
  importSummary: {
    total: number;
    imported: number;
    skipped: number;
    updated: number;
    invalidSkipped?: number;
  } | null;
}

export type WizardAction =
  | { type: 'SET_STEP'; step: 1 | 2 | 3 | 4 }
  | {
    type: 'FILE_UPLOADED';
    fileName: string;
    headers: string[];
    rawRows: Record<string, string>[];
    suggestedGuestNameCol: string;
    suggestedGuestFirstNameCol?: string;
    suggestedGuestLastNameCol?: string;
    guestFirstNameCol?: string;
    guestLastNameCol?: string;
    suggestedCodeCol: string;
    suggestedEmailCol: string;
    suggestedPhoneCol: string;
    suggestedAddressLine1Col: string;
    suggestedAddressLine2Col: string;
    suggestedCityCol: string;
    suggestedStateCol: string;
    suggestedZipCodeCol: string;
    suggestedCountryCol: string;
    suggestedDietaryNotesCol: string;
    suggestedPlusOneCol: string;
    suggestedPlusOneNameCol: string;
    suggestedPlusOneFirstNameCol: string;
    suggestedPlusOneLastNameCol: string;
    suggestedHouseholdNameCol: string;
    suggestedPartyGroupCol: string;
    suggestedPartyTagsCol: string;
    selectedExtraCols: string[];
  }
  | { type: 'SET_COLUMN_MAPPING'; field: keyof CsvImportPersistedState; value: string }
  | { type: 'TOGGLE_EXTRA_COL'; header: string }
  | { type: 'SET_GROUP_BY_HOUSEHOLD'; enabled: boolean }
  | { type: 'SET_COLLISION_STRATEGY'; strategy: 'skip' | 'update' | 'reject' }
  | {
    type: 'CONFIRM_MAPPING';
    editableRows: EditableRow[];
    validatedRows: ExtendedParsedCsvRow[];
    freqMap: Map<string, number>;
  }
  | {
    type: 'EDIT_CELL';
    index: number;
    field: EditableField;
    value: string;
  }
  | {
    type: 'EDIT_EXTRA_FIELD';
    index: number;
    key: string;
    value: string;
  }
  | { type: 'DELETE_ROW'; index: number }
  | { type: 'SET_STATUS_FILTER'; filter: 'all' | 'valid' | 'invalid' | 'duplicate' | 'update' | 'skip' }
  | { type: 'VALIDATION_START'; seq: number }
  | {
    type: 'VALIDATION_SUCCESS';
    seq: number;
    summary: DryRunValidationSummary;
    rows: ExtendedParsedCsvRow[];
  }
  | {
    type: 'VALIDATION_LOCAL';
    seq: number;
    rows: ExtendedParsedCsvRow[];
    freqMap: Map<string, number>;
  }
  | { type: 'VALIDATION_ABORT'; seq?: number }
  | { type: 'COMMIT_START' }
  | {
    type: 'COMMIT_SUCCESS';
    summary: {
      total: number;
      imported: number;
      skipped: number;
      updated: number;
      invalidSkipped?: number;
    };
    failedRows: FailedCsvExportRow[];
  }
  | { type: 'COMMIT_FAILURE'; error?: string }
  | { type: 'MARK_FAILED_ROWS_DOWNLOADED' }
  | { type: 'RESET_MODAL' };

export const initialWizardState: WizardState = {
  ...initialCsvImportState,
  importSummary: null,
  isValidating: false,
  validationSeq: 0,
  serverSummary: null,
  validatedRows: [],
  statusFilter: 'all',
  codeFrequencyMap: new Map(),
  isSubmitting: false,
};

export function computeWizardSummary(
  serverSummary: DryRunValidationSummary | null,
  editableRows: EditableRow[],
  validatedRows: ExtendedParsedCsvRow[],
  collisionStrategy: 'skip' | 'update' | 'reject'
) {
  if (serverSummary) {
    return serverSummary;
  }
  const total = editableRows.length;
  let validCount = 0;
  let invalidCount = 0;
  let duplicateCount = 0;
  let updatedCount = 0;
  let skippedCount = 0;

  for (let i = 0; i < validatedRows.length; i++) {
    const r = validatedRows[i];
    if (r.isValid) {
      validCount++;
    } else {
      invalidCount++;
    }
    if (
      r.isDuplicate ||
      r.existingGuestName ||
      r.warnings?.some((w) => w.includes('already exists') || w.includes('Duplicate')) ||
      r.errors?.some((e) => e.includes('Duplicate'))
    ) {
      duplicateCount++;
    }
    if (
      r.actionOutcome === 'update' ||
      (collisionStrategy === 'update' && r.warnings?.some((w) => w.includes('Will be updated')))
    ) {
      updatedCount++;
    }
    if (
      r.actionOutcome === 'skip' ||
      (collisionStrategy === 'skip' && r.warnings?.some((w) => w.includes('Will be skipped')))
    ) {
      skippedCount++;
    }
  }

  const createdCount = validCount - updatedCount - skippedCount;
  return {
    total,
    validCount,
    invalidCount,
    duplicateCount,
    updatedCount,
    skippedCount,
    createdCount,
  };
}

export function initWizardState(initial: WizardState, existingDbSet: Set<string>): WizardState {
  if (typeof window === 'undefined') return initial;
  try {
    const saved = window.sessionStorage.getItem(DRAFT_STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (typeof parsed === 'object' && parsed !== null) {
        let rawRows: Record<string, string>[] = Array.isArray(parsed.rawRows) ? parsed.rawRows : [];
        try {
          const savedRawRows = window.sessionStorage.getItem(RAW_ROWS_STORAGE_KEY);
          if (savedRawRows) {
            const parsedRawRows = JSON.parse(savedRawRows);
            if (Array.isArray(parsedRawRows)) {
              rawRows = parsedRawRows;
            }
          }
        } catch (rawErr) {
          console.warn('initWizardState: Failed to read raw rows from sessionStorage:', rawErr);
        }

        let validatedRows: ExtendedParsedCsvRow[] = [];
        let freqMap = new Map<string, number>();
        if (parsed.step === 3 && Array.isArray(parsed.editableRows) && parsed.editableRows.length > 0) {
          const res = computeFullValidation(parsed.editableRows, parsed.selectedExtraCols || [], existingDbSet);
          validatedRows = res.parsed;
          freqMap = res.freqMap;
        }
        return {
          ...initial,
          ...parsed,
          rawRows,
          groupByHousehold: Boolean(parsed.groupByHousehold),
          failedRows: Array.isArray(parsed.failedRows) ? parsed.failedRows : [],
          failedRowsDownloaded: Boolean(parsed.failedRowsDownloaded),
          importSummary: parsed.importSummary ?? null,
          validatedRows,
          codeFrequencyMap: freqMap,
        };
      }
    }
  } catch (err) {
    console.warn('initWizardState: Failed to read from sessionStorage:', err);
  }
  return initial;
}

export function wizardReducer(
  state: WizardState,
  action: WizardAction,
  existingDbSet: Set<string>
): WizardState {
  switch (action.type) {
    case 'SET_STEP': {
      if (action.step !== 3) {
        return {
          ...state,
          step: action.step,
          validatedRows: [],
          serverSummary: null,
          codeFrequencyMap: new Map(),
          isValidating: false,
        };
      }
      return {
        ...state,
        step: action.step,
      };
    }
    case 'FILE_UPLOADED': {
      return {
        ...state,
        step: 2,
        fileName: action.fileName,
        csvHeaders: action.headers,
        rawRows: action.rawRows,
        guestNameCol: action.suggestedGuestNameCol,
        guestFirstNameCol: action.suggestedGuestFirstNameCol || action.guestFirstNameCol || '',
        guestLastNameCol: action.suggestedGuestLastNameCol || action.guestLastNameCol || '',
        codeCol: action.suggestedCodeCol,
        emailCol: action.suggestedEmailCol,
        phoneCol: action.suggestedPhoneCol,
        addressLine1Col: action.suggestedAddressLine1Col,
        addressLine2Col: action.suggestedAddressLine2Col,
        cityCol: action.suggestedCityCol,
        stateCol: action.suggestedStateCol,
        zipCodeCol: action.suggestedZipCodeCol,
        countryCol: action.suggestedCountryCol,
        dietaryNotesCol: action.suggestedDietaryNotesCol,
        plusOneCol: action.suggestedPlusOneCol,
        plusOneNameCol: action.suggestedPlusOneNameCol,
        plusOneFirstNameCol: action.suggestedPlusOneFirstNameCol,
        plusOneLastNameCol: action.suggestedPlusOneLastNameCol,
        householdNameCol: action.suggestedHouseholdNameCol,
        partyGroupCol: action.suggestedPartyGroupCol,
        partyTagsCol: action.suggestedPartyTagsCol,
        selectedExtraCols: action.selectedExtraCols,
        groupByHousehold: Boolean(action.suggestedHouseholdNameCol),
        failedRowsDownloaded: false,
      };
    }
    case 'SET_COLUMN_MAPPING': {
      return {
        ...state,
        [action.field]: action.value,
        ...(action.field === 'householdNameCol'
          ? { groupByHousehold: Boolean(action.value) }
          : {}),
      };
    }
    case 'TOGGLE_EXTRA_COL': {
      return {
        ...state,
        selectedExtraCols: state.selectedExtraCols.includes(action.header)
          ? state.selectedExtraCols.filter((h) => h !== action.header)
          : [...state.selectedExtraCols, action.header],
      };
    }
    case 'SET_GROUP_BY_HOUSEHOLD': {
      return {
        ...state,
        groupByHousehold: action.enabled,
      };
    }
    case 'SET_COLLISION_STRATEGY': {
      return {
        ...state,
        collisionStrategy: action.strategy,
        serverSummary: null,
        validationSeq: state.validationSeq + 1,
      };
    }
    case 'CONFIRM_MAPPING': {
      return {
        ...state,
        editableRows: action.editableRows,
        validatedRows: action.validatedRows,
        codeFrequencyMap: action.freqMap,
        failedRows: [],
        failedRowsDownloaded: false,
        serverSummary: null,
        step: 3,
      };
    }
    case 'EDIT_CELL': {
      const { index, field, value } = action;
      const updatedValue = field === 'code' ? value.toUpperCase() : value;
      const oldRow = state.editableRows[index];
      if (!oldRow) return state;

      const updatedEditableRows = [...state.editableRows];
      const updatedRow: EditableRow = {
        ...oldRow,
        [field]: updatedValue,
      };
      if (
        (field === 'plusOneFirstName' || field === 'plusOneLastName') &&
        Array.isArray(oldRow.extraFields?.plusOneNames) &&
        oldRow.extraFields.plusOneNames.length > 0
      ) {
        const updatedPrimaryCompanion = combineFirstAndLastName(
          updatedRow.plusOneFirstName,
          updatedRow.plusOneLastName
        );
        const restCompanions = oldRow.extraFields.plusOneNames.slice(1);
        const nextCompanions = updatedPrimaryCompanion
          ? [updatedPrimaryCompanion, ...restCompanions]
          : restCompanions;
        const nextExtra = { ...oldRow.extraFields };
        if (nextCompanions.length > 0) {
          nextExtra.plusOneNames = nextCompanions;
        } else {
          delete nextExtra.plusOneNames;
        }
        updatedRow.extraFields = nextExtra;
      }
      updatedEditableRows[index] = updatedRow;

      const mapping: ColumnMappingOptions = {
        ...EDITABLE_MAPPING,
        extraCols: state.selectedExtraCols,
      };

      const nextValidated = [...state.validatedRows];
      let nextFreqMap = state.codeFrequencyMap;

      if (field !== 'code') {
        if (nextValidated.length === updatedEditableRows.length) {
          nextValidated[index] = validateEditableWizardRow(
            updatedRow,
            index,
            mapping,
            state.codeFrequencyMap,
            existingDbSet
          );
        }
      } else {
        const oldCode = (oldRow.code || '').trim().toUpperCase();
        const newCode = (value || '').trim().toUpperCase();

        if (oldCode !== newCode) {
          nextFreqMap = new Map(state.codeFrequencyMap);
          if (oldCode) {
            const count = nextFreqMap.get(oldCode) || 0;
            if (count <= 1) nextFreqMap.delete(oldCode);
            else nextFreqMap.set(oldCode, count - 1);
          }
          if (newCode) {
            nextFreqMap.set(newCode, (nextFreqMap.get(newCode) || 0) + 1);
          }

          if (nextValidated.length === updatedEditableRows.length) {
            for (let i = 0; i < updatedEditableRows.length; i++) {
              const rCode = i === index ? newCode : (updatedEditableRows[i].code || '').trim().toUpperCase();
              if (i === index || rCode === oldCode || rCode === newCode) {
                const rowToVal = i === index ? updatedRow : updatedEditableRows[i];
                nextValidated[i] = validateEditableWizardRow(
                  rowToVal,
                  i,
                  mapping,
                  nextFreqMap,
                  existingDbSet
                );
              }
            }
          }
        }
      }

      return {
        ...state,
        editableRows: updatedEditableRows,
        validatedRows: nextValidated,
        codeFrequencyMap: nextFreqMap,
        serverSummary: null,
        validationSeq: state.validationSeq + 1,
      };
    }
    case 'EDIT_EXTRA_FIELD': {
      const { index, key, value } = action;
      const oldRow = state.editableRows[index];
      if (!oldRow) return state;

      const updatedEditableRows = [...state.editableRows];
      const updatedRow = {
        ...oldRow,
        extraFields: { ...oldRow.extraFields, [key]: value },
      };
      updatedEditableRows[index] = updatedRow;

      const mapping: ColumnMappingOptions = {
        ...EDITABLE_MAPPING,
        extraCols: state.selectedExtraCols,
      };

      const nextValidated = [...state.validatedRows];
      if (nextValidated.length === updatedEditableRows.length) {
        nextValidated[index] = validateEditableWizardRow(
          updatedRow,
          index,
          mapping,
          state.codeFrequencyMap,
          existingDbSet
        );
      }

      return {
        ...state,
        editableRows: updatedEditableRows,
        validatedRows: nextValidated,
        serverSummary: null,
        validationSeq: state.validationSeq + 1,
      };
    }
    case 'DELETE_ROW': {
      const { index } = action;
      const deletedRow = state.editableRows[index];
      if (!deletedRow) return state;
      const deletedCode = (deletedRow.code || '').trim().toUpperCase();

      const remainingEditable = state.editableRows.filter((_, i) => i !== index);

      let nextFreqMap = state.codeFrequencyMap;
      if (deletedCode) {
        nextFreqMap = new Map(state.codeFrequencyMap);
        const count = nextFreqMap.get(deletedCode) || 0;
        if (count <= 1) nextFreqMap.delete(deletedCode);
        else nextFreqMap.set(deletedCode, count - 1);
      }

      const mapping: ColumnMappingOptions = {
        ...EDITABLE_MAPPING,
        extraCols: state.selectedExtraCols,
      };

      const remainingValidated = state.validatedRows.filter((_, i) => i !== index);
      const nextValidated = remainingValidated.map((row, i) => {
        const rCode = (remainingEditable[i].code || '').trim().toUpperCase();
        if (rCode === deletedCode) {
          return validateEditableWizardRow(
            remainingEditable[i],
            i,
            mapping,
            nextFreqMap,
            existingDbSet
          );
        }
        return { ...row, rowIndex: i + 1 };
      });

      return {
        ...state,
        editableRows: remainingEditable,
        validatedRows: nextValidated,
        codeFrequencyMap: nextFreqMap,
        serverSummary: null,
        validationSeq: state.validationSeq + 1,
      };
    }
    case 'SET_STATUS_FILTER': {
      return {
        ...state,
        statusFilter: action.filter,
      };
    }
    case 'VALIDATION_START': {
      return {
        ...state,
        isValidating: true,
        validationSeq: action.seq,
      };
    }
    case 'VALIDATION_SUCCESS': {
      if (action.seq !== state.validationSeq) {
        return state;
      }
      return {
        ...state,
        serverSummary: action.summary,
        validatedRows: action.rows,
        isValidating: false,
      };
    }
    case 'VALIDATION_LOCAL': {
      if (action.seq !== state.validationSeq) {
        return state;
      }
      return {
        ...state,
        serverSummary: null,
        validatedRows: action.rows,
        codeFrequencyMap: action.freqMap,
        isValidating: false,
      };
    }
    case 'VALIDATION_ABORT': {
      return {
        ...state,
        isValidating: false,
      };
    }
    case 'COMMIT_START': {
      return {
        ...state,
        isSubmitting: true,
      };
    }
    case 'COMMIT_SUCCESS': {
      return {
        ...state,
        isSubmitting: false,
        importSummary: action.summary,
        failedRows: action.failedRows,
        failedRowsDownloaded: false,
        step: 4,
      };
    }
    case 'COMMIT_FAILURE': {
      return {
        ...state,
        isSubmitting: false,
      };
    }
    case 'MARK_FAILED_ROWS_DOWNLOADED': {
      return {
        ...state,
        failedRowsDownloaded: true,
      };
    }
    case 'RESET_MODAL': {
      return {
        ...initialWizardState,
      };
    }
    default:
      return state;
  }
}
