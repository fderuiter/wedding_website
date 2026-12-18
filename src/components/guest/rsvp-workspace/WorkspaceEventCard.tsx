'use client';

import { memo } from 'react';
import AddToCalendar from '@/components/AddToCalendar';
import { AccessibleExternalLink } from '@/components/ui/AccessibleExternalLink';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { LiveStatusRegion } from '@/components/ui/LiveStatusRegion';
import { FormGroup, FormMessage, Input, Label, Select } from '@/components/ui/forms';
import { ToggleButtonGroup } from '@/components/ui/ToggleButtonGroup';
import type { CustomRsvpQuestionDTO, MealOptionDTO } from '@/features/sub-events';
import type { GuestHouseholdMemberItem } from '@/hooks/useGuestAddressPortal';
import type {
  ScheduleMemberRsvpItem,
  SubEventRsvpData,
  SubEventRsvpItemState,
} from '@/hooks/useScheduleRsvpManager';
import type { CalendarEvent } from '@/utils/calendar';
import { joinEventLocations, resolveDirectionsUrl } from '@/utils/maps';
import {
  MAX_RSVP_PLUS_ONE_COUNT,
  isPlaceholderPlusOneName,
} from '@/utils/rsvpPromptsRuntime';
import {
  LEGACY_ATTENDANCE_OPTIONS,
  RELATIONAL_ATTENDANCE_OPTIONS,
  arePartyDisplayFieldsEqual,
  buildWorkspaceCalendarEvent,
  formatRoleLabel,
  formatWorkspaceEventDateTime,
} from './helpers';
import type { PartyMemberDraft, WorkspaceEventItem } from './types';

interface WorkspaceEventMetaBarProps {
  eventId: string;
  dateTimeLabel: string;
  locationDisplay: string;
  attireText: string;
  fullEventLocation: string;
  directionsUrl?: string;
  calendarEvent: CalendarEvent | null;
  showAddToCalendar: boolean;
}

function WorkspaceEventMetaBar({
  eventId,
  dateTimeLabel,
  locationDisplay,
  attireText,
  fullEventLocation,
  directionsUrl,
  calendarEvent,
  showAddToCalendar,
}: WorkspaceEventMetaBarProps) {
  const showCalendar = showAddToCalendar && Boolean(calendarEvent);
  const locationAndAttire = [locationDisplay, attireText].filter(Boolean).join(' · ');

  if (!dateTimeLabel && !locationAndAttire && !directionsUrl && !showCalendar) {
    return null;
  }

  return (
    <div data-testid={`rsvp-event-meta-${eventId}`} className="space-y-1.5 pt-1">
      {dateTimeLabel && (
        <p className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-medium text-gray-800 dark:text-zinc-100">
          <Icon
            name="Clock"
            className="h-3.5 w-3.5 shrink-0 text-[var(--color-primary-text)] dark:text-red-300"
          />
          <span>{dateTimeLabel}</span>
        </p>
      )}
      {(locationAndAttire || directionsUrl) && (
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-gray-600 dark:text-zinc-300">
          {locationAndAttire && <span>{locationAndAttire}</span>}
          {directionsUrl && (
            <AccessibleExternalLink
              href={directionsUrl}
              srContext={fullEventLocation ? `to ${fullEventLocation}` : undefined}
              data-testid={`rsvp-event-directions-${eventId}`}
              className="inline-flex items-center gap-1 min-h-11 min-w-11 px-2 py-1 -my-2 rounded-md font-semibold text-[var(--color-primary-text)] dark:text-red-300 underline underline-offset-2 hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-1 transition-opacity"
            >
              <Icon name="MapPin" size={14} className="shrink-0" />
              <span>Get Directions</span>
            </AccessibleExternalLink>
          )}
        </div>
      )}
      {showCalendar && calendarEvent && (
        <div className="pt-1" data-testid={`rsvp-event-calendar-${eventId}`}>
          <AddToCalendar
            event={calendarEvent}
            eventId={eventId}
            downloadUrl={`/api/schedule/${eventId}/ics`}
            variant="compact"
          />
        </div>
      )}
    </div>
  );
}

interface WorkspaceEventMemberRowProps {
  surfaceId: string;
  eventId: string;
  eventTitle: string;
  memberId: string;
  memberRole: GuestHouseholdMemberItem['role'];
  memberTrimmedName: string;
  memberTrimmedDietaryNotes: string;
  memberStatus: 'attending' | 'declined' | 'pending';
  memberMealId: string;
  memberStatusError?: string;
  memberMealError?: string;
  eventMealOptions: MealOptionDTO[];
  isControlDisabled: boolean;
  hasWorkspaceAlert: boolean;
  onUpdateMemberRsvp: (
    _subEventId: string,
    _householdMemberId: string,
    _patch: Partial<Omit<ScheduleMemberRsvpItem, 'householdMemberId'>>
  ) => void;
}

