'use client';

import React from 'react';
import { Input } from '@/components/ui/forms';
import type {
  EditableField,
  EditableRow,
  ExtendedParsedCsvRow,
} from './wizardState';

interface EditableTableRowProps {
  row: ExtendedParsedCsvRow;
  editableRow: EditableRow;
  index: number;
  onCellEdit: (
    index: number,
    field: EditableField,
    value: string
  ) => void;
  onExtraFieldEdit: (index: number, key: string, value: string) => void;
  onDeleteRow: (index: number) => void;
}

function inferCsvErrorField(err: string): EditableField | null {
  const lower = err.toLowerCase();
  if (lower.includes('plus-one first') || lower.includes('plus one first')) {
    return 'plusOneFirstName';
  }
  if (lower.includes('plus-one last') || lower.includes('plus one last')) {
    return 'plusOneLastName';
  }
  if (lower.includes('plus-one') || lower.includes('plus one')) {
    return 'plusOneAllocations';
  }
  if (lower.includes('household')) {
    return 'householdName';
  }
  if (lower.includes('party group')) {
    return 'partyGroup';
  }
  if (lower.includes('party tag')) {
    return 'partyTags';
  }
  if (lower.includes('guest name')) {
    return 'guestName';
  }
  if (lower.includes('email')) {
    return 'email';
  }
  if (lower.includes('phone')) {
    return 'phone';
  }
  if (lower.includes('address line 1')) {
    return 'addressLine1';
  }
  if (lower.includes('address line 2')) {
    return 'addressLine2';
  }
  if (lower.includes('city')) {
    return 'city';
  }
  if (lower.includes('state')) {
    return 'state';
  }
  if (lower.includes('zip') || lower.includes('postal')) {
    return 'zipCode';
  }
  if (lower.includes('country')) {
    return 'country';
  }
  if (lower.includes('dietary')) {
    return 'dietaryNotes';
  }
  if (lower.includes('code')) {
    return 'code';
  }
  return null;
}

