'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Dialog, useDirtyConfirmClose } from '@/components/ui/Dialog';
import { EnsureToastProvider } from '@/components/ui/ToastProvider';
import { Button } from '@/components/ui/Button';
import { FormGroup, Label, Input, Select, Textarea, FormMessage } from '@/components/ui/forms';
import {
  OPEN_PLUS_ONE_PLACEHOLDER,
  deriveHouseholdMembersFromInvitation,
  formatGuestPlusOneNames,
  getAttendanceStatus,
  isPlaceholderPlusOneName,
  type HouseholdMemberDTO,
  type HouseholdMemberInputDTO,
  type HouseholdMemberRole,
  type InvitationCodeDTO,
} from '@/features/registry';
import type {
  AdminInvitationRsvpsDetail,
  AdminSubEventRsvpOverrideItemDTO,
} from '@/features/sub-events';
import { cn } from '@/utils/cn';
import { filterActiveCustomAnswers } from '@/utils/rsvpPromptsRuntime';
import { withBasePath } from '@/lib/basePath';
import {
  ADDRESS_LINE_MAX_LENGTH,
  CITY_MAX_LENGTH,
  COUNTRY_MAX_LENGTH,
  GUEST_NAME_MAX_LENGTH,
  HOUSEHOLD_NAME_MAX_LENGTH,
  INVITATION_CODE_MAX_LENGTH,
  PARTY_GROUP_MAX_LENGTH,
  PHONE_MAX_LENGTH,
  STATE_MAX_LENGTH,
  ZIP_CODE_MAX_LENGTH,
  normalizeGuestPhone,
  normalizeInvitationCode,
  normalizeNullableString,
  normalizePartyTags,
  validateGuestPhone,
  validateInvitationGuestFields,
} from '@/utils/invitationValidation';

interface GuestEditorModalProps {
  isOpen: boolean;
  onClose: () => void;
  guest: InvitationCodeDTO | null;
  onSave: (_id: string, _payload: Partial<InvitationCodeDTO>) => Promise<unknown>;
  onRsvpUpdated?: () => void;
}

interface GuestFormState {
  guestName: string;
  code: string;
  email: string;
  phone: string;
  householdName: string;
  partyGroup: string;
  partyTags: string;
  dietaryNotes: string;
  householdNotes: string;
  addressLine1: string;
  addressLine2: string;
  city: string;
  state: string;
  zipCode: string;
  country: string;
}

interface AdminHouseholdMemberDraft {
  id: string;
  fullName: string;
  role: HouseholdMemberRole;
  email: string;
  phone: string;
  dietaryNotes: string;
  tagsText: string;
  seatNumber: number | null;
}

interface MemberLiveRsvpSummary {
  statusLabel: string;
  tone: 'attending' | 'declined' | 'pending';
  mealLabel?: string;
}

interface SubmittedHouseholdMemberRef {
  draftId: string;
  displayOrder: number;
  fullName: string;
  role: HouseholdMemberRole;
}

interface SaveRsvpOverridesContext {
  guestName: string;
  plusOneFirstName: string | null;
  plusOneLastName: string | null;
  persistedMembers?: HouseholdMemberDTO[];
  submittedMembers?: SubmittedHouseholdMemberRef[];
}

function isTemporaryMemberId(id: string): boolean {
  return id.startsWith('new-member-') || id.startsWith('synthetic-');
}

function normalizeMemberNameForMatch(fullName: string, role: HouseholdMemberRole): string {
  const trimmed = fullName.trim();
  if (role === 'PLUS_ONE' && (!trimmed || isPlaceholderPlusOneName(trimmed))) {
    return OPEN_PLUS_ONE_PLACEHOLDER.toLowerCase();
  }
  return trimmed.replace(/\s+/g, ' ').toLowerCase();
}

function extractPersistedMembers(saveResult: unknown): HouseholdMemberDTO[] | undefined {
  if (!saveResult || typeof saveResult !== 'object') {
    return undefined;
  }
  const directMembers = (saveResult as { members?: unknown }).members;
  if (Array.isArray(directMembers)) {
    return directMembers as HouseholdMemberDTO[];
  }
  const nestedData = (saveResult as { data?: unknown }).data;
  if (nestedData && typeof nestedData === 'object') {
    const nestedMembers = (nestedData as { members?: unknown }).members;
    if (Array.isArray(nestedMembers)) {
      return nestedMembers as HouseholdMemberDTO[];
    }
  }
  return undefined;
}

function buildTemporaryMemberIdMap(
  submittedMembers: SubmittedHouseholdMemberRef[],
  persistedMembers: HouseholdMemberDTO[]
): Map<string, string> {
  const idMap = new Map<string, string>();
  const validPersisted = persistedMembers.filter(
    (pm) => typeof pm.id === 'string' && pm.id.length > 0 && !isTemporaryMemberId(pm.id)
  );
  if (validPersisted.length === 0) {
    return idMap;
  }

  const usedPersistedIds = new Set<string>();
  const persistedIdSet = new Set(validPersisted.map((pm) => pm.id));
  for (const sm of submittedMembers) {
    if (!isTemporaryMemberId(sm.draftId) && persistedIdSet.has(sm.draftId)) {
      usedPersistedIds.add(sm.draftId);
    }
  }

  for (const sm of submittedMembers) {
    if (!isTemporaryMemberId(sm.draftId)) {
      continue;
    }

    let matched = validPersisted.find(
      (pm) => !usedPersistedIds.has(pm.id) && pm.displayOrder === sm.displayOrder
    );

    if (!matched) {
      const targetName = normalizeMemberNameForMatch(sm.fullName, sm.role);
      matched = validPersisted.find(
        (pm) =>
          !usedPersistedIds.has(pm.id) &&
          pm.role === sm.role &&
          normalizeMemberNameForMatch(pm.fullName, pm.role) === targetName
      );
    }

    if (matched) {
      idMap.set(sm.draftId, matched.id);
      usedPersistedIds.add(matched.id);
    }
  }

  return idMap;
}

function getInitialExtraFieldsObject(extraFields: unknown): Record<string, unknown> {
  if (!extraFields) return {};
  if (typeof extraFields === 'string') {
    try {
      const parsed = JSON.parse(extraFields);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { ...(parsed as Record<string, unknown>) };
      }
      return {};
    } catch {
      return {};
    }
  }
  if (typeof extraFields === 'object' && !Array.isArray(extraFields)) {
    return { ...(extraFields as Record<string, unknown>) };
  }
  return {};
}