const WorkspaceEventMemberRow = memo(function WorkspaceEventMemberRow({
  surfaceId,
  eventId,
  eventTitle,
  memberId,
  memberRole,
  memberTrimmedName,
  memberTrimmedDietaryNotes,
  memberStatus,
  memberMealId,
  memberStatusError,
  memberMealError,
  eventMealOptions,
  isControlDisabled,
  hasWorkspaceAlert,
  onUpdateMemberRsvp,
}: WorkspaceEventMemberRowProps) {
  const selectedMealObj = eventMealOptions.find((m) => m.id === memberMealId);
  const mealSelectId = `workspace-meal-${surfaceId}-${eventId}-${memberId}`;
  const displayMemberName =
    memberTrimmedName || (memberRole === 'PLUS_ONE' ? 'Plus-One Guest' : 'Household Member');

  return (
    <div
      data-testid={`rsvp-member-row-${eventId}-${memberId}`}
      className="py-3.5 first:pt-0 last:pb-0 grid grid-cols-1 md:grid-cols-12 gap-3 items-start"
    >
      <div className="md:col-span-4 space-y-1">
        <div className="font-semibold text-sm text-gray-900 dark:text-zinc-100">
          {displayMemberName}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-gray-600 dark:text-zinc-300">
          <span>{formatRoleLabel(memberRole)}</span>
          {memberRole === 'CHILD' && (
            <span className="inline-flex items-center rounded bg-amber-100 dark:bg-amber-950/60 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-700">
              Kids Meal
            </span>
          )}
          {memberTrimmedDietaryNotes && (
            <span className="inline-flex items-center rounded bg-rose-50 dark:bg-rose-950/50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-800 dark:text-rose-200 border border-rose-200 dark:border-rose-800">
              {memberTrimmedDietaryNotes}
            </span>
          )}
        </div>
      </div>

      <div className={eventMealOptions.length > 0 ? 'md:col-span-4' : 'md:col-span-8'}>
        <FormGroup
          state={memberStatusError ? 'error' : 'default'}
          busy={isControlDisabled}
          className="space-y-1"
        >
          <ToggleButtonGroup
            mode="radiogroup"
            activateOnFocus={false}
            aria-label={`Attendance for ${displayMemberName} at ${eventTitle}`}
            aria-invalid={memberStatusError ? true : undefined}
            data-rsvp-status-invalid={memberStatusError ? 'true' : undefined}
            busy={isControlDisabled}
            value={memberStatus === 'pending' ? null : memberStatus}
            onChange={(st) =>
              onUpdateMemberRsvp(eventId, memberId, {
                status: st,
              })
            }
            className="flex flex-wrap gap-1.5 bg-transparent dark:bg-transparent p-0 border-0 rounded-none"
            options={RELATIONAL_ATTENDANCE_OPTIONS}
          />
          {memberStatusError && (
            <FormMessage role={hasWorkspaceAlert ? 'none' : undefined} className="mt-1">
              {memberStatusError}
            </FormMessage>
          )}
        </FormGroup>
      </div>

      {eventMealOptions.length > 0 && (
        <div className="md:col-span-4">
          {memberStatus === 'attending' ? (
            <FormGroup
              required
              state={memberMealError ? 'error' : 'default'}
              busy={isControlDisabled}
              className="mb-0"
            >
              <Label htmlFor={mealSelectId} className="sr-only">
                {`Entrée selection for ${displayMemberName} at ${eventTitle}`}
              </Label>
              <Select
                id={mealSelectId}
                aria-label={`Entrée selection for ${displayMemberName} at ${eventTitle}`}
                busy={isControlDisabled}
                value={memberMealId}
                onChange={(e) => {
                  if (isControlDisabled) return;
                  onUpdateMemberRsvp(eventId, memberId, {
                    mealOptionId: e.target.value,
                  });
                }}
                style={{ borderRadius: '0.5rem' }}
                className="h-auto px-3 py-1.5 text-xs rounded-lg bg-white dark:bg-zinc-700 text-gray-900 dark:text-white"
              >
                <option value="">Select an entrée...</option>
                {memberMealId && !selectedMealObj && (
                  <option value={memberMealId}>
                    {`${memberMealId} (Unavailable — previously selected)`}
                  </option>
                )}
                {eventMealOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.dietaryTags.length > 0
                      ? `${opt.label} (${opt.dietaryTags.join(', ')})`
                      : opt.label}
                  </option>
                ))}
              </Select>
              {selectedMealObj?.description && (
                <p
                  data-testid={`rsvp-meal-description-${eventId}-${memberId}`}
                  className="mt-1.5 text-xs leading-snug text-gray-600 dark:text-zinc-300"
                >
                  {selectedMealObj.description}
                </p>
              )}
              {memberMealError && (
                <FormMessage role={hasWorkspaceAlert ? 'none' : undefined}>
                  {memberMealError}
                </FormMessage>
              )}
            </FormGroup>
          ) : memberStatus === 'declined' ? (
            <span className="inline-flex items-center px-2.5 py-1 rounded-md text-xs font-medium bg-gray-100 dark:bg-zinc-800 text-gray-600 dark:text-zinc-300 border border-gray-200 dark:border-zinc-700">
              Not attending
            </span>
          ) : (
            <span className="text-xs text-gray-600 dark:text-zinc-300 italic">
              Select attendance first
            </span>
          )}
        </div>
      )}
    </div>
  );
});

interface WorkspaceEventCustomQuestionsSectionProps {
  surfaceId: string;
  eventId: string;
  eventCustomQuestions: CustomRsvpQuestionDTO[];
  customAnswers: Record<string, string>;
  fieldErrors: Record<string, string>;
  isControlDisabled: boolean;
  hasWorkspaceAlert: boolean;
  onUpdateRsvp: (_subEventId: string, _updates: Partial<SubEventRsvpData>) => void;
}