export const EditableTableRow = React.memo(function EditableTableRow({
  row,
  editableRow,
  index,
  onCellEdit,
  onExtraFieldEdit,
  onDeleteRow,
}: EditableTableRowProps) {
  const cellErrorIds: Partial<Record<EditableField, string[]>> = {};
  if (row.errors && row.errors.length > 0) {
    for (let ei = 0; ei < row.errors.length; ei++) {
      const err = row.errors[ei];
      const errorId = `csv-row-${row.rowIndex}-error-${ei}`;
      let matched = false;
      if (row.fieldErrors) {
        const entries = Object.entries(row.fieldErrors) as Array<[EditableField, string[] | undefined]>;
        for (let k = 0; k < entries.length; k++) {
          const [fieldKey, msgs] = entries[k];
          if (msgs && msgs.includes(err)) {
            if (!cellErrorIds[fieldKey]) {
              cellErrorIds[fieldKey] = [errorId];
            } else {
              cellErrorIds[fieldKey]!.push(errorId);
            }
            matched = true;
          }
        }
      }
      if (!matched) {
        const inferredField = inferCsvErrorField(err);
        if (inferredField) {
          if (!cellErrorIds[inferredField]) {
            cellErrorIds[inferredField] = [errorId];
          } else {
            cellErrorIds[inferredField]!.push(errorId);
          }
        }
      }
    }
  }

  const getCellState = (field: EditableField): 'error' | 'warning' | 'default' => {
    if (cellErrorIds[field] && cellErrorIds[field]!.length > 0) {
      return 'error';
    }
    if (field === 'code' && row.warnings && row.warnings.length > 0) {
      return 'warning';
    }
    return 'default';
  };

  const getCellDescribedBy = (field: EditableField): string | undefined => {
    const ids = cellErrorIds[field];
    return ids && ids.length > 0 ? ids.join(' ') : undefined;
  };

  return (
    <tr
      className={
        !row.isValid || row.actionOutcome === 'invalid'
          ? 'bg-red-50/70 dark:bg-red-950/30 text-gray-900 dark:text-zinc-100'
          : row.actionOutcome === 'update'
            ? 'bg-blue-50/50 dark:bg-blue-950/20 text-gray-900 dark:text-zinc-100'
            : row.warnings && row.warnings.length > 0
              ? 'bg-amber-50/50 dark:bg-amber-950/20 text-gray-900 dark:text-zinc-100'
              : 'hover:bg-gray-50 dark:hover:bg-zinc-800/40 text-gray-900 dark:text-zinc-100'
      }
    >
      <td className="p-2 text-center font-mono text-muted-text">{row.rowIndex}</td>
      <td className="p-2">
        <Input
          type="text"
          value={editableRow?.guestName || ''}
          aria-label={`Guest Name for row ${row.rowIndex}`}
          aria-describedby={getCellDescribedBy('guestName')}
          onChange={(e) => onCellEdit(index, 'guestName', e.target.value)}
          sizeVariant="compact"
          state={getCellState('guestName')}
        />
      </td>
      <td className="p-2">
        <Input
          type="text"
          value={editableRow?.code || ''}
          aria-label={`Invitation Code for row ${row.rowIndex}`}
          aria-describedby={getCellDescribedBy('code')}
          placeholder={!editableRow?.code && row.code ? row.code : 'Auto-generate'}
          onChange={(e) => onCellEdit(index, 'code', e.target.value)}
          sizeVariant="compact"
          state={getCellState('code')}
          className="font-mono uppercase"
        />
      </td>
      <td className="p-2">
        <Input
          type="email"
          value={editableRow?.email || ''}
          aria-label={`Email for row ${row.rowIndex}`}
          aria-describedby={getCellDescribedBy('email')}
          placeholder="Optional"
          onChange={(e) => onCellEdit(index, 'email', e.target.value)}
          sizeVariant="compact"
          state={getCellState('email')}
        />
      </td>
      <td className="p-2">
        <Input
          type="tel"
          value={editableRow?.phone || ''}
          aria-label={`Phone Number for row ${row.rowIndex}`}
          aria-describedby={getCellDescribedBy('phone')}
          placeholder="Optional"
          onChange={(e) => onCellEdit(index, 'phone', e.target.value)}
          sizeVariant="compact"
          state={getCellState('phone')}
        />
      </td>
      <td className="p-2">
        <Input
          type="text"
          value={editableRow?.addressLine1 || ''}
          aria-label={`Address Line 1 for row ${row.rowIndex}`}
          aria-describedby={getCellDescribedBy('addressLine1')}
          placeholder="Optional"
          onChange={(e) => onCellEdit(index, 'addressLine1', e.target.value)}
          sizeVariant="compact"
          state={getCellState('addressLine1')}
        />
      </td>
      <td className="p-2">
        <Input
          type="text"
          value={editableRow?.addressLine2 || ''}
          aria-label={`Address Line 2 for row ${row.rowIndex}`}
          aria-describedby={getCellDescribedBy('addressLine2')}
          placeholder="Optional"
          onChange={(e) => onCellEdit(index, 'addressLine2', e.target.value)}
          sizeVariant="compact"
          state={getCellState('addressLine2')}
        />
      </td>
      <td className="p-2">
        <Input
          type="text"
          value={editableRow?.city || ''}
          aria-label={`City for row ${row.rowIndex}`}
          aria-describedby={getCellDescribedBy('city')}
          placeholder="Optional"
          onChange={(e) => onCellEdit(index, 'city', e.target.value)}
          sizeVariant="compact"
          state={getCellState('city')}
        />
      </td>
      <td className="p-2">
        <Input
          type="text"
          value={editableRow?.state || ''}
          aria-label={`State for row ${row.rowIndex}`}
          aria-describedby={getCellDescribedBy('state')}
          placeholder="Optional"
          onChange={(e) => onCellEdit(index, 'state', e.target.value)}
          sizeVariant="compact"
          state={getCellState('state')}
        />
      </td>
      <td className="p-2">
        <Input
          type="text"
          value={editableRow?.zipCode || ''}
          aria-label={`ZIP Code for row ${row.rowIndex}`}
          aria-describedby={getCellDescribedBy('zipCode')}
          placeholder="Optional"
          onChange={(e) => onCellEdit(index, 'zipCode', e.target.value)}
          sizeVariant="compact"
          state={getCellState('zipCode')}
        />
      </td>
      <td className="p-2">
        <Input
          type="text"
          value={editableRow?.country || ''}
          aria-label={`Country for row ${row.rowIndex}`}
          aria-describedby={getCellDescribedBy('country')}
          placeholder="Optional"
          onChange={(e) => onCellEdit(index, 'country', e.target.value)}
          sizeVariant="compact"
          state={getCellState('country')}
        />
      </td>
      <td className="p-2">
        <Input
          type="text"
          value={editableRow?.dietaryNotes || ''}
          aria-label={`Dietary Notes for row ${row.rowIndex}`}
          aria-describedby={getCellDescribedBy('dietaryNotes')}
          placeholder="Optional"
          onChange={(e) => onCellEdit(index, 'dietaryNotes', e.target.value)}
          sizeVariant="compact"
          state={getCellState('dietaryNotes')}
        />
      </td>
      <td className="p-2 text-center">
        <Input
          type="number"
          min="0"
          value={editableRow?.plusOneAllocations ?? ''}
          placeholder="0"
          aria-label={`Plus-One Allocation for row ${row.rowIndex}`}
          aria-describedby={getCellDescribedBy('plusOneAllocations')}
          onChange={(e) => onCellEdit(index, 'plusOneAllocations', e.target.value)}
          sizeVariant="compact"
          state={getCellState('plusOneAllocations')}
          className="w-14 text-center px-1"
        />
      </td>
      <td className="p-2">
        <Input
          type="text"
          value={editableRow?.plusOneFirstName || ''}
          aria-label={`Plus-One First Name for row ${row.rowIndex}`}
          aria-describedby={getCellDescribedBy('plusOneFirstName')}
          placeholder="Optional"
          onChange={(e) => onCellEdit(index, 'plusOneFirstName', e.target.value)}
          sizeVariant="compact"
          state={getCellState('plusOneFirstName')}
        />
      </td>
      <td className="p-2">
        <Input
          type="text"
          value={editableRow?.plusOneLastName || ''}
          aria-label={`Plus-One Last Name for row ${row.rowIndex}`}
          aria-describedby={getCellDescribedBy('plusOneLastName')}
          placeholder="Optional"
          onChange={(e) => onCellEdit(index, 'plusOneLastName', e.target.value)}
          sizeVariant="compact"
          state={getCellState('plusOneLastName')}
        />
      </td>
      <td className="p-2">
        <Input
          type="text"
          value={editableRow?.householdName || ''}
          aria-label={`Household Name for row ${row.rowIndex}`}
          aria-describedby={getCellDescribedBy('householdName')}
          placeholder="Optional"
          onChange={(e) => onCellEdit(index, 'householdName', e.target.value)}
          sizeVariant="compact"
          state={getCellState('householdName')}
        />
      </td>
      <td className="p-2">
        <Input
          type="text"
          value={editableRow?.partyGroup || ''}
          aria-label={`Party Group for row ${row.rowIndex}`}
          aria-describedby={getCellDescribedBy('partyGroup')}
          placeholder="Optional"
          onChange={(e) => onCellEdit(index, 'partyGroup', e.target.value)}
          sizeVariant="compact"
          state={getCellState('partyGroup')}
        />
      </td>
      <td className="p-2">
        <Input
          type="text"
          value={editableRow?.partyTags || ''}
          aria-label={`Party Tags for row ${row.rowIndex}`}
          aria-describedby={getCellDescribedBy('partyTags')}
          placeholder="Comma-separated"
          onChange={(e) => onCellEdit(index, 'partyTags', e.target.value)}
          sizeVariant="compact"
          state={getCellState('partyTags')}
        />
      </td>
      <td className="p-2">
        {(() => {
          const customEntries = Object.entries(editableRow?.extraFields || {}).filter(
            (entry): entry is [string, string] =>
              entry[0] !== 'phone' &&
              entry[0] !== 'plusOneNames' &&
              typeof entry[1] === 'string'
          );
          const companionNames = Array.isArray(editableRow?.extraFields?.plusOneNames)
            ? editableRow.extraFields.plusOneNames.filter(
              (n): n is string => typeof n === 'string' && Boolean(n.trim())
            )
            : [];

          if (customEntries.length === 0 && companionNames.length === 0) {
            return <span className="text-muted-text italic text-[11px]">None</span>;
          }

          return (
            <div className="space-y-1">
              {companionNames.length > 0 && (
                <div className="text-[10px] font-medium text-purple-700 dark:text-purple-300">
                  Companions: {companionNames.join(', ')}
                </div>
              )}
              {customEntries.map(([k, v]) => (
                <div key={k} className="flex items-center gap-1 text-[11px]">
                  <span className="font-semibold text-gray-600 dark:text-zinc-400 truncate max-w-[60px]" title={k}>
                    {k}:
                  </span>
                  <Input
                    type="text"
                    value={v}
                    aria-label={`Extra attribute ${k} for row ${row.rowIndex}`}
                    onChange={(e) => onExtraFieldEdit(index, k, e.target.value)}
                    sizeVariant="compact"
                    state="default"
                    className="w-20 text-[11px] h-6 px-1.5 py-0.5"
                  />
                </div>
              ))}
            </div>
          );
        })()}
      </td>
      <td className="p-2 space-y-1">
        {/* Status Badge */}
        {!row.isValid || row.actionOutcome === 'invalid' ? (
          <span className="inline-block px-2 py-0.5 rounded text-[10px] font-bold bg-red-100 text-red-800 dark:bg-red-900/60 dark:text-red-200">
            Invalid
          </span>
        ) : row.actionOutcome === 'update' ? (
          <span className="inline-block px-2 py-0.5 rounded text-[10px] font-bold bg-blue-100 text-blue-800 dark:bg-blue-900/60 dark:text-blue-200">
            Update
          </span>
        ) : row.actionOutcome === 'skip' ? (
          <span className="inline-block px-2 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-900/60 dark:text-amber-200">
            Skip
          </span>
        ) : row.actionOutcome === 'reject' ? (
          <span className="inline-block px-2 py-0.5 rounded text-[10px] font-bold bg-red-100 text-red-800 dark:bg-red-900/60 dark:text-red-200">
            Reject
          </span>
        ) : (
          <span className="inline-block px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200">
            Valid
          </span>
        )}

        {/* Existing Guest Collision Indicator */}
        {row.existingGuestName ? (
          <span className="block text-[10px] font-bold text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/60 px-1.5 py-0.5 rounded border border-amber-200 dark:border-amber-800">
            Existing guest: {row.existingGuestName}
          </span>
        ) : row.isDuplicate ? (
          <span className="block text-[10px] font-bold text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/60 px-1.5 py-0.5 rounded border border-amber-200 dark:border-amber-800">
            Duplicate code
          </span>
        ) : null}
        {!editableRow?.code && row.code && (
          <span className="block text-[10px] font-mono font-bold text-blue-800 dark:text-blue-200 bg-blue-50 dark:bg-blue-950/60 px-1.5 py-0.5 rounded border border-blue-200 dark:border-blue-800">
            Matched code: {row.code}
          </span>
        )}

        {/* Error Messages */}
        {row.errors && row.errors.map((err, ei) => (
          <span
            key={ei}
            id={`csv-row-${row.rowIndex}-error-${ei}`}
            className="block text-[10px] font-semibold text-red-600 dark:text-red-400"
          >
            ✕ {err}
          </span>
        ))}

        {/* Warning Messages */}
        {row.warnings && row.warnings.map((warn, wi) => (
          <span
            key={wi}
            className="block text-[10px] font-medium text-status-warning-text"
          >
            ⚠ {warn}
          </span>
        ))}
      </td>
      <td className="p-2 text-center">
        <button
          type="button"
          onClick={() => onDeleteRow(index)}
          className="text-red-500 hover:text-red-700 font-bold text-sm px-1"
          title="Remove row"
          aria-label={`Remove row ${row.rowIndex}`}
        >
          &times;
        </button>
      </td>
    </tr>
  );
});
