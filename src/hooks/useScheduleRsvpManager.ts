'use client';

import { useState, useCallback, useMemo, useRef, useEffect } from 'react';
import {
  MAX_RSVP_PLUS_ONE_COUNT,
  isPlaceholderPlusOneName,
  filterActiveCustomAnswers,
  normalizeMealOptions,
  normalizeCustomQuestions,
  normalizeMealSelections,
  normalizeCustomAnswers,
  normalizePlusOneNames,
  type RsvpDraftData,
} from '@/utils/rsvpPromptsRuntime';
import type {
  MealOptionDTO,
  CustomRsvpQuestionDTO,
  RsvpEmailReceipt,
  SubEventRsvpPartyMemberUpdate,
  SubEventRsvpSubmissionItem,
} from '@/features/sub-events';
import { withBasePath } from '@/lib/basePath';

interface RsvpReceiptMemberSummary {
  memberId?: string;
  name: string;
  status: 'attending' | 'declined' | 'pending';
  mealLabel: string | null;
}

interface RsvpReceiptEventSummary {
  subEventId: string;
  title: string;
  status: 'attending' | 'declined' | 'pending';
  attendingCount: number;
  totalMembers: number;
  members: RsvpReceiptMemberSummary[];
  mealLabels: string[];
}

export interface RsvpSubmissionReceipt {
  savedAt: string;
  savedEventCount: number;
  skippedEventCount: number;
  events: RsvpReceiptEventSummary[];
  emailReceipt: RsvpEmailReceipt | null;
  submissionScope?: 'single' | 'all';
  updatedEventId?: string;
  updatedEventTitle?: string;
}

type EventRsvpFiniteState = 'idle' | 'dirty' | 'submitting' | 'success' | 'error';

export interface ScheduleHouseholdMember {
  id: string;
  fullName: string;
  firstName?: string;
  lastName?: string;
  role: 'PRIMARY' | 'PARTNER' | 'CHILD' | 'PLUS_ONE';
  email?: string | null;
  phone?: string | null;
  dietaryNotes?: string | null;
  tags?: string[];
  displayOrder?: number;
}

export interface ScheduleMemberRsvpItem {
  householdMemberId: string;
  status: 'attending' | 'declined' | 'pending';
  mealOptionId: string;
  dietaryNotes: string;
  fullName?: string;
}

export interface SubEventRsvpData {
  status: 'attending' | 'declined' | 'pending';
  plusOneCount: number;
  dietaryNotes: string;
  mealSelections: string[];
  customAnswers: Record<string, string>;
  plusOneNames: string[];
  memberRsvps?: ScheduleMemberRsvpItem[];
}

export interface SubEventRsvpItemState {
  id: string;
  baseline: SubEventRsvpData;
  current: SubEventRsvpData;
  state: EventRsvpFiniteState;
  isDirty: boolean;
  isSubmitting: boolean;
  message: string | null;
  error: string | null;
  fieldErrors: Record<string, string>;
}

interface EventPromptMeta {
  title?: string;
  mealOptions: MealOptionDTO[];
  customQuestions: CustomRsvpQuestionDTO[];
}

export interface ScheduleRsvpEventInit {
  id: string;
  title?: string;
  isReadOnly?: boolean;
  mealOptions?: MealOptionDTO[];
  customQuestions?: CustomRsvpQuestionDTO[];
  userRsvp?: Partial<SubEventRsvpData> | null;
}

export interface UseScheduleRsvpManagerOptions {
  initialEvents?: ScheduleRsvpEventInit[];
  maxPlusOnes?: number | null;
  defaultPlusOneNames?: string[] | null;
  householdMembers?: ScheduleHouseholdMember[] | null;
  onRsvpClosed?: (_message: string) => void;
}

function resolveMemberEffectiveName(
  member: ScheduleHouseholdMember,
  mr?: ScheduleMemberRsvpItem
): string {
  if (mr?.fullName !== undefined) {
    return mr.fullName.trim();
  }
  if (member.role === 'PLUS_ONE' && isPlaceholderPlusOneName(member.fullName)) {
    return '';
  }
  return member.fullName.trim();
}

function getStatusValidationError(status: SubEventRsvpData['status']): string | null {
  if (status !== 'attending' && status !== 'declined') {
    return 'Please select Attending or Declined before saving.';
  }
  return null;
}

function getPlusOneValidationError(
  plusOneCount: number,
  maxPlusOnes?: number | null
): string | null {
  if (typeof maxPlusOnes === 'number') {
    const normalizedMax = Math.max(0, maxPlusOnes);
    if (plusOneCount > normalizedMax) {
      if (normalizedMax === 0) {
        return 'Plus-one guests are not allocated for your invitation.';
      }
      return `Plus-one count (${plusOneCount}) exceeds your allocated limit of ${normalizedMax}.`;
    }
  }
  if (plusOneCount > MAX_RSVP_PLUS_ONE_COUNT) {
    return `Plus-one count cannot exceed ${MAX_RSVP_PLUS_ONE_COUNT}.`;
  }
  return null;
}

interface EventValidationResult {
  summaryError: string | null;
  fieldErrors: Record<string, string>;
  namedIssues: string[];
}

function validateEventRsvp(
  current: SubEventRsvpData,
  effectivePlusOneCount: number,
  maxPlusOnes?: number | null,
  meta?: EventPromptMeta,
  householdMembers?: ScheduleHouseholdMember[] | null
): EventValidationResult {
  const fieldErrors: Record<string, string> = {};
  const namedIssues: string[] = [];
  let summaryError: string | null = null;
  const eventLabel = meta?.title?.trim() || 'this event';

  const activeMembers = Array.isArray(householdMembers) ? householdMembers : [];
  if (activeMembers.length > 0 && Array.isArray(current.memberRsvps)) {
    const memberRsvpMap = new Map(current.memberRsvps.map((mr) => [mr.householdMemberId, mr]));
    const validMealIds =
      meta && meta.mealOptions.length > 0 ? new Set(meta.mealOptions.map((m) => m.id)) : null;

    const attendingCount = activeMembers.filter(
      (m) => memberRsvpMap.get(m.id)?.status === 'attending'
    ).length;
    const attendingPlusOnesCount = activeMembers.filter(
      (m) => m.role === 'PLUS_ONE' && memberRsvpMap.get(m.id)?.status === 'attending'
    ).length;

    const respondedCount = activeMembers.filter((m) => {
      const st = memberRsvpMap.get(m.id)?.status ?? 'pending';
      return st === 'attending' || st === 'declined';
    }).length;

    let anyAttending = false;
    let missingMealCount = 0;
    let firstMissingMealDisplayName: string | null = null;
    if (respondedCount === 0) {
      for (const member of activeMembers) {
        const mr = memberRsvpMap.get(member.id);
        const effectiveName = resolveMemberEffectiveName(member, mr);
        const displayName =
          effectiveName ||
          (member.role === 'PLUS_ONE' || isPlaceholderPlusOneName(member.fullName)
            ? 'your plus-one guest'
            : member.fullName);
        namedIssues.push(`${displayName}'s response in ${eventLabel}`);
        if (activeMembers.length === 1) {
          const soloErr = 'Please select Attending or Declined before saving.';
          fieldErrors[`memberStatus.${member.id}`] = soloErr;
          if (!summaryError) {
            summaryError = soloErr;
          }
        } else {
          fieldErrors[`memberStatus.${member.id}`] = 'Please select Attending or Declined.';
          if (!summaryError) {
            summaryError =
              'Please select Attending or Declined for at least one household member before saving.';
          }
        }
      }
    }

    for (const member of activeMembers) {
      const mr = memberRsvpMap.get(member.id);
      const memberStatus = mr?.status ?? 'pending';
      const effectiveName = resolveMemberEffectiveName(member, mr);
      const displayName =
        effectiveName ||
        (member.role === 'PLUS_ONE' || isPlaceholderPlusOneName(member.fullName)
          ? 'your plus-one guest'
          : member.fullName);

      if (memberStatus === 'attending') {
        anyAttending = true;
        if (
          (member.role === 'PLUS_ONE' || isPlaceholderPlusOneName(member.fullName)) &&
          (!effectiveName || isPlaceholderPlusOneName(effectiveName))
        ) {
          fieldErrors[`memberName.${member.id}`] =
            'Please enter the full name for this plus-one guest.';
          fieldErrors[`memberCompanionName.${member.id}`] =
            'Please enter a real full name instead of a placeholder like "Plus-One #1".';
          namedIssues.push(`Plus-One companion's full name for ${eventLabel}`);
          if (!summaryError) {
            summaryError =
              attendingPlusOnesCount <= 1
                ? 'Please enter the full name for your attending plus-one guest.'
                : `Please enter full names for all ${attendingPlusOnesCount} attending plus-one guests.`;
          }
        }

        if (validMealIds) {
          const mealId = (mr?.mealOptionId ?? '').trim();
          if (!mealId || !validMealIds.has(mealId)) {
            fieldErrors[`memberMeal.${member.id}`] = 'Please select an entrée option.';
            namedIssues.push(`${displayName}'s entrée in ${eventLabel}`);
            missingMealCount += 1;
            if (!firstMissingMealDisplayName) {
              firstMissingMealDisplayName = displayName;
            }
          }
        }
      }
    }

    if (!summaryError && missingMealCount > 0) {
      if (missingMealCount > 1 && missingMealCount === attendingCount) {
        summaryError = `Please select an entrée option for all ${attendingCount} attending guests.`;
      } else if (activeMembers.length === 1) {
        summaryError = 'Please select an entrée option before saving.';
      } else {
        summaryError = `Please select an entrée option for ${firstMissingMealDisplayName}.`;
      }
    }

    if (anyAttending && meta && meta.customQuestions.length > 0) {
      for (const question of meta.customQuestions) {
        const answer = (current.customAnswers[question.id] ?? '').trim();
        if (question.required && !answer) {
          const qErr = `Please answer required question: "${question.prompt}".`;
          fieldErrors[`customAnswers.${question.id}`] = qErr;
          namedIssues.push(`"${question.prompt}" in ${eventLabel}`);
          if (!summaryError) {
            summaryError = qErr;
          }
        } else if (answer && question.type === 'choice' && !question.options.includes(answer)) {
          const qErr = `Please choose a valid option for "${question.prompt}".`;
          fieldErrors[`customAnswers.${question.id}`] = qErr;
          namedIssues.push(`"${question.prompt}" in ${eventLabel}`);
          if (!summaryError) {
            summaryError = qErr;
          }
        }
      }
    }

    return { summaryError, fieldErrors, namedIssues };
  }

  const statusError = getStatusValidationError(current.status);
  if (statusError) {
    fieldErrors.status = statusError;
    namedIssues.push(`attendance response in ${eventLabel}`);
    summaryError = statusError;
  }

  const plusOneError = getPlusOneValidationError(effectivePlusOneCount, maxPlusOnes);
  if (plusOneError) {
    fieldErrors.plusOneCount = plusOneError;
    namedIssues.push(`plus-one count in ${eventLabel}`);
    if (!summaryError) {
      summaryError = plusOneError;
    }
  }

  if (current.status === 'attending' && effectivePlusOneCount > 0) {
    for (let pIdx = 0; pIdx < effectivePlusOneCount; pIdx++) {
      const rawCompanionName = (current.plusOneNames[pIdx] ?? '').trim();
      if (!rawCompanionName) {
        fieldErrors[`plusOneNames.${pIdx}`] = 'Please enter the full name for this plus-one guest.';
        namedIssues.push(`plus-one guest full name in ${eventLabel}`);
        if (!summaryError) {
          summaryError =
            effectivePlusOneCount === 1
              ? 'Please enter the full name for your attending plus-one guest.'
              : `Please enter full names for all ${effectivePlusOneCount} attending plus-one guests.`;
        }
      } else if (isPlaceholderPlusOneName(rawCompanionName)) {
        const placeholderMsg =
          'Please enter a real full name instead of a placeholder like "Plus-One #1".';
        fieldErrors[`plusOneNames.${pIdx}`] = placeholderMsg;
        namedIssues.push(`plus-one guest full name in ${eventLabel}`);
        if (!summaryError) {
          summaryError = placeholderMsg;
        }
      }
    }
  }

  if (current.status === 'attending' && meta) {
    if (meta.mealOptions.length > 0) {
      const validMealIds = new Set(meta.mealOptions.map((m) => m.id));
      const expectedPartySize = 1 + effectivePlusOneCount;
      for (let idx = 0; idx < expectedPartySize; idx++) {
        const selectedId = (current.mealSelections[idx] ?? '').trim();
        if (!selectedId || !validMealIds.has(selectedId)) {
          fieldErrors[`mealSelections.${idx}`] = 'Please select an entrée option.';
          namedIssues.push(`entrée selection in ${eventLabel}`);
          if (!summaryError) {
            summaryError =
              expectedPartySize === 1
                ? 'Please select an entrée option before saving.'
                : `Please select an entrée option for all ${expectedPartySize} attending guests.`;
          }
        }
      }
    }

    if (meta.customQuestions.length > 0) {
      for (const question of meta.customQuestions) {
        const answer = (current.customAnswers[question.id] ?? '').trim();
        if (question.required && !answer) {
          const qErr = `Please answer required question: "${question.prompt}".`;
          fieldErrors[`customAnswers.${question.id}`] = qErr;
          namedIssues.push(`"${question.prompt}" in ${eventLabel}`);
          if (!summaryError) {
            summaryError = qErr;
          }
        } else if (answer && question.type === 'choice' && !question.options.includes(answer)) {
          const qErr = `Please choose a valid option for "${question.prompt}".`;
          fieldErrors[`customAnswers.${question.id}`] = qErr;
          namedIssues.push(`"${question.prompt}" in ${eventLabel}`);
          if (!summaryError) {
            summaryError = qErr;
          }
        }
      }
    }
  }

  return { summaryError, fieldErrors, namedIssues };
}