const WorkspaceEventCustomQuestionsSection = memo(function WorkspaceEventCustomQuestionsSection({
  surfaceId,
  eventId,
  eventCustomQuestions,
  customAnswers,
  fieldErrors,
  isControlDisabled,
  hasWorkspaceAlert,
  onUpdateRsvp,
}: WorkspaceEventCustomQuestionsSectionProps) {
  return (
    <div
      data-testid={`rsvp-questions-${eventId}`}
      className="rounded-xl border border-gray-200 dark:border-zinc-700 bg-gray-50/80 dark:bg-zinc-900/60 p-3.5 space-y-2.5"
    >
      <p className="text-xs font-semibold text-gray-800 dark:text-zinc-200">
        Additional RSVP Questions
      </p>
      <div className="space-y-2.5">
        {eventCustomQuestions.map((question) => {
          const qControlId = `workspace-q-${surfaceId}-${eventId}-${question.id}`;
          const currentAnswer = customAnswers[question.id] ?? '';
          const questionError = fieldErrors[`customAnswers.${question.id}`];

          return (
            <FormGroup
              key={question.id}
              required={question.required}
              state={questionError ? 'error' : 'default'}
              busy={isControlDisabled}
            >
              <Label
                htmlFor={qControlId}
                className="text-xs font-medium text-gray-700 dark:text-zinc-300 mb-1"
              >
                {question.prompt}
              </Label>
              {question.type === 'choice' ? (
                <Select
                  id={qControlId}
                  busy={isControlDisabled}
                  value={currentAnswer}
                  onChange={(e) => {
                    if (isControlDisabled) return;
                    onUpdateRsvp(eventId, {
                      customAnswers: {
                        ...customAnswers,
                        [question.id]: e.target.value,
                      },
                    });
                  }}
                  style={{ borderRadius: '0.5rem' }}
                  className="h-auto px-3 py-1.5 text-xs rounded-lg bg-white dark:bg-zinc-700 text-gray-900 dark:text-white"
                >
                  <option value="">Select an option...</option>
                  {currentAnswer && !question.options.includes(currentAnswer) && (
                    <option value={currentAnswer}>
                      {`${currentAnswer} (Unavailable — previously selected)`}
                    </option>
                  )}
                  {question.options.map((choice) => (
                    <option key={choice} value={choice}>
                      {choice}
                    </option>
                  ))}
                </Select>
              ) : (
                <Input
                  id={qControlId}
                  type="text"
                  sizeVariant="compact"
                  busy={isControlDisabled}
                  value={currentAnswer}
                  onChange={(e) => {
                    if (isControlDisabled) return;
                    onUpdateRsvp(eventId, {
                      customAnswers: {
                        ...customAnswers,
                        [question.id]: e.target.value,
                      },
                    });
                  }}
                  style={{ borderRadius: '0.5rem' }}
                  className="h-auto px-3 py-1.5 text-xs rounded-lg bg-white dark:bg-zinc-700 text-gray-900 dark:text-white"
                />
              )}
              {questionError && (
                <FormMessage role={hasWorkspaceAlert ? 'none' : undefined}>
                  {questionError}
                </FormMessage>
              )}
            </FormGroup>
          );
        })}
      </div>
    </div>
  );
});

interface WorkspaceEventCardProps {
  surfaceId: string;
  event: WorkspaceEventItem;
  itemState?: SubEventRsvpItemState;
  partyDrafts: PartyMemberDraft[];
  isRelationalMode: boolean;
  effectiveRsvpOpen: boolean;
  effectiveTimezone: string;
  showAddToCalendar?: boolean;
  headingLevel?: 'h3' | 'h4';
  resolvedGuestName: string;
  resolvedMaxPlusOnes: number | undefined;
  isControlDisabled: boolean;
  hasWorkspaceAlert: boolean;
  hasWorkspaceStatus?: boolean;
  onUpdateRsvp: (_subEventId: string, _updates: Partial<SubEventRsvpData>) => void;
  onUpdateMemberRsvp: (
    _subEventId: string,
    _householdMemberId: string,
    _patch: Partial<Omit<ScheduleMemberRsvpItem, 'householdMemberId'>>
  ) => void;
  onUpdateAllMembersRsvp?: (_subEventId: string, _status: 'attending' | 'declined') => void;
  onSubmitSingle?: (_subEventId: string) => void;
}

function areWorkspaceEventCardPropsEqual(
  prev: WorkspaceEventCardProps,
  next: WorkspaceEventCardProps
): boolean {
  return (
    prev.surfaceId === next.surfaceId &&
    prev.event === next.event &&
    prev.itemState === next.itemState &&
    arePartyDisplayFieldsEqual(prev.partyDrafts, next.partyDrafts) &&
    prev.isRelationalMode === next.isRelationalMode &&
    prev.effectiveRsvpOpen === next.effectiveRsvpOpen &&
    prev.effectiveTimezone === next.effectiveTimezone &&
    prev.showAddToCalendar === next.showAddToCalendar &&
    prev.headingLevel === next.headingLevel &&
    prev.resolvedGuestName === next.resolvedGuestName &&
    prev.resolvedMaxPlusOnes === next.resolvedMaxPlusOnes &&
    prev.isControlDisabled === next.isControlDisabled &&
    prev.hasWorkspaceAlert === next.hasWorkspaceAlert &&
    prev.hasWorkspaceStatus === next.hasWorkspaceStatus &&
    prev.onUpdateRsvp === next.onUpdateRsvp &&
    prev.onUpdateMemberRsvp === next.onUpdateMemberRsvp &&
    prev.onUpdateAllMembersRsvp === next.onUpdateAllMembersRsvp &&
    prev.onSubmitSingle === next.onSubmitSingle
  );
}

