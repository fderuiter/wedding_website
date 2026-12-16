'use client';

import { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import Dropzone from '@/components/Dropzone';
import { Dialog, useDirtyConfirmClose } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { FormGroup, Label } from '@/components/ui/forms';
import { useStickyOffset } from '@/components/ui/useStickyOffset';
import { useToast } from '@/components/ui/ToastProvider';
import {
  parseCsvContent,
  generateSampleCsvTemplate,
  combineFirstAndLastName,
  consolidateHouseholdCsvRows,
  generateFailedRowsCsv,
  parsePlusOneNameCell,
  MAX_CSV_FILE_SIZE,
  type FailedCsvExportRow,
} from '@/utils/csv';
import type { DryRunValidationResponse } from '@/features/registry';
import {
  sanitizeGuestPhoneInput,
  type InvitationCollisionStrategy,
} from '@/utils/invitationValidation';
import { withBasePath } from '@/lib/basePath';
import { EditableTableRow } from './csv-import/EditableTableRow';
import {
  DRAFT_STORAGE_KEY,
  RAW_ROWS_STORAGE_KEY,
  DRAFT_SAVE_DEBOUNCE_MS,
  STEP_3_PAGE_SIZE,
  STEP_2_COLUMN_DESCRIPTORS,
  computeFullValidation,
  buildBatchImportPayload,
  initialWizardState,
  computeWizardSummary,
  initWizardState,
  wizardReducer,
  type EditableRow,
  type CsvImportDraftPayload,
  type CsvColumnMappingField,
  type ExtendedParsedCsvRow,
  type EditableField,
  type WizardState,
  type WizardAction,
} from './csv-import/wizardState';

interface CsvImportWizardModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImportComplete: () => void;
  existingCodes?: (string | undefined | null)[];
}