function cloneRsvpData(data: SubEventRsvpData): SubEventRsvpData {
  return {
    status: data.status,
    plusOneCount: data.plusOneCount,
    dietaryNotes: data.dietaryNotes,
    mealSelections: [...data.mealSelections],
    customAnswers: { ...data.customAnswers },
    plusOneNames: [...data.plusOneNames],
    ...(Array.isArray(data.memberRsvps)
      ? { memberRsvps: data.memberRsvps.map((mr) => ({ ...mr })) }
      : {}),
  };
}

function createDefaultMemberFullName(
  member: ScheduleHouseholdMember,
  fallbackPlusOneName?: string
): string | undefined {
  if (member.role !== 'PLUS_ONE') {
    return undefined;
  }
  if (!isPlaceholderPlusOneName(member.fullName)) {
    return member.fullName.trim();
  }
  if (fallbackPlusOneName && !isPlaceholderPlusOneName(fallbackPlusOneName)) {
    return fallbackPlusOneName.trim();
  }
  return '';
}

function createEmptyRsvpData(
  householdMembers?: ScheduleHouseholdMember[] | null,
  sharedPlusOneNames?: string[]
): SubEventRsvpData {
  const activeMembers = Array.isArray(householdMembers) ? householdMembers : [];
  let plusOneIdx = 0;
  return {
    status: 'pending',
    plusOneCount: 0,
    dietaryNotes: '',
    mealSelections: [],
    customAnswers: {},
    plusOneNames: [],
    ...(activeMembers.length > 0
      ? {
        memberRsvps: activeMembers.map((m) => {
          const defaultFullName =
            m.role === 'PLUS_ONE'
              ? createDefaultMemberFullName(m, sharedPlusOneNames?.[plusOneIdx++])
              : undefined;
          return {
            householdMemberId: m.id,
            status: 'pending' as const,
            mealOptionId: '',
            dietaryNotes: '',
            ...(defaultFullName !== undefined ? { fullName: defaultFullName } : {}),
          };
        }),
      }
      : {}),
  };
}

function isBaselineSaved(
  baseline: SubEventRsvpData,
  activeMembers: ScheduleHouseholdMember[]
): boolean {
  if (activeMembers.length > 0 && Array.isArray(baseline.memberRsvps)) {
    return baseline.memberRsvps.some(
      (mr) => mr.status === 'attending' || mr.status === 'declined'
    );
  }
  return baseline.status === 'attending' || baseline.status === 'declined';
}

function deriveSummaryFromMemberRsvps(
  memberRsvps: ScheduleMemberRsvpItem[],
  activeMembers: ScheduleHouseholdMember[]
): {
  status: 'attending' | 'declined' | 'pending';
  plusOneCount: number;
  mealSelections: string[];
  plusOneNames: string[];
} {
  const memberById = new Map(activeMembers.map((m) => [m.id, m]));
  const attending = memberRsvps.filter((mr) => mr.status === 'attending');
  const allDeclined =
    memberRsvps.length > 0 && memberRsvps.every((mr) => mr.status === 'declined');
  const status: 'attending' | 'declined' | 'pending' =
    attending.length > 0 ? 'attending' : allDeclined ? 'declined' : 'pending';
  const plusOneCount = attending.length > 0 ? Math.max(0, attending.length - 1) : 0;
  const mealSelections = attending.map((mr) => mr.mealOptionId.trim());
  const plusOneNames = attending
    .map((mr) => {
      const member = memberById.get(mr.householdMemberId);
      if (!member || member.role === 'PRIMARY') return '';
      const resolved = resolveMemberEffectiveName(member, mr);
      return isPlaceholderPlusOneName(resolved) ? '' : resolved;
    })
    .filter(Boolean);

  return {
    status,
    plusOneCount,
    mealSelections,
    plusOneNames,
  };
}

function normalizeRsvpData(
  userRsvp?: Partial<SubEventRsvpData> | null,
  householdMembers?: ScheduleHouseholdMember[] | null,
  sharedPlusOneNames?: string[],
  options?: { preserveDeclinedSelections?: boolean }
): SubEventRsvpData {
  const preserveDeclinedSelections = options?.preserveDeclinedSelections === true;
  const activeMembers = Array.isArray(householdMembers) ? householdMembers : [];
  if (activeMembers.length > 0) {
    const rawMemberRsvps = Array.isArray(userRsvp?.memberRsvps) ? userRsvp!.memberRsvps : null;
    const legacyNames = normalizePlusOneNames(userRsvp?.plusOneNames);
    let resolvedMemberRsvps: ScheduleMemberRsvpItem[];
    let plusOneIdx = 0;

    if (rawMemberRsvps && rawMemberRsvps.length > 0) {
      const byMemberId = new Map<string, ScheduleMemberRsvpItem>();
      for (const raw of rawMemberRsvps) {
        if (!raw || typeof raw !== 'object') continue;
        const rawObj = raw as unknown as Record<string, unknown>;
        const resolvedId =
          raw.householdMemberId ||
          (typeof rawObj.memberId === 'string' ? rawObj.memberId : '');
        if (resolvedId) {
          byMemberId.set(resolvedId, { ...raw, householdMemberId: resolvedId });
        }
      }

      const fallbackStatus: 'declined' | 'pending' =
        userRsvp?.status === 'declined' ? 'declined' : 'pending';
      resolvedMemberRsvps = activeMembers.map((member) => {
        const currentPlusOneIdx = member.role === 'PLUS_ONE' ? plusOneIdx++ : -1;
        const fallbackName =
          currentPlusOneIdx >= 0
            ? legacyNames[currentPlusOneIdx] || sharedPlusOneNames?.[currentPlusOneIdx]
            : undefined;
        const existing = byMemberId.get(member.id);
        if (!existing) {
          const defaultFullName = createDefaultMemberFullName(member, fallbackName);
          return {
            householdMemberId: member.id,
            status: fallbackStatus,
            mealOptionId: '',
            dietaryNotes: '',
            ...(defaultFullName !== undefined ? { fullName: defaultFullName } : {}),
          };
        }
        const st: 'attending' | 'declined' | 'pending' =
          existing.status === 'attending' || existing.status === 'declined'
            ? existing.status
            : 'pending';
        const resolvedFullName =
          member.role === 'PLUS_ONE'
            ? existing.fullName && !isPlaceholderPlusOneName(existing.fullName)
              ? existing.fullName.trim()
              : createDefaultMemberFullName(member, fallbackName)
            : undefined;
        return {
          householdMemberId: member.id,
          status: st,
          mealOptionId:
            preserveDeclinedSelections || st === 'attending'
              ? (existing.mealOptionId ?? '').trim()
              : '',
          dietaryNotes:
            preserveDeclinedSelections || st === 'attending'
              ? (existing.dietaryNotes ?? '').trim()
              : '',
          ...(resolvedFullName !== undefined ? { fullName: resolvedFullName } : {}),
        };
      });
    } else if (userRsvp?.status === 'declined') {
      resolvedMemberRsvps = activeMembers.map((member) => {
        const currentPlusOneIdx = member.role === 'PLUS_ONE' ? plusOneIdx++ : -1;
        const defaultFullName = createDefaultMemberFullName(
          member,
          currentPlusOneIdx >= 0 ? sharedPlusOneNames?.[currentPlusOneIdx] : undefined
        );
        return {
          householdMemberId: member.id,
          status: 'declined',
          mealOptionId: '',
          dietaryNotes: '',
          ...(defaultFullName !== undefined ? { fullName: defaultFullName } : {}),
        };
      });
    } else if (userRsvp?.status === 'attending') {
      const attendingCount = 1 + Math.max(0, userRsvp.plusOneCount ?? 0);
      const legacyMeals = normalizeMealSelections(userRsvp.mealSelections);
      resolvedMemberRsvps = activeMembers.map((member, idx) => {
        const isAttending = idx < attendingCount;
        const currentPlusOneIdx = member.role === 'PLUS_ONE' ? plusOneIdx++ : -1;
        const fallbackName =
          currentPlusOneIdx >= 0
            ? legacyNames[currentPlusOneIdx] || sharedPlusOneNames?.[currentPlusOneIdx]
            : undefined;
        const defaultFullName = createDefaultMemberFullName(member, fallbackName);
        return {
          householdMemberId: member.id,
          status: isAttending ? 'attending' : 'declined',
          mealOptionId: isAttending ? (legacyMeals[idx] ?? '').trim() : '',
          dietaryNotes: '',
          ...(defaultFullName !== undefined ? { fullName: defaultFullName } : {}),
        };
      });
    } else {
      resolvedMemberRsvps = activeMembers.map((member) => {
        const currentPlusOneIdx = member.role === 'PLUS_ONE' ? plusOneIdx++ : -1;
        const defaultFullName = createDefaultMemberFullName(
          member,
          currentPlusOneIdx >= 0
            ? legacyNames[currentPlusOneIdx] || sharedPlusOneNames?.[currentPlusOneIdx]
            : undefined
        );
        return {
          householdMemberId: member.id,
          status: 'pending',
          mealOptionId: '',
          dietaryNotes: '',
          ...(defaultFullName !== undefined ? { fullName: defaultFullName } : {}),
        };
      });
    }

    const derived = deriveSummaryFromMemberRsvps(resolvedMemberRsvps, activeMembers);
    return {
      status: derived.status,
      plusOneCount: derived.plusOneCount,
      dietaryNotes: (userRsvp?.dietaryNotes ?? '').trim(),
      mealSelections: derived.mealSelections,
      customAnswers:
        !preserveDeclinedSelections && derived.status === 'declined'
          ? {}
          : normalizeCustomAnswers(userRsvp?.customAnswers),
      plusOneNames: derived.plusOneNames,
      memberRsvps: resolvedMemberRsvps,
    };
  }

  const status = userRsvp?.status || 'pending';
  const plusOneCount =
    !preserveDeclinedSelections && status === 'declined'
      ? 0
      : Math.max(0, userRsvp?.plusOneCount ?? 0);
  return {
    status,
    plusOneCount,
    dietaryNotes: (userRsvp?.dietaryNotes ?? '').trim(),
    mealSelections:
      !preserveDeclinedSelections && status === 'declined'
        ? []
        : normalizeMealSelections(userRsvp?.mealSelections).slice(0, 1 + plusOneCount),
    customAnswers:
      !preserveDeclinedSelections && status === 'declined'
        ? {}
        : normalizeCustomAnswers(userRsvp?.customAnswers),
    plusOneNames:
      (!preserveDeclinedSelections && status === 'declined') || plusOneCount === 0
        ? []
        : normalizePlusOneNames(userRsvp?.plusOneNames).slice(0, plusOneCount),
  };
}

function areExactStringsEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function getCompanionComparableName(member: ScheduleHouseholdMember): string {
  if (member.role === 'PRIMARY') return '';
  if (member.role === 'PLUS_ONE') {
    return createDefaultMemberFullName(member) ?? '';
  }
  const trimmed = member.fullName.trim();
  return isPlaceholderPlusOneName(trimmed) ? '' : trimmed;
}

function haveSyncedMemberKeysChanged(
  prevMembers: ScheduleHouseholdMember[],
  nextMembers: ScheduleHouseholdMember[]
): boolean {
  if (prevMembers.length !== nextMembers.length) return true;
  for (let i = 0; i < nextMembers.length; i++) {
    const prev = prevMembers[i];
    const next = nextMembers[i];
    if (
      prev.id !== next.id ||
      prev.role !== next.role ||
      getCompanionComparableName(prev) !== getCompanionComparableName(next)
    ) {
      return true;
    }
  }
  return false;
}

function areStringArraysEqual(a: string[], b: string[]): boolean {
  const maxLen = Math.max(a.length, b.length);
  for (let i = 0; i < maxLen; i++) {
    const valA = (a[i] ?? '').trim();
    const valB = (b[i] ?? '').trim();
    if (valA !== valB) return false;
  }
  return true;
}

function areAnswerRecordsEqual(
  a: Record<string, string>,
  b: Record<string, string>
): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    const valA = (a[key] ?? '').trim();
    const valB = (b[key] ?? '').trim();
    if (valA !== valB) return false;
  }
  return true;
}

function areMemberRsvpsEqual(
  a?: ScheduleMemberRsvpItem[],
  b?: ScheduleMemberRsvpItem[]
): boolean {
  if (!a && !b) return true;
  const listA = a ?? [];
  const listB = b ?? [];
  if (listA.length !== listB.length) return false;
  for (let i = 0; i < listA.length; i++) {
    const itemA = listA[i];
    const itemB = listB[i];
    if (
      itemA.householdMemberId !== itemB.householdMemberId ||
      itemA.status !== itemB.status
    ) {
      return false;
    }
    const effectiveMealA = itemA.status === 'attending' ? itemA.mealOptionId.trim() : '';
    const effectiveMealB = itemB.status === 'attending' ? itemB.mealOptionId.trim() : '';
    const effectiveDietaryA = itemA.status === 'attending' ? itemA.dietaryNotes.trim() : '';
    const effectiveDietaryB = itemB.status === 'attending' ? itemB.dietaryNotes.trim() : '';
    const effectiveFullNameA = itemA.status === 'declined' ? '' : (itemA.fullName ?? '').trim();
    const effectiveFullNameB = itemB.status === 'declined' ? '' : (itemB.fullName ?? '').trim();
    if (
      effectiveMealA !== effectiveMealB ||
      effectiveDietaryA !== effectiveDietaryB ||
      effectiveFullNameA !== effectiveFullNameB
    ) {
      return false;
    }
  }
  return true;
}

function isRsvpDirty(current: SubEventRsvpData, baseline: SubEventRsvpData): boolean {
  if (Array.isArray(current.memberRsvps) || Array.isArray(baseline.memberRsvps)) {
    const effectiveCurrentAnswers =
      current.status === 'declined' ? {} : current.customAnswers;
    const effectiveBaselineAnswers =
      baseline.status === 'declined' ? {} : baseline.customAnswers;
    return (
      !areMemberRsvpsEqual(current.memberRsvps, baseline.memberRsvps) ||
      current.dietaryNotes.trim() !== baseline.dietaryNotes.trim() ||
      !areAnswerRecordsEqual(effectiveCurrentAnswers, effectiveBaselineAnswers)
    );
  }
  const currentDeclined = current.status === 'declined';
  const baselineDeclined = baseline.status === 'declined';
  const effectiveCurrentPlusOnes = currentDeclined ? 0 : current.plusOneCount;
  const effectiveBaselinePlusOnes = baselineDeclined ? 0 : baseline.plusOneCount;
  const effectiveCurrentMeals = currentDeclined
    ? []
    : current.mealSelections.slice(0, 1 + effectiveCurrentPlusOnes);
  const effectiveBaselineMeals = baselineDeclined
    ? []
    : baseline.mealSelections.slice(0, 1 + effectiveBaselinePlusOnes);
  const effectiveCurrentAnswers = currentDeclined ? {} : current.customAnswers;
  const effectiveBaselineAnswers = baselineDeclined ? {} : baseline.customAnswers;
  const effectiveCurrentPlusOneNames =
    currentDeclined || effectiveCurrentPlusOnes === 0
      ? []
      : current.plusOneNames.slice(0, effectiveCurrentPlusOnes);
  const effectiveBaselinePlusOneNames =
    baselineDeclined || effectiveBaselinePlusOnes === 0
      ? []
      : baseline.plusOneNames.slice(0, effectiveBaselinePlusOnes);

  return (
    current.status !== baseline.status ||
    effectiveCurrentPlusOnes !== effectiveBaselinePlusOnes ||
    current.dietaryNotes.trim() !== baseline.dietaryNotes.trim() ||
    !areStringArraysEqual(effectiveCurrentMeals, effectiveBaselineMeals) ||
    !areAnswerRecordsEqual(effectiveCurrentAnswers, effectiveBaselineAnswers) ||
    !areStringArraysEqual(effectiveCurrentPlusOneNames, effectiveBaselinePlusOneNames)
  );
}

function buildSubmissionPayloadItem(
  item: SubEventRsvpItemState,
  meta?: EventPromptMeta,
  householdMembers?: ScheduleHouseholdMember[] | null
): SubEventRsvpSubmissionItem {
  const activeMembers = Array.isArray(householdMembers) ? householdMembers : [];
  if (activeMembers.length > 0 && Array.isArray(item.current.memberRsvps)) {
    const derived = deriveSummaryFromMemberRsvps(item.current.memberRsvps, activeMembers);
    const isDeclined = derived.status === 'declined';
    const resolvedStatus: 'attending' | 'declined' = isDeclined ? 'declined' : 'attending';
    const hasMealsConfigured = (meta?.mealOptions.length ?? 0) > 0;
    const hasPersistedMemberIds = activeMembers.every(
      (m) => !m.id.startsWith('synthetic-') && !m.id.startsWith('guest-member-')
    );
    const memberById = new Map(activeMembers.map((m) => [m.id, m]));

    const payloadItem: SubEventRsvpSubmissionItem = {
      subEventId: item.id,
      status: resolvedStatus,
      plusOneCount: derived.plusOneCount,
      dietaryNotes: item.current.dietaryNotes,
      ...(hasPersistedMemberIds
        ? {
          memberRsvps: item.current.memberRsvps.map((mr) => {
            const member = memberById.get(mr.householdMemberId);
            const trimmedName = (mr.fullName ?? '').trim();
            const includeFullName =
              member?.role === 'PLUS_ONE' &&
              mr.status === 'attending' &&
              Boolean(trimmedName) &&
              !isPlaceholderPlusOneName(trimmedName);

            return {
              householdMemberId: mr.householdMemberId,
              status: mr.status,
              mealOptionId:
                mr.status === 'attending' && hasMealsConfigured
                  ? mr.mealOptionId.trim() || null
                  : null,
              ...(mr.status === 'attending' && mr.dietaryNotes.trim()
                ? { dietaryNotes: mr.dietaryNotes.trim() }
                : {}),
              ...(includeFullName ? { fullName: trimmedName } : {}),
            };
          }),
        }
        : {}),
    };

    if (
      !isDeclined &&
      item.baseline.dietaryNotes.trim().length > 0 &&
      item.current.dietaryNotes.trim().length === 0
    ) {
      payloadItem.clearDietaryNotes = true;
    }

    if (hasMealsConfigured) {
      payloadItem.mealSelections = isDeclined ? [] : derived.mealSelections;
    }

    const hasQuestionsConfigured = (meta?.customQuestions.length ?? 0) > 0;
    const activeAnswers = filterActiveCustomAnswers(
      item.current.customAnswers,
      meta?.customQuestions
    );
    const hasAnswerValues =
      Object.keys(activeAnswers).length > 0 ||
      Object.keys(
        filterActiveCustomAnswers(item.baseline.customAnswers, meta?.customQuestions)
      ).length > 0;
    if (hasQuestionsConfigured || hasAnswerValues) {
      payloadItem.customAnswers = isDeclined ? {} : activeAnswers;
    }

    if (derived.plusOneNames.length > 0 || item.baseline.plusOneNames.length > 0) {
      payloadItem.plusOneNames = isDeclined ? [] : derived.plusOneNames;
    }

    return payloadItem;
  }

  const isDeclined = item.current.status === 'declined';
  const resolvedStatus: 'attending' | 'declined' = isDeclined ? 'declined' : 'attending';
  const effectivePlusOneCount = isDeclined ? 0 : item.current.plusOneCount;

  const payloadItem: SubEventRsvpSubmissionItem = {
    subEventId: item.id,
    status: resolvedStatus,
    plusOneCount: effectivePlusOneCount,
    dietaryNotes: item.current.dietaryNotes,
  };

  if (
    !isDeclined &&
    item.baseline.dietaryNotes.trim().length > 0 &&
    item.current.dietaryNotes.trim().length === 0
  ) {
    payloadItem.clearDietaryNotes = true;
  }

  const hasMealsConfigured = (meta?.mealOptions.length ?? 0) > 0;
  const hasMealValues =
    item.current.mealSelections.some((s) => s.trim().length > 0) ||
    item.baseline.mealSelections.some((s) => s.trim().length > 0);
  if (hasMealsConfigured || hasMealValues) {
    payloadItem.mealSelections = isDeclined
      ? []
      : item.current.mealSelections
        .slice(0, 1 + effectivePlusOneCount)
        .map((s) => s.trim());
  }

  const hasQuestionsConfigured = (meta?.customQuestions.length ?? 0) > 0;
  const activeAnswers = filterActiveCustomAnswers(
    item.current.customAnswers,
    meta?.customQuestions
  );
  const hasAnswerValues =
    Object.keys(activeAnswers).length > 0 ||
    Object.keys(
      filterActiveCustomAnswers(item.baseline.customAnswers, meta?.customQuestions)
    ).length > 0;
  if (hasQuestionsConfigured || hasAnswerValues) {
    payloadItem.customAnswers = isDeclined ? {} : activeAnswers;
  }

  const hasPlusOneNames =
    item.current.plusOneNames.some((n) => n.trim().length > 0) ||
    item.baseline.plusOneNames.some((n) => n.trim().length > 0);
  if ((!isDeclined && effectivePlusOneCount > 0) || hasPlusOneNames) {
    payloadItem.plusOneNames =
      isDeclined || effectivePlusOneCount === 0
        ? []
        : Array.from({ length: effectivePlusOneCount }, (_, idx) =>
          (item.current.plusOneNames[idx] ?? '').trim()
        );
  }

  return payloadItem;
}

function extractSharedPlusOneNames(
  events?: ScheduleRsvpEventInit[],
  defaults?: string[] | null
): string[] {
  const shared: string[] = [];
  if (Array.isArray(events)) {
    for (const ev of events) {
      if (ev.isReadOnly || !Array.isArray(ev.userRsvp?.plusOneNames)) continue;
      ev.userRsvp.plusOneNames.forEach((raw, idx) => {
        const trimmed = typeof raw === 'string' ? raw.trim() : '';
        if (trimmed && !isPlaceholderPlusOneName(trimmed) && !shared[idx]) {
          shared[idx] = trimmed;
        }
      });
    }
  }
  if (Array.isArray(defaults)) {
    defaults.forEach((raw, idx) => {
      const trimmed = typeof raw === 'string' ? raw.trim() : '';
      if (trimmed && !isPlaceholderPlusOneName(trimmed) && !shared[idx]) {
        shared[idx] = trimmed;
      }
    });
  }
  return shared;
}