export const WorkspaceEventCard = memo(function WorkspaceEventCard({
  surfaceId,
  event,
  itemState,
  partyDrafts,
  isRelationalMode,
  effectiveRsvpOpen,
  effectiveTimezone,
  showAddToCalendar = true,
  headingLevel = 'h3',
  resolvedGuestName,
  resolvedMaxPlusOnes,
  isControlDisabled,
  hasWorkspaceAlert,
  hasWorkspaceStatus = false,
  onUpdateRsvp,
  onUpdateMemberRsvp,
  onUpdateAllMembersRsvp,
  onSubmitSingle,
}: WorkspaceEventCardProps) {
  const EventHeading = headingLevel;
  const dateTimeLabel = formatWorkspaceEventDateTime(
    event.startTime,
    event.endTime,
    effectiveTimezone
  );
  const locationDisplay = [event.locationName, event.location]
    .map((p) => p.trim())
    .filter(Boolean)
    .join(' — ');
  const fullEventLocation = joinEventLocations(event.locationName, event.location);
  const directionsUrl = fullEventLocation
    ? resolveDirectionsUrl({ directions: fullEventLocation })
    : undefined;
  const attireText = event.attireRules?.trim() ?? '';
  const descriptionText = event.description?.trim() ?? '';
  const calendarEvent = showAddToCalendar
    ? buildWorkspaceCalendarEvent(event, effectiveTimezone)
    : null;

  if (event.isReadOnly || !itemState) {
    return (
      <article
        data-testid={`rsvp-info-only-${event.id}`}
        className="rounded-2xl border border-gray-200 dark:border-zinc-700 bg-gray-50/70 dark:bg-zinc-900/50 p-5 space-y-2"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <EventHeading className="text-base font-bold text-gray-900 dark:text-zinc-100">
            {event.title}
          </EventHeading>
          <span className="inline-flex items-center rounded-full bg-gray-200 dark:bg-zinc-700 px-2.5 py-0.5 text-xs font-semibold text-gray-700 dark:text-zinc-200">
            No RSVP Needed
          </span>
        </div>
        <WorkspaceEventMetaBar
          eventId={event.id}
          dateTimeLabel={dateTimeLabel}
          locationDisplay={locationDisplay}
          attireText={attireText}
          fullEventLocation={fullEventLocation}
          directionsUrl={directionsUrl}
          calendarEvent={calendarEvent}
          showAddToCalendar={showAddToCalendar}
        />
        {descriptionText && (
          <p
            data-testid={`rsvp-event-description-${event.id}`}
            className="text-sm text-gray-700 dark:text-zinc-300 leading-relaxed"
          >
            {descriptionText}
          </p>
        )}
      </article>
    );
  }

  const eventMealOptions = event.mealOptions;
  const eventCustomQuestions = event.customQuestions;

  if (!effectiveRsvpOpen) {
    const savedRsvp = itemState.baseline;
    const statusLabel =
      savedRsvp.status === 'attending'
        ? 'Attending'
        : savedRsvp.status === 'declined'
          ? 'Declined'
          : 'Pending';
    const statusBadgeClass =
      savedRsvp.status === 'attending'
        ? 'bg-emerald-100 text-emerald-900 dark:bg-emerald-900/50 dark:text-emerald-200 border-emerald-300 dark:border-emerald-700'
        : savedRsvp.status === 'declined'
          ? 'bg-rose-100 text-rose-900 dark:bg-rose-900/50 dark:text-rose-200 border-rose-300 dark:border-rose-700'
          : 'bg-gray-200 text-gray-800 dark:bg-zinc-700 dark:text-zinc-200 border-gray-300 dark:border-zinc-600';
    const savedPlusOnes = savedRsvp.status === 'declined' ? 0 : savedRsvp.plusOneCount;
    const savedPlusOneNames =
      savedRsvp.status === 'declined'
        ? []
        : savedRsvp.plusOneNames.filter(
          (n) => n.trim().length > 0 && !isPlaceholderPlusOneName(n)
        );
    const mealMap = new Map(eventMealOptions.map((m) => [m.id, m]));
    const savedMealsSummary =
      isRelationalMode && Array.isArray(savedRsvp.memberRsvps)
        ? partyDrafts
          .map((member) => {
            const mr = savedRsvp.memberRsvps?.find((r) => r.householdMemberId === member.id);
            if (!mr || mr.status !== 'attending') return null;
            const opt = mr.mealOptionId ? mealMap.get(mr.mealOptionId) : null;
            const labelName = member.fullName.trim() || 'Plus-One Guest';
            return opt ? `${labelName}: ${opt.label}` : `${labelName}: Attending`;
          })
          .filter(Boolean)
          .join('; ')
        : savedRsvp.status === 'attending' && eventMealOptions.length > 0
          ? savedRsvp.mealSelections
            .map((optId, idx) => {
              if (!optId) return null;
              const opt = mealMap.get(optId);
              const who =
                idx === 0
                  ? resolvedGuestName || 'Primary Guest'
                  : savedPlusOneNames[idx - 1] || 'Companion';
              return `${who}: ${opt?.label || optId}`;
            })
            .filter(Boolean)
            .join('; ')
          : '';

    const questionById = new Map(eventCustomQuestions.map((q) => [q.id, q]));
    const savedCustomAnswerEntries: Array<{ id: string; prompt: string; answer: string }> =
      savedRsvp.status !== 'declined'
        ? (() => {
          const seen = new Set<string>();
          const entries: Array<{ id: string; prompt: string; answer: string }> = [];
          for (const question of eventCustomQuestions) {
            const ans = (savedRsvp.customAnswers[question.id] ?? '').trim();
            if (ans) {
              seen.add(question.id);
              entries.push({ id: question.id, prompt: question.prompt, answer: ans });
            }
          }
          for (const [qId, rawVal] of Object.entries(savedRsvp.customAnswers ?? {})) {
            const ans = typeof rawVal === 'string' ? rawVal.trim() : '';
            if (!ans || seen.has(qId)) continue;
            entries.push({
              id: qId,
              prompt: questionById.get(qId)?.prompt || qId,
              answer: ans,
            });
          }
          return entries;
        })()
        : [];

    return (
      <article
        data-testid={`rsvp-readonly-${event.id}`}
        className="rounded-2xl border border-gray-200 dark:border-zinc-700 bg-gray-50 dark:bg-zinc-800/80 p-5 space-y-3 text-gray-900 dark:text-white"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-1">
            <EventHeading className="font-bold text-base">{event.title}</EventHeading>
            <WorkspaceEventMetaBar
              eventId={event.id}
              dateTimeLabel={dateTimeLabel}
              locationDisplay={locationDisplay}
              attireText={attireText}
              fullEventLocation={fullEventLocation}
              directionsUrl={directionsUrl}
              calendarEvent={calendarEvent}
              showAddToCalendar={showAddToCalendar}
            />
            {descriptionText && (
              <p
                data-testid={`rsvp-event-description-${event.id}`}
                className="text-sm text-gray-700 dark:text-zinc-300 leading-relaxed pt-0.5"
              >
                {descriptionText}
              </p>
            )}
          </div>
          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-gray-200 dark:bg-zinc-700 text-gray-700 dark:text-zinc-200 shrink-0">
            RSVPs Closed
          </span>
        </div>

        <dl className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs pt-2 border-t border-gray-200 dark:border-zinc-700">
          <div>
            <dt className="font-semibold text-gray-600 dark:text-zinc-400 mb-1">
              Attendance Status
            </dt>
            <dd>
              <span
                className={`inline-flex items-center px-2.5 py-0.5 rounded-md font-semibold border ${statusBadgeClass}`}
              >
                {statusLabel}
              </span>
            </dd>
          </div>
          <div>
            <dt className="font-semibold text-gray-600 dark:text-zinc-400 mb-1">Plus-One Guests</dt>
            <dd className="font-medium text-gray-900 dark:text-zinc-100">
              {savedPlusOnes}
              {savedPlusOneNames.length > 0 && ` (${savedPlusOneNames.join(', ')})`}
            </dd>
          </div>
          <div>
            <dt className="font-semibold text-gray-600 dark:text-zinc-400 mb-1">Dietary Notes</dt>
            <dd className="font-medium text-gray-900 dark:text-zinc-100">
              {savedRsvp.dietaryNotes ? savedRsvp.dietaryNotes : 'None noted'}
            </dd>
          </div>
          {savedMealsSummary && (
            <div className="sm:col-span-3">
              <dt className="font-semibold text-gray-600 dark:text-zinc-400 mb-1">
                {eventMealOptions.length > 0 ? 'Entrée Selections' : 'Household Attendance'}
              </dt>
              <dd className="font-medium text-gray-900 dark:text-zinc-100">{savedMealsSummary}</dd>
            </div>
          )}
          {savedCustomAnswerEntries.map((entry) => (
            <div key={entry.id} className="sm:col-span-3">
              <dt className="font-semibold text-gray-600 dark:text-zinc-400 mb-1">
                {entry.prompt}
              </dt>
              <dd className="font-medium text-gray-900 dark:text-zinc-100">{entry.answer}</dd>
            </div>
          ))}
        </dl>
      </article>
    );
  }

  if (isRelationalMode) {
    const memberRsvpList = Array.isArray(itemState.current.memberRsvps)
      ? itemState.current.memberRsvps
      : [];
    const memberRsvpById = new Map(memberRsvpList.map((mr) => [mr.householdMemberId, mr]));
    const attendingCount = partyDrafts.filter(
      (m) => memberRsvpById.get(m.id)?.status === 'attending'
    ).length;
    const declinedCount = partyDrafts.filter(
      (m) => memberRsvpById.get(m.id)?.status === 'declined'
    ).length;
    const respondedCount = attendingCount + declinedCount;
    const anyAttending = attendingCount > 0;
    const hasAnyResponse = respondedCount > 0;
    const allAttending = partyDrafts.length > 0 && attendingCount === partyDrafts.length;
    const allDeclined = partyDrafts.length > 0 && declinedCount === partyDrafts.length;
    const showBulkToggles = partyDrafts.length > 1 && effectiveRsvpOpen && Boolean(onUpdateAllMembersRsvp);

    return (
      <article
        data-testid={`rsvp-card-${event.id}`}
        aria-labelledby={`workspace-event-heading-${surfaceId}-${event.id}`}
        className={`rounded-2xl border p-5 space-y-4 transition-colors ${
          itemState.state === 'error'
            ? 'border-rose-300 dark:border-rose-800 bg-rose-50/40 dark:bg-rose-950/20'
            : itemState.isDirty
              ? 'border-amber-300 dark:border-amber-700 bg-amber-50/30 dark:bg-amber-950/15'
              : 'border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-800/90'
        }`}
      >
        <div className="flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-gray-100 dark:border-zinc-700">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <EventHeading
                id={`workspace-event-heading-${surfaceId}-${event.id}`}
                className="text-base sm:text-lg font-bold text-gray-900 dark:text-zinc-100"
              >
                {event.title}
              </EventHeading>
              {event.isPrivate && (
                <span className="inline-flex items-center rounded-full bg-amber-100 dark:bg-amber-900/60 px-2 py-0.5 text-[11px] font-semibold text-amber-900 dark:text-amber-100 border border-amber-300 dark:border-amber-700">
                  Private Invite
                </span>
              )}
              {itemState.isDirty && (
                <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-amber-100 dark:bg-amber-900/60 text-amber-900 dark:text-amber-200">
                  Unsaved
                </span>
              )}
            </div>
            <WorkspaceEventMetaBar
              eventId={event.id}
              dateTimeLabel={dateTimeLabel}
              locationDisplay={locationDisplay}
              attireText={attireText}
              fullEventLocation={fullEventLocation}
              directionsUrl={directionsUrl}
              calendarEvent={calendarEvent}
              showAddToCalendar={showAddToCalendar}
            />
            {descriptionText && (
              <p
                data-testid={`rsvp-event-description-${event.id}`}
                className="text-sm text-gray-700 dark:text-zinc-300 leading-relaxed pt-0.5"
              >
                {descriptionText}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span
              data-testid={`rsvp-attending-counter-${event.id}`}
              className={`inline-flex items-center rounded-full px-3 py-1 text-xs font-semibold border ${
                allAttending
                  ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-200 border-emerald-300 dark:border-emerald-700'
                  : 'bg-gray-100 dark:bg-zinc-900 text-gray-800 dark:text-zinc-200 border-gray-200 dark:border-zinc-700'
              }`}
            >
              {hasAnyResponse ? (
                `${attendingCount} of ${partyDrafts.length} Attending`
              ) : (
                <>
                  Undecided · Optional
                  <span className="sr-only">{` (${attendingCount} of ${partyDrafts.length} Attending)`}</span>
                </>
              )}
            </span>

            {showBulkToggles && (
              <>
                <button
                  type="button"
                  data-testid={`rsvp-all-attending-${event.id}`}
                  aria-label={`All Attending for ${event.title}`}
                  aria-pressed={allAttending}
                  disabled={isControlDisabled}
                  onClick={() => onUpdateAllMembersRsvp?.(event.id, 'attending')}
                  className={`inline-flex items-center rounded-full px-3 py-1 text-xs font-semibold border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:ring-emerald-600 disabled:opacity-50 disabled:cursor-not-allowed ${
                    allAttending
                      ? 'border-emerald-700 dark:border-emerald-500 bg-emerald-50 dark:bg-emerald-950/60 text-emerald-900 dark:text-emerald-100'
                      : 'border-gray-300 dark:border-zinc-600 bg-white dark:bg-zinc-800 text-gray-700 dark:text-zinc-200 hover:bg-gray-50 dark:hover:bg-zinc-700'
                  }`}
                >
                  All Attending
                </button>
                <button
                  type="button"
                  data-testid={`rsvp-all-declined-${event.id}`}
                  aria-label={`All Declined for ${event.title}`}
                  aria-pressed={allDeclined}
                  disabled={isControlDisabled}
                  onClick={() => onUpdateAllMembersRsvp?.(event.id, 'declined')}
                  className={`inline-flex items-center rounded-full px-3 py-1 text-xs font-semibold border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:ring-rose-600 disabled:opacity-50 disabled:cursor-not-allowed ${
                    allDeclined
                      ? 'border-rose-700 dark:border-rose-500 bg-rose-50 dark:bg-rose-950/60 text-rose-900 dark:text-rose-100'
                      : 'border-gray-300 dark:border-zinc-600 bg-white dark:bg-zinc-800 text-gray-700 dark:text-zinc-200 hover:bg-gray-50 dark:hover:bg-zinc-700'
                  }`}
                >
                  All Declined
                </button>
              </>
            )}
          </div>
        </div>

        <div className="divide-y divide-gray-100 dark:divide-zinc-700/80">
          {partyDrafts.map((member) => {
            const mr = memberRsvpById.get(member.id);
            return (
              <WorkspaceEventMemberRow
                key={member.id}
                surfaceId={surfaceId}
                eventId={event.id}
                eventTitle={event.title}
                memberId={member.id}
                memberRole={member.role}
                memberTrimmedName={member.fullName.trim()}
                memberTrimmedDietaryNotes={member.dietaryNotes.trim()}
                memberStatus={mr?.status ?? 'pending'}
                memberMealId={mr?.mealOptionId ?? ''}
                memberStatusError={itemState.fieldErrors[`memberStatus.${member.id}`]}
                memberMealError={itemState.fieldErrors[`memberMeal.${member.id}`]}
                eventMealOptions={eventMealOptions}
                isControlDisabled={isControlDisabled}
                hasWorkspaceAlert={hasWorkspaceAlert}
                onUpdateMemberRsvp={onUpdateMemberRsvp}
              />
            );
          })}
        </div>

        {anyAttending && eventCustomQuestions.length > 0 && (
          <WorkspaceEventCustomQuestionsSection
            surfaceId={surfaceId}
            eventId={event.id}
            eventCustomQuestions={eventCustomQuestions}
            customAnswers={itemState.current.customAnswers}
            fieldErrors={itemState.fieldErrors}
            isControlDisabled={isControlDisabled}
            hasWorkspaceAlert={hasWorkspaceAlert}
            onUpdateRsvp={onUpdateRsvp}
          />
        )}

        <FormGroup busy={isControlDisabled}>
          <Label
            htmlFor={`workspace-event-dietary-${surfaceId}-${event.id}`}
            className="text-xs font-semibold text-gray-700 dark:text-zinc-300 mb-1"
          >
            Event-Specific Catering Note (Optional)
          </Label>
          <Input
            id={`workspace-event-dietary-${surfaceId}-${event.id}`}
            type="text"
            sizeVariant="compact"
            busy={isControlDisabled}
            value={itemState.current.dietaryNotes}
            onChange={(e) => onUpdateRsvp(event.id, { dietaryNotes: e.target.value })}
            placeholder="Standing allergies carry over automatically; add any event-specific note here"
            style={{ borderRadius: '0.5rem' }}
            className="h-auto px-3 py-1.5 text-xs rounded-lg bg-white dark:bg-zinc-700 text-gray-900 dark:text-white"
          />
        </FormGroup>

        {!hasAnyResponse && (
          <p className="text-xs text-gray-600 dark:text-zinc-400 italic">
            No selection yet — skipped until you respond
          </p>
        )}

        {onSubmitSingle && (
          <div className="pt-3 border-t border-gray-100 dark:border-zinc-700 flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs">
              {itemState.state === 'success' && itemState.message && (
                hasWorkspaceStatus ? (
                  <span className="font-medium text-emerald-700 dark:text-emerald-300">
                    {itemState.message}
                  </span>
                ) : (
                  <LiveStatusRegion
                    as="span"
                    visuallyHidden={false}
                    className="font-medium text-emerald-700 dark:text-emerald-300"
                  >
                    {itemState.message}
                  </LiveStatusRegion>
                )
              )}
              {itemState.state === 'error' && itemState.error && !hasWorkspaceAlert && (
                <span role="alert" className="font-medium text-rose-700 dark:text-rose-300">
                  {itemState.error}
                </span>
              )}
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!hasAnyResponse || isControlDisabled}
              busy={itemState.isSubmitting}
              onClick={() => onSubmitSingle(event.id)}
              data-testid={`rsvp-save-event-${event.id}`}
            >
              {itemState.isSubmitting ? 'Saving Event RSVP...' : 'Save Event RSVP'}
            </Button>
          </div>
        )}
      </article>
    );
  }

  // Legacy non-relational fallback card (when householdMembers is empty)
  const statusFieldError = itemState.fieldErrors.status;
  const plusOneFieldError = itemState.fieldErrors.plusOneCount;
  const isAttending = itemState.current.status === 'attending';
  const isDeclined = itemState.current.status === 'declined';
  const plusOneMaxAttr =
    typeof resolvedMaxPlusOnes === 'number'
      ? Math.min(MAX_RSVP_PLUS_ONE_COUNT, Math.max(0, resolvedMaxPlusOnes))
      : MAX_RSVP_PLUS_ONE_COUNT;
  const attendingPlusOneCount =
    resolvedMaxPlusOnes === 0 || !isAttending ? 0 : itemState.current.plusOneCount;
  const attendingPartySize = isAttending ? 1 + attendingPlusOneCount : 0;

  return (
    <article
      data-testid={`rsvp-card-${event.id}`}
      aria-labelledby={`workspace-event-heading-${surfaceId}-${event.id}`}
      className={`rounded-2xl border p-5 space-y-4 transition-colors ${
        itemState.state === 'error'
          ? 'border-rose-300 dark:border-rose-800 bg-rose-50/40 dark:bg-rose-950/20'
          : itemState.isDirty
            ? 'border-amber-300 dark:border-amber-700 bg-amber-50/30 dark:bg-amber-950/15'
            : 'border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-800/90'
      }`}
    >
      <div className="space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <EventHeading
            id={`workspace-event-heading-${surfaceId}-${event.id}`}
            className="text-base font-bold text-gray-900 dark:text-zinc-100"
          >
            {event.title}
          </EventHeading>
        </div>
        <WorkspaceEventMetaBar
          eventId={event.id}
          dateTimeLabel={dateTimeLabel}
          locationDisplay={locationDisplay}
          attireText={attireText}
          fullEventLocation={fullEventLocation}
          directionsUrl={directionsUrl}
          calendarEvent={calendarEvent}
          showAddToCalendar={showAddToCalendar}
        />
        {descriptionText && (
          <p
            data-testid={`rsvp-event-description-${event.id}`}
            className="text-sm text-gray-700 dark:text-zinc-300 leading-relaxed pt-0.5"
          >
            {descriptionText}
          </p>
        )}
      </div>

      <FormGroup state={statusFieldError ? 'error' : 'default'} busy={isControlDisabled}>
        <ToggleButtonGroup
          mode="radiogroup"
          activateOnFocus={false}
          aria-labelledby={`workspace-event-heading-${surfaceId}-${event.id}`}
          aria-invalid={statusFieldError ? true : undefined}
          busy={isControlDisabled}
          value={itemState.current.status === 'pending' ? null : itemState.current.status}
          onChange={(st) => onUpdateRsvp(event.id, { status: st })}
          className="flex flex-wrap gap-2 bg-transparent dark:bg-transparent p-0 border-0 rounded-none"
          options={LEGACY_ATTENDANCE_OPTIONS}
        />
        {statusFieldError && (
          <FormMessage role={hasWorkspaceAlert ? 'none' : undefined}>
            {statusFieldError}
          </FormMessage>
        )}
      </FormGroup>

      {resolvedMaxPlusOnes !== 0 && !isDeclined && (
        <FormGroup state={plusOneFieldError ? 'error' : 'default'} busy={isControlDisabled}>
          <Label
            htmlFor={`workspace-plusone-${surfaceId}-${event.id}`}
            className="text-xs font-semibold"
          >
            Additional Guests (Plus-Ones)
          </Label>
          <Input
            id={`workspace-plusone-${surfaceId}-${event.id}`}
            type="number"
            min={0}
            max={plusOneMaxAttr}
            sizeVariant="compact"
            busy={isControlDisabled}
            value={itemState.current.plusOneCount}
            onChange={(e) =>
              onUpdateRsvp(event.id, {
                plusOneCount: Math.max(0, parseInt(e.target.value, 10) || 0),
              })
            }
            className="w-24"
          />
          {plusOneFieldError && (
            <FormMessage role={hasWorkspaceAlert ? 'none' : undefined}>
              {plusOneFieldError}
            </FormMessage>
          )}
        </FormGroup>
      )}

      {isAttending && attendingPlusOneCount > 0 && (
        <div className="space-y-2.5">
          {Array.from({ length: attendingPlusOneCount }).map((_, pIdx) => {
            const nameErr = itemState.fieldErrors[`plusOneNames.${pIdx}`];
            const companionId = `workspace-companion-${surfaceId}-${event.id}-${pIdx}`;
            return (
              <FormGroup
                key={companionId}
                required
                state={nameErr ? 'error' : 'default'}
                busy={isControlDisabled}
              >
                <Label htmlFor={companionId} className="text-xs font-semibold">
                  {`Companion #${pIdx + 1} Full Name`}
                </Label>
                <Input
                  id={companionId}
                  type="text"
                  sizeVariant="compact"
                  busy={isControlDisabled}
                  value={itemState.current.plusOneNames[pIdx] ?? ''}
                  onChange={(e) => {
                    const nextNames = [...itemState.current.plusOneNames];
                    while (nextNames.length <= pIdx) nextNames.push('');
                    nextNames[pIdx] = e.target.value;
                    onUpdateRsvp(event.id, { plusOneNames: nextNames });
                  }}
                  placeholder="e.g. Jordan Taylor"
                />
                {nameErr && (
                  <FormMessage role={hasWorkspaceAlert ? 'none' : undefined}>{nameErr}</FormMessage>
                )}
              </FormGroup>
            );
          })}
        </div>
      )}

      {isAttending && eventMealOptions.length > 0 && (
        <div className="space-y-2.5">
          {Array.from({ length: attendingPartySize }).map((_, idx) => {
            const mealErr = itemState.fieldErrors[`mealSelections.${idx}`];
            const selectedId = itemState.current.mealSelections[idx] ?? '';
            const selectedMealObj = eventMealOptions.find((m) => m.id === selectedId);
            const mealId = `workspace-legacy-meal-${surfaceId}-${event.id}-${idx}`;
            const guestLabel =
              idx === 0
                ? resolvedGuestName || 'Primary Guest'
                : itemState.current.plusOneNames[idx - 1]?.trim() || `Companion #${idx}`;
            return (
              <FormGroup
                key={mealId}
                required
                state={mealErr ? 'error' : 'default'}
                busy={isControlDisabled}
              >
                <Label htmlFor={mealId} className="text-xs font-semibold">
                  {`Entrée Choice for ${guestLabel}`}
                </Label>
                <Select
                  id={mealId}
                  busy={isControlDisabled}
                  value={selectedId}
                  onChange={(e) => {
                    const nextMeals = [...itemState.current.mealSelections];
                    while (nextMeals.length < attendingPartySize) nextMeals.push('');
                    nextMeals[idx] = e.target.value;
                    onUpdateRsvp(event.id, { mealSelections: nextMeals });
                  }}
                >
                  <option value="">Select an entrée...</option>
                  {selectedId && !selectedMealObj && (
                    <option value={selectedId}>
                      {`${selectedId} (Unavailable — previously selected)`}
                    </option>
                  )}
                  {eventMealOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </Select>
                {selectedMealObj?.description && (
                  <p className="mt-1 text-xs text-gray-600 dark:text-zinc-300">
                    {selectedMealObj.description}
                  </p>
                )}
                {mealErr && (
                  <FormMessage role={hasWorkspaceAlert ? 'none' : undefined}>{mealErr}</FormMessage>
                )}
              </FormGroup>
            );
          })}
        </div>
      )}

      {isAttending && eventCustomQuestions.length > 0 && (
        <WorkspaceEventCustomQuestionsSection
          surfaceId={surfaceId}
          eventId={event.id}
          eventCustomQuestions={eventCustomQuestions}
          customAnswers={itemState.current.customAnswers}
          fieldErrors={itemState.fieldErrors}
          isControlDisabled={isControlDisabled}
          hasWorkspaceAlert={hasWorkspaceAlert}
          onUpdateRsvp={onUpdateRsvp}
        />
      )}

      <FormGroup busy={isControlDisabled}>
        <Label
          htmlFor={`workspace-legacy-dietary-${surfaceId}-${event.id}`}
          className="text-xs font-semibold"
        >
          Dietary Notes (Optional)
        </Label>
        <Input
          id={`workspace-legacy-dietary-${surfaceId}-${event.id}`}
          type="text"
          sizeVariant="compact"
          busy={isControlDisabled}
          value={itemState.current.dietaryNotes}
          onChange={(e) => onUpdateRsvp(event.id, { dietaryNotes: e.target.value })}
        />
      </FormGroup>

      {itemState.current.status === 'pending' && (
        <p className="text-xs text-gray-600 dark:text-zinc-400 italic">
          No selection yet — skipped until you respond
        </p>
      )}

      {onSubmitSingle && (
        <div className="pt-3 border-t border-gray-100 dark:border-zinc-700 flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs">
            {itemState.state === 'success' && itemState.message && (
              hasWorkspaceStatus ? (
                <span className="font-medium text-emerald-700 dark:text-emerald-300">
                  {itemState.message}
                </span>
              ) : (
                <LiveStatusRegion
                  as="span"
                  visuallyHidden={false}
                  className="font-medium text-emerald-700 dark:text-emerald-300"
                >
                  {itemState.message}
                </LiveStatusRegion>
              )
            )}
            {itemState.state === 'error' && itemState.error && !hasWorkspaceAlert && (
              <span role="alert" className="font-medium text-rose-700 dark:text-rose-300">
                {itemState.error}
              </span>
            )}
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={itemState.current.status === 'pending' || isControlDisabled}
            busy={itemState.isSubmitting}
            onClick={() => onSubmitSingle(event.id)}
            data-testid={`rsvp-save-event-${event.id}`}
          >
            {itemState.isSubmitting ? 'Saving Event RSVP...' : 'Save Event RSVP'}
          </Button>
        </div>
      )}
    </article>
  );
}, areWorkspaceEventCardPropsEqual);