export function CsvImportWizardModal({
  isOpen,
  onClose,
  onImportComplete,
  existingCodes = [],
}: CsvImportWizardModalProps) {
  const { addToast } = useToast();

  const existingDbSet = useMemo(
    () =>
      new Set(
        (existingCodes || [])
          .filter((c): c is string => typeof c === 'string' && Boolean(c.trim()))
          .map((c) => c.trim().toUpperCase())
      ),
    [existingCodes]
  );

  const existingDbSetRef = useRef(existingDbSet);

  const [state, setState] = useState<WizardState>(() =>
    initWizardState(initialWizardState, existingDbSet)
  );
  const [currentPage, setCurrentPage] = useState(1);
  const [isParsingFile, setIsParsingFile] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const stateRef = useRef(state);

  useEffect(() => {
    existingDbSetRef.current = existingDbSet;
  }, [existingDbSet]);

  const dispatch = useCallback((action: WizardAction) => {
    const nextState = wizardReducer(stateRef.current, action, existingDbSetRef.current);
    if (nextState !== stateRef.current) {
      stateRef.current = nextState;
      setState(nextState);
    }
  }, []);

  const {
    step,
    fileName,
    csvHeaders,
    rawRows,
    guestNameCol,
    guestFirstNameCol,
    guestLastNameCol,
    codeCol,
    emailCol,
    phoneCol,
    addressLine1Col,
    addressLine2Col,
    cityCol,
    stateCol,
    zipCodeCol,
    countryCol,
    dietaryNotesCol,
    plusOneCol,
    plusOneNameCol,
    plusOneFirstNameCol,
    plusOneLastNameCol,
    householdNameCol,
    partyGroupCol,
    partyTagsCol,
    selectedExtraCols,
    groupByHousehold,
    collisionStrategy,
    editableRows,
    failedRows,
    failedRowsDownloaded,
    isValidating,
    serverSummary,
    validatedRows,
    statusFilter,
    isSubmitting,
    importSummary,
  } = state;

  const previewTableHeadRef = useStickyOffset<HTMLTableSectionElement>({
    edge: 'top',
    scope: 'scroll-region',
    enabled: isOpen && step === 3,
  });

  const draftSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingDraftRef = useRef<WizardState | null>(null);
  const lastPersistedStepRef = useRef<number>(step);

  const writeDraftToStorage = useCallback((s: WizardState) => {
    if (typeof window === 'undefined') return;
    try {
      if (
        s.step === 1 &&
        !s.fileName &&
        s.rawRows.length === 0 &&
        s.editableRows.length === 0 &&
        s.failedRows.length === 0 &&
        !s.importSummary
      ) {
        window.sessionStorage.removeItem(DRAFT_STORAGE_KEY);
        window.sessionStorage.removeItem(RAW_ROWS_STORAGE_KEY);
        return;
      }
      // Column mapping fields store CSV header names (not guest values); derive them from descriptors
      const columnMappings = Object.fromEntries(
        STEP_2_COLUMN_DESCRIPTORS.map(({ field }) => [field, s[field]])
      ) as Pick<CsvImportDraftPayload, CsvColumnMappingField>;
      const persisted: CsvImportDraftPayload = {
        step: s.step,
        fileName: s.fileName,
        csvHeaders: s.csvHeaders,
        ...columnMappings,
        selectedExtraCols: s.selectedExtraCols,
        groupByHousehold: s.groupByHousehold,
        collisionStrategy: s.collisionStrategy,
        editableRows: s.editableRows,
        failedRows: s.failedRows,
        failedRowsDownloaded: s.failedRowsDownloaded,
        importSummary: s.importSummary,
      };
      window.sessionStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(persisted));
    } catch (err) {
      console.warn(`Failed to write key "${DRAFT_STORAGE_KEY}" to sessionStorage:`, err);
    }
  }, []);

  const flushPendingDraftSave = useCallback(() => {
    if (draftSaveTimerRef.current) {
      clearTimeout(draftSaveTimerRef.current);
      draftSaveTimerRef.current = null;
    }
    if (pendingDraftRef.current) {
      const pending = pendingDraftRef.current;
      pendingDraftRef.current = null;
      writeDraftToStorage(pending);
    }
  }, [writeDraftToStorage]);

  // Persist rawRows separately so Step 3 edits do not re-serialize raw CSV data
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      if (rawRows.length === 0) {
        window.sessionStorage.removeItem(RAW_ROWS_STORAGE_KEY);
      } else {
        window.sessionStorage.setItem(RAW_ROWS_STORAGE_KEY, JSON.stringify(rawRows));
      }
    } catch (err) {
      console.warn(`Failed to write key "${RAW_ROWS_STORAGE_KEY}" to sessionStorage:`, err);
    }
  }, [rawRows]);

  // Sync compact draft state to sessionStorage (debounced during Step 3 edits)
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const isStep3Edit = step === 3 && lastPersistedStepRef.current === 3;
    lastPersistedStepRef.current = step;

    if (draftSaveTimerRef.current) {
      clearTimeout(draftSaveTimerRef.current);
      draftSaveTimerRef.current = null;
    }

    if (isStep3Edit) {
      pendingDraftRef.current = stateRef.current;
      draftSaveTimerRef.current = setTimeout(() => {
        draftSaveTimerRef.current = null;
        const latest = pendingDraftRef.current;
        pendingDraftRef.current = null;
        if (latest) {
          writeDraftToStorage(latest);
        }
      }, DRAFT_SAVE_DEBOUNCE_MS);
    } else {
      pendingDraftRef.current = null;
      writeDraftToStorage(stateRef.current);
    }
  }, [
    step,
    fileName,
    csvHeaders,
    rawRows.length,
    guestNameCol,
    guestFirstNameCol,
    guestLastNameCol,
    codeCol,
    emailCol,
    phoneCol,
    addressLine1Col,
    addressLine2Col,
    cityCol,
    stateCol,
    zipCodeCol,
    countryCol,
    dietaryNotesCol,
    plusOneCol,
    plusOneNameCol,
    plusOneFirstNameCol,
    plusOneLastNameCol,
    householdNameCol,
    partyGroupCol,
    partyTagsCol,
    selectedExtraCols,
    groupByHousehold,
    collisionStrategy,
    editableRows,
    failedRows,
    failedRowsDownloaded,
    importSummary,
    writeDraftToStorage,
  ]);

  // Flush any pending debounced draft save on unmount
  useEffect(() => {
    return () => {
      flushPendingDraftSave();
    };
  }, [flushPendingDraftSave]);

  const setStep = (s: 1 | 2 | 3 | 4) => {
    if (s !== stateRef.current.step) {
      flushPendingDraftSave();
    }
    if (s === 1) {
      setUploadError(null);
    }
    dispatch({ type: 'SET_STEP', step: s });
  };
  const setCollisionStrategy = (strategy: 'skip' | 'update' | 'reject') =>
    dispatch({ type: 'SET_COLLISION_STRATEGY', strategy });
  const setStatusFilter = (filter: 'all' | 'valid' | 'invalid' | 'duplicate' | 'update' | 'skip') => {
    setCurrentPage(1);
    dispatch({ type: 'SET_STATUS_FILTER', filter });
  };
  const toggleExtraCol = (header: string) => dispatch({ type: 'TOGGLE_EXTRA_COL', header });

  const handleDownloadSample = () => {
    const sampleCsv = generateSampleCsvTemplate();
    const blob = new Blob([sampleCsv], { type: 'text/csv;charset=utf-8;' });
    if (typeof window !== 'undefined' && typeof window.URL?.createObjectURL === 'function') {
      let url: string | null = null;
      try {
        url = window.URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.setAttribute('download', 'guest_list_template.csv');
        link.setAttribute('aria-label', 'Download Sample CSV Template');
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
      } finally {
        if (url && typeof window.URL?.revokeObjectURL === 'function') {
          try {
            window.URL.revokeObjectURL(url);
          } catch {
            // Ignore object URL revocation errors in test runners
          }
        }
      }
    }
  };

  const validateCsvFile = (file: File): string | null => {
    if (file.size > MAX_CSV_FILE_SIZE) {
      return 'File size exceeds 5 MB limit. Please select a smaller file.';
    }

    const isCsvExt = file.name.toLowerCase().endsWith('.csv');
    const isCsvMime = file.type === 'text/csv';
    if (!isCsvExt && !isCsvMime) {
      return 'Please upload a valid CSV (.csv) file.';
    }

    return null;
  };

  const handleUploadError = (message: string) => {
    setUploadError(message);
    addToast(message, 'error');
  };

  const processCsvFile = (file: File) => {
    setUploadError(null);
    setIsParsingFile(true);

    const reader = new FileReader();
    reader.onload = (evt) => {
      try {
        const text = evt.target?.result as string;
        if (!text) {
          const message = 'Selected file is empty.';
          setUploadError(message);
          addToast(message, 'error');
          return;
        }

        const parsed = parseCsvContent(text);
        if (parsed.headers.length === 0 || parsed.rows.length === 0) {
          const message = 'No valid CSV rows or headers found in file.';
          setUploadError(message);
          addToast(message, 'error');
          return;
        }

        setUploadError(null);
        setCurrentPage(1);
        dispatch({
          type: 'FILE_UPLOADED',
          fileName: file.name,
          headers: parsed.headers,
          rawRows: parsed.rows,
          suggestedGuestNameCol: parsed.suggestedGuestNameCol,
          suggestedGuestFirstNameCol: parsed.suggestedGuestFirstNameCol || parsed.guestFirstNameCol || '',
          suggestedGuestLastNameCol: parsed.suggestedGuestLastNameCol || parsed.guestLastNameCol || '',
          guestFirstNameCol: parsed.suggestedGuestFirstNameCol || parsed.guestFirstNameCol || '',
          guestLastNameCol: parsed.suggestedGuestLastNameCol || parsed.guestLastNameCol || '',
          suggestedCodeCol: parsed.suggestedCodeCol,
          suggestedEmailCol: parsed.suggestedEmailCol || '',
          suggestedPhoneCol: parsed.suggestedPhoneCol || '',
          suggestedAddressLine1Col: parsed.suggestedAddressLine1Col || '',
          suggestedAddressLine2Col: parsed.suggestedAddressLine2Col || '',
          suggestedCityCol: parsed.suggestedCityCol || '',
          suggestedStateCol: parsed.suggestedStateCol || '',
          suggestedZipCodeCol: parsed.suggestedZipCodeCol || '',
          suggestedCountryCol: parsed.suggestedCountryCol || '',
          suggestedDietaryNotesCol: parsed.suggestedDietaryNotesCol || '',
          suggestedPlusOneCol: parsed.suggestedPlusOneCol || '',
          suggestedPlusOneNameCol: parsed.suggestedPlusOneNameCol || '',
          suggestedPlusOneFirstNameCol: parsed.suggestedPlusOneFirstNameCol || '',
          suggestedPlusOneLastNameCol: parsed.suggestedPlusOneLastNameCol || '',
          suggestedHouseholdNameCol: parsed.suggestedHouseholdNameCol || '',
          suggestedPartyGroupCol: parsed.suggestedPartyGroupCol || '',
          suggestedPartyTagsCol: parsed.suggestedPartyTagsCol || '',
          selectedExtraCols: [],
        });
      } catch {
        const message = 'Failed to parse the selected CSV file. Please check its format and try again.';
        setUploadError(message);
        addToast(message, 'error');
      } finally {
        setIsParsingFile(false);
      }
    };

    reader.onerror = () => {
      const message = 'Failed to read the selected CSV file. Please try again.';
      setIsParsingFile(false);
      setUploadError(message);
      addToast(message, 'error');
    };

    reader.readAsText(file, 'UTF-8');
  };

  const handleConfirmMapping = () => {
    if (!guestNameCol && !guestFirstNameCol && !guestLastNameCol) {
      addToast('Please select a column for Guest Name.', 'error');
      return;
    }

    const initialMapped: EditableRow[] = rawRows.map((r) => {
      const extraFields: Record<string, string | string[]> = {};
      selectedExtraCols.forEach((col) => {
        if (r[col] !== undefined && r[col].trim() !== '') {
          extraFields[col] = r[col].trim();
        }
      });

      let guestName = '';
      if (guestNameCol) {
        guestName = (r[guestNameCol] || '').trim();
      } else if (guestFirstNameCol || guestLastNameCol) {
        guestName = combineFirstAndLastName(
          guestFirstNameCol ? r[guestFirstNameCol] : '',
          guestLastNameCol ? r[guestLastNameCol] : ''
        );
      }

      let plusOneFirstName = plusOneFirstNameCol ? (r[plusOneFirstNameCol] || '').trim() : '';
      let plusOneLastName = plusOneLastNameCol ? (r[plusOneLastNameCol] || '').trim() : '';
      if (plusOneNameCol && r[plusOneNameCol]) {
        const parsedCompanion = parsePlusOneNameCell(r[plusOneNameCol]);
        if (!plusOneFirstName && !plusOneLastName) {
          plusOneFirstName = parsedCompanion.firstName;
          plusOneLastName = parsedCompanion.lastName;
        }
        if (parsedCompanion.plusOneNames && parsedCompanion.plusOneNames.length > 0) {
          extraFields.plusOneNames = parsedCompanion.plusOneNames;
        }
      }

      return {
        guestName,
        code: codeCol ? (r[codeCol] || '').trim().toUpperCase() : '',
        email: emailCol ? (r[emailCol] || '').trim() : '',
        phone: phoneCol ? sanitizeGuestPhoneInput(r[phoneCol]) : '',
        addressLine1: addressLine1Col ? (r[addressLine1Col] || '').trim() : '',
        addressLine2: addressLine2Col ? (r[addressLine2Col] || '').trim() : '',
        city: cityCol ? (r[cityCol] || '').trim() : '',
        state: stateCol ? (r[stateCol] || '').trim() : '',
        zipCode: zipCodeCol ? (r[zipCodeCol] || '').trim() : '',
        country: countryCol ? (r[countryCol] || '').trim() : '',
        dietaryNotes: dietaryNotesCol ? (r[dietaryNotesCol] || '').trim() : '',
        plusOneAllocations: plusOneCol ? (r[plusOneCol] || '').trim() : '',
        plusOneFirstName,
        plusOneLastName,
        householdName: householdNameCol ? (r[householdNameCol] || '').trim() : '',
        partyGroup: partyGroupCol ? (r[partyGroupCol] || '').trim() : '',
        partyTags: partyTagsCol ? (r[partyTagsCol] || '').trim() : '',
        extraFields,
      };
    });

    const activeGroupByField: 'householdName' | null = householdNameCol
      ? 'householdName'
      : null;

    const mappedRows =
      groupByHousehold && activeGroupByField
        ? consolidateHouseholdCsvRows(initialMapped, {
          groupBy: activeGroupByField,
          rawFirstNames: guestFirstNameCol
            ? rawRows.map((r) => (r[guestFirstNameCol] || '').trim())
            : undefined,
          rawLastNames: guestLastNameCol
            ? rawRows.map((r) => (r[guestLastNameCol] || '').trim())
            : undefined,
        })
        : initialMapped;

    const { parsed, freqMap } = computeFullValidation(
      mappedRows,
      selectedExtraCols,
      existingDbSetRef.current
    );

    setCurrentPage(1);
    dispatch({
      type: 'CONFIRM_MAPPING',
      editableRows: mappedRows,
      validatedRows: parsed,
      freqMap,
    });
  };

  const abortControllerRef = useRef<AbortController | null>(null);
  const pendingValidationTimerRef = useRef<NodeJS.Timeout | null>(null);
  const inFlightValidationRef = useRef<Promise<void> | null>(null);
  const prevStepRef = useRef<number | null>(null);
  const prevStrategyRef = useRef<'skip' | 'update' | 'reject' | null>(null);

  const runDryRunValidation = useCallback(
    async (rows: EditableRow[], strategy: 'skip' | 'update' | 'reject') => {
      if (rows.length === 0) {
        dispatch({ type: 'VALIDATION_LOCAL', seq: stateRef.current.validationSeq, rows: [], freqMap: new Map() });
        return;
      }

      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }

      const controller = new AbortController();
      abortControllerRef.current = controller;

      const seq = stateRef.current.validationSeq + 1;
      dispatch({ type: 'VALIDATION_START', seq });

      try {
        const payload = buildBatchImportPayload(rows, strategy);

        const res = await fetch(withBasePath('/api/admin/invitation-codes/validate'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });

        if (controller.signal.aborted) {
          dispatch({ type: 'VALIDATION_ABORT', seq });
          return;
        }

        if (res.ok) {
          const data: DryRunValidationResponse = await res.json();
          if (controller.signal.aborted) {
            dispatch({ type: 'VALIDATION_ABORT', seq });
            return;
          }

          if (data && data.success && data.summary && data.rows) {
            dispatch({
              type: 'VALIDATION_SUCCESS',
              seq,
              summary: data.summary,
              rows: data.rows as ExtendedParsedCsvRow[],
            });
            return;
          }
        }
      } catch (err: unknown) {
        const isAbortError =
          typeof err === 'object' &&
          err !== null &&
          'name' in err &&
          (err as { name?: unknown }).name === 'AbortError';
        if (controller.signal.aborted || isAbortError) {
          dispatch({ type: 'VALIDATION_ABORT', seq });
          return;
        }
        // Fallback to local computation if fetch is unhandled / unreachable
      }

      if (controller.signal.aborted) {
        dispatch({ type: 'VALIDATION_ABORT', seq });
        return;
      }

      const { parsed, freqMap } = computeFullValidation(
        rows,
        stateRef.current.selectedExtraCols,
        existingDbSetRef.current
      );
      dispatch({
        type: 'VALIDATION_LOCAL',
        seq,
        rows: parsed,
        freqMap,
      });
    },
    [dispatch]
  );

  const executeValidation = useCallback(
    (rows: EditableRow[], strategy: 'skip' | 'update' | 'reject') => {
      const promise = runDryRunValidation(rows, strategy);
      inFlightValidationRef.current = promise;
      promise.finally(() => {
        if (inFlightValidationRef.current === promise) {
          inFlightValidationRef.current = null;
        }
      });
      return promise;
    },
    [runDryRunValidation]
  );

  useEffect(() => {
    if (step === 3 && editableRows.length > 0) {
      const isInitialStep3 = prevStepRef.current !== 3;
      const isStrategyChanged = prevStrategyRef.current !== collisionStrategy;

      prevStepRef.current = step;
      prevStrategyRef.current = collisionStrategy;

      if (pendingValidationTimerRef.current) {
        clearTimeout(pendingValidationTimerRef.current);
        pendingValidationTimerRef.current = null;
      }

      if (isInitialStep3 || isStrategyChanged) {
        executeValidation(editableRows, collisionStrategy);
      } else {
        pendingValidationTimerRef.current = setTimeout(() => {
          pendingValidationTimerRef.current = null;
          executeValidation(editableRows, collisionStrategy);
        }, 400);
      }
    } else if (step !== 3) {
      if (pendingValidationTimerRef.current) {
        clearTimeout(pendingValidationTimerRef.current);
        pendingValidationTimerRef.current = null;
      }
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
      prevStepRef.current = step;
      prevStrategyRef.current = collisionStrategy;
      dispatch({ type: 'VALIDATION_ABORT' });
    }

    return () => {
      if (pendingValidationTimerRef.current) {
        clearTimeout(pendingValidationTimerRef.current);
        pendingValidationTimerRef.current = null;
      }
    };
  }, [step, editableRows, collisionStrategy, executeValidation, dispatch]);

  useEffect(() => {
    return () => {
      if (pendingValidationTimerRef.current) {
        clearTimeout(pendingValidationTimerRef.current);
        pendingValidationTimerRef.current = null;
      }
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
    };
  }, []);

  const flushPendingValidation = useCallback(async () => {
    if (pendingValidationTimerRef.current) {
      clearTimeout(pendingValidationTimerRef.current);
      pendingValidationTimerRef.current = null;
      const promise = executeValidation(stateRef.current.editableRows, stateRef.current.collisionStrategy);
      await promise;
    } else if (inFlightValidationRef.current) {
      await inFlightValidationRef.current;
    }
  }, [executeValidation]);

  const summary = useMemo(() => {
    return computeWizardSummary(serverSummary, editableRows, validatedRows, collisionStrategy);
  }, [serverSummary, editableRows, validatedRows, collisionStrategy]);

  const hasRejectCollision = useMemo(
    () =>
      collisionStrategy === 'reject' &&
      validatedRows.some((r) => r.actionOutcome === 'reject'),
    [collisionStrategy, validatedRows]
  );

  const currentFailedRows = useMemo<FailedCsvExportRow[]>(() => {
    const collected: FailedCsvExportRow[] = [];
    for (let i = 0; i < validatedRows.length; i++) {
      const vRow = validatedRows[i];
      const eRow = editableRows[i];
      if (vRow && eRow && !vRow.isValid) {
        collected.push({
          row: eRow,
          errors: vRow.errors && vRow.errors.length > 0 ? vRow.errors : ['Invalid row'],
        });
      }
    }
    return collected;
  }, [validatedRows, editableRows]);

  const handleDownloadFailedRows = useCallback(
    (rowsToExport: FailedCsvExportRow[]) => {
      if (rowsToExport.length === 0) return;
      const csvText = generateFailedRowsCsv(rowsToExport, selectedExtraCols);
      const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
      if (typeof window !== 'undefined' && typeof window.URL?.createObjectURL === 'function') {
        let url: string | null = null;
        try {
          url = window.URL.createObjectURL(blob);
          const link = document.createElement('a');
          link.href = url;
          link.setAttribute('download', 'rows_to_fix.csv');
          link.setAttribute('aria-label', 'Download Rows to Fix');
          document.body.appendChild(link);
          link.click();
          document.body.removeChild(link);
        } finally {
          if (url && typeof window.URL?.revokeObjectURL === 'function') {
            try {
              window.URL.revokeObjectURL(url);
            } catch {
              // Ignore object URL revocation errors in test runners
            }
          }
        }
      }
      if (stateRef.current.step === 4) {
        dispatch({ type: 'MARK_FAILED_ROWS_DOWNLOADED' });
      }
    },
    [selectedExtraCols, dispatch]
  );

  const filteredRows = useMemo(() => {
    if (statusFilter === 'valid') {
      return validatedRows.filter((r) => r.isValid);
    }
    if (statusFilter === 'invalid') {
      return validatedRows.filter((r) => !r.isValid);
    }
    if (statusFilter === 'duplicate') {
      return validatedRows.filter(
        (r) =>
          r.isDuplicate ||
          r.existingGuestName ||
          r.warnings?.some((w) => w.includes('already exists') || w.includes('Duplicate')) ||
          r.errors?.some((e) => e.includes('Duplicate'))
      );
    }
    if (statusFilter === 'update') {
      return validatedRows.filter(
        (r) => r.actionOutcome === 'update' || r.warnings?.some((w) => w.includes('Will be updated'))
      );
    }
    if (statusFilter === 'skip') {
      return validatedRows.filter(
        (r) => r.actionOutcome === 'skip' || r.warnings?.some((w) => w.includes('Will be skipped'))
      );
    }
    return validatedRows;
  }, [validatedRows, statusFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / STEP_3_PAGE_SIZE));
  const effectivePage = Math.min(currentPage, totalPages);
  const pageStartIndex = (effectivePage - 1) * STEP_3_PAGE_SIZE;
  const pageEndIndex = Math.min(pageStartIndex + STEP_3_PAGE_SIZE, filteredRows.length);
  const paginatedRows = useMemo(
    () => filteredRows.slice(pageStartIndex, pageStartIndex + STEP_3_PAGE_SIZE),
    [filteredRows, pageStartIndex]
  );

  const handleCellEdit = useCallback((
    index: number,
    field: EditableField,
    value: string
  ) => {
    dispatch({ type: 'EDIT_CELL', index, field, value });
  }, [dispatch]);

  const handleExtraFieldEdit = useCallback((index: number, key: string, value: string) => {
    dispatch({ type: 'EDIT_EXTRA_FIELD', index, key, value });
  }, [dispatch]);

  const handleDeleteRow = useCallback((index: number) => {
    dispatch({ type: 'DELETE_ROW', index });
  }, [dispatch]);

  const handleCommitBatch = async () => {
    flushPendingDraftSave();

    if (stateRef.current.editableRows.length === 0) {
      addToast('No records to import.', 'error');
      return;
    }

    await flushPendingValidation();

    const latest = stateRef.current;

    if (latest.isValidating) {
      addToast('Validation in progress. Please wait.', 'error');
      return;
    }

    const latestHasRejectCollision =
      latest.collisionStrategy === 'reject' &&
      latest.validatedRows.some((r) => r.actionOutcome === 'reject');

    if (latestHasRejectCollision) {
      addToast(
        'Duplicate invitation codes detected while "Reject Batch on Duplicate" is selected.',
        'error'
      );
      return;
    }

    const validEditableRows: EditableRow[] = [];
    const skippedFailedRows: FailedCsvExportRow[] = [];

    const rowsForEvaluation =
      latest.validatedRows.length === latest.editableRows.length
        ? latest.validatedRows
        : computeFullValidation(
          latest.editableRows,
          latest.selectedExtraCols,
          existingDbSetRef.current
        ).parsed;

    for (let i = 0; i < latest.editableRows.length; i++) {
      const vRow = rowsForEvaluation[i];
      const eRow = latest.editableRows[i];
      if (vRow && vRow.isValid) {
        validEditableRows.push(eRow);
      } else if (eRow) {
        skippedFailedRows.push({
          row: eRow,
          errors: vRow?.errors && vRow.errors.length > 0 ? vRow.errors : ['Invalid row'],
        });
      }
    }

    if (validEditableRows.length === 0) {
      addToast('Please fix or remove invalid rows before submitting.', 'error');
      return;
    }

    dispatch({ type: 'COMMIT_START' });
    try {
      const payload = buildBatchImportPayload(validEditableRows, latest.collisionStrategy);

      const res = await fetch(withBasePath('/api/admin/invitation-codes/batch'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Batch import failed.');
      }

      dispatch({
        type: 'COMMIT_SUCCESS',
        summary: {
          total: data.count || validEditableRows.length,
          imported: data.imported || 0,
          skipped: data.skipped || 0,
          updated: data.updated || 0,
          invalidSkipped: skippedFailedRows.length,
        },
        failedRows: skippedFailedRows,
      });
      addToast('Batch CSV import completed successfully.', 'success');
      onImportComplete();
    } catch (err: unknown) {
      const message =
        err instanceof Error && err.message
          ? err.message
          : typeof err === 'object' &&
              err !== null &&
              'message' in err &&
              typeof (err as { message?: unknown }).message === 'string' &&
              (err as { message: string }).message
            ? (err as { message: string }).message
            : '';
      dispatch({ type: 'COMMIT_FAILURE', error: message });
      addToast(message || 'Failed to execute batch import.', 'error');
    }
  };

  const handleResetModal = useCallback(() => {
    if (draftSaveTimerRef.current) {
      clearTimeout(draftSaveTimerRef.current);
      draftSaveTimerRef.current = null;
    }
    pendingDraftRef.current = null;
    if (typeof window !== 'undefined') {
      try {
        window.sessionStorage.removeItem(DRAFT_STORAGE_KEY);
        window.sessionStorage.removeItem(RAW_ROWS_STORAGE_KEY);
      } catch (err) {
        console.warn('Failed to clear sessionStorage:', err);
      }
    }
    setCurrentPage(1);
    setIsParsingFile(false);
    setUploadError(null);
    dispatch({ type: 'RESET_MODAL' });
    onClose();
  }, [dispatch, onClose]);

  const isDirty =
    step === 2 ||
    step === 3 ||
    (step === 4 && failedRows.length > 0 && !failedRowsDownloaded);

  const handleRequestClose = useDirtyConfirmClose(isDirty, handleResetModal);

  // Get unmapped headers for custom field checkbox selection
  const mappedStandardHeaders = useMemo(() => {
    return new Set(
      [
        guestNameCol,
        guestFirstNameCol,
        guestLastNameCol,
        codeCol,
        emailCol,
        phoneCol,
        addressLine1Col,
        addressLine2Col,
        cityCol,
        stateCol,
        zipCodeCol,
        countryCol,
        dietaryNotesCol,
        plusOneCol,
        plusOneNameCol,
        plusOneFirstNameCol,
        plusOneLastNameCol,
        householdNameCol,
        partyGroupCol,
        partyTagsCol,
      ].filter(Boolean)
    );
  }, [
    guestNameCol,
    guestFirstNameCol,
    guestLastNameCol,
    codeCol,
    emailCol,
    phoneCol,
    addressLine1Col,
    addressLine2Col,
    cityCol,
    stateCol,
    zipCodeCol,
    countryCol,
    dietaryNotesCol,
    plusOneCol,
    plusOneNameCol,
    plusOneFirstNameCol,
    plusOneLastNameCol,
    householdNameCol,
    partyGroupCol,
    partyTagsCol,
  ]);

  const availableCustomHeaders = useMemo(() => {
    return csvHeaders.filter((h) => !mappedStandardHeaders.has(h));
  }, [csvHeaders, mappedStandardHeaders]);

  return (
    <Dialog
      isOpen={isOpen}
      onClose={handleResetModal}
      isDirty={isDirty}
      title={
        <div className="flex items-center justify-between">
          <span className="font-extrabold text-xl text-primary">Import Guest Invitation Codes</span>
          <span
            role="status"
            aria-live="polite"
            aria-atomic="true"
            className="text-xs font-semibold px-2.5 py-1 bg-gray-100 dark:bg-zinc-800 rounded-full text-gray-600 dark:text-zinc-300"
          >
            Step {step} of 4
          </span>
        </div>
      }
      className="max-w-4xl"
    >
      <div className="space-y-6 pr-1">
        {/* Step Indicator */}
        <nav aria-label="Import progress">
          <ol className="flex justify-between items-center text-xs font-semibold border-b pb-3 text-gray-500 dark:text-zinc-400 border-gray-200 dark:border-zinc-800">
            <li className="flex flex-1 items-center">
              <span
                aria-current={step === 1 ? 'step' : undefined}
                className={step >= 1 ? 'text-primary font-bold' : 'text-gray-500 dark:text-zinc-400'}
              >
                1. Upload File
              </span>
              <span aria-hidden="true" className="mx-auto">
                &rarr;
              </span>
            </li>
            <li className="flex flex-1 items-center">
              <span
                aria-current={step === 2 ? 'step' : undefined}
                className={step >= 2 ? 'text-primary font-bold' : 'text-gray-500 dark:text-zinc-400'}
              >
                2. Map Columns
              </span>
              <span aria-hidden="true" className="mx-auto">
                &rarr;
              </span>
            </li>
            <li className="flex flex-1 items-center">
              <span
                aria-current={step === 3 ? 'step' : undefined}
                className={step >= 3 ? 'text-primary font-bold' : 'text-gray-500 dark:text-zinc-400'}
              >
                3. Review & Validate
              </span>
              <span aria-hidden="true" className="mx-auto">
                &rarr;
              </span>
            </li>
            <li className="flex items-center">
              <span
                aria-current={step === 4 ? 'step' : undefined}
                className={step === 4 ? 'text-primary font-bold' : 'text-gray-500 dark:text-zinc-400'}
              >
                4. Complete
              </span>
            </li>
          </ol>
        </nav>

        {/* Step 1: File Upload */}
        {step === 1 && (
          <div className="space-y-4 py-2">
            <p className="text-sm text-gray-600 dark:text-zinc-300">
              Select a UTF-8 encoded <code>.csv</code> spreadsheet containing guest names and optional guest information (max 5 MB).
            </p>
            <Dropzone
              uploadUrl={null}
              maxSize={MAX_CSV_FILE_SIZE}
              acceptTypes={['text/csv']}
              allowedExtensions={['.csv']}
              validate={validateCsvFile}
              onFileSelect={processCsvFile}
              onUploadError={handleUploadError}
              busy={isParsingFile}
              busyLabel="Reading CSV file..."
              error={uploadError}
              inputAriaLabel="Click to select CSV file"
              label="Drop your CSV file here, or click to select"
              hint="Supports .csv files up to 5 MB"
            />
            <div className="flex items-center justify-between pt-1">
              <span className="text-xs text-gray-500 dark:text-zinc-400">
                Need a starting point?
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleDownloadSample}
                aria-label="Download Sample CSV Template"
                className="inline-flex items-center gap-1.5 text-xs font-semibold"
              >
                <span>📥</span> Download Sample CSV Template
              </Button>
            </div>
          </div>
        )}

        {/* Step 2: Multi-Column Mapping */}
        {step === 2 && (
          <div className="space-y-4 py-2">
            <p className="text-sm text-gray-600 dark:text-zinc-300">
              Auto-detected column headers from <strong>{fileName}</strong> ({rawRows.length} rows found). Match CSV columns to guest fields:
            </p>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {STEP_2_COLUMN_DESCRIPTORS.map((descriptor) => (
                <FormGroup key={descriptor.id}>
                  <Label htmlFor={descriptor.id}>{descriptor.label}</Label>
                  <select
                    id={descriptor.id}
                    value={state[descriptor.field]}
                    onChange={(e) =>
                      dispatch({
                        type: 'SET_COLUMN_MAPPING',
                        field: descriptor.field,
                        value: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 border rounded-lg bg-white dark:bg-zinc-800 border-gray-300 dark:border-zinc-700 text-sm text-gray-900 dark:text-zinc-100"
                  >
                    <option value="">{descriptor.emptyOptionLabel}</option>
                    {csvHeaders.map((h) => (
                      <option key={h} value={h}>
                        {h}
                      </option>
                    ))}
                  </select>
                </FormGroup>
              ))}
            </div>

            {/* Custom Extra Headers Section */}
            {availableCustomHeaders.length > 0 && (
              <div className="bg-gray-50 dark:bg-zinc-800/80 p-3 rounded-lg border border-gray-200 dark:border-zinc-700 space-y-2">
                <h3
                  id="csv-import-custom-metadata-heading"
                  className="text-xs font-bold uppercase text-gray-600 dark:text-zinc-300"
                >
                  Custom / Extra Metadata Columns to Include:
                </h3>
                <div
                  role="group"
                  aria-labelledby="csv-import-custom-metadata-heading"
                  className="flex flex-wrap gap-3 text-xs"
                >
                  {availableCustomHeaders.map((header) => (
                    <label key={header} className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={selectedExtraCols.includes(header)}
                        onChange={() => toggleExtraCol(header)}
                        className="rounded border-gray-300 dark:border-zinc-700 text-primary focus:ring-primary"
                      />
                      <span className="font-medium text-gray-700 dark:text-zinc-200">{header}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}

            {/* Household / Party Consolidation Toggle */}
            <div className="bg-purple-50/70 dark:bg-purple-950/20 p-3.5 rounded-lg border border-purple-200 dark:border-purple-800/60">
              <label htmlFor="group-by-household-toggle" className="flex items-start gap-2.5 cursor-pointer">
                <input
                  id="group-by-household-toggle"
                  type="checkbox"
                  checked={groupByHousehold}
                  onChange={(e) =>
                    dispatch({ type: 'SET_GROUP_BY_HOUSEHOLD', enabled: e.target.checked })
                  }
                  className="mt-0.5 rounded border-gray-300 dark:border-zinc-700 text-primary focus:ring-primary h-4 w-4 cursor-pointer"
                />
                <span className="space-y-0.5">
                  <span className="block text-xs font-bold text-gray-900 dark:text-zinc-100">
                    Consolidate rows sharing a Household Name onto one invitation
                  </span>
                  <span className="block text-xs text-gray-600 dark:text-zinc-300">
                    {householdNameCol
                      ? `Rows sharing the same "${householdNameCol}" value will be grouped into one invitation with companion names, combined plus-one allocations, dietary notes, and tags.`
                      : 'Select a Household Name column above to consolidate multi-row households onto one invitation.'}
                  </span>
                </span>
              </label>
            </div>

            {/* Preview snippet */}
            <div className="bg-gray-50 dark:bg-zinc-800 p-3 rounded-lg border border-gray-200 dark:border-zinc-700">
              <h3 className="text-xs font-bold uppercase text-muted-text mb-2">Sample Data Preview (First 3 rows)</h3>
              <div className="space-y-1 text-xs">
                {rawRows.slice(0, 3).map((r, i) => {
                  let previewName = '';
                  if (guestNameCol) {
                    previewName = (r[guestNameCol] || '').trim();
                  } else if (guestFirstNameCol || guestLastNameCol) {
                    previewName = combineFirstAndLastName(
                      guestFirstNameCol ? r[guestFirstNameCol] : '',
                      guestLastNameCol ? r[guestLastNameCol] : ''
                    );
                  }
                  return (
                    <div key={i} className="flex flex-wrap justify-between py-1 border-b last:border-0 border-gray-200 dark:border-zinc-700 gap-2">
                      <span>
                        <strong>Name:</strong> {previewName || <em className="text-[var(--form-error-text,#b91c1c)]">&lt;empty&gt;</em>}
                      </span>
                      <span>
                        <strong>Code:</strong> {codeCol && r[codeCol] ? r[codeCol] : <em className="text-status-warning-text">&lt;auto-generate&gt;</em>}
                      </span>
                      {emailCol && (
                        <span>
                          <strong>Email:</strong> {r[emailCol] || <em className="text-muted-text">&lt;none&gt;</em>}
                        </span>
                      )}
                      {phoneCol && (
                        <span>
                          <strong>Phone:</strong> {sanitizeGuestPhoneInput(r[phoneCol]) || <em className="text-muted-text">&lt;none&gt;</em>}
                        </span>
                      )}
                      {dietaryNotesCol && (
                        <span>
                          <strong>Dietary:</strong> {r[dietaryNotesCol] || <em className="text-muted-text">&lt;none&gt;</em>}
                        </span>
                      )}
                      {plusOneCol && (
                        <span>
                          <strong>Plus-Ones:</strong> {r[plusOneCol] || '0'}
                        </span>
                      )}
                      {plusOneNameCol && (
                        <span>
                          <strong>Plus-One Name:</strong> {r[plusOneNameCol] || <em className="text-muted-text">&lt;none&gt;</em>}
                        </span>
                      )}
                      {plusOneFirstNameCol && (
                        <span>
                          <strong>Plus-One First:</strong> {r[plusOneFirstNameCol] || <em className="text-muted-text">&lt;none&gt;</em>}
                        </span>
                      )}
                      {plusOneLastNameCol && (
                        <span>
                          <strong>Plus-One Last:</strong> {r[plusOneLastNameCol] || <em className="text-muted-text">&lt;none&gt;</em>}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="flex justify-end gap-3 pt-2">
              <Button variant="secondary" onClick={() => setStep(1)}>
                Back
              </Button>
              <Button onClick={handleConfirmMapping}>Continue to Review &rarr;</Button>
            </div>
          </div>
        )}

        {/* Step 3: Dry-Run Preview Table */}
        {step === 3 && (
          <div className="space-y-4 py-2">
            <div className="flex flex-wrap items-center justify-between gap-3 bg-gray-50 dark:bg-zinc-800/80 p-3.5 rounded-xl border border-gray-200 dark:border-zinc-700">
              <div className="flex flex-wrap items-center gap-2.5 text-xs font-semibold">
                <span className="px-2.5 py-1 rounded bg-gray-200 dark:bg-zinc-700 text-gray-800 dark:text-zinc-200">
                  Total: {summary.total}
                </span>
                <span className="px-2.5 py-1 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300">
                  Valid: {summary.validCount}
                </span>
                <span className={`px-2.5 py-1 rounded ${summary.invalidCount > 0 ? 'bg-red-100 dark:bg-red-950 text-red-700 dark:text-red-300 font-bold' : 'bg-gray-100 dark:bg-zinc-800 text-gray-600 dark:text-zinc-400'}`}>
                  Invalid: {summary.invalidCount}
                </span>
                <span className="px-2.5 py-1 rounded bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300">
                  Duplicates: {summary.duplicateCount}
                </span>
                <span className="px-2.5 py-1 rounded bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300">
                  Updated: {summary.updatedCount}
                </span>
                {isValidating && (
                  <span className="text-[11px] font-medium text-muted-text italic">
                    Validating...
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3 text-xs">
                {/* Status Filter */}
                <div className="flex items-center gap-1.5 font-medium">
                  <label htmlFor="status-filter-select" className="text-gray-600 dark:text-zinc-300">
                    Filter Status:
                  </label>
                  <select
                    id="status-filter-select"
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
                    className="px-2 py-1 rounded border border-gray-300 dark:border-zinc-600 bg-white dark:bg-zinc-900 text-xs font-semibold text-gray-900 dark:text-zinc-100"
                  >
                    <option value="all">All Rows ({summary.total})</option>
                    <option value="valid">Valid ({summary.validCount})</option>
                    <option value="invalid">Invalid ({summary.invalidCount})</option>
                    <option value="duplicate">Duplicates ({summary.duplicateCount})</option>
                    <option value="update">Updates ({summary.updatedCount})</option>
                    <option value="skip">Skipped ({summary.skippedCount})</option>
                  </select>
                </div>

                {/* Collision Strategy */}
                <div className="flex items-center gap-1.5 font-medium">
                  <label htmlFor="collision-strategy" className="text-gray-600 dark:text-zinc-300">
                    Duplicate Action:
                  </label>
                  <select
                    id="collision-strategy"
                    value={collisionStrategy}
                    onChange={(e) => setCollisionStrategy(e.target.value as InvitationCollisionStrategy)}
                    className="px-2 py-1 rounded border border-gray-300 dark:border-zinc-600 bg-white dark:bg-zinc-900 text-xs font-semibold text-gray-900 dark:text-zinc-100"
                  >
                    <option value="skip">Skip Duplicates</option>
                    <option value="update">Update Existing Records</option>
                    <option value="reject">Reject Batch on Duplicate</option>
                  </select>
                </div>
              </div>
            </div>

            {/* Error Banner when invalid rows exist */}
            {summary.invalidCount > 0 && (
              <div className="bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 p-2.5 rounded-lg text-xs font-semibold flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span>⚠️</span>
                  <span>
                    {hasRejectCollision
                      ? `Duplicate collision(s) detected while "Reject Batch on Duplicate" is active. Change duplicate action or resolve ${summary.invalidCount} row(s).`
                      : summary.validCount > 0
                        ? `${summary.invalidCount} invalid row(s) have validation errors and will be skipped if you import now. Fix them inline or download them for cleanup.`
                        : `Please fix or remove the ${summary.invalidCount} invalid row(s) in the table before submitting the batch import.`}
                  </span>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => handleDownloadFailedRows(currentFailedRows)}
                  className="text-xs font-semibold shrink-0"
                >
                  Download Rows to Fix
                </Button>
              </div>
            )}

            {/* Interactive Preview Table */}
            <div
              data-scroll-region=""
              data-testid="csv-preview-table-scroll-region"
              className="max-h-80 overflow-auto border border-gray-200 dark:border-zinc-700 rounded-lg"
            >
              <table aria-label="CSV guest import preview" className="w-full text-left text-xs">
                <thead
                  ref={previewTableHeadRef}
                  className="sticky top-0 bg-gray-100 dark:bg-zinc-800 text-gray-700 dark:text-zinc-200 uppercase font-bold border-b border-gray-200 dark:border-zinc-700"
                >
                  <tr>
                    <th scope="col" className="p-2 w-10 text-center">#</th>
                    <th scope="col" className="p-2 min-w-[120px]">Guest Name</th>
                    <th scope="col" className="p-2 min-w-[110px]">Invitation Code</th>
                    <th scope="col" className="p-2 min-w-[120px]">Email</th>
                    <th scope="col" className="p-2 min-w-[120px]">Phone</th>
                    <th scope="col" className="p-2 min-w-[120px]">Address Line 1</th>
                    <th scope="col" className="p-2 min-w-[100px]">Address Line 2</th>
                    <th scope="col" className="p-2 min-w-[100px]">City</th>
                    <th scope="col" className="p-2 min-w-[80px]">State</th>
                    <th scope="col" className="p-2 min-w-[80px]">ZIP Code</th>
                    <th scope="col" className="p-2 min-w-[90px]">Country</th>
                    <th scope="col" className="p-2 min-w-[120px]">Dietary Notes</th>
                    <th scope="col" className="p-2 w-16 text-center">Plus-Ones</th>
                    <th scope="col" className="p-2 min-w-[120px]">Plus-One First Name</th>
                    <th scope="col" className="p-2 min-w-[120px]">Plus-One Last Name</th>
                    <th scope="col" className="p-2 min-w-[120px]">Household Name</th>
                    <th scope="col" className="p-2 min-w-[110px]">Party Group</th>
                    <th scope="col" className="p-2 min-w-[130px]">Party Tags</th>
                    <th scope="col" className="p-2 min-w-[130px]">Extra Attributes</th>
                    <th scope="col" className="p-2 min-w-[140px]">Validation Status</th>
                    <th scope="col" className="p-2 w-10 text-center">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 dark:divide-zinc-800">
                  {paginatedRows.map((row) => {
                    const realIdx = row.rowIndex - 1;
                    return (
                      <EditableTableRow
                        key={realIdx}
                        row={row}
                        editableRow={editableRows[realIdx]}
                        index={realIdx}
                        onCellEdit={handleCellEdit}
                        onExtraFieldEdit={handleExtraFieldEdit}
                        onDeleteRow={handleDeleteRow}
                      />
                    );
                  })}
                  {filteredRows.length === 0 && (
                    <tr>
                      <td colSpan={21} className="p-4 text-center text-muted-text">
                        {editableRows.length === 0 ? 'No rows remaining.' : 'No rows match the selected status filter.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {filteredRows.length > STEP_3_PAGE_SIZE && (
              <nav
                aria-label="Preview table pagination"
                className="flex flex-wrap items-center justify-between gap-2 text-xs text-gray-600 dark:text-zinc-300"
              >
                <span>
                  Showing {pageStartIndex + 1}–{pageEndIndex} of {filteredRows.length} rows (Page {effectivePage} of {totalPages})
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setCurrentPage(Math.max(1, effectivePage - 1))}
                    disabled={effectivePage <= 1}
                    aria-label="Previous page"
                  >
                    Previous
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setCurrentPage(Math.min(totalPages, effectivePage + 1))}
                    disabled={effectivePage >= totalPages}
                    aria-label="Next page"
                  >
                    Next
                  </Button>
                </div>
              </nav>
            )}

            <div className="flex justify-between items-center pt-2">
              <Button variant="secondary" onClick={() => setStep(2)} disabled={isSubmitting}>
                Back
              </Button>
              <Button
                onClick={handleCommitBatch}
                disabled={
                  isSubmitting ||
                  isValidating ||
                  editableRows.length === 0 ||
                  summary.validCount === 0 ||
                  hasRejectCollision
                }
              >
                {isSubmitting
                  ? 'Importing Batch...'
                  : summary.invalidCount > 0 && summary.validCount > 0 && !hasRejectCollision
                    ? `Import Valid Rows (${summary.validCount})`
                    : `Commit Import (${summary.validCount} rows)`}
              </Button>
            </div>
          </div>
        )}

        {/* Step 4: Completion Summary */}
        {step === 4 && (
          <div className="space-y-6 py-4 text-center">
            <div className="w-16 h-16 bg-emerald-100 text-emerald-600 rounded-full flex items-center justify-center mx-auto text-3xl font-bold">
              ✓
            </div>
            <div>
              <h3 className="text-xl font-extrabold text-primary">Import Execution Complete</h3>
              <p className="text-sm text-gray-600 dark:text-zinc-300 mt-1">
                Batch creation processed without database wipes or data loss.
              </p>
            </div>

            <div className="grid grid-cols-3 gap-3 bg-gray-50 dark:bg-zinc-800 p-4 rounded-xl border border-gray-200 dark:border-zinc-700 text-center max-w-md mx-auto">
              <div>
                <div className="text-2xl font-black text-primary">{importSummary ? importSummary.imported : 0}</div>
                <div className="text-xs uppercase font-semibold text-muted-text">Imported</div>
              </div>
              <div>
                <div className="text-2xl font-black text-amber-600">{importSummary ? importSummary.skipped : 0}</div>
                <div className="text-xs uppercase font-semibold text-muted-text">Skipped</div>
              </div>
              <div>
                <div className="text-2xl font-black text-blue-600">{importSummary ? importSummary.updated : 0}</div>
                <div className="text-xs uppercase font-semibold text-muted-text">Updated</div>
              </div>
            </div>

            {failedRows.length > 0 && (
              <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200 p-4 rounded-xl max-w-md mx-auto space-y-3">
                <p className="text-xs font-semibold">
                  {failedRows.length} invalid {failedRows.length === 1 ? 'row was' : 'rows were'} skipped during import. Download a CSV with validation errors to fix and re-upload.
                </p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => handleDownloadFailedRows(failedRows)}
                  className="text-xs font-semibold"
                >
                  Download Rows to Fix
                </Button>
              </div>
            )}

            <div className="pt-2">
              <Button onClick={handleRequestClose}>Close Wizard</Button>
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}