export function useScheduleRsvpManager(options?: UseScheduleRsvpManagerOptions) {
  const householdMembersRef = useRef<ScheduleHouseholdMember[]>(
    Array.isArray(options?.householdMembers) ? options.householdMembers : []
  );
  const syncedMembersRef = useRef<ScheduleHouseholdMember[]>(
    Array.isArray(options?.householdMembers) ? options.householdMembers : []
  );
  const sharedPlusOneNamesRef = useRef<string[] | null>(null);
  if (sharedPlusOneNamesRef.current === null) {
    sharedPlusOneNamesRef.current = extractSharedPlusOneNames(
      options?.initialEvents,
      options?.defaultPlusOneNames
    );
  }
  const sharedMemberNamesRef = useRef<Record<string, string>>({});
  const sharedDietaryNotesRef = useRef<string>('');
  const readOnlyIdsRef = useRef<Set<string> | null>(null);
  if (readOnlyIdsRef.current === null) {
    readOnlyIdsRef.current = new Set(
      (options?.initialEvents ?? [])
        .filter((ev) => Boolean(ev.isReadOnly))
        .map((ev) => ev.id)
    );
  }
  const eventMetaRef = useRef<Record<string, EventPromptMeta> | null>(null);
  if (eventMetaRef.current === null) {
    const meta: Record<string, EventPromptMeta> = {};
    if (options?.initialEvents) {
      options.initialEvents.forEach((ev) => {
        if (ev.isReadOnly) return;
        meta[ev.id] = {
          title: ev.title,
          mealOptions: normalizeMealOptions(ev.mealOptions),
          customQuestions: normalizeCustomQuestions(ev.customQuestions),
        };
      });
    }
    eventMetaRef.current = meta;
  }

  const [eventsMap, setEventsMap] = useState<Record<string, SubEventRsvpItemState>>(() => {
    const map: Record<string, SubEventRsvpItemState> = {};
    const initialSharedPlusOneNames = extractSharedPlusOneNames(
      options?.initialEvents,
      options?.defaultPlusOneNames
    );
    if (options?.initialEvents) {
      options.initialEvents.forEach((ev) => {
        if (ev.isReadOnly) return;
        const baseline = normalizeRsvpData(
          ev.userRsvp,
          options?.householdMembers,
          initialSharedPlusOneNames
        );
        map[ev.id] = {
          id: ev.id,
          baseline,
          current: cloneRsvpData(baseline),
          state: 'idle',
          isDirty: false,
          isSubmitting: false,
          message: null,
          error: null,
          fieldErrors: {},
        };
      });
    }
    return map;
  });
  const eventsMapRef = useRef(eventsMap);
  useEffect(() => {
    eventsMapRef.current = eventsMap;
  }, [eventsMap]);

  const [isBatchSubmitting, setIsBatchSubmitting] = useState(false);
  const [batchError, setBatchError] = useState<string | null>(null);
  const [batchErrorKind, setBatchErrorKind] = useState<'validation' | 'server' | 'closed' | null>(
    null
  );
  const [lastFailedSubmission, setLastFailedSubmission] = useState<
    { scope: 'single'; subEventId: string } | { scope: 'all' } | null
  >(null);
  const [batchSuccessMessage, setBatchSuccessMessage] = useState<string | null>(null);
  const [lastReceipt, setLastReceipt] = useState<RsvpSubmissionReceipt | null>(null);
  const [liveMessage, setLiveMessage] = useState<string | null>(null);
  const inFlightSubmittingRef = useRef(false);

  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
    if (Array.isArray(options?.householdMembers)) {
      householdMembersRef.current = options.householdMembers;
    }
    if (Array.isArray(options?.defaultPlusOneNames)) {
      const sharedNames = sharedPlusOneNamesRef.current ?? [];
      sharedPlusOneNamesRef.current = sharedNames;
      options.defaultPlusOneNames.forEach((raw, idx) => {
        const trimmed = typeof raw === 'string' ? raw.trim() : '';
        if (trimmed && !isPlaceholderPlusOneName(trimmed) && !sharedNames[idx]) {
          sharedNames[idx] = trimmed;
        }
      });
    }
  }, [options]);

  const initializeEvents = useCallback(
    (
      events: ScheduleRsvpEventInit[],
      defaultNamesOverride?: string[] | null,
      householdMembersOverride?: ScheduleHouseholdMember[] | null
    ) => {
      if (householdMembersOverride !== undefined) {
        householdMembersRef.current = Array.isArray(householdMembersOverride)
          ? householdMembersOverride
          : [];
      }
      const activeMembers = householdMembersRef.current;
      syncedMembersRef.current = activeMembers;

      const sharedNames = sharedPlusOneNamesRef.current ?? [];
      sharedPlusOneNamesRef.current = sharedNames;
      const readOnlySet = readOnlyIdsRef.current ?? new Set<string>();
      readOnlyIdsRef.current = readOnlySet;
      const metaMap = eventMetaRef.current ?? {};
      eventMetaRef.current = metaMap;

      const discovered = extractSharedPlusOneNames(
        events,
        defaultNamesOverride !== undefined
          ? defaultNamesOverride
          : optionsRef.current?.defaultPlusOneNames
      );
      discovered.forEach((name, idx) => {
        if (name && !sharedNames[idx]) {
          sharedNames[idx] = name;
        }
      });

      events.forEach((ev) => {
        if (ev.isReadOnly) {
          readOnlySet.add(ev.id);
          delete metaMap[ev.id];
          return;
        }
        readOnlySet.delete(ev.id);
        metaMap[ev.id] = {
          title: ev.title,
          mealOptions: normalizeMealOptions(ev.mealOptions),
          customQuestions: normalizeCustomQuestions(ev.customQuestions),
        };
      });

      setEventsMap((prev) => {
        const next = { ...prev };
        events.forEach((ev) => {
          if (ev.isReadOnly) {
            delete next[ev.id];
            return;
          }
          const newBaseline = normalizeRsvpData(
            ev.userRsvp,
            activeMembers,
            sharedNames
          );
          const existing = prev[ev.id];
          if (!existing) {
            next[ev.id] = {
              id: ev.id,
              baseline: newBaseline,
              current: cloneRsvpData(newBaseline),
              state: 'idle',
              isDirty: false,
              isSubmitting: false,
              message: null,
              error: null,
              fieldErrors: {},
            };
          } else if (existing.isDirty) {
            const dirty = isRsvpDirty(existing.current, newBaseline);
            next[ev.id] = {
              ...existing,
              baseline: newBaseline,
              isDirty: dirty,
              state: dirty ? 'dirty' : 'idle',
            };
          } else {
            next[ev.id] = {
              ...existing,
              baseline: newBaseline,
              current: cloneRsvpData(newBaseline),
              state: 'idle',
              isDirty: false,
              isSubmitting: false,
              message: null,
              error: null,
              fieldErrors: {},
            };
          }
        });
        return next;
      });
    },
    []
  );

  // Sync non-dirty events when householdMembers changes (e.g. synthesized after initial render)
  useEffect(() => {
    const activeMembers = Array.isArray(options?.householdMembers)
      ? options.householdMembers
      : [];
    householdMembersRef.current = activeMembers;
    if (activeMembers.length === 0) return;

    const targetIds = activeMembers.map((m) => m.id).join('|');
    const needsRebuild = Object.values(eventsMapRef.current).some((item) => {
      if (item.isDirty) return false;
      const currentIds = (item.baseline.memberRsvps ?? [])
        .map((m) => m.householdMemberId)
        .join('|');
      return currentIds !== targetIds;
    });
    if (!needsRebuild) {
      return;
    }

    setEventsMap((prev) => {
      let changed = false;
      let next: Record<string, SubEventRsvpItemState> | null = null;
      const targetIds = activeMembers.map((m) => m.id).join('|');
      for (const [id, item] of Object.entries(prev)) {
        const currentIds = (item.baseline.memberRsvps ?? []).map((m) => m.householdMemberId).join('|');
        if (currentIds !== targetIds && !item.isDirty) {
          if (!next) next = { ...prev };
          const rebuilt = normalizeRsvpData(
            item.baseline,
            activeMembers,
            sharedPlusOneNamesRef.current ?? []
          );
          next[id] = {
            ...item,
            baseline: rebuilt,
            current: cloneRsvpData(rebuilt),
          };
          changed = true;
        }
      }
      if (changed) {
        syncedMembersRef.current = activeMembers;
      }
      return changed && next ? next : prev;
    });
  }, [options?.householdMembers]);

  const updateRsvp = useCallback(
    (subEventId: string, updates: Partial<SubEventRsvpData>) => {
      if (readOnlyIdsRef.current?.has(subEventId)) return;
      setBatchError(null);
      setBatchErrorKind(null);
      setLastFailedSubmission(null);
      setBatchSuccessMessage(null);

      setEventsMap((prev) => {
        const activeMembers = householdMembersRef.current;
        const sharedNames = sharedPlusOneNamesRef.current ?? [];
        sharedPlusOneNamesRef.current = sharedNames;
        const existing = prev[subEventId] || {
          id: subEventId,
          baseline: createEmptyRsvpData(activeMembers, sharedNames),
          current: createEmptyRsvpData(activeMembers, sharedNames),
          state: 'idle' as const,
          isDirty: false,
          isSubmitting: false,
          message: null,
          error: null,
          fieldErrors: {},
        };

        if (activeMembers.length > 0) {
          const isMemberStatusSweep =
            updates.memberRsvps === undefined &&
            (updates.status === 'attending' || updates.status === 'declined');

          if (
            updates.memberRsvps === undefined &&
            !isMemberStatusSweep &&
            Array.isArray(existing.current.memberRsvps)
          ) {
            const nextCustomAnswers =
              updates.customAnswers !== undefined
                ? { ...updates.customAnswers }
                : existing.current.customAnswers;
            const newCurrent: SubEventRsvpData = {
              ...existing.current,
              dietaryNotes:
                updates.dietaryNotes !== undefined
                  ? updates.dietaryNotes
                  : existing.current.dietaryNotes,
              customAnswers: nextCustomAnswers,
            };
            const dirty = isRsvpDirty(newCurrent, existing.baseline);
            return {
              ...prev,
              [subEventId]: {
                ...existing,
                current: newCurrent,
                isDirty: dirty,
                state: dirty ? 'dirty' : 'idle',
                message: null,
                error: null,
                fieldErrors: {},
              },
            };
          }

          let plusOneIdx = 0;
          const baseMemberRsvps =
            updates.memberRsvps !== undefined
              ? updates.memberRsvps.map((mr) => ({ ...mr }))
              : Array.isArray(existing.current.memberRsvps)
                ? existing.current.memberRsvps.map((mr) => ({ ...mr }))
                : activeMembers.map((m) => {
                  const defaultFullName =
                    m.role === 'PLUS_ONE'
                      ? createDefaultMemberFullName(
                        m,
                        sharedNames[plusOneIdx++]
                      )
                      : undefined;
                  return {
                    householdMemberId: m.id,
                    status: 'pending' as const,
                    mealOptionId: '',
                    dietaryNotes: '',
                    ...(defaultFullName !== undefined ? { fullName: defaultFullName } : {}),
                  };
                });

          let resolvedMemberRsvps = baseMemberRsvps;
          if (
            updates.memberRsvps === undefined &&
            (updates.status === 'attending' || updates.status === 'declined')
          ) {
            if (updates.status === 'declined') {
              resolvedMemberRsvps = baseMemberRsvps.map((mr) => ({
                ...mr,
                status: 'declined' as const,
              }));
            } else {
              const memberRoleById = new Map(activeMembers.map((m) => [m.id, m.role]));
              resolvedMemberRsvps = baseMemberRsvps.map((mr, idx) => {
                const role = memberRoleById.get(mr.householdMemberId);
                const shouldPromote = idx === 0 || role !== 'PLUS_ONE';
                return shouldPromote
                  ? { ...mr, status: 'attending' as const }
                  : mr;
              });
            }
          }

          const derived = deriveSummaryFromMemberRsvps(resolvedMemberRsvps, activeMembers);
          const nextCustomAnswers =
            updates.customAnswers !== undefined
              ? { ...updates.customAnswers }
              : { ...existing.current.customAnswers };

          const newCurrent: SubEventRsvpData = {
            status: derived.status,
            plusOneCount: derived.plusOneCount,
            dietaryNotes:
              updates.dietaryNotes !== undefined
                ? updates.dietaryNotes
                : existing.current.dietaryNotes,
            mealSelections: derived.mealSelections,
            customAnswers: nextCustomAnswers,
            plusOneNames: derived.plusOneNames,
            memberRsvps: resolvedMemberRsvps,
          };

          const dirty = isRsvpDirty(newCurrent, existing.baseline);
          return {
            ...prev,
            [subEventId]: {
              ...existing,
              current: newCurrent,
              isDirty: dirty,
              state: dirty ? 'dirty' : 'idle',
              message: null,
              error: null,
              fieldErrors: {},
            },
          };
        }

        const prevSharedSnapshot = [...sharedNames];
        const prevSharedDietary = sharedDietaryNotesRef.current;
        const nextStatus = updates.status ?? existing.current.status;
        if (
          updates.dietaryNotes !== undefined &&
          updates.status === undefined &&
          nextStatus !== 'declined' &&
          updates.dietaryNotes.trim().length > 0
        ) {
          sharedDietaryNotesRef.current = updates.dietaryNotes;
        }
        const configuredMax = optionsRef.current?.maxPlusOnes;
        let nextPlusOnes = existing.current.plusOneCount;
        if (updates.plusOneCount !== undefined) {
          nextPlusOnes = configuredMax === 0 ? 0 : Math.max(0, updates.plusOneCount);
        } else if (configuredMax === 0) {
          nextPlusOnes = 0;
        }

        let nextMealSelections: string[];
        let nextPlusOneNames: string[];
        let nextCustomAnswers: Record<string, string>;

        if (nextStatus === 'declined') {
          nextMealSelections =
            updates.mealSelections !== undefined
              ? [...updates.mealSelections]
              : [...existing.current.mealSelections];
          nextPlusOneNames =
            updates.plusOneNames !== undefined
              ? [...updates.plusOneNames]
              : [...existing.current.plusOneNames];
          nextCustomAnswers =
            updates.customAnswers !== undefined
              ? { ...updates.customAnswers }
              : { ...existing.current.customAnswers };
        } else {
          const rawMeals =
            updates.mealSelections !== undefined
              ? [...updates.mealSelections]
              : [...existing.current.mealSelections];
          nextMealSelections = rawMeals.slice(0, 1 + nextPlusOnes);

          if (nextPlusOnes === 0) {
            nextPlusOneNames = [];
          } else if (updates.plusOneNames !== undefined) {
            nextPlusOneNames = updates.plusOneNames.slice(0, nextPlusOnes);
            nextPlusOneNames.forEach((val, idx) => {
              sharedNames[idx] = val;
            });
          } else {
            const baseNames = existing.current.plusOneNames.slice(0, nextPlusOnes);
            const defaults = optionsRef.current?.defaultPlusOneNames;
            for (let idx = 0; idx < nextPlusOnes; idx++) {
              if (!baseNames[idx]?.trim()) {
                const candidate =
                  sharedNames[idx]?.trim() ||
                  (Array.isArray(defaults) ? defaults[idx]?.trim() : '');
                if (candidate) {
                  baseNames[idx] = candidate;
                  sharedNames[idx] = candidate;
                }
              }
            }
            nextPlusOneNames = baseNames;
          }

          nextCustomAnswers =
            updates.customAnswers !== undefined
              ? { ...updates.customAnswers }
              : { ...existing.current.customAnswers };
        }

        const newCurrent: SubEventRsvpData = {
          ...existing.current,
          ...updates,
          status: nextStatus,
          plusOneCount: nextPlusOnes,
          mealSelections: nextMealSelections,
          customAnswers: nextCustomAnswers,
          plusOneNames: nextPlusOneNames,
        };

        const dirty = isRsvpDirty(newCurrent, existing.baseline);

        const nextMap: Record<string, SubEventRsvpItemState> = {
          ...prev,
          [subEventId]: {
            ...existing,
            current: newCurrent,
            isDirty: dirty,
            state: dirty ? 'dirty' : 'idle',
            message: null,
            error: null,
            fieldErrors: {},
          },
        };

        if (updates.plusOneNames !== undefined && nextStatus !== 'declined' && nextPlusOnes > 0) {
          for (const [otherId, otherItem] of Object.entries(prev)) {
            if (otherId === subEventId) continue;
            if (otherItem.current.status === 'declined' || otherItem.current.plusOneCount <= 0) {
              continue;
            }
            let otherChanged = false;
            const syncedOtherNames = Array.from(
              { length: otherItem.current.plusOneCount },
              (_, idx) => otherItem.current.plusOneNames[idx] ?? ''
            );
            for (let idx = 0; idx < Math.min(nextPlusOnes, otherItem.current.plusOneCount); idx++) {
              const editedVal = nextPlusOneNames[idx] ?? '';
              const prevValOnTarget = existing.current.plusOneNames[idx] ?? '';
              if (editedVal === prevValOnTarget) continue;
              const existingOtherVal = syncedOtherNames[idx] ?? '';
              const prevSharedVal = prevSharedSnapshot[idx] ?? '';
              if (
                !existingOtherVal.trim() ||
                existingOtherVal === prevValOnTarget ||
                existingOtherVal === prevSharedVal
              ) {
                syncedOtherNames[idx] = editedVal;
                otherChanged = true;
              }
            }
            if (otherChanged) {
              const updatedOtherCurrent: SubEventRsvpData = {
                ...otherItem.current,
                plusOneNames: syncedOtherNames,
              };
              const otherDirty = isRsvpDirty(updatedOtherCurrent, otherItem.baseline);
              nextMap[otherId] = {
                ...otherItem,
                current: updatedOtherCurrent,
                isDirty: otherDirty,
                state: otherDirty ? 'dirty' : 'idle',
                message: null,
                error: null,
                fieldErrors: {},
              };
            }
          }
        }

        if (
          updates.dietaryNotes !== undefined &&
          updates.status === undefined &&
          nextStatus !== 'declined' &&
          updates.dietaryNotes.trim().length > 0
        ) {
          const editedDietary = updates.dietaryNotes;
          const prevDietaryOnTarget = existing.current.dietaryNotes;
          if (editedDietary !== prevDietaryOnTarget) {
            for (const [otherId, otherItem] of Object.entries(nextMap)) {
              if (otherId === subEventId) continue;
              if (otherItem.current.status === 'declined') continue;
              const existingOtherDietary = otherItem.current.dietaryNotes;
              if (
                !existingOtherDietary.trim() ||
                existingOtherDietary === prevDietaryOnTarget ||
                existingOtherDietary === prevSharedDietary
              ) {
                const updatedOtherCurrent: SubEventRsvpData = {
                  ...otherItem.current,
                  dietaryNotes: editedDietary,
                };
                const otherDirty = isRsvpDirty(updatedOtherCurrent, otherItem.baseline);
                nextMap[otherId] = {
                  ...otherItem,
                  current: updatedOtherCurrent,
                  isDirty: otherDirty,
                  state: otherDirty ? 'dirty' : 'idle',
                  message: null,
                  error: null,
                  fieldErrors: {},
                };
              }
            }
          }
        }

        return nextMap;
      });
    },
    []
  );

  const updateMemberRsvp = useCallback(
    (
      subEventId: string,
      householdMemberId: string,
      patch: Partial<Omit<ScheduleMemberRsvpItem, 'householdMemberId'>>
    ) => {
      if (readOnlyIdsRef.current?.has(subEventId)) return;
      const activeMembers = householdMembersRef.current;
      if (activeMembers.length === 0) return;

      setBatchError(null);
      setBatchErrorKind(null);
      setLastFailedSubmission(null);
      setBatchSuccessMessage(null);

      setEventsMap((prev) => {
        const sharedNames = sharedPlusOneNamesRef.current ?? [];
        sharedPlusOneNamesRef.current = sharedNames;
        const prevSharedForMember = sharedMemberNamesRef.current[householdMemberId] ?? '';
        const plusOneMembers = activeMembers.filter((m) => m.role === 'PLUS_ONE');
        const plusOneOrd = plusOneMembers.findIndex((m) => m.id === householdMemberId);

        if (patch.fullName !== undefined) {
          sharedMemberNamesRef.current[householdMemberId] = patch.fullName;
          if (plusOneOrd >= 0) {
            sharedNames[plusOneOrd] = patch.fullName;
          }
        }

        const existing = prev[subEventId] || {
          id: subEventId,
          baseline: createEmptyRsvpData(activeMembers, sharedNames),
          current: createEmptyRsvpData(activeMembers, sharedNames),
          state: 'idle' as const,
          isDirty: false,
          isSubmitting: false,
          message: null,
          error: null,
          fieldErrors: {},
        };

        let initPlusOneIdx = 0;
        const currentRows = Array.isArray(existing.current.memberRsvps)
          ? existing.current.memberRsvps
          : activeMembers.map((m) => {
            const defaultFullName =
              m.role === 'PLUS_ONE'
                ? createDefaultMemberFullName(
                  m,
                  sharedNames[initPlusOneIdx++]
                )
                : undefined;
            return {
              householdMemberId: m.id,
              status: 'pending' as const,
              mealOptionId: '',
              dietaryNotes: '',
              ...(defaultFullName !== undefined ? { fullName: defaultFullName } : {}),
            };
          });

        const prevTargetRow = currentRows.find((r) => r.householdMemberId === householdMemberId);
        const prevTargetName = prevTargetRow?.fullName ?? '';

        const nextMemberRsvps = activeMembers.map((member) => {
          const existingRow = currentRows.find((r) => r.householdMemberId === member.id);
          const cur = existingRow ?? {
            householdMemberId: member.id,
            status: 'pending' as const,
            mealOptionId: '',
            dietaryNotes: '',
            ...(member.role === 'PLUS_ONE'
              ? {
                fullName: createDefaultMemberFullName(
                  member,
                  sharedMemberNamesRef.current[member.id]
                ),
              }
              : {}),
          };
          if (member.id !== householdMemberId) {
            return existingRow ?? cur;
          }
          const nextStatus = patch.status ?? cur.status;
          let resolvedFullName = patch.fullName !== undefined ? patch.fullName : cur.fullName;
          if (
            member.role === 'PLUS_ONE' &&
            nextStatus === 'attending' &&
            patch.fullName === undefined &&
            !(resolvedFullName ?? '').trim()
          ) {
            const candidate =
              sharedMemberNamesRef.current[member.id]?.trim() ||
              (plusOneOrd >= 0 ? sharedNames[plusOneOrd]?.trim() : '');
            if (candidate) {
              resolvedFullName = candidate;
            }
          }
          return {
            householdMemberId: member.id,
            status: nextStatus,
            mealOptionId:
              patch.mealOptionId !== undefined ? patch.mealOptionId : cur.mealOptionId,
            dietaryNotes:
              patch.dietaryNotes !== undefined ? patch.dietaryNotes : cur.dietaryNotes,
            ...(resolvedFullName !== undefined ? { fullName: resolvedFullName } : {}),
          };
        });

        const derived = deriveSummaryFromMemberRsvps(nextMemberRsvps, activeMembers);
        const newCurrent: SubEventRsvpData = {
          ...existing.current,
          status: derived.status,
          plusOneCount: derived.plusOneCount,
          mealSelections: derived.mealSelections,
          plusOneNames: derived.plusOneNames,
          customAnswers: { ...existing.current.customAnswers },
          memberRsvps: nextMemberRsvps,
        };

        const dirty = isRsvpDirty(newCurrent, existing.baseline);
        const nextMap: Record<string, SubEventRsvpItemState> = {
          ...prev,
          [subEventId]: {
            ...existing,
            current: newCurrent,
            isDirty: dirty,
            state: dirty ? 'dirty' : 'idle',
            message: null,
            error: null,
            fieldErrors: {},
          },
        };

        if (patch.fullName !== undefined) {
          for (const [otherId, otherItem] of Object.entries(prev)) {
            if (otherId === subEventId || !Array.isArray(otherItem.current.memberRsvps)) continue;
            const otherRow = otherItem.current.memberRsvps.find(
              (r) => r.householdMemberId === householdMemberId
            );
            if (!otherRow || otherRow.status === 'declined') continue;
            const existingOtherName = otherRow.fullName ?? '';
            if (
              !existingOtherName.trim() ||
              existingOtherName === prevTargetName ||
              existingOtherName === prevSharedForMember
            ) {
              const syncedMemberRsvps = otherItem.current.memberRsvps.map((r) =>
                r.householdMemberId === householdMemberId ? { ...r, fullName: patch.fullName } : r
              );
              const otherDerived = deriveSummaryFromMemberRsvps(syncedMemberRsvps, activeMembers);
              const updatedOtherCurrent: SubEventRsvpData = {
                ...otherItem.current,
                status: otherDerived.status,
                plusOneCount: otherDerived.plusOneCount,
                mealSelections: otherDerived.mealSelections,
                plusOneNames: otherDerived.plusOneNames,
                memberRsvps: syncedMemberRsvps,
              };
              const otherDirty = isRsvpDirty(updatedOtherCurrent, otherItem.baseline);
              nextMap[otherId] = {
                ...otherItem,
                current: updatedOtherCurrent,
                isDirty: otherDirty,
                state: otherDirty ? 'dirty' : 'idle',
                message: null,
                error: null,
                fieldErrors: {},
              };
            }
          }
        }

        return nextMap;
      });
    },
    []
  );

  const updateAllMembersRsvp = useCallback(
    (subEventId: string, status: 'attending' | 'declined') => {
      if (readOnlyIdsRef.current?.has(subEventId)) return;
      const activeMembers = householdMembersRef.current;
      if (activeMembers.length === 0) return;

      setBatchError(null);
      setBatchErrorKind(null);
      setLastFailedSubmission(null);
      setBatchSuccessMessage(null);

      setEventsMap((prev) => {
        const sharedNames = sharedPlusOneNamesRef.current ?? [];
        sharedPlusOneNamesRef.current = sharedNames;
        const plusOneMembers = activeMembers.filter((m) => m.role === 'PLUS_ONE');

        const existing = prev[subEventId] || {
          id: subEventId,
          baseline: createEmptyRsvpData(activeMembers, sharedNames),
          current: createEmptyRsvpData(activeMembers, sharedNames),
          state: 'idle' as const,
          isDirty: false,
          isSubmitting: false,
          message: null,
          error: null,
          fieldErrors: {},
        };

        const currentRows = Array.isArray(existing.current.memberRsvps)
          ? existing.current.memberRsvps
          : [];

        const nextMemberRsvps: ScheduleMemberRsvpItem[] = activeMembers.map((member) => {
          const existingRow = currentRows.find((r) => r.householdMemberId === member.id);
          const plusOneOrd = plusOneMembers.findIndex((m) => m.id === member.id);
          let resolvedFullName = existingRow?.fullName;

          if (member.role === 'PLUS_ONE' && status === 'attending' && !(resolvedFullName ?? '').trim()) {
            const candidate =
              sharedMemberNamesRef.current[member.id]?.trim() ||
              (plusOneOrd >= 0 ? sharedNames[plusOneOrd]?.trim() : '') ||
              createDefaultMemberFullName(member);
            if (candidate) {
              resolvedFullName = candidate;
            }
          } else if (member.role === 'PLUS_ONE' && resolvedFullName === undefined) {
            resolvedFullName = createDefaultMemberFullName(
              member,
              sharedMemberNamesRef.current[member.id]
            );
          }

          return {
            householdMemberId: member.id,
            status,
            mealOptionId: existingRow?.mealOptionId ?? '',
            dietaryNotes: existingRow?.dietaryNotes ?? '',
            ...(resolvedFullName !== undefined ? { fullName: resolvedFullName } : {}),
          };
        });

        const derived = deriveSummaryFromMemberRsvps(nextMemberRsvps, activeMembers);
        const newCurrent: SubEventRsvpData = {
          ...existing.current,
          status: derived.status,
          plusOneCount: derived.plusOneCount,
          mealSelections: derived.mealSelections,
          plusOneNames: derived.plusOneNames,
          customAnswers: { ...existing.current.customAnswers },
          memberRsvps: nextMemberRsvps,
        };

        const dirty = isRsvpDirty(newCurrent, existing.baseline);
        return {
          ...prev,
          [subEventId]: {
            ...existing,
            current: newCurrent,
            isDirty: dirty,
            state: dirty ? 'dirty' : 'idle',
            message: null,
            error: null,
            fieldErrors: {},
          },
        };
      });
    },
    []
  );

  const getRsvpState = useCallback(
    (subEventId: string): SubEventRsvpItemState => {
      return (
        eventsMap[subEventId] || {
          id: subEventId,
          baseline: createEmptyRsvpData(
            householdMembersRef.current,
            sharedPlusOneNamesRef.current ?? []
          ),
          current: createEmptyRsvpData(
            householdMembersRef.current,
            sharedPlusOneNamesRef.current ?? []
          ),
          state: 'idle',
          isDirty: false,
          isSubmitting: false,
          message: null,
          error: null,
          fieldErrors: {},
        }
      );
    },
    [eventsMap]
  );

  const dirtyEventIds = useMemo(() => {
    return Object.keys(eventsMap).filter((id) => eventsMap[id].isDirty);
  }, [eventsMap]);

  const dirtyCount = dirtyEventIds.length;

  const isAnySubmitting = useMemo(() => {
    if (isBatchSubmitting) return true;
    return Object.values(eventsMap).some((item) => item.isSubmitting);
  }, [isBatchSubmitting, eventsMap]);

  const syncHouseholdMembers = useCallback((nextMembers: ScheduleHouseholdMember[]) => {
    householdMembersRef.current = nextMembers;
    if (!haveSyncedMemberKeysChanged(syncedMembersRef.current, nextMembers)) {
      return;
    }
    syncedMembersRef.current = nextMembers;
    setEventsMap((prev) => {
      let anyChanged = false;
      const next: Record<string, SubEventRsvpItemState> = {};
      for (const [eventId, item] of Object.entries(prev)) {
        if (!Array.isArray(item.current.memberRsvps)) {
          next[eventId] = item;
          continue;
        }
        const curByMember = new Map(
          item.current.memberRsvps.map((mr) => [mr.householdMemberId, mr])
        );
        const baseByMember = new Map(
          (item.baseline.memberRsvps ?? []).map((mr) => [mr.householdMemberId, mr])
        );
        let curRowsChanged = item.current.memberRsvps.length !== nextMembers.length;
        const nextMemberRsvps = nextMembers.map((member, idx) => {
          const cur = curByMember.get(member.id);
          const syncedFullName =
            member.role === 'PLUS_ONE' ? createDefaultMemberFullName(member) : undefined;
          if (cur) {
            const expectedFullName =
              syncedFullName !== undefined ? syncedFullName : cur.fullName;
            if (
              item.current.memberRsvps?.[idx] === cur &&
              cur.fullName === expectedFullName
            ) {
              return cur;
            }
            curRowsChanged = true;
            return {
              ...cur,
              ...(syncedFullName !== undefined ? { fullName: syncedFullName } : {}),
            };
          }
          curRowsChanged = true;
          return {
            householdMemberId: member.id,
            status: 'pending' as const,
            mealOptionId: '',
            dietaryNotes: '',
            ...(syncedFullName !== undefined ? { fullName: syncedFullName } : {}),
          };
        });

        let baseRowsChanged =
          Array.isArray(item.baseline.memberRsvps) &&
          item.baseline.memberRsvps.length !== nextMembers.length;
        const nextBaseMemberRsvps = Array.isArray(item.baseline.memberRsvps)
          ? nextMembers.map((member, idx) => {
            const base = baseByMember.get(member.id);
            const syncedFullName =
              member.role === 'PLUS_ONE' ? createDefaultMemberFullName(member) : undefined;
            if (base) {
              const expectedFullName =
                syncedFullName !== undefined ? syncedFullName : base.fullName;
              if (
                item.baseline.memberRsvps?.[idx] === base &&
                base.fullName === expectedFullName
              ) {
                return base;
              }
              baseRowsChanged = true;
              return {
                ...base,
                ...(syncedFullName !== undefined ? { fullName: syncedFullName } : {}),
              };
            }
            baseRowsChanged = true;
            return {
              householdMemberId: member.id,
              status: 'pending' as const,
              mealOptionId: '',
              dietaryNotes: '',
              ...(syncedFullName !== undefined ? { fullName: syncedFullName } : {}),
            };
          })
          : undefined;

        const resolvedCurMemberRsvps = curRowsChanged
          ? nextMemberRsvps
          : item.current.memberRsvps;
        const resolvedBaseMemberRsvps =
          nextBaseMemberRsvps && !baseRowsChanged
            ? item.baseline.memberRsvps
            : nextBaseMemberRsvps;

        const derived = deriveSummaryFromMemberRsvps(resolvedCurMemberRsvps, nextMembers);
        const curSummaryChanged =
          derived.status !== item.current.status ||
          derived.plusOneCount !== item.current.plusOneCount ||
          !areExactStringsEqual(derived.mealSelections, item.current.mealSelections) ||
          !areExactStringsEqual(derived.plusOneNames, item.current.plusOneNames);

        const updatedCurrent: SubEventRsvpData =
          curRowsChanged || curSummaryChanged
            ? {
              ...item.current,
              status: derived.status,
              plusOneCount: derived.plusOneCount,
              mealSelections: derived.mealSelections,
              plusOneNames: derived.plusOneNames,
              memberRsvps: resolvedCurMemberRsvps,
            }
            : item.current;

        let updatedBaseline: SubEventRsvpData = item.baseline;
        if (resolvedBaseMemberRsvps) {
          const baseDerived = deriveSummaryFromMemberRsvps(resolvedBaseMemberRsvps, nextMembers);
          const baseSummaryChanged =
            baseDerived.status !== item.baseline.status ||
            baseDerived.plusOneCount !== item.baseline.plusOneCount ||
            !areExactStringsEqual(baseDerived.mealSelections, item.baseline.mealSelections) ||
            !areExactStringsEqual(baseDerived.plusOneNames, item.baseline.plusOneNames);
          if (baseRowsChanged || baseSummaryChanged) {
            updatedBaseline = {
              ...item.baseline,
              status: baseDerived.status,
              plusOneCount: baseDerived.plusOneCount,
              mealSelections: baseDerived.mealSelections,
              plusOneNames: baseDerived.plusOneNames,
              memberRsvps: resolvedBaseMemberRsvps,
            };
          }
        }

        const dirty = isRsvpDirty(updatedCurrent, updatedBaseline);
        const nextState: EventRsvpFiniteState = dirty ? 'dirty' : 'idle';
        if (
          updatedCurrent === item.current &&
          updatedBaseline === item.baseline &&
          dirty === item.isDirty &&
          nextState === item.state
        ) {
          next[eventId] = item;
        } else {
          anyChanged = true;
          next[eventId] = {
            ...item,
            baseline: updatedBaseline,
            current: updatedCurrent,
            isDirty: dirty,
            state: nextState,
          };
        }
      }
      return anyChanged ? next : prev;
    });
  }, []);

  const hydrateDraftEvents = useCallback(
    (draftEvents: NonNullable<RsvpDraftData['events']>) => {
      if (!draftEvents || typeof draftEvents !== 'object') return;
      const activeMembers = householdMembersRef.current;
      setEventsMap((prev) => {
        const next = { ...prev };
        for (const [eventId, draftItem] of Object.entries(draftEvents)) {
          if (readOnlyIdsRef.current?.has(eventId) || !draftItem) continue;
          const existing = next[eventId];
          const base = existing ? existing.baseline : createEmptyRsvpData(activeMembers);
          const mergedCandidate = normalizeRsvpData(
            {
              status: draftItem.status ?? existing?.current.status ?? base.status,
              plusOneCount:
                draftItem.plusOneCount ?? existing?.current.plusOneCount ?? base.plusOneCount,
              dietaryNotes:
                draftItem.dietaryNotes ?? existing?.current.dietaryNotes ?? base.dietaryNotes,
              mealSelections:
                draftItem.mealSelections ??
                existing?.current.mealSelections ??
                base.mealSelections,
              customAnswers:
                draftItem.customAnswers ?? existing?.current.customAnswers ?? base.customAnswers,
              plusOneNames:
                draftItem.plusOneNames ?? existing?.current.plusOneNames ?? base.plusOneNames,
              memberRsvps: draftItem.memberRsvps
                ? draftItem.memberRsvps.map((mr) => ({
                  householdMemberId: mr.householdMemberId,
                  status: mr.status,
                  mealOptionId: mr.mealOptionId ?? '',
                  dietaryNotes: mr.dietaryNotes ?? '',
                }))
                : existing?.current.memberRsvps ?? base.memberRsvps,
            },
            activeMembers,
            undefined,
            { preserveDeclinedSelections: true }
          );
          const dirty = isRsvpDirty(mergedCandidate, base);
          next[eventId] = {
            id: eventId,
            baseline: base,
            current: mergedCandidate,
            state: dirty ? 'dirty' : 'idle',
            isDirty: dirty,
            isSubmitting: false,
            message: null,
            error: null,
            fieldErrors: {},
          };
        }
        return next;
      });
    },
    []
  );

  const buildReceiptEventSummary = useCallback(
    (
      subEventId: string,
      savedData: SubEventRsvpData,
      activeMembers: ScheduleHouseholdMember[]
    ): RsvpReceiptEventSummary => {
      const meta = eventMetaRef.current?.[subEventId];
      const title = meta?.title?.trim() || 'Wedding Event';
      const mealMap = new Map((meta?.mealOptions ?? []).map((m) => [m.id, m.label]));

      if (activeMembers.length > 0 && Array.isArray(savedData.memberRsvps)) {
        const mrById = new Map(savedData.memberRsvps.map((mr) => [mr.householdMemberId, mr]));
        const members: RsvpReceiptMemberSummary[] = activeMembers.map((member) => {
          const mr = mrById.get(member.id);
          const status = mr?.status ?? 'pending';
          const effectiveName =
            resolveMemberEffectiveName(member, mr) ||
            (member.role === 'PLUS_ONE' ? 'Plus-One Guest' : 'Household Member');
          const mealLabel =
            status === 'attending' && mr?.mealOptionId
              ? (mealMap.get(mr.mealOptionId) ?? mr.mealOptionId)
              : null;
          return {
            memberId: member.id,
            name: effectiveName,
            status,
            mealLabel,
          };
        });
        const attendingCount = members.filter((m) => m.status === 'attending').length;
        const mealLabels = members
          .map((m) => m.mealLabel)
          .filter((label): label is string => Boolean(label));
        return {
          subEventId,
          title,
          status: savedData.status,
          attendingCount,
          totalMembers: members.length,
          members,
          mealLabels,
        };
      }

      const isAttending = savedData.status === 'attending';
      const totalMembers = isAttending ? 1 + Math.max(0, savedData.plusOneCount) : 1;
      const mealLabels = isAttending
        ? savedData.mealSelections
          .map((id) => (id ? (mealMap.get(id) ?? id) : null))
          .filter((label): label is string => Boolean(label))
        : [];
      const members: RsvpReceiptMemberSummary[] = isAttending
        ? Array.from({ length: totalMembers }, (_, idx) => ({
          name:
            idx === 0
              ? 'Primary Guest'
              : savedData.plusOneNames[idx - 1]?.trim() || `Guest #${idx + 1}`,
          status: 'attending' as const,
          mealLabel: mealLabels[idx] ?? null,
        }))
        : [
          {
            name: 'Household',
            status: savedData.status,
            mealLabel: null,
          },
        ];

      return {
        subEventId,
        title,
        status: savedData.status,
        attendingCount: isAttending ? totalMembers : 0,
        totalMembers,
        members,
        mealLabels,
      };
    },
    []
  );

  const buildHouseholdReceiptSnapshot = useCallback(
    (
      savedBaselinesByEventId: ReadonlyMap<string, SubEventRsvpData>,
      activeMembers: ScheduleHouseholdMember[],
      emailReceipt: RsvpEmailReceipt | null,
      scopeContext?: {
        submissionScope: 'single' | 'all';
        updatedEventId?: string;
        updatedEventTitle?: string;
      }
    ): RsvpSubmissionReceipt => {
      const latestEventsMap = eventsMapRef.current;
      const savedEventSummaries: RsvpReceiptEventSummary[] = [];
      let skippedEventCount = 0;

      for (const [eventId, item] of Object.entries(latestEventsMap)) {
        const effectiveBaseline = savedBaselinesByEventId.get(eventId) ?? item.baseline;
        if (isBaselineSaved(effectiveBaseline, activeMembers)) {
          savedEventSummaries.push(
            buildReceiptEventSummary(eventId, effectiveBaseline, activeMembers)
          );
        } else {
          skippedEventCount += 1;
        }
      }

      return {
        savedAt: new Date().toISOString(),
        savedEventCount: savedEventSummaries.length,
        skippedEventCount,
        events: savedEventSummaries,
        emailReceipt,
        ...(scopeContext ?? {}),
      };
    },
    [buildReceiptEventSummary]
  );

  const parseEmailReceipt = useCallback((raw: unknown): RsvpEmailReceipt | null => {
    if (!raw || typeof raw !== 'object') return null;
    const rec = raw as Record<string, unknown>;
    const status = rec.status;
    if (
      status !== 'sent' &&
      status !== 'queued' &&
      status !== 'skipped_no_email' &&
      status !== 'skipped_unconfigured' &&
      status !== 'failed'
    ) {
      return null;
    }
    return {
      status,
      ...(typeof rec.maskedEmail === 'string' && rec.maskedEmail.trim()
        ? { maskedEmail: rec.maskedEmail.trim() }
        : {}),
    };
  }, []);

  const submitSingle = useCallback(
    async (
      subEventId: string,
      submitOptions?: {
        partyMembers?: SubEventRsvpPartyMemberUpdate[];
        externalIssues?: string[];
      }
    ): Promise<boolean> => {
      if (inFlightSubmittingRef.current || isAnySubmitting) {
        return false;
      }
      if (readOnlyIdsRef.current?.has(subEventId)) {
        return false;
      }

      const rawItem = eventsMap[subEventId];
      if (!rawItem) {
        return false;
      }

      const activeMembers =
        submitOptions?.partyMembers && submitOptions.partyMembers.length > 0
          ? householdMembersRef.current.map((m) => {
            const incoming = submitOptions.partyMembers!.find((pm) => pm.id === m.id);
            if (!incoming) return m;
            return {
              ...m,
              fullName: incoming.fullName.trim() || m.fullName,
              ...(m.role !== 'CHILD' && incoming.email !== undefined
                ? { email: incoming.email?.trim() || null }
                : {}),
              ...(m.role !== 'CHILD' && incoming.phone !== undefined
                ? { phone: incoming.phone?.trim() || null }
                : {}),
              ...(incoming.dietaryNotes !== undefined
                ? { dietaryNotes: incoming.dietaryNotes }
                : {}),
            };
          })
          : householdMembersRef.current;

      const activeMemberById = new Map(activeMembers.map((m) => [m.id, m]));
      const syncedItem =
        Array.isArray(rawItem.current.memberRsvps) && activeMembers.length > 0
          ? (() => {
            const syncedMemberRsvps = rawItem.current.memberRsvps.map((mr) => {
              const member = activeMemberById.get(mr.householdMemberId);
              if (!member || member.role !== 'PLUS_ONE') return mr;
              const syncedFullName = createDefaultMemberFullName(member);
              if (syncedFullName && !(mr.fullName ?? '').trim()) {
                return { ...mr, fullName: syncedFullName };
              }
              return mr;
            });
            const derived = deriveSummaryFromMemberRsvps(syncedMemberRsvps, activeMembers);
            return {
              ...rawItem,
              current: {
                ...rawItem.current,
                status: derived.status,
                plusOneCount: derived.plusOneCount,
                mealSelections: derived.mealSelections,
                plusOneNames: derived.plusOneNames,
                memberRsvps: syncedMemberRsvps,
              },
            };
          })()
          : rawItem;

      const configuredMax = optionsRef.current?.maxPlusOnes;
      const meta = eventMetaRef.current?.[subEventId];
      const effectiveCount =
        syncedItem.current.status === 'declined' ? 0 : syncedItem.current.plusOneCount;
      const { summaryError, fieldErrors, namedIssues } = validateEventRsvp(
        syncedItem.current,
        effectiveCount,
        configuredMax,
        meta,
        activeMembers
      );
      const allIssues = [...(submitOptions?.externalIssues ?? []), ...namedIssues];

      if (summaryError || allIssues.length > 0) {
        const uniqueIssues = Array.from(new Set(allIssues));
        const formattedSummary =
          uniqueIssues.length === 1
            ? `1 item needs attention: ${uniqueIssues[0]}.`
            : uniqueIssues.length > 1
              ? `${uniqueIssues.length} items need attention: ${uniqueIssues.join('; ')}.`
              : summaryError || 'Please review the highlighted RSVP fields.';
        setBatchError(formattedSummary);
        setBatchErrorKind('validation');
        setLastFailedSubmission(null);
        setBatchSuccessMessage(null);
        setLiveMessage(null);
        setEventsMap((prev) => ({
          ...prev,
          [subEventId]: {
            ...prev[subEventId],
            state: 'error',
            isSubmitting: false,
            message: summaryError || formattedSummary,
            error: summaryError || formattedSummary,
            fieldErrors,
          },
        }));
        return false;
      }

      inFlightSubmittingRef.current = true;
      setBatchError(null);
      setBatchErrorKind(null);
      setLastFailedSubmission(null);
      setBatchSuccessMessage(null);
      setEventsMap((prev) => ({
        ...prev,
        [subEventId]: {
          ...prev[subEventId],
          state: 'submitting',
          isSubmitting: true,
          message: null,
          error: null,
          fieldErrors: {},
        },
      }));

      const payloadItem = buildSubmissionPayloadItem(syncedItem, meta, activeMembers);
      const payload: {
        rsvps: SubEventRsvpSubmissionItem[];
        partyMembers?: SubEventRsvpPartyMemberUpdate[];
      } = {
        rsvps: [payloadItem],
        ...(submitOptions?.partyMembers && submitOptions.partyMembers.length > 0
          ? { partyMembers: submitOptions.partyMembers }
          : {}),
      };

      try {
        const res = await fetch(withBasePath('/api/rsvp'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });

        const json = await res.json();
        if (!res.ok) {
          const httpErr = Object.assign(
            new Error(json.error || 'Failed to save event RSVP.'),
            { status: res.status }
          );
          throw httpErr;
        }

        householdMembersRef.current = activeMembers;
        syncedMembersRef.current = activeMembers;
        const returnedRecords: any[] = Array.isArray(json.data) ? json.data : [];
        const record = returnedRecords.find((r) => r.subEventId === subEventId);
        const effectivePlusOnes =
          syncedItem.current.status === 'declined' ? 0 : syncedItem.current.plusOneCount;
        const newBaseline: SubEventRsvpData = record
          ? normalizeRsvpData(
            {
              status: record.status ?? syncedItem.current.status,
              plusOneCount: record.plusOneCount ?? effectivePlusOnes,
              dietaryNotes: record.dietaryNotes ?? syncedItem.current.dietaryNotes,
              mealSelections: record.mealSelections ?? syncedItem.current.mealSelections,
              customAnswers: record.customAnswers ?? syncedItem.current.customAnswers,
              plusOneNames: record.plusOneNames ?? syncedItem.current.plusOneNames,
              memberRsvps: record.memberRsvps ?? syncedItem.current.memberRsvps,
            },
            activeMembers
          )
          : normalizeRsvpData(syncedItem.current, activeMembers);

        setEventsMap((prev) => ({
          ...prev,
          [subEventId]: {
            ...prev[subEventId],
            baseline: newBaseline,
            current: cloneRsvpData(newBaseline),
            state: 'success',
            isDirty: false,
            isSubmitting: false,
            message: 'Event RSVP saved!',
            error: null,
            fieldErrors: {},
          },
        }));

        const eventTitle = meta?.title?.trim() || 'this event';
        const updatedEventTitle = meta?.title?.trim() || 'Wedding Event';
        const successText = `Saved RSVP for ${eventTitle}.`;
        const savedBaselinesByEventId = new Map<string, SubEventRsvpData>([
          [subEventId, newBaseline],
        ]);
        const receipt = buildHouseholdReceiptSnapshot(
          savedBaselinesByEventId,
          activeMembers,
          parseEmailReceipt(json.emailReceipt),
          {
            submissionScope: 'single',
            updatedEventId: subEventId,
            updatedEventTitle,
          }
        );
        setBatchSuccessMessage(successText);
        setLastReceipt(receipt);
        setLiveMessage(successText);
        return true;
      } catch (err: any) {
        const errorMessage = err.message || 'Error saving event RSVP.';
        const isRsvpClosedError =
          err?.status === 403 && !/^Forbidden:\s*You do not have access/i.test(errorMessage);
        setBatchError(errorMessage);
        setBatchErrorKind(isRsvpClosedError ? 'closed' : 'server');
        setLastFailedSubmission(isRsvpClosedError ? null : { scope: 'single', subEventId });
        setLiveMessage(errorMessage);

        setEventsMap((prev) => ({
          ...prev,
          [subEventId]: {
            ...prev[subEventId],
            state: 'error',
            isSubmitting: false,
            message: errorMessage,
            error: errorMessage,
            fieldErrors: {},
          },
        }));

        if (isRsvpClosedError) {
          optionsRef.current?.onRsvpClosed?.(errorMessage);
        }
        return false;
      } finally {
        inFlightSubmittingRef.current = false;
      }
    },
    [buildHouseholdReceiptSnapshot, eventsMap, isAnySubmitting, parseEmailReceipt]
  );

  const submitAll = useCallback(
    async (submitOptions?: {
      partyMembers?: SubEventRsvpPartyMemberUpdate[];
      externalIssues?: string[];
    }): Promise<RsvpSubmissionReceipt | null> => {
      if (inFlightSubmittingRef.current || isAnySubmitting) {
        return null;
      }

      const activeMembers =
        submitOptions?.partyMembers && submitOptions.partyMembers.length > 0
          ? householdMembersRef.current.map((m) => {
            const incoming = submitOptions.partyMembers!.find((pm) => pm.id === m.id);
            if (!incoming) return m;
            return {
              ...m,
              fullName: incoming.fullName.trim() || m.fullName,
              ...(m.role !== 'CHILD' && incoming.email !== undefined
                ? { email: incoming.email?.trim() || null }
                : {}),
              ...(m.role !== 'CHILD' && incoming.phone !== undefined
                ? { phone: incoming.phone?.trim() || null }
                : {}),
              ...(incoming.dietaryNotes !== undefined
                ? { dietaryNotes: incoming.dietaryNotes }
                : {}),
            };
          })
          : householdMembersRef.current;

      const activeMemberById = new Map(activeMembers.map((m) => [m.id, m]));
      const allItems = Object.values(eventsMap).map((item) => {
        if (!Array.isArray(item.current.memberRsvps) || activeMembers.length === 0) {
          return item;
        }
        const syncedMemberRsvps = item.current.memberRsvps.map((mr) => {
          const member = activeMemberById.get(mr.householdMemberId);
          if (!member || member.role !== 'PLUS_ONE') return mr;
          const syncedFullName = createDefaultMemberFullName(member);
          if (syncedFullName && !(mr.fullName ?? '').trim()) {
            return { ...mr, fullName: syncedFullName };
          }
          return mr;
        });
        const derived = deriveSummaryFromMemberRsvps(syncedMemberRsvps, activeMembers);
        return {
          ...item,
          current: {
            ...item.current,
            status: derived.status,
            plusOneCount: derived.plusOneCount,
            mealSelections: derived.mealSelections,
            plusOneNames: derived.plusOneNames,
            memberRsvps: syncedMemberRsvps,
          },
        };
      });

      const targetItems = allItems.filter((item) => {
        if (item.isDirty) return true;
        if (Array.isArray(item.current.memberRsvps) && activeMembers.length > 0) {
          return item.current.memberRsvps.some(
            (mr) => mr.status === 'attending' || mr.status === 'declined'
          );
        }
        return item.current.status === 'attending' || item.current.status === 'declined';
      });

      const configuredMax = optionsRef.current?.maxPlusOnes;
      const allIssues: string[] = [...(submitOptions?.externalIssues ?? [])];
      const invalidByEvent: Record<
        string,
        { error: string; fieldErrors: Record<string, string> }
      > = {};

      if (targetItems.length === 0) {
        if (allItems.length === 0) {
          return {
            savedAt: new Date().toISOString(),
            savedEventCount: 0,
            skippedEventCount: 0,
            events: [],
            emailReceipt: null,
          };
        }
        for (const item of allItems) {
          const meta = eventMetaRef.current?.[item.id];
          const { summaryError, fieldErrors, namedIssues } = validateEventRsvp(
            item.current,
            item.current.status === 'declined' ? 0 : item.current.plusOneCount,
            configuredMax,
            meta,
            activeMembers
          );
          if (summaryError) {
            invalidByEvent[item.id] = { error: summaryError, fieldErrors };
            allIssues.push(...namedIssues);
          }
        }
        if (allIssues.length === 0) {
          allIssues.push('Please respond to at least one event before saving');
        }
      } else {
        for (const item of targetItems) {
          const effectiveCount =
            item.current.status === 'declined' ? 0 : item.current.plusOneCount;
          const meta = eventMetaRef.current?.[item.id];
          const { summaryError, fieldErrors, namedIssues } = validateEventRsvp(
            item.current,
            effectiveCount,
            configuredMax,
            meta,
            activeMembers
          );
          if (summaryError) {
            invalidByEvent[item.id] = { error: summaryError, fieldErrors };
            allIssues.push(...namedIssues);
          }
        }
      }

      if (allIssues.length > 0 || Object.keys(invalidByEvent).length > 0) {
        const uniqueIssues = Array.from(new Set(allIssues));
        const formattedSummary =
          uniqueIssues.length === 1
            ? `1 item needs attention: ${uniqueIssues[0]}.`
            : `${uniqueIssues.length} items need attention: ${uniqueIssues.join('; ')}.`;
        setBatchError(formattedSummary);
        setBatchErrorKind('validation');
        setLastFailedSubmission(null);
        setBatchSuccessMessage(null);
        setLiveMessage(null);
        setEventsMap((prev) => {
          const next = { ...prev };
          for (const [id, entry] of Object.entries(prev)) {
            const invalid = invalidByEvent[id];
            if (invalid) {
              next[id] = {
                ...entry,
                state: 'error',
                isSubmitting: false,
                message: invalid.error,
                error: invalid.error,
                fieldErrors: invalid.fieldErrors,
              };
            } else if (entry.error || Object.keys(entry.fieldErrors).length > 0) {
              next[id] = {
                ...entry,
                state: entry.isDirty ? 'dirty' : 'idle',
                error: null,
                message: null,
                fieldErrors: {},
              };
            }
          }
          return next;
        });
        return null;
      }

      if (targetItems.length === 0) {
        return {
          savedAt: new Date().toISOString(),
          savedEventCount: 0,
          skippedEventCount: 0,
          events: [],
          emailReceipt: null,
        };
      }

      inFlightSubmittingRef.current = true;
      setIsBatchSubmitting(true);
      setBatchError(null);
      setBatchErrorKind(null);
      setLastFailedSubmission(null);
      setBatchSuccessMessage(null);

      setEventsMap((prev) => {
        const next = { ...prev };
        for (const item of targetItems) {
          next[item.id] = {
            ...next[item.id],
            state: 'submitting',
            isSubmitting: true,
            message: null,
            error: null,
            fieldErrors: {},
          };
        }
        return next;
      });

      const payload: {
        rsvps: SubEventRsvpSubmissionItem[];
        partyMembers?: SubEventRsvpPartyMemberUpdate[];
      } = {
        rsvps: targetItems.map((item) =>
          buildSubmissionPayloadItem(item, eventMetaRef.current?.[item.id], activeMembers)
        ),
        ...(submitOptions?.partyMembers && submitOptions.partyMembers.length > 0
          ? { partyMembers: submitOptions.partyMembers }
          : {}),
      };

      try {
        const res = await fetch(withBasePath('/api/rsvp'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });

        const json = await res.json();
        if (!res.ok) {
          const httpErr = Object.assign(
            new Error(json.error || 'Failed to submit RSVPs.'),
            { status: res.status }
          );
          throw httpErr;
        }

        householdMembersRef.current = activeMembers;
        syncedMembersRef.current = activeMembers;
        const returnedRecords: any[] = Array.isArray(json.data) ? json.data : [];

        const savedBaselinesByEventId = new Map<string, SubEventRsvpData>();
        for (const item of targetItems) {
          const record = returnedRecords.find((r) => r.subEventId === item.id);
          const effectivePlusOnes =
            item.current.status === 'declined' ? 0 : item.current.plusOneCount;
          const newBaseline: SubEventRsvpData = record
            ? normalizeRsvpData(
              {
                status: record.status ?? item.current.status,
                plusOneCount: record.plusOneCount ?? effectivePlusOnes,
                dietaryNotes: record.dietaryNotes ?? item.current.dietaryNotes,
                mealSelections: record.mealSelections ?? item.current.mealSelections,
                customAnswers: record.customAnswers ?? item.current.customAnswers,
                plusOneNames: record.plusOneNames ?? item.current.plusOneNames,
                memberRsvps: record.memberRsvps ?? item.current.memberRsvps,
              },
              activeMembers
            )
            : normalizeRsvpData(item.current, activeMembers);
          savedBaselinesByEventId.set(item.id, newBaseline);
        }

        setEventsMap((prev) => {
          const next = { ...prev };
          for (const item of targetItems) {
            const newBaseline = savedBaselinesByEventId.get(item.id) ?? cloneRsvpData(item.current);
            next[item.id] = {
              ...next[item.id],
              baseline: newBaseline,
              current: cloneRsvpData(newBaseline),
              state: 'success',
              isDirty: false,
              isSubmitting: false,
              message: 'RSVP submitted successfully!',
              error: null,
              fieldErrors: {},
            };
          }
          return next;
        });

        const receipt = buildHouseholdReceiptSnapshot(
          savedBaselinesByEventId,
          activeMembers,
          parseEmailReceipt(json.emailReceipt),
          { submissionScope: 'all' }
        );
        const count = receipt.savedEventCount;
        const skippedCount = receipt.skippedEventCount;
        const successText =
          skippedCount > 0
            ? `Saved RSVPs for ${count} event${count === 1 ? '' : 's'} (${skippedCount} undecided event${skippedCount === 1 ? '' : 's'} skipped).`
            : `Saved RSVPs for all ${count} event${count === 1 ? '' : 's'}.`;
        setBatchSuccessMessage(successText);
        setLastReceipt(receipt);
        setLiveMessage(`Successfully saved RSVPs for ${count} event${count === 1 ? '' : 's'}.`);
        return receipt;
      } catch (err: any) {
        const errorMessage = err.message || 'Error submitting RSVPs.';
        const isRsvpClosedError =
          err?.status === 403 && !/^Forbidden:\s*You do not have access/i.test(errorMessage);
        setBatchError(errorMessage);
        setBatchErrorKind(isRsvpClosedError ? 'closed' : 'server');
        setLastFailedSubmission(isRsvpClosedError ? null : { scope: 'all' });
        setLiveMessage(errorMessage);

        setEventsMap((prev) => {
          const next = { ...prev };
          for (const item of targetItems) {
            next[item.id] = {
              ...next[item.id],
              state: 'error',
              isSubmitting: false,
              message: errorMessage,
              error: errorMessage,
              fieldErrors: {},
            };
          }
          return next;
        });

        if (isRsvpClosedError) {
          optionsRef.current?.onRsvpClosed?.(errorMessage);
        }
        return null;
      } finally {
        inFlightSubmittingRef.current = false;
        setIsBatchSubmitting(false);
      }
    },
    [buildHouseholdReceiptSnapshot, eventsMap, isAnySubmitting, parseEmailReceipt]
  );

  return {
    eventsMap,
    getRsvpState,
    updateRsvp,
    updateMemberRsvp,
    updateAllMembersRsvp,
    submitSingle,
    submitAll,
    initializeEvents,
    hydrateDraftEvents,
    syncHouseholdMembers,
    clearBatchFeedback: useCallback(() => {
      setBatchError(null);
      setBatchErrorKind(null);
      setLastFailedSubmission(null);
      setBatchSuccessMessage(null);
    }, []),
    dirtyCount,
    isAnySubmitting,
    batchError,
    batchErrorKind,
    lastFailedSubmission,
    batchSuccessMessage,
    lastReceipt,
    liveMessage,
  };
}