function getInitialGuestPhone(guest: InvitationCodeDTO): string {
  const extra = getInitialExtraFieldsObject(guest.extraFields);
  const candidates = [extra.phone, extra.mobile, extra.phoneNumber, extra['Phone Number']];
  for (const rawPhone of candidates) {
    if (typeof rawPhone === 'string' && rawPhone.trim()) {
      return rawPhone.trim().replace(/^'(?=[+\d(])/, '').trim();
    }
    if (typeof rawPhone === 'number' && Number.isFinite(rawPhone)) {
      return String(rawPhone);
    }
  }
  return '';
}

function getInitialHouseholdNotes(guest: InvitationCodeDTO): string {
  const extra = getInitialExtraFieldsObject(guest.extraFields);
  return typeof extra.householdNotes === 'string' ? extra.householdNotes : '';
}

function createInitialGuestFormState(guest?: InvitationCodeDTO | null): GuestFormState {
  if (!guest) {
    return {
      guestName: '',
      code: '',
      email: '',
      phone: '',
      householdName: '',
      partyGroup: '',
      partyTags: '',
      dietaryNotes: '',
      householdNotes: '',
      addressLine1: '',
      addressLine2: '',
      city: '',
      state: '',
      zipCode: '',
      country: '',
    };
  }

  return {
    guestName: guest.guestName ?? '',
    code: guest.code ?? '',
    email: guest.email ?? '',
    phone: getInitialGuestPhone(guest),
    householdName: guest.householdName ?? '',
    partyGroup: guest.partyGroup ?? '',
    partyTags: Array.isArray(guest.partyTags) ? guest.partyTags.join(', ') : '',
    dietaryNotes: guest.dietaryNotes ?? '',
    householdNotes: getInitialHouseholdNotes(guest),
    addressLine1: guest.addressLine1 ?? '',
    addressLine2: guest.addressLine2 ?? '',
    city: guest.city ?? '',
    state: guest.state ?? '',
    zipCode: guest.zipCode ?? '',
    country: guest.country ?? '',
  };
}

function isGuestFormDirty(current: GuestFormState, initial: GuestFormState): boolean {
  return (Object.keys(initial) as Array<keyof GuestFormState>).some(
    (key) => current[key] !== initial[key]
  );
}

function mapMemberDtoToAdminDraft(member: HouseholdMemberDTO): AdminHouseholdMemberDraft {
  return {
    id: member.id,
    fullName: member.fullName || '',
    role: member.role || 'PLUS_ONE',
    email: member.email || '',
    phone: member.phone || '',
    dietaryNotes: member.dietaryNotes || '',
    tagsText: Array.isArray(member.tags) ? member.tags.join(', ') : '',
    seatNumber: member.seatNumber ?? null,
  };
}

function createInitialAdminMembersDraft(
  guest?: InvitationCodeDTO | null
): AdminHouseholdMemberDraft[] {
  if (!guest) {
    return [
      {
        id: 'new-member-primary',
        fullName: '',
        role: 'PRIMARY',
        email: '',
        phone: '',
        dietaryNotes: '',
        tagsText: '',
        seatNumber: null,
      },
    ];
  }
  return deriveHouseholdMembersFromInvitation(guest).map(mapMemberDtoToAdminDraft);
}

function normalizeDraftMemberNameForCompare(member: AdminHouseholdMemberDraft): string {
  const trimmed = member.fullName.trim();
  if (member.role === 'PLUS_ONE' && (!trimmed || isPlaceholderPlusOneName(trimmed))) {
    return OPEN_PLUS_ONE_PLACEHOLDER;
  }
  return trimmed;
}

function areAdminMemberDraftListsEqual(
  current: AdminHouseholdMemberDraft[],
  baseline: AdminHouseholdMemberDraft[]
): boolean {
  if (current.length !== baseline.length) return false;
  for (let i = 0; i < current.length; i++) {
    const a = current[i];
    const b = baseline[i];
    if (
      a.id !== b.id ||
      a.role !== b.role ||
      normalizeDraftMemberNameForCompare(a) !== normalizeDraftMemberNameForCompare(b) ||
      (normalizeNullableString(a.email) ?? '') !== (normalizeNullableString(b.email) ?? '') ||
      (normalizeGuestPhone(a.phone) ?? '') !== (normalizeGuestPhone(b.phone) ?? '') ||
      (normalizeNullableString(a.dietaryNotes) ?? '') !==
        (normalizeNullableString(b.dietaryNotes) ?? '') ||
      normalizePartyTags(a.tagsText, { dedupe: true }).join('|') !==
        normalizePartyTags(b.tagsText, { dedupe: true }).join('|') ||
      (a.seatNumber ?? null) !== (b.seatNumber ?? null)
    ) {
      return false;
    }
  }
  return true;
}

function splitMemberFullName(fullName: string): { firstName: string; lastName: string } {
  const trimmed = fullName.trim();
  if (!trimmed || isPlaceholderPlusOneName(trimmed)) {
    return { firstName: '', lastName: '' };
  }
  const parts = trimmed.split(/\s+/);
  return {
    firstName: parts[0] || '',
    lastName: parts.slice(1).join(' '),
  };
}

function formatAdminMemberRoleLabel(role: HouseholdMemberRole): string {
  switch (role) {
    case 'PRIMARY':
      return 'Primary';
    case 'PARTNER':
      return 'Partner';
    case 'CHILD':
      return 'Child';
    case 'PLUS_ONE':
    default:
      return 'Plus-One';
  }
}

const selectControlClassName =
  'w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-sm text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-primary/30';

interface GuestEditorFormBaseProps {
  onClose: () => void;
  onDirtyChange?: (_isDirty: boolean) => void;
  actionsAlign?: 'start' | 'end';
  className?: string;
  ref?: React.Ref<HTMLFormElement>;
}

type GuestEditorFormProps =
  | (GuestEditorFormBaseProps & {
    mode: 'create';
    onCreate: (_payload: Partial<InvitationCodeDTO>) => Promise<unknown>;
  })
  | (GuestEditorFormBaseProps & {
    mode: 'edit';
    guest: InvitationCodeDTO;
    onSave: (_id: string, _payload: Partial<InvitationCodeDTO>) => Promise<unknown>;
    externalMembers?: HouseholdMemberDTO[] | null;
    memberLiveRsvpSummaries?: Record<string, MemberLiveRsvpSummary>;
    rsvpOverrideSlot?: React.ReactNode;
    rsvpDirty?: boolean;
    onValidateRsvpOverrides?: () => string | null;
    onSaveRsvpOverrides?: (_profileContext?: SaveRsvpOverridesContext) => Promise<void>;
    onProfileCompanionChange?: (_firstName: string, _lastName: string) => void;
    onMembersDraftChange?: (_members: AdminHouseholdMemberDraft[]) => void;
  });

function GuestEditorFormInner(props: GuestEditorFormProps) {
  const { onClose, onDirtyChange, actionsAlign = 'end', className, ref } = props;
  const isEditMode = props.mode === 'edit';
  const guest = isEditMode ? props.guest : null;
  const rsvpDirty = isEditMode ? Boolean(props.rsvpDirty) : false;
  const externalMembers = isEditMode ? props.externalMembers : null;
  const memberLiveRsvpSummaries = isEditMode ? props.memberLiveRsvpSummaries : undefined;
  const onMembersDraftChange = isEditMode ? props.onMembersDraftChange : undefined;

  const initialFormState = useMemo(() => createInitialGuestFormState(guest), [guest]);
  const [formState, setFormState] = useState<GuestFormState>(() => initialFormState);

  const [baselineMembers, setBaselineMembers] = useState<AdminHouseholdMemberDraft[]>(() =>
    createInitialAdminMembersDraft(guest)
  );
  const [membersDraft, setMembersDraft] = useState<AdminHouseholdMemberDraft[]>(() =>
    createInitialAdminMembersDraft(guest)
  );
  const [expandedMemberIds, setExpandedMemberIds] = useState<string[]>([]);
  const nextMemberSeqRef = useRef(1);
  const hasUserEditedRosterRef = useRef(false);
  const onMembersDraftChangeRef = useRef(onMembersDraftChange);

  const [validationError, setValidationError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    onMembersDraftChangeRef.current = onMembersDraftChange;
  }, [onMembersDraftChange]);

  useEffect(() => {
    if (!isEditMode || !Array.isArray(externalMembers) || externalMembers.length === 0) {
      return;
    }
    if (hasUserEditedRosterRef.current) {
      return;
    }
    const mapped = externalMembers.map(mapMemberDtoToAdminDraft);
    setBaselineMembers(mapped);
    setMembersDraft(mapped);
    onMembersDraftChangeRef.current?.(mapped);
  }, [externalMembers, isEditMode]);

  const isProfileDirty = isGuestFormDirty(formState, initialFormState);
  const isRosterDirty = !areAdminMemberDraftListsEqual(membersDraft, baselineMembers);
  const isDirty = isProfileDirty || isRosterDirty || rsvpDirty;
  const handleRequestClose = useDirtyConfirmClose(isDirty, onClose);

  const notifyDirtyIfNeeded = (nextForm: GuestFormState, nextRoster: AdminHouseholdMemberDraft[]) => {
    const nextDirty =
      isGuestFormDirty(nextForm, initialFormState) ||
      !areAdminMemberDraftListsEqual(nextRoster, baselineMembers) ||
      rsvpDirty;
    onDirtyChange?.(nextDirty);
  };

  const syncCompanionToParent = (nextRoster: AdminHouseholdMemberDraft[]) => {
    if (props.mode !== 'edit') return;
    props.onMembersDraftChange?.(nextRoster);
    const firstCompanion = nextRoster.find((m) => m.role !== 'PRIMARY');
    if (!firstCompanion || isPlaceholderPlusOneName(firstCompanion.fullName)) {
      props.onProfileCompanionChange?.('', '');
      return;
    }
    const { firstName, lastName } = splitMemberFullName(firstCompanion.fullName);
    props.onProfileCompanionChange?.(firstName, lastName);
  };

  const originalCodeNormalized = guest ? normalizeInvitationCode(guest.code) : '';
  const enteredCodeNormalized = normalizeInvitationCode(formState.code);
  const hasCodeChanged =
    isEditMode && Boolean(originalCodeNormalized) && enteredCodeNormalized !== originalCodeNormalized;

  const updateField = <K extends keyof GuestFormState>(field: K, value: GuestFormState[K]) => {
    const prevValue = formState[field];
    const next = { ...formState, [field]: value };
    let nextRoster = membersDraft;

    if (field === 'guestName' || field === 'email' || field === 'phone') {
      const primaryIdx = membersDraft.findIndex((m) => m.role === 'PRIMARY');
      if (primaryIdx >= 0) {
        const primaryMember = membersDraft[primaryIdx];
        if (
          field === 'guestName' &&
          (!primaryMember.fullName.trim() ||
            primaryMember.fullName === prevValue ||
            primaryMember.fullName === 'Primary Guest')
        ) {
          const syncedName = String(value).trim()
            ? String(value)
            : isEditMode && guest
              ? guest.guestName
              : 'Primary Guest';
          nextRoster = membersDraft.map((m, i) =>
            i === primaryIdx ? { ...m, fullName: syncedName } : m
          );
          setMembersDraft(nextRoster);
        } else if (
          field === 'email' &&
          (!primaryMember.email.trim() || primaryMember.email === prevValue)
        ) {
          nextRoster = membersDraft.map((m, i) =>
            i === primaryIdx ? { ...m, email: String(value) } : m
          );
          setMembersDraft(nextRoster);
        } else if (
          field === 'phone' &&
          (!primaryMember.phone.trim() || primaryMember.phone === prevValue)
        ) {
          nextRoster = membersDraft.map((m, i) =>
            i === primaryIdx ? { ...m, phone: String(value) } : m
          );
          setMembersDraft(nextRoster);
        }
      }
    }

    setFormState(next);
    notifyDirtyIfNeeded(next, nextRoster);
    if (validationError) setValidationError(null);
  };

  const toggleMemberExpanded = (memberId: string) => {
    setExpandedMemberIds((prev) =>
      prev.includes(memberId) ? prev.filter((id) => id !== memberId) : [...prev, memberId]
    );
  };

  const handleAddNamedGuest = () => {
    hasUserEditedRosterRef.current = true;
    const newId = `new-member-${nextMemberSeqRef.current++}`;
    const hasPartnerAlready = membersDraft.some((m) => m.role === 'PARTNER');
    const defaultRole: HouseholdMemberRole = hasPartnerAlready ? 'CHILD' : 'PARTNER';
    const nextRoster: AdminHouseholdMemberDraft[] = [
      ...membersDraft,
      {
        id: newId,
        fullName: '',
        role: defaultRole,
        email: '',
        phone: '',
        dietaryNotes: '',
        tagsText: '',
        seatNumber: null,
      },
    ];
    setMembersDraft(nextRoster);
    setExpandedMemberIds((prev) => [...prev, newId]);
    notifyDirtyIfNeeded(formState, nextRoster);
    syncCompanionToParent(nextRoster);
    if (validationError) setValidationError(null);
  };

  const handleGrantOpenPlusOne = () => {
    hasUserEditedRosterRef.current = true;
    const newId = `new-member-${nextMemberSeqRef.current++}`;
    const nextRoster: AdminHouseholdMemberDraft[] = [
      ...membersDraft,
      {
        id: newId,
        fullName: OPEN_PLUS_ONE_PLACEHOLDER,
        role: 'PLUS_ONE',
        email: '',
        phone: '',
        dietaryNotes: '',
        tagsText: '',
        seatNumber: null,
      },
    ];
    setMembersDraft(nextRoster);
    notifyDirtyIfNeeded(formState, nextRoster);
    syncCompanionToParent(nextRoster);
    if (validationError) setValidationError(null);
  };

  const handleMoveHouseholdMember = (index: number, direction: -1 | 1) => {
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= membersDraft.length) return;
    hasUserEditedRosterRef.current = true;
    const nextRoster = [...membersDraft];
    const [moved] = nextRoster.splice(index, 1);
    nextRoster.splice(targetIndex, 0, moved);
    setMembersDraft(nextRoster);
    notifyDirtyIfNeeded(formState, nextRoster);
    syncCompanionToParent(nextRoster);
  };

  const handleRemoveHouseholdMember = (memberId: string) => {
    if (membersDraft.length <= 1) return;
    const target = membersDraft.find((m) => m.id === memberId);
    if (!target) return;
    const primaryCount = membersDraft.filter((m) => m.role === 'PRIMARY').length;
    if (target.role === 'PRIMARY' && primaryCount <= 1) return;

    hasUserEditedRosterRef.current = true;
    const nextRoster = membersDraft.filter((m) => m.id !== memberId);
    setMembersDraft(nextRoster);
    setExpandedMemberIds((prev) => prev.filter((id) => id !== memberId));
    notifyDirtyIfNeeded(formState, nextRoster);
    syncCompanionToParent(nextRoster);
    if (validationError) setValidationError(null);
  };

  const handleUpdateHouseholdMember = (
    memberId: string,
    patch: Partial<Omit<AdminHouseholdMemberDraft, 'id'>>
  ) => {
    hasUserEditedRosterRef.current = true;
    let nextForm = formState;
    const nextRoster = membersDraft.map((m) => {
      if (m.id !== memberId) return m;
      const updated: AdminHouseholdMemberDraft = { ...m, ...patch };
      if (updated.role === 'PRIMARY') {
        if (patch.fullName !== undefined) {
          nextForm = { ...nextForm, guestName: patch.fullName };
        }
        if (patch.email !== undefined) {
          nextForm = { ...nextForm, email: patch.email };
        }
        if (patch.phone !== undefined) {
          nextForm = { ...nextForm, phone: patch.phone };
        }
      }
      return updated;
    });

    if (nextForm !== formState) {
      setFormState(nextForm);
    }
    setMembersDraft(nextRoster);
    notifyDirtyIfNeeded(nextForm, nextRoster);
    syncCompanionToParent(nextRoster);
    if (validationError) setValidationError(null);
  };

  const handleSubmit = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();

    const trimmedName = formState.guestName.trim();
    if (!trimmedName) {
      setValidationError('Guest name is required.');
      return;
    }
    if (trimmedName.length > GUEST_NAME_MAX_LENGTH) {
      setValidationError(`Guest name must be under ${GUEST_NAME_MAX_LENGTH} characters.`);
      return;
    }

    const trimmedCode = normalizeInvitationCode(formState.code);
    if (isEditMode && !trimmedCode) {
      setValidationError('Invitation code is required.');
      return;
    }
    if (trimmedCode && trimmedCode.length > INVITATION_CODE_MAX_LENGTH) {
      setValidationError(`Invitation code must be under ${INVITATION_CODE_MAX_LENGTH} characters.`);
      return;
    }

    const phoneError = validateGuestPhone(formState.phone);
    if (phoneError) {
      setValidationError(phoneError);
      return;
    }

    const effectiveDraft = membersDraft.map((member, idx) => {
      if (idx === 0 && member.role === 'PRIMARY' && !member.fullName.trim()) {
        return { ...member, fullName: trimmedName };
      }
      return member;
    });

    for (let idx = 0; idx < effectiveDraft.length; idx++) {
      const member = effectiveDraft[idx];
      const memberTrimmedName = member.fullName.trim();
      if (member.role !== 'PLUS_ONE' && !memberTrimmedName) {
        setValidationError(`Please enter a full name for Household Member #${idx + 1}.`);
        return;
      }
      if (member.phone.trim()) {
        const mPhoneErr = validateGuestPhone(member.phone);
        if (mPhoneErr) {
          setValidationError(
            `Member "${memberTrimmedName || `Member #${idx + 1}`}": ${mPhoneErr}`
          );
          return;
        }
      }
    }

    const normalizedMembers: HouseholdMemberInputDTO[] = effectiveDraft.map((member, idx) => {
      const isExistingDbRow =
        !member.id.startsWith('synthetic-') && !member.id.startsWith('new-member-');
      const rawTrimmed = member.fullName.trim();
      const resolvedFullName =
        member.role === 'PLUS_ONE' && (!rawTrimmed || isPlaceholderPlusOneName(rawTrimmed))
          ? OPEN_PLUS_ONE_PLACEHOLDER
          : member.role === 'PRIMARY' && idx === 0
            ? trimmedName
            : rawTrimmed;
      const { firstName, lastName } = splitMemberFullName(resolvedFullName);

      return {
        ...(isExistingDbRow ? { id: member.id } : {}),
        fullName: resolvedFullName,
        firstName,
        lastName,
        role: member.role,
        email:
          member.role === 'PRIMARY' && idx === 0
            ? normalizeNullableString(formState.email)
            : normalizeNullableString(member.email),
        phone:
          member.role === 'PRIMARY' && idx === 0
            ? normalizeGuestPhone(formState.phone)
            : normalizeGuestPhone(member.phone),
        dietaryNotes: normalizeNullableString(member.dietaryNotes),
        tags: normalizePartyTags(member.tagsText, { dedupe: true }),
        displayOrder: idx,
        seatNumber: member.seatNumber,
      };
    });

    const companions = normalizedMembers.filter((m) => m.role !== 'PRIMARY');
    const derivedAllocations = companions.length;
    const firstNamedCompanion = companions.find((c) => !isPlaceholderPlusOneName(c.fullName));
    const derivedCompanionNames = firstNamedCompanion
      ? splitMemberFullName(firstNamedCompanion.fullName)
      : { firstName: '', lastName: '' };
    const normalizedPlusOneFirstName = normalizeNullableString(derivedCompanionNames.firstName);
    const normalizedPlusOneLastName = normalizeNullableString(derivedCompanionNames.lastName);

    const normalizedPhone = normalizeGuestPhone(formState.phone);
    const normalizedEmail = normalizeNullableString(formState.email);
    const normalizedHouseholdName = normalizeNullableString(formState.householdName);
    const normalizedPartyGroup = normalizeNullableString(formState.partyGroup);
    const normalizedPartyTags = normalizePartyTags(formState.partyTags, { dedupe: true });
    const normalizedDietaryNotes = normalizeNullableString(formState.dietaryNotes);
    const normalizedHouseholdNotes = normalizeNullableString(formState.householdNotes);
    const normalizedAddressLine1 = normalizeNullableString(formState.addressLine1);
    const normalizedAddressLine2 = normalizeNullableString(formState.addressLine2);
    const normalizedCity = normalizeNullableString(formState.city);
    const normalizedState = normalizeNullableString(formState.state);
    const normalizedZipCode = normalizeNullableString(formState.zipCode);
    const normalizedCountry = normalizeNullableString(formState.country);

    let payload: Partial<InvitationCodeDTO>;

    if (isEditMode && guest) {
      const originalPhone = normalizeGuestPhone(getInitialGuestPhone(guest));
      const originalHouseholdNotes = normalizeNullableString(getInitialHouseholdNotes(guest));
      payload = {
        guestName: trimmedName,
        code: trimmedCode,
        email: normalizedEmail,
        householdName: normalizedHouseholdName,
        partyGroup: normalizedPartyGroup,
        partyTags: normalizedPartyTags,
        plusOneAllocations: derivedAllocations,
        plusOneFirstName: normalizedPlusOneFirstName,
        plusOneLastName: normalizedPlusOneLastName,
        dietaryNotes: normalizedDietaryNotes,
        addressLine1: normalizedAddressLine1,
        addressLine2: normalizedAddressLine2,
        city: normalizedCity,
        state: normalizedState,
        zipCode: normalizedZipCode,
        country: normalizedCountry,
        members: normalizedMembers as unknown as HouseholdMemberDTO[],
      };

      if (normalizedPhone !== originalPhone || normalizedHouseholdNotes !== originalHouseholdNotes) {
        const nextExtraFields = getInitialExtraFieldsObject(guest.extraFields);
        if (normalizedPhone !== originalPhone) {
          if (normalizedPhone) {
            nextExtraFields.phone = normalizedPhone;
            delete nextExtraFields.phoneNumber;
            delete nextExtraFields['Phone Number'];
          } else {
            delete nextExtraFields.phone;
            delete nextExtraFields.mobile;
            delete nextExtraFields.phoneNumber;
            delete nextExtraFields['Phone Number'];
          }
        }
        if (normalizedHouseholdNotes !== originalHouseholdNotes) {
          if (normalizedHouseholdNotes) {
            nextExtraFields.householdNotes = normalizedHouseholdNotes;
          } else {
            delete nextExtraFields.householdNotes;
          }
        }
        payload.extraFields = nextExtraFields;
      }
    } else {
      payload = {
        guestName: trimmedName,
        used: false,
      };
      if (trimmedCode) payload.code = trimmedCode;
      if (normalizedEmail) payload.email = normalizedEmail;
      if (normalizedHouseholdName) payload.householdName = normalizedHouseholdName;
      if (normalizedPartyGroup) payload.partyGroup = normalizedPartyGroup;
      if (normalizedPartyTags.length > 0) payload.partyTags = normalizedPartyTags;
      if (derivedAllocations > 0) payload.plusOneAllocations = derivedAllocations;
      if (normalizedPlusOneFirstName) payload.plusOneFirstName = normalizedPlusOneFirstName;
      if (normalizedPlusOneLastName) payload.plusOneLastName = normalizedPlusOneLastName;
      if (normalizedDietaryNotes) payload.dietaryNotes = normalizedDietaryNotes;
      if (normalizedAddressLine1) payload.addressLine1 = normalizedAddressLine1;
      if (normalizedAddressLine2) payload.addressLine2 = normalizedAddressLine2;
      if (normalizedCity) payload.city = normalizedCity;
      if (normalizedState) payload.state = normalizedState;
      if (normalizedZipCode) payload.zipCode = normalizedZipCode;
      if (normalizedCountry) payload.country = normalizedCountry;
      const primaryMemberOverrides =
        normalizedMembers[0] &&
        (Boolean(normalizedMembers[0].dietaryNotes) ||
          (normalizedMembers[0].tags?.length ?? 0) > 0 ||
          normalizedMembers[0].seatNumber != null);
      if (companions.length > 0 || primaryMemberOverrides) {
        payload.members = normalizedMembers as unknown as HouseholdMemberDTO[];
      }
      const extraFields: Record<string, unknown> = {};
      if (normalizedPhone) extraFields.phone = normalizedPhone;
      if (normalizedHouseholdNotes) extraFields.householdNotes = normalizedHouseholdNotes;
      if (Object.keys(extraFields).length > 0) payload.extraFields = extraFields;
    }

    const fieldErrors = validateInvitationGuestFields(payload, { mode: 'row' });
    if (fieldErrors.length > 0) {
      setValidationError(fieldErrors[0]);
      return;
    }

    if (props.mode === 'edit' && props.rsvpDirty && props.onValidateRsvpOverrides) {
      const rsvpValidationError = props.onValidateRsvpOverrides();
      if (rsvpValidationError) {
        setValidationError(rsvpValidationError);
        return;
      }
    }

    setIsSaving(true);
    try {
      if (props.mode === 'edit') {
        const savedGuest = await props.onSave(props.guest.id, payload);
        if (props.rsvpDirty && props.onSaveRsvpOverrides) {
          const persistedMembers = extractPersistedMembers(savedGuest);
          const submittedMembers: SubmittedHouseholdMemberRef[] = effectiveDraft.map(
            (draftMember, idx) => ({
              draftId: draftMember.id,
              displayOrder: idx,
              fullName: normalizedMembers[idx]?.fullName ?? draftMember.fullName,
              role: normalizedMembers[idx]?.role ?? draftMember.role,
            })
          );
          await props.onSaveRsvpOverrides({
            guestName: trimmedName,
            plusOneFirstName: normalizedPlusOneFirstName,
            plusOneLastName: normalizedPlusOneLastName,
            persistedMembers,
            submittedMembers,
          });
        }
      } else {
        await props.onCreate(payload);
      }
      onClose();
    } catch (err: unknown) {
      setValidationError(
        err instanceof Error && err.message
          ? err.message
          : isEditMode
            ? 'Failed to update guest details.'
            : 'Failed to create invitation code.'
      );
    } finally {
      setIsSaving(false);
    }
  };

  const submitButtonLabel = isEditMode
    ? isSaving
      ? 'Saving...'
      : 'Save Guest Changes'
    : isSaving
      ? 'Generating...'
      : 'Generate';

  const seatCount = membersDraft.length;
  const primaryCount = membersDraft.filter((m) => m.role === 'PRIMARY').length;

  return (
    <form ref={ref} noValidate onSubmit={handleSubmit} className={cn('space-y-6', className)}>
      {validationError && (
        <div
          role="alert"
          className="rounded-lg border border-red-300 bg-red-50 dark:bg-red-950/40 dark:border-red-800 px-3.5 py-2.5 text-sm text-red-700 dark:text-red-300 font-medium"
        >
          {validationError}
        </div>
      )}

      {hasCodeChanged && guest && (
        <div
          role="status"
          data-testid="code-change-warning"
          className="rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/40 dark:border-amber-700 px-3.5 py-2.5 text-sm text-amber-900 dark:text-amber-200"
        >
          <strong className="font-semibold">Warning:</strong> Changing the invitation code means
          printed QR links and previously shared URLs will stop matching the old code (
          <code className="font-mono font-bold">{guest.code}</code>).
        </div>
      )}

      <div
        className="grid grid-cols-1 md:grid-cols-2 gap-8 items-start"
        data-testid="guest-editor-two-column-workspace"
      >
        {/* Left Column: Household Profile, Notes & Mailing Address */}
        <div className="space-y-5">
          <div>
            <h3 className="text-xs font-bold uppercase tracking-wider text-gray-600 dark:text-zinc-300 mb-3">
              Household Profile &amp; Invitation
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <FormGroup>
                <Label>Guest Name *</Label>
                <Input
                  type="text"
                  required
                  maxLength={GUEST_NAME_MAX_LENGTH}
                  value={formState.guestName}
                  onChange={(e) => updateField('guestName', e.target.value)}
                  placeholder={isEditMode ? 'e.g. Alice Smith' : 'e.g. John Doe'}
                />
              </FormGroup>

              <FormGroup state={hasCodeChanged ? 'warning' : 'default'}>
                <Label>
                  {isEditMode
                    ? 'Invitation Code *'
                    : 'Invitation Code (Optional - auto-generated if blank)'}
                </Label>
                <Input
                  type="text"
                  required={isEditMode}
                  maxLength={INVITATION_CODE_MAX_LENGTH}
                  value={formState.code}
                  onChange={(e) => updateField('code', e.target.value)}
                  className="font-mono uppercase"
                  placeholder={isEditMode ? 'e.g. ALICE123' : 'e.g. JOHN123'}
                />
              </FormGroup>

              <FormGroup>
                <Label>Email</Label>
                <Input
                  type="email"
                  value={formState.email}
                  onChange={(e) => updateField('email', e.target.value)}
                  placeholder="guest@example.com"
                />
              </FormGroup>

              <FormGroup>
                <Label>Phone</Label>
                <Input
                  type="tel"
                  maxLength={PHONE_MAX_LENGTH}
                  value={formState.phone}
                  onChange={(e) => updateField('phone', e.target.value)}
                  placeholder="e.g. +15551234567"
                />
              </FormGroup>

              <FormGroup>
                <Label>Household Name</Label>
                <Input
                  type="text"
                  maxLength={HOUSEHOLD_NAME_MAX_LENGTH}
                  value={formState.householdName}
                  onChange={(e) => updateField('householdName', e.target.value)}
                  placeholder="e.g. The Smith Family"
                />
              </FormGroup>

              <FormGroup>
                <Label>Party Group</Label>
                <Input
                  type="text"
                  maxLength={PARTY_GROUP_MAX_LENGTH}
                  value={formState.partyGroup}
                  onChange={(e) => updateField('partyGroup', e.target.value)}
                  placeholder="e.g. Bridal Party"
                />
              </FormGroup>

              <FormGroup className="sm:col-span-2">
                <Label>Party Tags (Comma-Separated)</Label>
                <Input
                  type="text"
                  value={formState.partyTags}
                  onChange={(e) => updateField('partyTags', e.target.value)}
                  placeholder="e.g. VIP, Out of Town"
                />
              </FormGroup>
            </div>
          </div>

          <div className="border-t border-gray-100 dark:border-zinc-800 pt-4">
            <h3 className="text-xs font-bold uppercase tracking-wider text-gray-600 dark:text-zinc-300 mb-3">
              Household &amp; Dietary Notes
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <FormGroup className="sm:col-span-2">
                <Label>Household Notes</Label>
                <Textarea
                  rows={2}
                  maxLength={1000}
                  value={formState.householdNotes}
                  onChange={(e) => updateField('householdNotes', e.target.value)}
                  placeholder="e.g. Family of 4, special mailing instructions"
                />
              </FormGroup>

              <FormGroup className="sm:col-span-2">
                <Label>Dietary Notes</Label>
                <Textarea
                  rows={2}
                  value={formState.dietaryNotes}
                  onChange={(e) => updateField('dietaryNotes', e.target.value)}
                  placeholder="e.g. Gluten-free, nut allergy"
                />
              </FormGroup>
            </div>
          </div>

          <div className="border-t border-gray-100 dark:border-zinc-800 pt-4">
            <h3 className="text-xs font-bold uppercase tracking-wider text-gray-600 dark:text-zinc-300 mb-3">
              Mailing Address
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <FormGroup className="sm:col-span-2">
                <Label>Address Line 1</Label>
                <Input
                  type="text"
                  maxLength={ADDRESS_LINE_MAX_LENGTH}
                  value={formState.addressLine1}
                  onChange={(e) => updateField('addressLine1', e.target.value)}
                  placeholder="123 Main St"
                />
              </FormGroup>

              <FormGroup className="sm:col-span-2">
                <Label>Address Line 2</Label>
                <Input
                  type="text"
                  maxLength={ADDRESS_LINE_MAX_LENGTH}
                  value={formState.addressLine2}
                  onChange={(e) => updateField('addressLine2', e.target.value)}
                  placeholder="Apt 4B"
                />
              </FormGroup>

              <FormGroup>
                <Label>City</Label>
                <Input
                  type="text"
                  maxLength={CITY_MAX_LENGTH}
                  value={formState.city}
                  onChange={(e) => updateField('city', e.target.value)}
                  placeholder="Seattle"
                />
              </FormGroup>

              <FormGroup>
                <Label>State / Province</Label>
                <Input
                  type="text"
                  maxLength={STATE_MAX_LENGTH}
                  value={formState.state}
                  onChange={(e) => updateField('state', e.target.value)}
                  placeholder="WA"
                />
              </FormGroup>

              <FormGroup>
                <Label>Zip / Postal Code</Label>
                <Input
                  type="text"
                  maxLength={ZIP_CODE_MAX_LENGTH}
                  value={formState.zipCode}
                  onChange={(e) => updateField('zipCode', e.target.value)}
                  placeholder="98101"
                />
              </FormGroup>

              <FormGroup>
                <Label>Country</Label>
                <Input
                  type="text"
                  maxLength={COUNTRY_MAX_LENGTH}
                  value={formState.country}
                  onChange={(e) => updateField('country', e.target.value)}
                  placeholder="USA"
                />
              </FormGroup>
            </div>
          </div>
        </div>

        {/* Right Column: Canonical Party Roster */}
        <div
          className="space-y-4 rounded-2xl border border-gray-200 dark:border-zinc-700 bg-gray-50/70 dark:bg-zinc-900/50 p-4 sm:p-5"
          data-testid="admin-household-members-section"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-xs font-bold uppercase tracking-wider text-gray-700 dark:text-zinc-200">
                {`Canonical Party Roster (${seatCount} ${seatCount === 1 ? 'Seat' : 'Seats'})`}
              </h3>
              <p className="text-xs text-gray-600 dark:text-zinc-300 mt-0.5">
                Every named guest and open plus-one slot maps directly to RSVPs, meals, and table seats.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="admin-add-household-member-btn"
                onClick={handleAddNamedGuest}
              >
                + Add Named Guest
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                data-testid="admin-grant-open-plus-one-btn"
                onClick={handleGrantOpenPlusOne}
              >
                + Grant Open Plus-One
              </Button>
            </div>
          </div>

          <div className="space-y-3">
            {membersDraft.map((member, idx) => {
              const isExpanded = expandedMemberIds.includes(member.id);
              const isOpenPlusOne =
                member.role === 'PLUS_ONE' &&
                (!member.fullName.trim() || isPlaceholderPlusOneName(member.fullName));
              const displayMemberName = isOpenPlusOne
                ? OPEN_PLUS_ONE_PLACEHOLDER
                : member.fullName.trim() ||
                  (member.role === 'PRIMARY'
                    ? formState.guestName.trim() || 'Primary Guest'
                    : 'Unnamed Guest');
              const liveSummary = memberLiveRsvpSummaries?.[member.id];
              const effectiveSeatNumber =
                member.seatNumber ??
                (idx === 0 && guest?.seatNumber ? guest.seatNumber : null);
              const seatBadgeText =
                guest?.tableId && effectiveSeatNumber
                  ? `Seated • Seat ${effectiveSeatNumber}`
                  : effectiveSeatNumber
                    ? `Seat ${effectiveSeatNumber}`
                    : guest?.tableId
                      ? 'Table Assigned • Seat Unassigned'
                      : 'Seat Unassigned';
              const canRemove =
                membersDraft.length > 1 && !(member.role === 'PRIMARY' && primaryCount <= 1);
              const editableNameValue =
                member.role === 'PLUS_ONE' && isPlaceholderPlusOneName(member.fullName)
                  ? ''
                  : member.fullName;

              return (
                <div
                  key={member.id}
                  data-testid={`admin-member-row-${idx}`}
                  className={cn(
                    'rounded-xl border p-3.5 space-y-3 transition-colors',
                    isOpenPlusOne
                      ? 'border-dashed border-amber-300 dark:border-amber-700 bg-amber-50/40 dark:bg-amber-950/20'
                      : 'border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-900'
                  )}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-1.5 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-mono font-bold text-gray-600 dark:text-zinc-300">
                          #{idx + 1}
                        </span>
                        <span className="text-sm font-semibold text-gray-900 dark:text-zinc-100 truncate">
                          {displayMemberName}
                        </span>
                        <span className="inline-flex items-center rounded bg-gray-200/90 dark:bg-zinc-700 px-2 py-0.5 text-[10px] font-bold uppercase text-gray-800 dark:text-zinc-100">
                          {formatAdminMemberRoleLabel(member.role)}
                        </span>
                        {isOpenPlusOne && (
                          <span className="inline-flex items-center rounded bg-amber-100 dark:bg-amber-900/60 px-2 py-0.5 text-[10px] font-bold uppercase text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-700">
                            Open Slot
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        {isOpenPlusOne && (
                          <span className="text-amber-900 dark:text-amber-200 font-medium">
                            Unclaimed companion seat (guest can name in portal)
                          </span>
                        )}
                        {liveSummary && (
                          <span
                            className={cn(
                              'inline-flex items-center rounded px-2 py-0.5 font-semibold border',
                              liveSummary.tone === 'attending'
                                ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-200 border-emerald-200 dark:border-emerald-800'
                                : liveSummary.tone === 'declined'
                                  ? 'bg-rose-50 dark:bg-rose-950/50 text-rose-800 dark:text-rose-200 border-rose-200 dark:border-rose-800'
                                  : 'bg-gray-100 dark:bg-zinc-800 text-gray-700 dark:text-zinc-200 border-gray-200 dark:border-zinc-700'
                            )}
                          >
                            {liveSummary.mealLabel
                              ? `${liveSummary.statusLabel} • ${liveSummary.mealLabel}`
                              : liveSummary.statusLabel}
                          </span>
                        )}
                        {member.dietaryNotes.trim() && (
                          <span className="inline-flex items-center rounded bg-rose-50 dark:bg-rose-950/50 px-2 py-0.5 font-semibold text-rose-800 dark:text-rose-200 border border-rose-200 dark:border-rose-800">
                            {member.dietaryNotes.trim()}
                          </span>
                        )}
                        <span className="inline-flex items-center rounded bg-gray-100 dark:bg-zinc-800 px-2 py-0.5 font-medium text-gray-700 dark:text-zinc-200 border border-gray-200 dark:border-zinc-700">
                          {seatBadgeText}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        aria-label={`Move member ${idx + 1} up`}
                        disabled={idx === 0}
                        onClick={() => handleMoveHouseholdMember(idx, -1)}
                      >
                        ↑
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        aria-label={`Move member ${idx + 1} down`}
                        disabled={idx === membersDraft.length - 1}
                        onClick={() => handleMoveHouseholdMember(idx, 1)}
                      >
                        ↓
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid={`admin-edit-member-btn-${idx}`}
                        onClick={() => toggleMemberExpanded(member.id)}
                      >
                        {isExpanded ? 'Done' : 'Edit'}
                      </Button>
                      {canRemove && (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          data-testid={`admin-remove-member-btn-${idx}`}
                          aria-label={`Remove member ${idx + 1}`}
                          onClick={() => handleRemoveHouseholdMember(member.id)}
                        >
                          Remove
                        </Button>
                      )}
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3 border-t border-gray-200/80 dark:border-zinc-700/80">
                      <FormGroup>
                        <Label htmlFor={`admin-member-name-${idx}`}>
                          {`Member #${idx + 1} Full Name`}
                        </Label>
                        <Input
                          id={`admin-member-name-${idx}`}
                          type="text"
                          maxLength={120}
                          value={editableNameValue}
                          onChange={(e) =>
                            handleUpdateHouseholdMember(member.id, {
                              fullName:
                                member.role === 'PLUS_ONE' && !e.target.value.trim()
                                  ? OPEN_PLUS_ONE_PLACEHOLDER
                                  : e.target.value,
                            })
                          }
                          placeholder={
                            member.role === 'PLUS_ONE'
                              ? 'Leave blank for open slot, or enter companion name'
                              : 'e.g. Sam Oswald'
                          }
                        />
                      </FormGroup>

                      <FormGroup>
                        <Label htmlFor={`admin-member-role-${idx}`}>
                          {`Member #${idx + 1} Role`}
                        </Label>
                        <select
                          id={`admin-member-role-${idx}`}
                          value={member.role}
                          onChange={(e) =>
                            handleUpdateHouseholdMember(member.id, {
                              role: e.target.value as HouseholdMemberRole,
                            })
                          }
                          className={selectControlClassName}
                        >
                          <option value="PRIMARY">Primary Adult</option>
                          <option value="PARTNER">Partner / Spouse</option>
                          <option value="CHILD">Child</option>
                          <option value="PLUS_ONE">Plus-One</option>
                        </select>
                      </FormGroup>

                      <FormGroup>
                        <Label htmlFor={`admin-member-email-${idx}`}>
                          {`Member #${idx + 1} Email`}
                        </Label>
                        <Input
                          id={`admin-member-email-${idx}`}
                          type="email"
                          value={member.email}
                          onChange={(e) =>
                            handleUpdateHouseholdMember(member.id, { email: e.target.value })
                          }
                          placeholder="companion@example.com"
                        />
                      </FormGroup>

                      <FormGroup>
                        <Label htmlFor={`admin-member-phone-${idx}`}>
                          {`Member #${idx + 1} Phone`}
                        </Label>
                        <Input
                          id={`admin-member-phone-${idx}`}
                          type="tel"
                          maxLength={PHONE_MAX_LENGTH}
                          value={member.phone}
                          onChange={(e) =>
                            handleUpdateHouseholdMember(member.id, { phone: e.target.value })
                          }
                          placeholder="+15551234567"
                        />
                      </FormGroup>

                      <FormGroup>
                        <Label htmlFor={`admin-member-dietary-${idx}`}>
                          {`Member #${idx + 1} Standing Allergies`}
                        </Label>
                        <Input
                          id={`admin-member-dietary-${idx}`}
                          type="text"
                          maxLength={500}
                          value={member.dietaryNotes}
                          onChange={(e) =>
                            handleUpdateHouseholdMember(member.id, {
                              dietaryNotes: e.target.value,
                            })
                          }
                          placeholder="e.g. Nut-Free, Kids Meal"
                        />
                      </FormGroup>

                      <FormGroup>
                        <Label htmlFor={`admin-member-tags-${idx}`}>
                          {`Member #${idx + 1} Tags`}
                        </Label>
                        <Input
                          id={`admin-member-tags-${idx}`}
                          type="text"
                          value={member.tagsText}
                          onChange={(e) =>
                            handleUpdateHouseholdMember(member.id, { tagsText: e.target.value })
                          }
                          placeholder="e.g. Bridal Party, Kids"
                        />
                      </FormGroup>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {isEditMode && props.rsvpOverrideSlot}

      {actionsAlign === 'start' ? (
        <div className="flex flex-wrap items-center justify-between gap-4 pt-3 border-t border-gray-100 dark:border-zinc-800">
          <div className="flex gap-4">
            <Button type="submit" variant="primary" disabled={isSaving}>
              {submitButtonLabel}
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={handleRequestClose}
              disabled={isSaving}
            >
              Cancel
            </Button>
          </div>
          <p className="text-xs text-gray-600 dark:text-zinc-300">
            Merged RSVPs and table seats sync from this roster.
          </p>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-gray-100 dark:border-zinc-800">
          <p className="text-xs text-gray-600 dark:text-zinc-300">
            Merged RSVPs and table seats sync from this roster.
          </p>
          <div className="flex gap-3">
            <Button
              type="button"
              variant="secondary"
              onClick={handleRequestClose}
              disabled={isSaving}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={isSaving}>
              {submitButtonLabel}
            </Button>
          </div>
        </div>
      )}
    </form>
  );
}

export function GuestEditorForm(props: GuestEditorFormProps) {
  return (
    <EnsureToastProvider>
      <GuestEditorFormInner {...props} />
    </EnsureToastProvider>
  );
}

interface AdminMemberRsvpDraftItem {
  householdMemberId: string;
  status: 'attending' | 'declined' | 'pending';
  mealOptionId: string;
  dietaryNotes: string;
}

interface EventRsvpDraft {
  status: 'unresponded' | 'attending' | 'declined' | 'pending' | 'clear';
  plusOneCount: number;
  plusOneNames: string[];
  mealSelections: string[];
  dietaryNotes: string;
  customAnswers: Record<string, string>;
  useMemberRsvps?: boolean;
  memberRsvps?: AdminMemberRsvpDraftItem[];
}

interface GuestEditorModalBodyProps {
  guest: InvitationCodeDTO;
  onClose: () => void;
  onSave: (_id: string, _payload: Partial<InvitationCodeDTO>) => Promise<unknown>;
  onRsvpUpdated?: () => void;
  onCombinedDirtyChange: (_dirty: boolean) => void;
}

const GuestEditorModalBody: React.FC<GuestEditorModalBodyProps> = ({
  guest,
  onClose,
  onSave,
  onRsvpUpdated,
  onCombinedDirtyChange,
}) => {
  const initialExtra = useMemo(() => getInitialExtraFieldsObject(guest.extraFields), [guest]);
  const [formAndRosterDirty, setFormAndRosterDirty] = useState(false);
  const [externalMembers, setExternalMembers] = useState<HouseholdMemberDTO[] | null>(null);
  const [membersDraftSnapshot, setMembersDraftSnapshot] = useState<AdminHouseholdMemberDraft[]>(
    () => createInitialAdminMembersDraft(guest)
  );
  const [rsvpDirty, setRsvpDirty] = useState(false);
  const [clearAllPending, setClearAllPending] = useState(false);
  const [overallStatus, setOverallStatus] = useState<'attending' | 'declined' | 'pending'>(() =>
    getAttendanceStatus(guest)
  );
  const [directPlusOneCount, setDirectPlusOneCount] = useState<string>(() => {
    if (typeof initialExtra.plusOneCount === 'number' && initialExtra.plusOneCount >= 0) {
      return String(Math.floor(initialExtra.plusOneCount));
    }
    if (guest.plusOneFirstName || guest.plusOneLastName) {
      return '1';
    }
    return '0';
  });
  const [directPlusOneNames, setDirectPlusOneNames] = useState<string>(() =>
    formatGuestPlusOneNames(guest)
  );
  const [sharedCompanionNames, setSharedCompanionNames] = useState<string[]>(() => {
    const formatted = formatGuestPlusOneNames(guest);
    return formatted
      ? formatted
        .split(',')
        .map((n) => n.trim())
        .filter(Boolean)
      : [];
  });
  const [subEvents, setSubEvents] = useState<AdminInvitationRsvpsDetail['subEvents']>([]);
  const [initialEventDrafts, setInitialEventDrafts] = useState<Record<string, EventRsvpDraft>>({});
  const [eventDrafts, setEventDrafts] = useState<Record<string, EventRsvpDraft>>({});
  const [rsvpFieldErrors, setRsvpFieldErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    let cancelled = false;
    if (typeof fetch !== 'function') return;

    void fetch(
      withBasePath(
        `/api/admin/invitation-codes/rsvps?invitationCodeId=${encodeURIComponent(guest.id)}`
      )
    )
      .then(async (res) => {
        if (!res || !res.ok) return null;
        const json = await res.json().catch(() => null);
        return (json?.data ?? json) as AdminInvitationRsvpsDetail | null;
      })
      .then((detail) => {
        if (cancelled || !detail || !Array.isArray(detail.subEvents)) return;
        const rsvpList = Array.isArray(detail.rsvps) ? detail.rsvps : [];
        const rsvpMap = new Map(rsvpList.map((r) => [r.subEventId, r]));

        const discoveredNames: string[] = [];
        for (const r of rsvpList) {
          if (Array.isArray(r.plusOneNames)) {
            r.plusOneNames.forEach((rawName, idx) => {
              const trimmed = typeof rawName === 'string' ? rawName.trim() : '';
              if (trimmed && !discoveredNames[idx]) {
                discoveredNames[idx] = trimmed;
              }
            });
          }
        }
        const detailGuestFallback = detail.invitationCode
          ? formatGuestPlusOneNames(detail.invitationCode)
          : formatGuestPlusOneNames(guest);
        if (detailGuestFallback) {
          detailGuestFallback
            .split(',')
            .map((n) => n.trim())
            .filter(Boolean)
            .forEach((n, idx) => {
              if (!discoveredNames[idx]) {
                discoveredNames[idx] = n;
              }
            });
        }

        const resolvedDetailMembers =
          Array.isArray(detail.members) && detail.members.length > 0
            ? detail.members
            : deriveHouseholdMembersFromInvitation(guest);

        if (Array.isArray(detail.members) && detail.members.length > 0) {
          setExternalMembers(detail.members);
        }

        const initialDrafts: Record<string, EventRsvpDraft> = {};
        for (const se of detail.subEvents) {
          const existing = rsvpMap.get(se.id);
          if (existing) {
            const poCount = existing.plusOneCount ?? 0;
            const rawExistingNames = Array.isArray(existing.plusOneNames)
              ? [...existing.plusOneNames]
              : [];
            if (existing.status === 'attending' && poCount > 0) {
              for (let i = 0; i < poCount; i++) {
                if (!rawExistingNames[i]?.trim() && discoveredNames[i]) {
                  rawExistingNames[i] = discoveredNames[i];
                }
              }
            }
            const rawExistingMemberRsvps = Array.isArray(existing.memberRsvps)
              ? existing.memberRsvps
              : [];
            const hasExplicitMemberSplit =
              rawExistingMemberRsvps.length > 0 &&
              rawExistingMemberRsvps.some((mr, idx) => {
                const expectedLegacyAttending =
                  existing.status === 'attending' && idx <= poCount;
                return (mr.status === 'attending') !== expectedLegacyAttending;
              });
            const hydratedMemberRsvps: AdminMemberRsvpDraftItem[] | undefined =
              rawExistingMemberRsvps.length > 0
                ? resolvedDetailMembers.map((m) => {
                  const found = rawExistingMemberRsvps.find(
                    (mr) => mr.householdMemberId === m.id
                  );
                  return {
                    householdMemberId: m.id,
                    status: found?.status ?? 'declined',
                    mealOptionId: found?.mealOptionId ?? '',
                    dietaryNotes: found?.dietaryNotes ?? '',
                  };
                })
                : undefined;

            initialDrafts[se.id] = {
              status: existing.status,
              plusOneCount: poCount,
              plusOneNames: rawExistingNames,
              mealSelections: Array.isArray(existing.mealSelections) ? existing.mealSelections : [],
              dietaryNotes: existing.dietaryNotes ?? '',
              customAnswers: existing.customAnswers ? { ...existing.customAnswers } : {},
              useMemberRsvps: hasExplicitMemberSplit,
              memberRsvps: hydratedMemberRsvps,
            };
          } else {
            initialDrafts[se.id] = {
              status: 'unresponded',
              plusOneCount: 0,
              plusOneNames: [],
              mealSelections: [],
              dietaryNotes: '',
              customAnswers: {},
            };
          }
        }
        if (discoveredNames.some(Boolean)) {
          setSharedCompanionNames(discoveredNames);
        }
        setSubEvents(detail.subEvents);
        setInitialEventDrafts(initialDrafts);
        setEventDrafts(initialDrafts);
        setRsvpFieldErrors({});
      })
      .catch(() => {
        // Ignore unmocked fetch in isolated unit tests
      });

    return () => {
      cancelled = true;
    };
  }, [guest]);

  const markRsvpDirty = (nextRsvpDirty: boolean) => {
    setRsvpDirty(nextRsvpDirty);
    onCombinedDirtyChange(formAndRosterDirty || nextRsvpDirty);
  };

  const handleFormAndRosterDirtyChange = (nextDirty: boolean) => {
    setFormAndRosterDirty(nextDirty);
    onCombinedDirtyChange(nextDirty || rsvpDirty);
  };

  const memberLiveRsvpSummaries = useMemo(() => {
    const summaries: Record<string, MemberLiveRsvpSummary> = {};
    if (clearAllPending) {
      return summaries;
    }

    if (subEvents.length === 0) {
      membersDraftSnapshot.forEach((member, idx) => {
        const parsedCount = Math.max(0, parseInt(directPlusOneCount, 10) || 0);
        const isAtt = overallStatus === 'attending' && idx < 1 + parsedCount;
        summaries[member.id] = {
          statusLabel:
            overallStatus === 'declined'
              ? 'Declined'
              : isAtt
                ? 'Attending'
                : overallStatus === 'attending'
                  ? 'Not Attending'
                  : 'Pending RSVP',
          tone:
            overallStatus === 'declined'
              ? 'declined'
              : isAtt
                ? 'attending'
                : 'pending',
        };
      });
      return summaries;
    }

    const mealLookup = new Map<string, string>();
    for (const se of subEvents) {
      for (const opt of se.mealOptions) {
        mealLookup.set(opt.id, opt.label);
      }
    }

    membersDraftSnapshot.forEach((member, idx) => {
      let attendingCount = 0;
      let declinedCount = 0;
      let firstMealLabel: string | undefined;

      for (const se of subEvents) {
        const draft = eventDrafts[se.id];
        if (!draft || draft.status === 'unresponded' || draft.status === 'clear') continue;
        if (draft.useMemberRsvps && Array.isArray(draft.memberRsvps)) {
          const mr = draft.memberRsvps.find((r) => r.householdMemberId === member.id);
          if (mr?.status === 'attending') {
            attendingCount++;
            if (!firstMealLabel && mr.mealOptionId) {
              firstMealLabel = mealLookup.get(mr.mealOptionId) || mr.mealOptionId;
            }
          } else if (mr?.status === 'declined') {
            declinedCount++;
          }
        } else if (draft.status === 'attending') {
          if (idx < 1 + Math.max(0, draft.plusOneCount)) {
            attendingCount++;
            const mealId = draft.mealSelections[idx];
            if (!firstMealLabel && mealId) {
              firstMealLabel = mealLookup.get(mealId) || mealId;
            }
          } else {
            declinedCount++;
          }
        } else if (draft.status === 'declined') {
          declinedCount++;
        }
      }

      if (attendingCount > 0) {
        summaries[member.id] = {
          statusLabel: 'Attending',
          tone: 'attending',
          mealLabel: firstMealLabel,
        };
      } else if (declinedCount > 0) {
        summaries[member.id] = {
          statusLabel: 'Declined',
          tone: 'declined',
        };
      }
    });

    return summaries;
  }, [clearAllPending, directPlusOneCount, eventDrafts, membersDraftSnapshot, overallStatus, subEvents]);

  const handleProfileCompanionChange = (firstName: string, lastName: string) => {
    const nextSlot0 = [firstName.trim(), lastName.trim()].filter(Boolean).join(' ').trim();
    const prevSlot0 = sharedCompanionNames[0] ?? '';

    setSharedCompanionNames((prev) => {
      const next = [...prev];
      next[0] = nextSlot0;
      return next;
    });

    setDirectPlusOneNames((prev) => {
      const parts = prev
        .split(',')
        .map((n) => n.trim())
        .filter(Boolean);
      if (parts.length === 0 || parts[0] === prevSlot0) {
        if (nextSlot0) {
          parts[0] = nextSlot0;
        } else {
          parts.shift();
        }
        return parts.join(', ');
      }
      return prev;
    });

    setEventDrafts((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const [id, draft] of Object.entries(prev)) {
        if (draft.status === 'attending' && draft.plusOneCount > 0) {
          const cur0 = (draft.plusOneNames[0] ?? '').trim();
          if (!cur0 || cur0 === prevSlot0) {
            const nextNames = [...draft.plusOneNames];
            nextNames[0] = nextSlot0;
            next[id] = { ...draft, plusOneNames: nextNames };
            changed = true;
          }
        }
      }
      return changed ? next : prev;
    });
  };

  const updateEventDraft = (
    subEventId: string,
    updater: (_prev: EventRsvpDraft) => EventRsvpDraft,
    editedPlusOneSlot?: { index: number; value: string }
  ) => {
    const prevSharedValue =
      editedPlusOneSlot !== undefined
        ? (sharedCompanionNames[editedPlusOneSlot.index] ?? '')
        : '';

    if (editedPlusOneSlot !== undefined) {
      setSharedCompanionNames((prev) => {
        const next = [...prev];
        next[editedPlusOneSlot.index] = editedPlusOneSlot.value;
        return next;
      });
    }

    setEventDrafts((prev) => {
      const current = prev[subEventId] ?? {
        status: 'unresponded',
        plusOneCount: 0,
        plusOneNames: [],
        mealSelections: [],
        dietaryNotes: '',
        customAnswers: {},
      };
      const updated = updater(current);
      if (updated.status === 'attending' && updated.plusOneCount > 0 && !editedPlusOneSlot) {
        const prefilledNames = [...updated.plusOneNames];
        let prefilled = false;
        for (let idx = 0; idx < updated.plusOneCount; idx++) {
          if (!prefilledNames[idx]?.trim() && sharedCompanionNames[idx]?.trim()) {
            prefilledNames[idx] = sharedCompanionNames[idx];
            prefilled = true;
          }
        }
        if (prefilled) {
          updated.plusOneNames = prefilledNames;
        }
      }

      const nextMap: Record<string, EventRsvpDraft> = {
        ...prev,
        [subEventId]: updated,
      };

      if (editedPlusOneSlot !== undefined) {
        const { index, value } = editedPlusOneSlot;
        for (const [otherId, otherDraft] of Object.entries(prev)) {
          if (otherId === subEventId) continue;
          if (otherDraft.status !== 'declined' && otherDraft.plusOneCount > index) {
            const existingSlot = otherDraft.plusOneNames[index] ?? '';
            if (!existingSlot.trim() || existingSlot === prevSharedValue) {
              const syncedNames = [...otherDraft.plusOneNames];
              syncedNames[index] = value;
              nextMap[otherId] = {
                ...otherDraft,
                plusOneNames: syncedNames,
              };
            }
          }
        }
      }

      return nextMap;
    });
    setClearAllPending(false);
    setRsvpFieldErrors((prev) => {
      const prefixKeys = Object.keys(prev).filter((k) => k.includes(`:${subEventId}:`));
      if (prefixKeys.length === 0) return prev;
      const next = { ...prev };
      for (const k of prefixKeys) {
        delete next[k];
      }
      return next;
    });
    markRsvpDirty(true);
  };

  const areEventDraftsEqual = (
    a: EventRsvpDraft | undefined,
    b: EventRsvpDraft | undefined
  ): boolean => {
    const emptyDraft: EventRsvpDraft = {
      status: 'unresponded',
      plusOneCount: 0,
      plusOneNames: [],
      mealSelections: [],
      dietaryNotes: '',
      customAnswers: {},
    };
    const left = a ?? emptyDraft;
    const right = b ?? emptyDraft;
    if (left.status !== right.status) return false;
    if (left.plusOneCount !== right.plusOneCount) return false;
    if (left.dietaryNotes.trim() !== right.dietaryNotes.trim()) return false;
    if (Boolean(left.useMemberRsvps) !== Boolean(right.useMemberRsvps)) return false;

    const leftNames = left.plusOneNames.slice(0, Math.max(0, left.plusOneCount)).map((n) => n.trim());
    const rightNames = right.plusOneNames.slice(0, Math.max(0, right.plusOneCount)).map((n) => n.trim());
    if (leftNames.length !== rightNames.length || leftNames.some((n, i) => n !== rightNames[i])) {
      return false;
    }

    const leftMeals = left.mealSelections.slice(0, 1 + Math.max(0, left.plusOneCount));
    const rightMeals = right.mealSelections.slice(0, 1 + Math.max(0, right.plusOneCount));
    if (leftMeals.length !== rightMeals.length || leftMeals.some((m, i) => (m ?? '') !== (rightMeals[i] ?? ''))) {
      return false;
    }

    const leftAnswerEntries = Object.entries(left.customAnswers)
      .map(([k, v]) => [k, v.trim()] as const)
      .filter(([, v]) => v.length > 0)
      .sort(([aKey], [bKey]) => aKey.localeCompare(bKey));
    const rightAnswerEntries = Object.entries(right.customAnswers)
      .map(([k, v]) => [k, v.trim()] as const)
      .filter(([, v]) => v.length > 0)
      .sort(([aKey], [bKey]) => aKey.localeCompare(bKey));
    if (
      leftAnswerEntries.length !== rightAnswerEntries.length ||
      leftAnswerEntries.some(
        ([k, v], i) => k !== rightAnswerEntries[i][0] || v !== rightAnswerEntries[i][1]
      )
    ) {
      return false;
    }

    if (left.useMemberRsvps || right.useMemberRsvps) {
      const leftMembers = left.memberRsvps ?? [];
      const rightMembers = right.memberRsvps ?? [];
      if (leftMembers.length !== rightMembers.length) return false;
      for (let i = 0; i < leftMembers.length; i++) {
        const lm = leftMembers[i];
        const rm = rightMembers[i];
        if (
          lm.householdMemberId !== rm.householdMemberId ||
          lm.status !== rm.status ||
          (lm.mealOptionId ?? '') !== (rm.mealOptionId ?? '') ||
          lm.dietaryNotes.trim() !== rm.dietaryNotes.trim()
        ) {
          return false;
        }
      }
    }

    return true;
  };

  const validateRsvpOverrides = (): string | null => {
    if (!rsvpDirty || clearAllPending || subEvents.length === 0) {
      setRsvpFieldErrors({});
      return null;
    }

    const nextErrors: Record<string, string> = {};
    let firstError: string | null = null;
    const recordError = (key: string, message: string) => {
      nextErrors[key] = message;
      if (!firstError) {
        firstError = message;
      }
    };

    for (const se of subEvents) {
      const draft = eventDrafts[se.id];
      const baseline = initialEventDrafts[se.id];
      if (!draft || areEventDraftsEqual(draft, baseline)) continue;
      if (draft.status === 'unresponded' || draft.status === 'clear') continue;

      const validMealIds = new Set(se.mealOptions.map((opt) => opt.id));
      if (draft.useMemberRsvps && Array.isArray(draft.memberRsvps)) {
        for (const mr of draft.memberRsvps) {
          if (
            mr.status === 'attending' &&
            mr.mealOptionId &&
            se.mealOptions.length > 0 &&
            !validMealIds.has(mr.mealOptionId)
          ) {
            recordError(
              `member-meal:${se.id}:${mr.householdMemberId}`,
              `Selected meal option is no longer available for "${se.title}". Please choose an active meal option.`
            );
          }
        }
      } else if (draft.status === 'attending' && se.mealOptions.length > 0) {
        const partySize = 1 + Math.max(0, draft.plusOneCount);
        for (let idx = 0; idx < partySize; idx++) {
          const mealId = draft.mealSelections[idx];
          if (mealId && !validMealIds.has(mealId)) {
            recordError(
              `meal:${se.id}:${idx}`,
              `Selected meal option is no longer available for "${se.title}". Please choose an active meal option.`
            );
          }
        }
      }

      if (draft.status === 'attending' || draft.status === 'pending') {
        for (const q of se.customQuestions) {
          const rawVal = (draft.customAnswers[q.id] ?? '').trim();
          if (q.type === 'choice' && rawVal && !q.options.includes(rawVal)) {
            recordError(
              `question:${se.id}:${q.id}`,
              `Selected answer for "${q.prompt}" (${se.title}) is no longer available. Please choose an active option.`
            );
          }
        }
      }
    }

    setRsvpFieldErrors(nextErrors);
    return firstError;
  };

  const handleSaveRsvpOverrides = async (profileContext?: SaveRsvpOverridesContext) => {
    if (!rsvpDirty) return;

    const profileSlot0 = profileContext
      ? [profileContext.plusOneFirstName, profileContext.plusOneLastName]
        .filter(Boolean)
        .join(' ')
        .trim()
      : '';

    let bodyPayload: Record<string, unknown>;
    if (clearAllPending) {
      bodyPayload = {
        invitationCodeId: guest.id,
        clearAll: true,
      };
    } else if (subEvents.length > 0) {
      const hasTemporaryMemberRsvps = subEvents.some((se) => {
        const draft = eventDrafts[se.id];
        const baseline = initialEventDrafts[se.id];
        if (!draft || draft.status === 'unresponded') return false;
        if (areEventDraftsEqual(draft, baseline)) return false;
        return (
          Boolean(draft.useMemberRsvps) &&
          Array.isArray(draft.memberRsvps) &&
          draft.memberRsvps.some((mr) => isTemporaryMemberId(mr.householdMemberId))
        );
      });

      let resolvedPersistedMembers = profileContext?.persistedMembers;
      if (
        hasTemporaryMemberRsvps &&
        (!Array.isArray(resolvedPersistedMembers) || resolvedPersistedMembers.length === 0) &&
        typeof fetch === 'function'
      ) {
        try {
          const fallbackRes = await fetch(
            withBasePath(
              `/api/admin/invitation-codes/rsvps?invitationCodeId=${encodeURIComponent(guest.id)}`
            )
          );
          if (fallbackRes && fallbackRes.ok) {
            const fallbackJson = await fallbackRes.json().catch(() => null);
            const fallbackDetail = (fallbackJson?.data ?? fallbackJson) as
              | AdminInvitationRsvpsDetail
              | null;
            if (Array.isArray(fallbackDetail?.members)) {
              resolvedPersistedMembers = fallbackDetail.members;
            }
          }
        } catch {
          // Fall back to dropping unresolved temporary IDs below
        }
      }

      const submittedMembers: SubmittedHouseholdMemberRef[] =
        profileContext?.submittedMembers ??
        membersDraftSnapshot.map((member, idx) => ({
          draftId: member.id,
          displayOrder: idx,
          fullName: member.fullName,
          role: member.role,
        }));
      const tempMemberIdMap = Array.isArray(resolvedPersistedMembers)
        ? buildTemporaryMemberIdMap(submittedMembers, resolvedPersistedMembers)
        : new Map<string, string>();
      const validExistingMemberIds = new Set(
        membersDraftSnapshot
          .filter((m) => !isTemporaryMemberId(m.id))
          .map((m) => m.id)
      );
      if (Array.isArray(resolvedPersistedMembers)) {
        for (const pm of resolvedPersistedMembers) {
          if (pm.id && !isTemporaryMemberId(pm.id)) {
            validExistingMemberIds.add(pm.id);
          }
        }
      }

      const rsvpsPayload: AdminSubEventRsvpOverrideItemDTO[] = [];
      for (const se of subEvents) {
        const draft = eventDrafts[se.id];
        const baseline = initialEventDrafts[se.id];
        if (!draft || draft.status === 'unresponded') continue;
        if (areEventDraftsEqual(draft, baseline)) continue;

        const activeCustomAnswers = filterActiveCustomAnswers(
          draft.customAnswers,
          se.customQuestions
        );

        if (draft.useMemberRsvps && Array.isArray(draft.memberRsvps) && draft.memberRsvps.length > 0) {
          const persistedMemberRsvps = draft.memberRsvps
            .map((mr) => {
              const resolvedId = isTemporaryMemberId(mr.householdMemberId)
                ? tempMemberIdMap.get(mr.householdMemberId)
                : validExistingMemberIds.has(mr.householdMemberId)
                  ? mr.householdMemberId
                  : undefined;
              if (!resolvedId || isTemporaryMemberId(resolvedId)) {
                return null;
              }
              return {
                ...mr,
                householdMemberId: resolvedId,
              };
            })
            .filter((mr): mr is AdminMemberRsvpDraftItem => mr !== null);
          const attendingRows = draft.memberRsvps.filter((mr) => mr.status === 'attending');
          const allDeclined = draft.memberRsvps.every((mr) => mr.status === 'declined');
          const resolvedStatus: 'attending' | 'declined' | 'pending' =
            draft.status === 'clear'
              ? 'pending'
              : attendingRows.length > 0
                ? 'attending'
                : allDeclined
                  ? 'declined'
                  : 'pending';
          const derivedPoCount =
            attendingRows.length > 0 ? Math.max(0, attendingRows.length - 1) : 0;
          const derivedMeals = attendingRows.map((mr) => mr.mealOptionId).filter(Boolean);
          const derivedPoNames = attendingRows
            .map((mr) => membersDraftSnapshot.find((m) => m.id === mr.householdMemberId))
            .filter(
              (m): m is AdminHouseholdMemberDraft =>
                Boolean(m && m.role !== 'PRIMARY' && !isPlaceholderPlusOneName(m.fullName))
            )
            .map((m) => m.fullName.trim())
            .filter(Boolean);

          rsvpsPayload.push({
            subEventId: se.id,
            status: draft.status === 'clear' ? 'clear' : resolvedStatus,
            plusOneCount: derivedPoCount,
            plusOneNames: derivedPoNames,
            mealSelections: derivedMeals,
            dietaryNotes: draft.dietaryNotes.trim() || null,
            customAnswers: resolvedStatus !== 'declined' ? activeCustomAnswers : {},
            ...(persistedMemberRsvps.length > 0
              ? {
                memberRsvps: persistedMemberRsvps.map((mr) => ({
                  householdMemberId: mr.householdMemberId,
                  status: mr.status,
                  mealOptionId: mr.status === 'attending' ? mr.mealOptionId || null : null,
                  dietaryNotes: mr.dietaryNotes.trim() || null,
                })),
              }
              : {}),
          });
          continue;
        }

        const poCount = draft.status === 'attending' ? Math.max(0, draft.plusOneCount) : 0;
        const resolvedPoNames =
          draft.status === 'attending' ? draft.plusOneNames.slice(0, poCount) : [];
        if (draft.status === 'attending' && poCount > 0 && !resolvedPoNames[0]?.trim() && profileSlot0) {
          resolvedPoNames[0] = profileSlot0;
        }
        rsvpsPayload.push({
          subEventId: se.id,
          status: draft.status,
          plusOneCount: poCount,
          plusOneNames: resolvedPoNames,
          mealSelections:
            draft.status === 'attending'
              ? draft.mealSelections.slice(0, 1 + poCount)
              : [],
          dietaryNotes: draft.dietaryNotes.trim() || null,
          customAnswers: draft.status !== 'declined' ? activeCustomAnswers : {},
        });
      }
      if (rsvpsPayload.length === 0) {
        return;
      }
      bodyPayload = {
        invitationCodeId: guest.id,
        overallAttendanceStatus: overallStatus,
        rsvps: rsvpsPayload,
      };
    } else {
      const parsedPlusOnes = Math.max(0, parseInt(directPlusOneCount, 10) || 0);
      const parsedNames = directPlusOneNames
        .split(',')
        .map((n) => n.trim())
        .filter(Boolean)
        .slice(0, parsedPlusOnes);
      if (overallStatus === 'attending' && parsedPlusOnes > 0 && !parsedNames[0] && profileSlot0) {
        parsedNames[0] = profileSlot0;
      }
      bodyPayload = {
        invitationCodeId: guest.id,
        overallAttendanceStatus: overallStatus,
        plusOneCount: overallStatus === 'attending' ? parsedPlusOnes : 0,
        plusOneNames: overallStatus === 'attending' ? parsedNames : [],
      };
    }

    const res = await fetch(withBasePath('/api/admin/invitation-codes/rsvps'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bodyPayload),
    });

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody?.error || 'Failed to save RSVP overrides.');
    }

    setInitialEventDrafts(eventDrafts);
    setRsvpFieldErrors({});
    markRsvpDirty(false);
    onRsvpUpdated?.();
  };

  const rsvpOverrideSection = (
    <div
      className="pt-4 border-t border-gray-100 dark:border-zinc-800 space-y-4"
      data-testid="guest-rsvp-overrides-section"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-600 dark:text-zinc-300">
            RSVP &amp; Meal Overrides (Admin)
          </h3>
          <p className="text-xs text-gray-600 dark:text-zinc-300 mt-0.5">
            Record or adjust RSVPs, plus-ones, meal choices, and custom answers even after the public deadline.
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={() => {
            setClearAllPending(true);
            markRsvpDirty(true);
          }}
        >
          Clear RSVP Responses
        </Button>
      </div>

      {clearAllPending ? (
        <div
          className="rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950 dark:border-amber-700/60 dark:bg-amber-950/50 dark:text-amber-200 flex items-center justify-between gap-3"
          data-testid="rsvp-clear-pending-banner"
        >
          <span>
            All RSVP responses and meal selections for this guest will be cleared when you save.
          </span>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              setClearAllPending(false);
            }}
          >
            Undo Clear
          </Button>
        </div>
      ) : subEvents.length === 0 ? (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <FormGroup>
            <Label htmlFor="guest-overall-rsvp-status">Overall RSVP Status</Label>
            <Select
              id="guest-overall-rsvp-status"
              aria-label="Overall RSVP Status"
              value={overallStatus}
              onChange={(e) => {
                setOverallStatus(e.target.value as 'attending' | 'declined' | 'pending');
                markRsvpDirty(true);
              }}
            >
              <option value="pending">Pending</option>
              <option value="attending">Attending</option>
              <option value="declined">Declined</option>
            </Select>
          </FormGroup>

          {overallStatus === 'attending' && (
            <>
              <FormGroup>
                <Label htmlFor="guest-attending-plus-one-count">Attending Plus-One Count</Label>
                <Input
                  id="guest-attending-plus-one-count"
                  aria-label="Attending Plus-One Count"
                  type="number"
                  min={0}
                  max={20}
                  value={directPlusOneCount}
                  onChange={(e) => {
                    setDirectPlusOneCount(e.target.value);
                    markRsvpDirty(true);
                  }}
                />
              </FormGroup>
              <FormGroup>
                <Label htmlFor="guest-attending-plus-one-names">Attending Plus-One Names</Label>
                <Input
                  id="guest-attending-plus-one-names"
                  aria-label="Attending Plus-One Names"
                  type="text"
                  value={directPlusOneNames}
                  onChange={(e) => {
                    setDirectPlusOneNames(e.target.value);
                    markRsvpDirty(true);
                  }}
                  placeholder="Jordan Smith, Casey Smith"
                />
              </FormGroup>
            </>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {subEvents.map((se) => {
            const draft = eventDrafts[se.id] ?? {
              status: 'unresponded',
              plusOneCount: 0,
              plusOneNames: [],
              mealSelections: [],
              dietaryNotes: '',
              customAnswers: {},
            };
            const partySize = 1 + Math.max(0, draft.plusOneCount);

            return (
              <div
                key={se.id}
                data-testid={`rsvp-override-event-${se.id}`}
                className="p-3.5 rounded-xl border border-gray-200 dark:border-zinc-700 bg-gray-50/70 dark:bg-zinc-900/60 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-gray-900 dark:text-white">
                      {se.title}
                    </span>
                    <span
                      className={cn(
                        'text-[10px] px-1.5 py-0.5 rounded uppercase font-bold',
                        se.isPrivate
                          ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-200'
                          : 'bg-green-100 text-green-800 dark:bg-green-900/50 dark:text-green-200'
                      )}
                    >
                      {se.isPrivate ? 'Private' : 'Public'}
                    </span>
                  </div>

                  <FormGroup className="mb-0 w-48">
                    <Label htmlFor={`rsvp-status-${se.id}`} className="sr-only">
                      {`RSVP status for ${se.title}`}
                    </Label>
                    <Select
                      id={`rsvp-status-${se.id}`}
                      aria-label={`RSVP status for ${se.title}`}
                      value={draft.status}
                      onChange={(e) => {
                        const nextStatus = e.target.value as EventRsvpDraft['status'];
                        updateEventDraft(se.id, (prev) => ({
                          ...prev,
                          status: nextStatus,
                        }));
                      }}
                    >
                      <option value="unresponded">No Response</option>
                      <option value="attending">Attending</option>
                      <option value="declined">Declined</option>
                      <option value="pending">Pending</option>
                      <option value="clear">Clear Response</option>
                    </Select>
                  </FormGroup>
                </div>

                {draft.status === 'attending' && (
                  <div className="space-y-3 pt-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-gray-700 dark:text-zinc-200">
                        Household Party Attendance Mode
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid={`toggle-member-rsvps-${se.id}`}
                        onClick={() => {
                          updateEventDraft(se.id, (prev) => {
                            const nextUse = !prev.useMemberRsvps;
                            if (!nextUse) {
                              return { ...prev, useMemberRsvps: false };
                            }
                            const seeded: AdminMemberRsvpDraftItem[] = membersDraftSnapshot.map(
                              (member, idx) => {
                                const existingRow = prev.memberRsvps?.find(
                                  (r) => r.householdMemberId === member.id
                                );
                                if (existingRow) return { ...existingRow };
                                const isAtt =
                                  prev.status === 'attending' &&
                                  idx < 1 + Math.max(0, prev.plusOneCount);
                                return {
                                  householdMemberId: member.id,
                                  status: isAtt ? 'attending' : 'declined',
                                  mealOptionId: isAtt ? (prev.mealSelections[idx] ?? '') : '',
                                  dietaryNotes: '',
                                };
                              }
                            );
                            return {
                              ...prev,
                              useMemberRsvps: true,
                              memberRsvps: seeded,
                            };
                          });
                        }}
                      >
                        {draft.useMemberRsvps
                          ? 'Use Household Summary Counts'
                          : 'Customize Per-Member RSVPs'}
                      </Button>
                    </div>

                    {draft.useMemberRsvps ? (
                      <div
                        data-testid={`admin-member-rsvps-${se.id}`}
                        className="space-y-2.5 rounded-lg border border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-3"
                      >
                        {membersDraftSnapshot.map((member, mIdx) => {
                          const mr = draft.memberRsvps?.find(
                            (r) => r.householdMemberId === member.id
                          ) ?? {
                            householdMemberId: member.id,
                            status: 'pending' as const,
                            mealOptionId: '',
                            dietaryNotes: '',
                          };
                          const statusSelectId = `admin-member-status-${se.id}-${mIdx}`;
                          const mealSelectId = `admin-member-meal-${se.id}-${mIdx}`;
                          const memberDisplayLabel =
                            member.fullName && !isPlaceholderPlusOneName(member.fullName)
                              ? member.fullName
                              : `Member #${mIdx + 1}`;

                          return (
                            <div
                              key={member.id}
                              className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end border-b border-gray-100 dark:border-zinc-800 pb-2.5 last:border-b-0 last:pb-0"
                            >
                              <div>
                                <div className="text-xs font-semibold text-gray-900 dark:text-zinc-100">
                                  {memberDisplayLabel}
                                </div>
                                <div className="text-[11px] text-gray-600 dark:text-zinc-300">
                                  {formatAdminMemberRoleLabel(member.role)}
                                  {member.dietaryNotes ? ` • ${member.dietaryNotes}` : ''}
                                </div>
                              </div>

                              <FormGroup className="mb-0">
                                <Label htmlFor={statusSelectId} className="sr-only">
                                  {`Member status for ${memberDisplayLabel} (${se.title})`}
                                </Label>
                                <Select
                                  id={statusSelectId}
                                  aria-label={`Member status for ${memberDisplayLabel} (${se.title})`}
                                  value={mr.status}
                                  onChange={(e) => {
                                    const nextMemberStatus = e.target.value as
                                      | 'attending'
                                      | 'declined'
                                      | 'pending';
                                    updateEventDraft(se.id, (prev) => {
                                      const baseList =
                                        prev.memberRsvps ??
                                        membersDraftSnapshot.map((m) => ({
                                          householdMemberId: m.id,
                                          status: 'pending' as const,
                                          mealOptionId: '',
                                          dietaryNotes: '',
                                        }));
                                      const hasRow = baseList.some(
                                        (row) => row.householdMemberId === member.id
                                      );
                                      const nextList = hasRow
                                        ? baseList.map((row) =>
                                          row.householdMemberId === member.id
                                            ? {
                                              ...row,
                                              status: nextMemberStatus,
                                              mealOptionId:
                                                nextMemberStatus === 'attending'
                                                  ? row.mealOptionId
                                                  : '',
                                            }
                                            : row
                                        )
                                        : [
                                          ...baseList,
                                          {
                                            householdMemberId: member.id,
                                            status: nextMemberStatus,
                                            mealOptionId: '',
                                            dietaryNotes: '',
                                          },
                                        ];
                                      return { ...prev, memberRsvps: nextList };
                                    });
                                  }}
                                >
                                  <option value="attending">Attending</option>
                                  <option value="declined">Declined</option>
                                  <option value="pending">Pending</option>
                                </Select>
                              </FormGroup>

                              {se.mealOptions.length > 0 && (() => {
                                const memberMealError =
                                  rsvpFieldErrors[`member-meal:${se.id}:${member.id}`];
                                return (
                                  <FormGroup
                                    className="mb-0"
                                    state={memberMealError ? 'error' : 'default'}
                                  >
                                    <Label htmlFor={mealSelectId} className="sr-only">
                                      {`Member meal for ${memberDisplayLabel} (${se.title})`}
                                    </Label>
                                    <Select
                                      id={mealSelectId}
                                      aria-label={`Member meal for ${memberDisplayLabel} (${se.title})`}
                                      disabled={mr.status !== 'attending'}
                                      value={mr.status === 'attending' ? mr.mealOptionId : ''}
                                      onChange={(e) => {
                                        const nextMeal = e.target.value;
                                        updateEventDraft(se.id, (prev) => {
                                          const baseList =
                                            prev.memberRsvps ??
                                            membersDraftSnapshot.map((m) => ({
                                              householdMemberId: m.id,
                                              status: 'pending' as const,
                                              mealOptionId: '',
                                              dietaryNotes: '',
                                            }));
                                          const hasRow = baseList.some(
                                            (row) => row.householdMemberId === member.id
                                          );
                                          const nextList = hasRow
                                            ? baseList.map((row) =>
                                              row.householdMemberId === member.id
                                                ? { ...row, mealOptionId: nextMeal }
                                                : row
                                            )
                                            : [
                                              ...baseList,
                                              {
                                                householdMemberId: member.id,
                                                status: mr.status,
                                                mealOptionId: nextMeal,
                                                dietaryNotes: '',
                                              },
                                            ];
                                          return { ...prev, memberRsvps: nextList };
                                        });
                                      }}
                                    >
                                      <option value="">
                                        {mr.status === 'attending'
                                          ? '-- Select meal --'
                                          : 'Not attending'}
                                      </option>
                                      {mr.status === 'attending' &&
                                        mr.mealOptionId &&
                                        !se.mealOptions.some(
                                          (opt) => opt.id === mr.mealOptionId
                                        ) && (
                                        <option value={mr.mealOptionId}>
                                          {`${mr.mealOptionId} (Unavailable — previously selected)`}
                                        </option>
                                      )}
                                      {se.mealOptions.map((opt) => (
                                        <option key={opt.id} value={opt.id}>
                                          {opt.label}
                                        </option>
                                      ))}
                                    </Select>
                                    {memberMealError && (
                                      <FormMessage>{memberMealError}</FormMessage>
                                    )}
                                  </FormGroup>
                                );
                              })()}
                            </div>
                          );
                        })}

                        <FormGroup>
                          <Label htmlFor={`rsvp-dietary-${se.id}`}>Event Dietary Notes</Label>
                          <Input
                            id={`rsvp-dietary-${se.id}`}
                            aria-label={`Event dietary notes for ${se.title}`}
                            type="text"
                            maxLength={500}
                            value={draft.dietaryNotes}
                            onChange={(e) =>
                              updateEventDraft(se.id, (prev) => ({
                                ...prev,
                                dietaryNotes: e.target.value,
                              }))
                            }
                            placeholder="e.g. No shellfish"
                          />
                        </FormGroup>
                      </div>
                    ) : (
                      <>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                          <FormGroup>
                            <Label htmlFor={`rsvp-plus-ones-${se.id}`}>Attending Plus-Ones</Label>
                            <Input
                              id={`rsvp-plus-ones-${se.id}`}
                              aria-label={`Attending plus-ones for ${se.title}`}
                              type="number"
                              min={0}
                              max={20}
                              value={String(draft.plusOneCount)}
                              onChange={(e) => {
                                const count = Math.max(
                                  0,
                                  Math.min(20, parseInt(e.target.value, 10) || 0)
                                );
                                updateEventDraft(se.id, (prev) => ({
                                  ...prev,
                                  plusOneCount: count,
                                }));
                              }}
                            />
                          </FormGroup>

                          <FormGroup className="sm:col-span-2">
                            <Label htmlFor={`rsvp-dietary-${se.id}`}>Event Dietary Notes</Label>
                            <Input
                              id={`rsvp-dietary-${se.id}`}
                              aria-label={`Event dietary notes for ${se.title}`}
                              type="text"
                              maxLength={500}
                              value={draft.dietaryNotes}
                              onChange={(e) =>
                                updateEventDraft(se.id, (prev) => ({
                                  ...prev,
                                  dietaryNotes: e.target.value,
                                }))
                              }
                              placeholder="e.g. No shellfish"
                            />
                          </FormGroup>
                        </div>

                        {draft.plusOneCount > 0 && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            {Array.from({ length: draft.plusOneCount }, (_, idx) => (
                              <FormGroup key={`po-name-${se.id}-${idx}`}>
                                <Label htmlFor={`rsvp-po-name-${se.id}-${idx}`}>
                                  Plus-One #{idx + 1} Name
                                </Label>
                                <Input
                                  id={`rsvp-po-name-${se.id}-${idx}`}
                                  aria-label={`Plus-one ${idx + 1} name for ${se.title}`}
                                  type="text"
                                  maxLength={120}
                                  value={draft.plusOneNames[idx] ?? ''}
                                  onChange={(e) =>
                                    updateEventDraft(
                                      se.id,
                                      (prev) => {
                                        const nextNames = [...prev.plusOneNames];
                                        nextNames[idx] = e.target.value;
                                        return { ...prev, plusOneNames: nextNames };
                                      },
                                      { index: idx, value: e.target.value }
                                    )
                                  }
                                  placeholder={`Plus-One #${idx + 1} full name`}
                                />
                              </FormGroup>
                            ))}
                          </div>
                        )}

                        {se.mealOptions.length > 0 && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            {Array.from({ length: partySize }, (_, attendeeIdx) => {
                              const attendeeLabel =
                                attendeeIdx === 0
                                  ? `${guest.guestName || 'Primary Guest'} Meal`
                                  : `${draft.plusOneNames[attendeeIdx - 1]?.trim() || `Plus-One #${attendeeIdx}`} Meal`;
                              const selectAriaLabel =
                                attendeeIdx === 0
                                  ? `Meal selection for primary guest (${se.title})`
                                  : `Meal selection for plus-one ${attendeeIdx} (${se.title})`;
                              const fieldId = `rsvp-meal-${se.id}-${attendeeIdx}`;
                              const mealError = rsvpFieldErrors[`meal:${se.id}:${attendeeIdx}`];

                              return (
                                <FormGroup key={fieldId} state={mealError ? 'error' : 'default'}>
                                  <Label htmlFor={fieldId}>{attendeeLabel}</Label>
                                  <Select
                                    id={fieldId}
                                    aria-label={selectAriaLabel}
                                    value={draft.mealSelections[attendeeIdx] ?? ''}
                                    onChange={(e) =>
                                      updateEventDraft(se.id, (prev) => {
                                        const nextMeals = [...prev.mealSelections];
                                        nextMeals[attendeeIdx] = e.target.value;
                                        return { ...prev, mealSelections: nextMeals };
                                      })
                                    }
                                  >
                                    <option value="">-- Select meal --</option>
                                    {draft.mealSelections[attendeeIdx] &&
                                      !se.mealOptions.some(
                                        (opt) => opt.id === draft.mealSelections[attendeeIdx]
                                      ) && (
                                      <option value={draft.mealSelections[attendeeIdx]}>
                                        {`${draft.mealSelections[attendeeIdx]} (Unavailable — previously selected)`}
                                      </option>
                                    )}
                                    {se.mealOptions.map((opt) => (
                                      <option key={opt.id} value={opt.id}>
                                        {opt.label}
                                        {opt.dietaryTags.length > 0
                                          ? ` (${opt.dietaryTags.join(', ')})`
                                          : ''}
                                      </option>
                                    ))}
                                  </Select>
                                  {mealError && (
                                    <FormMessage>{mealError}</FormMessage>
                                  )}
                                </FormGroup>
                              );
                            })}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}

                {(draft.status === 'attending' || draft.status === 'pending') &&
                  se.customQuestions.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    {se.customQuestions.map((q) => {
                      const qFieldId = `rsvp-question-${se.id}-${q.id}`;
                      const qAriaLabel = `${q.prompt} (${se.title})`;
                      const currentVal = draft.customAnswers[q.id] ?? '';
                      const questionError = rsvpFieldErrors[`question:${se.id}:${q.id}`];

                      return (
                        <FormGroup key={qFieldId} state={questionError ? 'error' : 'default'}>
                          <Label htmlFor={qFieldId}>{q.prompt}</Label>
                          {q.type === 'choice' ? (
                            <Select
                              id={qFieldId}
                              aria-label={qAriaLabel}
                              value={currentVal}
                              onChange={(e) =>
                                updateEventDraft(se.id, (prev) => ({
                                  ...prev,
                                  customAnswers: {
                                    ...prev.customAnswers,
                                    [q.id]: e.target.value,
                                  },
                                }))
                              }
                            >
                              <option value="">-- Select response --</option>
                              {currentVal && !q.options.includes(currentVal) && (
                                <option value={currentVal}>
                                  {`${currentVal} (Unavailable — previously selected)`}
                                </option>
                              )}
                              {q.options.map((opt) => (
                                <option key={opt} value={opt}>
                                  {opt}
                                </option>
                              ))}
                            </Select>
                          ) : (
                            <Input
                              id={qFieldId}
                              aria-label={qAriaLabel}
                              type="text"
                              maxLength={500}
                              value={currentVal}
                              onChange={(e) =>
                                updateEventDraft(se.id, (prev) => ({
                                  ...prev,
                                  customAnswers: {
                                    ...prev.customAnswers,
                                    [q.id]: e.target.value,
                                  },
                                }))
                              }
                              placeholder="Enter response"
                            />
                          )}
                          {questionError && (
                            <FormMessage>{questionError}</FormMessage>
                          )}
                        </FormGroup>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  return (
    <GuestEditorForm
      mode="edit"
      guest={guest}
      onClose={onClose}
      onSave={onSave}
      externalMembers={externalMembers}
      memberLiveRsvpSummaries={memberLiveRsvpSummaries}
      rsvpOverrideSlot={rsvpOverrideSection}
      rsvpDirty={rsvpDirty}
      onValidateRsvpOverrides={validateRsvpOverrides}
      onSaveRsvpOverrides={handleSaveRsvpOverrides}
      onProfileCompanionChange={handleProfileCompanionChange}
      onMembersDraftChange={setMembersDraftSnapshot}
      onDirtyChange={handleFormAndRosterDirtyChange}
    />
  );
};

export const GuestEditorModal: React.FC<GuestEditorModalProps> = ({
  isOpen,
  onClose,
  guest,
  onSave,
  onRsvpUpdated,
}) => {
  const [dirtyEntry, setDirtyEntry] = useState<{ guestId: string; isDirty: boolean }>({
    guestId: '',
    isDirty: false,
  });

  if (!isOpen || !guest) return null;

  const isDirty = dirtyEntry.guestId === guest.id && dirtyEntry.isDirty;

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      isDirty={isDirty}
      title="Edit Guest Details"
      description="Update household profile, canonical party roster, standing dietary notes, mailing address, or admin RSVP overrides."
      className="max-w-5xl"
    >
      <GuestEditorModalBody
        key={guest.id}
        guest={guest}
        onClose={onClose}
        onSave={onSave}
        onRsvpUpdated={onRsvpUpdated}
        onCombinedDirtyChange={(nextDirty) =>
          setDirtyEntry({ guestId: guest.id, isDirty: nextDirty })
        }
      />
    </Dialog>
  );
};
