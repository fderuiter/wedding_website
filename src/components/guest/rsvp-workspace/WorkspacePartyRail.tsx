'use client';

import { memo, useMemo } from 'react';
import { Button } from '@/components/ui/Button';
import { FormGroup, FormMessage, Input, Label } from '@/components/ui/forms';
import {
  areRecordValuesEqual,
  deriveMemberDietaryBadges,
  formatRoleLabel,
} from './helpers';
import type {
  PartyDraftEditableField,
  PartyMemberContactErrors,
  PartyMemberDraft,
} from './types';

interface WorkspacePartyMemberCardProps {
  member: PartyMemberDraft;
  isExpanded: boolean;
  isAttendingAny: boolean;
  memberError?: string;
  contactErrors?: PartyMemberContactErrors;
  effectiveRsvpOpen: boolean;
  isControlDisabled: boolean;
  hasWorkspaceAlert: boolean;
  onUpdatePartyDraft: (
    _memberId: string,
    _field: PartyDraftEditableField,
    _value: string
  ) => void;
  onToggleExpanded: (_memberId: string) => void;
}

const WorkspacePartyMemberCard = memo(function WorkspacePartyMemberCard({
  member,
  isExpanded,
  isAttendingAny,
  memberError,
  contactErrors,
  effectiveRsvpOpen,
  isControlDisabled,
  hasWorkspaceAlert,
  onUpdatePartyDraft,
  onToggleExpanded,
}: WorkspacePartyMemberCardProps) {
  const isPlusOne = member.role === 'PLUS_ONE';
  const dietaryBadges = useMemo(
    () => deriveMemberDietaryBadges(member.tags, member.dietaryNotes, member.role),
    [member.dietaryNotes, member.role, member.tags]
  );

  if (isPlusOne) {
    return (
      <div
        data-testid={`household-member-card-${member.id}`}
        className={`rounded-xl border p-4 space-y-3 transition-colors ${
          memberError
            ? 'border-rose-300 dark:border-rose-800 bg-rose-50/50 dark:bg-rose-950/20'
            : 'border-amber-200 dark:border-amber-800/70 bg-amber-50/40 dark:bg-amber-950/20'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-bold text-gray-900 dark:text-zinc-100">
            {member.fullName.trim() || 'Plus-One Companion'}
          </span>
          <span className="inline-flex items-center rounded-md bg-amber-100 dark:bg-amber-900/60 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-amber-900 dark:text-amber-100 border border-amber-300 dark:border-amber-700">
            Plus-One Guest
          </span>
        </div>

        {dietaryBadges.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {dietaryBadges.map((badge) => (
              <span
                key={badge}
                className="inline-flex items-center rounded-md bg-rose-50 dark:bg-rose-950/50 px-2 py-0.5 text-[11px] font-semibold text-rose-800 dark:text-rose-200 border border-rose-200 dark:border-rose-800"
              >
                {badge}
              </span>
            ))}
          </div>
        )}

        {effectiveRsvpOpen ? (
          <>
            <FormGroup
              required={isAttendingAny}
              state={memberError ? 'error' : 'default'}
              busy={isControlDisabled}
            >
              <Label
                htmlFor={`party-companion-name-${member.id}`}
                className="text-xs font-semibold text-gray-800 dark:text-zinc-200"
              >
                Companion Full Name
              </Label>
              <Input
                id={`party-companion-name-${member.id}`}
                type="text"
                sizeVariant="compact"
                maxLength={120}
                busy={isControlDisabled}
                value={member.fullName}
                onChange={(e) => onUpdatePartyDraft(member.id, 'fullName', e.target.value)}
                placeholder="e.g. Jordan Taylor"
              />
              {memberError && (
                <FormMessage role={hasWorkspaceAlert ? 'none' : undefined}>
                  {memberError}
                </FormMessage>
              )}
            </FormGroup>

            <FormGroup busy={isControlDisabled}>
              <Label
                htmlFor={`party-dietary-${member.id}`}
                className="text-xs font-semibold text-gray-800 dark:text-zinc-200"
              >
                Standing Allergies &amp; Dietary Notes
              </Label>
              <Input
                id={`party-dietary-${member.id}`}
                type="text"
                sizeVariant="compact"
                maxLength={500}
                busy={isControlDisabled}
                value={member.dietaryNotes}
                onChange={(e) => onUpdatePartyDraft(member.id, 'dietaryNotes', e.target.value)}
                placeholder="e.g. Vegetarian, Nut-Free"
              />
              <p className="mt-1 text-[11px] leading-snug text-gray-600 dark:text-zinc-300">
                Saved even before you add a companion name.
              </p>
            </FormGroup>
          </>
        ) : (
          <p className="text-xs text-gray-600 dark:text-zinc-300">
            Standing Note: {member.dietaryNotes.trim() || 'No dietary restrictions'}
          </p>
        )}
      </div>
    );
  }

  const hasNonPlusOneError = Boolean(memberError || contactErrors?.email || contactErrors?.phone);

  return (
    <div
      data-testid={`household-member-card-${member.id}`}
      className={`rounded-xl border p-4 space-y-3 transition-colors ${
        hasNonPlusOneError
          ? 'border-rose-300 dark:border-rose-800 bg-rose-50/30 dark:bg-rose-950/20'
          : 'border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-800'
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-bold text-sm text-gray-900 dark:text-zinc-100 break-words">
            {member.fullName || 'Household Member'}
          </p>
          {(member.email || member.phone) && !isExpanded && (
            <p className="text-xs text-gray-600 dark:text-zinc-300 break-all mt-0.5">
              {member.email || member.phone}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center rounded-md bg-gray-100 dark:bg-zinc-700 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-gray-800 dark:text-zinc-100 border border-gray-200 dark:border-zinc-600">
            {formatRoleLabel(member.role)}
          </span>
          {member.role === 'CHILD' && (
            <span className="inline-flex items-center rounded-md bg-amber-100 dark:bg-amber-950/60 px-2 py-0.5 text-[11px] font-semibold text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-700">
              Kids Meal
            </span>
          )}
          {dietaryBadges.map((badge) => (
            <span
              key={badge}
              className="inline-flex items-center rounded-md bg-rose-50 dark:bg-rose-950/50 px-2 py-0.5 text-[11px] font-semibold text-rose-800 dark:text-rose-200 border border-rose-200 dark:border-rose-800"
            >
              {badge}
            </span>
          ))}
        </div>
      </div>

      {effectiveRsvpOpen ? (
        <>
          {isExpanded && (
            <div
              id={`party-member-details-${member.id}`}
              className="space-y-2.5 pt-1 border-t border-gray-100 dark:border-zinc-700"
            >
              <FormGroup
                required
                state={memberError ? 'error' : 'default'}
                busy={isControlDisabled}
              >
                <Label
                  htmlFor={`party-member-name-${member.id}`}
                  className="text-xs font-semibold"
                >
                  Full Name
                </Label>
                <Input
                  id={`party-member-name-${member.id}`}
                  type="text"
                  autoComplete="name"
                  sizeVariant="compact"
                  maxLength={120}
                  busy={isControlDisabled}
                  value={member.fullName}
                  onChange={(e) => onUpdatePartyDraft(member.id, 'fullName', e.target.value)}
                />
                {memberError && (
                  <FormMessage role={hasWorkspaceAlert ? 'none' : undefined}>
                    {memberError}
                  </FormMessage>
                )}
              </FormGroup>

              {member.role !== 'CHILD' && (
                <div className="grid grid-cols-1 gap-2.5">
                  <FormGroup
                    state={contactErrors?.email ? 'error' : 'default'}
                    busy={isControlDisabled}
                  >
                    <Label
                      htmlFor={`party-member-email-${member.id}`}
                      className="text-xs font-semibold"
                    >
                      Email (Optional)
                    </Label>
                    <Input
                      id={`party-member-email-${member.id}`}
                      type="email"
                      autoComplete="email"
                      sizeVariant="compact"
                      busy={isControlDisabled}
                      value={member.email}
                      onChange={(e) => onUpdatePartyDraft(member.id, 'email', e.target.value)}
                      placeholder="guest@example.com"
                    />
                    <p className="mt-1 text-[11px] leading-snug text-gray-600 dark:text-zinc-300">
                      Used for RSVP confirmation emails. Saved automatically with your RSVPs.
                    </p>
                    {contactErrors?.email && (
                      <FormMessage role={hasWorkspaceAlert ? 'none' : undefined}>
                        {contactErrors.email}
                      </FormMessage>
                    )}
                  </FormGroup>
                  <FormGroup
                    state={contactErrors?.phone ? 'error' : 'default'}
                    busy={isControlDisabled}
                  >
                    <Label
                      htmlFor={`party-member-phone-${member.id}`}
                      className="text-xs font-semibold"
                    >
                      Phone (Optional)
                    </Label>
                    <Input
                      id={`party-member-phone-${member.id}`}
                      type="tel"
                      autoComplete="tel"
                      sizeVariant="compact"
                      maxLength={30}
                      busy={isControlDisabled}
                      value={member.phone}
                      onChange={(e) => onUpdatePartyDraft(member.id, 'phone', e.target.value)}
                      placeholder="+1 555-0100"
                    />
                    {contactErrors?.phone && (
                      <FormMessage role={hasWorkspaceAlert ? 'none' : undefined}>
                        {contactErrors.phone}
                      </FormMessage>
                    )}
                  </FormGroup>
                </div>
              )}
            </div>
          )}

          <FormGroup busy={isControlDisabled}>
            <div className="flex items-center justify-between gap-2 mb-1">
              <Label
                htmlFor={`party-dietary-${member.id}`}
                className="text-xs font-semibold text-gray-700 dark:text-zinc-200 mb-0"
              >
                Standing Allergies &amp; Dietary Notes
              </Label>
              <button
                type="button"
                aria-expanded={isExpanded}
                aria-controls={`party-member-details-${member.id}`}
                onClick={() => onToggleExpanded(member.id)}
                className="text-[11px] font-semibold text-[var(--color-primary-text)] dark:text-red-300 underline hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] rounded"
              >
                {isExpanded
                  ? 'Hide Details'
                  : member.role === 'CHILD'
                    ? 'Edit Name'
                    : 'Edit Contact'}
              </button>
            </div>
            <Input
              id={`party-dietary-${member.id}`}
              type="text"
              sizeVariant="compact"
              maxLength={500}
              busy={isControlDisabled}
              value={member.dietaryNotes}
              onChange={(e) => onUpdatePartyDraft(member.id, 'dietaryNotes', e.target.value)}
              placeholder="e.g. Severe tree nut allergy, Gluten-Free"
            />
          </FormGroup>
        </>
      ) : (
        <p className="text-xs text-gray-600 dark:text-zinc-300 pt-1 border-t border-gray-100 dark:border-zinc-700">
          Standing Note: {member.dietaryNotes.trim() || 'No dietary restrictions'}
        </p>
      )}
    </div>
  );
});

interface WorkspacePartyRailProps {
  surfaceId: string;
  mode: 'inline' | 'drawer';
  householdName: string;
  isRelationalMode: boolean;
  partyDrafts: PartyMemberDraft[];
  expandedMemberIds: Record<string, boolean>;
  partyFieldErrors: Record<string, string>;
  partyContactErrors: Record<string, PartyMemberContactErrors>;
  plusOneAttendingById: Record<string, boolean>;
  plusOneEventErrorById: Record<string, string | undefined>;
  effectiveRsvpOpen: boolean;
  isControlDisabled: boolean;
  hasWorkspaceAlert: boolean;
  canSaveRoster: boolean;
  isPartyDirty: boolean;
  isSavingRosterOnly: boolean;
  rosterError?: string | null;
  resolvedGuestName: string;
  legacyStandingDietary: string;
  onUpdatePartyDraft: (
    _memberId: string,
    _field: PartyDraftEditableField,
    _value: string
  ) => void;
  onToggleExpanded: (_memberId: string) => void;
  onSaveRosterOnly: () => void;
  onLegacyStandingDietaryChange: (_value: string) => void;
}

function areWorkspacePartyRailPropsEqual(
  prev: WorkspacePartyRailProps,
  next: WorkspacePartyRailProps
): boolean {
  return (
    prev.surfaceId === next.surfaceId &&
    prev.mode === next.mode &&
    prev.householdName === next.householdName &&
    prev.isRelationalMode === next.isRelationalMode &&
    prev.partyDrafts === next.partyDrafts &&
    prev.expandedMemberIds === next.expandedMemberIds &&
    prev.partyFieldErrors === next.partyFieldErrors &&
    prev.partyContactErrors === next.partyContactErrors &&
    areRecordValuesEqual(prev.plusOneAttendingById, next.plusOneAttendingById) &&
    areRecordValuesEqual(prev.plusOneEventErrorById, next.plusOneEventErrorById) &&
    prev.effectiveRsvpOpen === next.effectiveRsvpOpen &&
    prev.isControlDisabled === next.isControlDisabled &&
    prev.hasWorkspaceAlert === next.hasWorkspaceAlert &&
    prev.canSaveRoster === next.canSaveRoster &&
    prev.isPartyDirty === next.isPartyDirty &&
    prev.isSavingRosterOnly === next.isSavingRosterOnly &&
    prev.rosterError === next.rosterError &&
    prev.resolvedGuestName === next.resolvedGuestName &&
    prev.legacyStandingDietary === next.legacyStandingDietary &&
    prev.onUpdatePartyDraft === next.onUpdatePartyDraft &&
    prev.onToggleExpanded === next.onToggleExpanded &&
    prev.onSaveRosterOnly === next.onSaveRosterOnly &&
    prev.onLegacyStandingDietaryChange === next.onLegacyStandingDietaryChange
  );
}

export const WorkspacePartyRail = memo(function WorkspacePartyRail({
  surfaceId,
  mode,
  householdName,
  isRelationalMode,
  partyDrafts,
  expandedMemberIds,
  partyFieldErrors,
  partyContactErrors,
  plusOneAttendingById,
  plusOneEventErrorById,
  effectiveRsvpOpen,
  isControlDisabled,
  hasWorkspaceAlert,
  canSaveRoster,
  isPartyDirty,
  isSavingRosterOnly,
  rosterError,
  resolvedGuestName,
  legacyStandingDietary,
  onUpdatePartyDraft,
  onToggleExpanded,
  onSaveRosterOnly,
  onLegacyStandingDietaryChange,
}: WorkspacePartyRailProps) {
  return (
    <section
      aria-labelledby={`rsvp-workspace-party-heading-${surfaceId}`}
      data-testid="household-party-rail"
      className={`lg:col-span-4 rounded-2xl border border-gray-200 dark:border-zinc-700 bg-gray-50/70 dark:bg-zinc-900/50 p-5 space-y-4 ${
        mode === 'inline' ? 'lg:sticky lg:top-24' : ''
      }`}
    >
      <div className="space-y-1.5 border-b border-gray-200/80 dark:border-zinc-700 pb-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2
            id={`rsvp-workspace-party-heading-${surfaceId}`}
            className="text-base sm:text-lg font-bold text-[var(--color-primary-text)] dark:text-red-300"
          >
            1. Household Party &amp; Standing Allergies
          </h2>
          {householdName && (
            <span className="inline-flex items-center rounded-full bg-white dark:bg-zinc-800 px-2.5 py-0.5 text-xs font-semibold text-gray-800 dark:text-zinc-100 border border-gray-200 dark:border-zinc-700">
              {householdName}
            </span>
          )}
        </div>
        <p className="text-xs leading-relaxed text-gray-600 dark:text-zinc-300">
          Companion full names and standing allergies entered here carry across every invited
          wedding event automatically.
        </p>
      </div>

      {isRelationalMode ? (
        <div className="space-y-3.5">
          {partyDrafts.map((member) => {
            const memberError = partyFieldErrors[member.id] || plusOneEventErrorById[member.id];
            return (
              <WorkspacePartyMemberCard
                key={member.id}
                member={member}
                isExpanded={Boolean(expandedMemberIds[member.id])}
                isAttendingAny={Boolean(plusOneAttendingById[member.id])}
                memberError={memberError}
                contactErrors={partyContactErrors[member.id]}
                effectiveRsvpOpen={effectiveRsvpOpen}
                isControlDisabled={isControlDisabled}
                hasWorkspaceAlert={hasWorkspaceAlert}
                onUpdatePartyDraft={onUpdatePartyDraft}
                onToggleExpanded={onToggleExpanded}
              />
            );
          })}

          {rosterError && (
            <div
              role="alert"
              data-testid="household-roster-save-error-alert"
              className="rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 px-3.5 py-2.5 text-xs text-rose-800 dark:text-rose-200 flex items-center justify-between gap-3"
            >
              <span className="font-medium leading-snug">{rosterError}</span>
              {effectiveRsvpOpen && canSaveRoster && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  busy={isSavingRosterOnly}
                  onClick={onSaveRosterOnly}
                  data-testid="retry-save-party-roster-button"
                  className="shrink-0"
                >
                  Retry Save
                </Button>
              )}
            </div>
          )}

          {effectiveRsvpOpen && canSaveRoster && isPartyDirty && (
            <div className="pt-1 flex justify-end">
              <Button
                type="button"
                variant="outline"
                size="sm"
                busy={isSavingRosterOnly}
                onClick={onSaveRosterOnly}
                data-testid="save-party-roster-button"
              >
                {isSavingRosterOnly ? 'Saving Party...' : 'Save Party Details'}
              </Button>
            </div>
          )}
        </div>
      ) : (
        <div className="rounded-xl border border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-sm text-gray-900 dark:text-zinc-100">
              {resolvedGuestName || 'Primary Guest'}
            </span>
            <span className="inline-flex items-center rounded-md bg-gray-100 dark:bg-zinc-700 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-gray-800 dark:text-zinc-100">
              Household
            </span>
          </div>
          {effectiveRsvpOpen ? (
            <FormGroup busy={isControlDisabled}>
              <Label
                htmlFor={`legacy-standing-dietary-${surfaceId}`}
                className="text-xs font-semibold text-gray-700 dark:text-zinc-200"
              >
                Standing Allergies &amp; Dietary Notes
              </Label>
              <Input
                id={`legacy-standing-dietary-${surfaceId}`}
                type="text"
                sizeVariant="compact"
                maxLength={500}
                busy={isControlDisabled}
                value={legacyStandingDietary}
                onChange={(e) => onLegacyStandingDietaryChange(e.target.value)}
                placeholder="Applies to all non-declined events"
              />
            </FormGroup>
          ) : (
            <p className="text-xs text-gray-600 dark:text-zinc-300">
              Standing Note: {legacyStandingDietary.trim() || 'None noted'}
            </p>
          )}
        </div>
      )}
    </section>
  );
}, areWorkspacePartyRailPropsEqual);
