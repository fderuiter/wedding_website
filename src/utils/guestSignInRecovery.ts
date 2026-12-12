import { isAllowedSmtpPort } from './smtpPorts';

const RECOVERY_EMAIL_PATTERN =
  /^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;

function isValidRecoveryEmail(email: string): boolean {
  return email.length <= 254 && RECOVERY_EMAIL_PATTERN.test(email);
}

export const RECOVERY_CONFIRMATION_MESSAGE =
  "If your details match an invited household with saved contact information, we've sent a personal one-click sign-in link.";

const HOUSEHOLD_RECOVERY_COOLDOWN_MS = 10 * 60 * 1000;
const MAX_COOLDOWN_ENTRIES = 5_000;

const HONORIFIC_AND_CONNECTOR_TOKENS = new Set([
  '&',
  '+',
  'and',
  'the',
  'family',
  'household',
  'mr',
  'mrs',
  'ms',
  'mx',
  'miss',
  'dr',
  'prof',
  'rev',
]);

export interface OutboundMessagingConfigLike {
  emailProvider?: string | null;
  smtpHost?: string | null;
  smtpPort?: number | string | null;
  smtpUser?: string | null;
  smtpPass?: string | null;
  hasSmtpPass?: boolean | null;
  resendApiKey?: string | null;
  hasResendApiKey?: boolean | null;
  sendgridApiKey?: string | null;
  hasSendgridApiKey?: boolean | null;
  smsProvider?: string | null;
  twilioAccountSid?: string | null;
  twilioAuthToken?: string | null;
  hasTwilioAuthToken?: boolean | null;
  twilioFromNumber?: string | null;
}

function hasNonEmptyString(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

function isValidSmtpPort(
  rawPort: unknown,
  isPortAllowed: (port: number) => boolean = isAllowedSmtpPort,
): boolean {
  if (rawPort === undefined || rawPort === null || rawPort === '') {
    return true;
  }
  const parsed =
    typeof rawPort === 'number'
      ? rawPort
      : typeof rawPort === 'string' && /^\d+$/.test(rawPort.trim())
        ? Number(rawPort.trim())
        : Number.NaN;
  return Number.isInteger(parsed) && isPortAllowed(parsed);
}

export function isEmailProviderActive(
  config: OutboundMessagingConfigLike | null | undefined,
  options?: { isPortAllowed?: (port: number) => boolean },
): boolean {
  if (!config || typeof config !== 'object') {
    return false;
  }
  const provider =
    typeof config.emailProvider === 'string' && config.emailProvider.trim()
      ? config.emailProvider.trim().toLowerCase()
      : 'smtp';

  if (provider === 'resend') {
    return hasNonEmptyString(config.resendApiKey) || config.hasResendApiKey === true;
  }
  if (provider === 'sendgrid') {
    return hasNonEmptyString(config.sendgridApiKey) || config.hasSendgridApiKey === true;
  }
  if (provider === 'smtp') {
    if (
      !hasNonEmptyString(config.smtpHost) ||
      !isValidSmtpPort(config.smtpPort, options?.isPortAllowed ?? isAllowedSmtpPort)
    ) {
      return false;
    }
    if (hasNonEmptyString(config.smtpUser)) {
      return hasNonEmptyString(config.smtpPass) || config.hasSmtpPass === true;
    }
    return true;
  }
  return false;
}

export function isSmsProviderActive(
  config: OutboundMessagingConfigLike | null | undefined,
): boolean {
  if (!config || typeof config !== 'object') {
    return false;
  }
  const provider =
    typeof config.smsProvider === 'string' && config.smsProvider.trim()
      ? config.smsProvider.trim().toLowerCase()
      : 'none';

  if (provider === 'twilio') {
    return (
      hasNonEmptyString(config.twilioAccountSid) &&
      hasNonEmptyString(config.twilioFromNumber) &&
      (hasNonEmptyString(config.twilioAuthToken) || config.hasTwilioAuthToken === true)
    );
  }
  return false;
}

export function isOutboundMessagingActive(
  config: OutboundMessagingConfigLike | null | undefined,
): boolean {
  return isEmailProviderActive(config) || isSmsProviderActive(config);
}

export function hasRecoveryHoneypotTripped(body: Record<string, unknown>): boolean {
  const candidates = [body.website, body.honeypot, body.hp_field, body.confirm_email];
  return candidates.some((val) => typeof val === 'string' && val.trim().length > 0);
}

export type ParsedRecoveryIdentifier =
  | { kind: 'email'; email: string }
  | { kind: 'name'; fullName: string; normalizedName: string; strippedHonorificName: string };

function normalizeNameForComparison(raw: string): string {
  return raw
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[\u2010-\u2015-]+/g, ' ')
    .replace(/[.,'`’"]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripHonorificTokens(normalizedName: string): string {
  return normalizedName
    .split(' ')
    .filter((token) => token && !HONORIFIC_AND_CONNECTOR_TOKENS.has(token))
    .join(' ')
    .trim();
}

function countSignificantNameWords(raw: string): number {
  const normalized = normalizeNameForComparison(raw);
  const stripped = stripHonorificTokens(normalized);
  if (!stripped) return 0;
  return stripped
    .split(' ')
    .filter((token) => /[\p{L}\p{N}]/u.test(token)).length;
}

export type RecoveryLookupMode = 'email' | 'name';

export function parseRecoveryIdentifier(input: {
  identifier?: string;
  query?: string;
  email?: string;
  name?: string;
  mode?: RecoveryLookupMode;
}): { ok: true; data: ParsedRecoveryIdentifier } | { ok: false; error: string } {
  const rawEmail = typeof input.email === 'string' ? input.email.trim() : '';
  const rawName = typeof input.name === 'string' ? input.name.trim() : '';
  const rawUnified =
    typeof input.identifier === 'string' && input.identifier.trim()
      ? input.identifier.trim()
      : typeof input.query === 'string' && input.query.trim()
        ? input.query.trim()
        : '';

  const prefersEmailLookup = input.mode === 'email' && Boolean(rawEmail || rawUnified.includes('@'));
  if (prefersEmailLookup || rawEmail || rawUnified.includes('@')) {
    const candidateEmail = (rawEmail || rawUnified).trim().toLowerCase();
    if (!isValidRecoveryEmail(candidateEmail)) {
      return {
        ok: false,
        error: 'Please enter a valid email address or your full first and last name.',
      };
    }
    return {
      ok: true,
      data: { kind: 'email', email: candidateEmail },
    };
  }

  const candidateName = (rawName || rawUnified).replace(/\s+/g, ' ').trim();
  if (!candidateName) {
    return {
      ok: false,
      error: 'Please enter the email address or full guest name on your invitation.',
    };
  }

  if (
    candidateName.length < 3 ||
    candidateName.length > 120 ||
    /[<>[\]\u0000-\u001F\u007F]/.test(candidateName)
  ) {
    return {
      ok: false,
      error: 'Please enter a valid email address or your full first and last name.',
    };
  }

  if (countSignificantNameWords(candidateName) < 2) {
    return {
      ok: false,
      error: 'Please enter both your first and last name, or your email address.',
    };
  }

  const normalizedName = normalizeNameForComparison(candidateName);
  const strippedHonorificName = stripHonorificTokens(normalizedName);

  return {
    ok: true,
    data: {
      kind: 'name',
      fullName: candidateName,
      normalizedName,
      strippedHonorificName,
    },
  };
}

interface RecoverableMemberRecord {
  fullName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  role?: string | null;
  email?: string | null;
  phone?: string | null;
  displayOrder?: number | null;
}

export interface RecoverableInvitationRecord {
  id: string;
  code: string;
  guestName: string;
  householdName?: string | null;
  email?: string | null;
  plusOneFirstName?: string | null;
  plusOneLastName?: string | null;
  partyTags?: unknown;
  extraFields?: unknown;
  isSample?: boolean | null;
  members?: RecoverableMemberRecord[] | null;
}

function isAddressCollectionOnlyRecord(partyTags: unknown): boolean {
  if (!Array.isArray(partyTags)) return false;
  return partyTags.some(
    (tag) => typeof tag === 'string' && tag.trim().toLowerCase() === 'address-collection',
  );
}

function collectCandidateNameForms(invite: RecoverableInvitationRecord): Set<string> {
  const candidates = new Set<string>();
  const addCandidate = (raw: string | null | undefined) => {
    if (!raw || typeof raw !== 'string') return;
    const normalized = normalizeNameForComparison(raw);
    if (normalized) {
      candidates.add(normalized);
    }
    const stripped = stripHonorificTokens(normalized);
    if (stripped && stripped.split(' ').length >= 2) {
      candidates.add(stripped);
    }
  };

  addCandidate(invite.guestName);

  // Support couple household names such as "John & Jane Smith" or "Mr. & Mrs. Robert Smith"
  const rawGuestName = typeof invite.guestName === 'string' ? invite.guestName.trim() : '';
  const splitParts = rawGuestName.split(/\s+(?:&|and|\+)\s+/i).map((p) => p.trim()).filter(Boolean);
  if (splitParts.length === 2) {
    const [leftRaw, rightRaw] = splitParts;
    addCandidate(leftRaw);
    addCandidate(rightRaw);

    const rightStrippedTokens = stripHonorificTokens(normalizeNameForComparison(rightRaw))
      .split(' ')
      .filter(Boolean);
    const leftStrippedTokens = stripHonorificTokens(normalizeNameForComparison(leftRaw))
      .split(' ')
      .filter(Boolean);

    if (leftStrippedTokens.length === 1 && rightStrippedTokens.length >= 2) {
      const sharedSurname = rightStrippedTokens[rightStrippedTokens.length - 1];
      candidates.add(`${leftStrippedTokens[0]} ${sharedSurname}`);
    }
  }

  const plusOneCombined = [invite.plusOneFirstName, invite.plusOneLastName]
    .map((part) => (typeof part === 'string' ? part.trim() : ''))
    .filter(Boolean)
    .join(' ');
  if (plusOneCombined) {
    addCandidate(plusOneCombined);
  }

  if (Array.isArray(invite.members)) {
    for (const member of invite.members) {
      if (!member || member.role === 'CHILD') continue;
      addCandidate(member.fullName);
      const memberCombined = [member.firstName, member.lastName]
        .map((part) => (typeof part === 'string' ? part.trim() : ''))
        .filter(Boolean)
        .join(' ');
      if (memberCombined) {
        addCandidate(memberCombined);
      }
    }
  }

  return candidates;
}

function readExtraFieldString(extraFields: unknown, keys: string[]): string | null {
  if (!extraFields) return null;
  let parsed: unknown = extraFields;
  if (typeof extraFields === 'string') {
    try {
      parsed = JSON.parse(extraFields);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  const record = parsed as Record<string, unknown>;
  for (const key of keys) {
    const val = record[key];
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  }
  return null;
}

export interface MatchedRecoverableInvitation<T extends RecoverableInvitationRecord> {
  invitation: T;
  preferredEmail: string | null;
}

export function parseGuestLookupFullName(
  rawName: string | null | undefined,
):
  | { ok: true; data: Extract<ParsedRecoveryIdentifier, { kind: 'name' }> }
  | { ok: false; error: string } {
  const candidateName = typeof rawName === 'string' ? rawName.replace(/\s+/g, ' ').trim() : '';
  if (!candidateName) {
    return {
      ok: false,
      error: 'Please enter your full first and last name as shown on your invitation.',
    };
  }

  if (
    candidateName.length < 3 ||
    candidateName.length > 120 ||
    candidateName.includes('@') ||
    /[<>[\]\u0000-\u001F\u007F]/.test(candidateName)
  ) {
    return {
      ok: false,
      error: 'Please enter your full first and last name as shown on your invitation.',
    };
  }

  if (countSignificantNameWords(candidateName) < 2) {
    return {
      ok: false,
      error: 'Please enter both your first and last name as shown on your invitation.',
    };
  }

  const normalizedName = normalizeNameForComparison(candidateName);
  const strippedHonorificName = stripHonorificTokens(normalizedName);

  return {
    ok: true,
    data: {
      kind: 'name',
      fullName: candidateName,
      normalizedName,
      strippedHonorificName,
    },
  };
}

export function findMatchingInvitationsByName<T extends RecoverableInvitationRecord>(
  invitations: readonly T[],
  parsed: Extract<ParsedRecoveryIdentifier, { kind: 'name' }>,
): T[] {
  const matches: T[] = [];

  for (const invite of invitations) {
    if (!invite || invite.isSample === true) continue;
    if (!invite.code || !invite.code.trim()) continue;
    if (isAddressCollectionOnlyRecord(invite.partyTags)) continue;

    const candidates = collectCandidateNameForms(invite);
    if (
      candidates.has(parsed.normalizedName) ||
      (parsed.strippedHonorificName.split(' ').length >= 2 &&
        candidates.has(parsed.strippedHonorificName))
    ) {
      matches.push(invite);
    }
  }

  return matches;
}

function normalizePostalCode(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[^a-z0-9]/gi, '').toLowerCase();
}

export function filterInvitationsByVerifier<
  T extends RecoverableInvitationRecord & { zipCode?: string | null },
>(
  matches: readonly T[],
  rawVerifier: string,
  queriedName: Extract<ParsedRecoveryIdentifier, { kind: 'name' }>,
): T[] {
  const trimmed = rawVerifier.trim();
  if (!trimmed) {
    return [];
  }

  const isEmailQuery = trimmed.includes('@');
  const targetEmail = trimmed.toLowerCase();
  const normalizedPostalQuery = normalizePostalCode(trimmed);
  const normalizedTextQuery = normalizeNameForComparison(trimmed);
  const strippedTextQuery = stripHonorificTokens(normalizedTextQuery);
  const queriedTokens = new Set(
    queriedName.strippedHonorificName.split(' ').filter(Boolean),
  );

  return matches.filter((invite) => {
    // 1. Email verifier
    if (isEmailQuery) {
      const primaryEmail = typeof invite.email === 'string' ? invite.email.trim().toLowerCase() : '';
      if (primaryEmail && primaryEmail === targetEmail) {
        return true;
      }
      if (
        Array.isArray(invite.members) &&
        invite.members.some(
          (m) =>
            m &&
            m.role !== 'CHILD' &&
            typeof m.email === 'string' &&
            m.email.trim().toLowerCase() === targetEmail,
        )
      ) {
        return true;
      }
      const extraEmail = readExtraFieldString(invite.extraFields, [
        'email',
        'Email',
        'guestEmail',
        'contactEmail',
      ]);
      if (extraEmail && extraEmail.toLowerCase() === targetEmail) {
        return true;
      }
      return false;
    }

    // 2. Postal / ZIP code verifier
    if (normalizedPostalQuery.length >= 3 && /\d/.test(normalizedPostalQuery)) {
      const inviteZip = normalizePostalCode(invite.zipCode);
      if (inviteZip) {
        if (inviteZip === normalizedPostalQuery) {
          return true;
        }
        if (/^\d{5}$/.test(normalizedPostalQuery) && inviteZip.startsWith(normalizedPostalQuery)) {
          return true;
        }
      }
    }

    // 3. Co-guest / partner / household name verifier
    if (!normalizedTextQuery) {
      return false;
    }

    const distinctForms = new Set<string>();
    for (const form of collectCandidateNameForms(invite)) {
      if (form !== queriedName.normalizedName && form !== queriedName.strippedHonorificName) {
        distinctForms.add(form);
      }
    }

    if (typeof invite.householdName === 'string' && invite.householdName.trim()) {
      const normHousehold = normalizeNameForComparison(invite.householdName);
      if (normHousehold) distinctForms.add(normHousehold);
      const strippedHousehold = stripHonorificTokens(normHousehold);
      if (strippedHousehold) distinctForms.add(strippedHousehold);
    }

    if (
      distinctForms.has(normalizedTextQuery) ||
      (strippedTextQuery && distinctForms.has(strippedTextQuery))
    ) {
      return true;
    }

    // Allow distinct adult co-guest first name (e.g., partner's first name in "Alex & Jordan Smith")
    const distinctFirstNames = new Set<string>();
    const addDistinctFirstName = (raw: string | null | undefined) => {
      if (!raw || typeof raw !== 'string') return;
      const firstToken = stripHonorificTokens(normalizeNameForComparison(raw))
        .split(' ')
        .filter(Boolean)[0];
      if (firstToken && firstToken.length >= 2 && !queriedTokens.has(firstToken)) {
        distinctFirstNames.add(firstToken);
      }
    };

    const rawGuestName = typeof invite.guestName === 'string' ? invite.guestName.trim() : '';
    const splitParts = rawGuestName
      .split(/\s+(?:&|and|\+)\s+/i)
      .map((p) => p.trim())
      .filter(Boolean);
    if (splitParts.length === 2) {
      addDistinctFirstName(splitParts[0]);
      addDistinctFirstName(splitParts[1]);
    }
    addDistinctFirstName(invite.plusOneFirstName);

    if (Array.isArray(invite.members)) {
      for (const member of invite.members) {
        if (!member || member.role === 'CHILD') continue;
        addDistinctFirstName(member.firstName || member.fullName);
      }
    }

    return Boolean(
      (strippedTextQuery && distinctFirstNames.has(strippedTextQuery)) ||
        distinctFirstNames.has(normalizedTextQuery),
    );
  });
}

export function findUnambiguousRecoverableInvitation<T extends RecoverableInvitationRecord>(
  invitations: readonly T[],
  parsed: ParsedRecoveryIdentifier,
): MatchedRecoverableInvitation<T> | null {
  const matches: MatchedRecoverableInvitation<T>[] = [];

  for (const invite of invitations) {
    if (!invite || invite.isSample === true) continue;
    if (!invite.code || !invite.code.trim()) continue;
    if (isAddressCollectionOnlyRecord(invite.partyTags)) continue;

    if (parsed.kind === 'email') {
      const targetEmail = parsed.email;
      const primaryEmail = typeof invite.email === 'string' ? invite.email.trim() : '';
      if (primaryEmail && primaryEmail.toLowerCase() === targetEmail) {
        matches.push({ invitation: invite, preferredEmail: primaryEmail });
        continue;
      }

      const matchedMember = Array.isArray(invite.members)
        ? invite.members.find(
          (m) =>
            m &&
            m.role !== 'CHILD' &&
            typeof m.email === 'string' &&
            m.email.trim().toLowerCase() === targetEmail,
        )
        : undefined;
      if (matchedMember && typeof matchedMember.email === 'string') {
        matches.push({ invitation: invite, preferredEmail: matchedMember.email.trim() });
        continue;
      }

      const extraEmail = readExtraFieldString(invite.extraFields, [
        'email',
        'Email',
        'guestEmail',
        'contactEmail',
      ]);
      if (extraEmail && extraEmail.toLowerCase() === targetEmail) {
        matches.push({ invitation: invite, preferredEmail: extraEmail });
      }
      continue;
    }

    const candidates = collectCandidateNameForms(invite);
    if (
      candidates.has(parsed.normalizedName) ||
      (parsed.strippedHonorificName.split(' ').length >= 2 &&
        candidates.has(parsed.strippedHonorificName))
    ) {
      matches.push({ invitation: invite, preferredEmail: null });
    }
  }

  if (matches.length !== 1) {
    return null;
  }

  return matches[0];
}

export function extractSignificantRecoveryNameSearchGroups(
  parsed: Extract<ParsedRecoveryIdentifier, { kind: 'name' }>,
): string[][] {
  const rawTokens = parsed.fullName
    .trim()
    .split(/[\s\u2010-\u2015-]+/)
    .filter(Boolean);

  const groups: string[][] = [];
  for (const rawToken of rawTokens) {
    const normalizedToken = normalizeNameForComparison(rawToken);
    if (!normalizedToken || HONORIFIC_AND_CONNECTOR_TOKENS.has(normalizedToken)) {
      continue;
    }
    if (!/[\p{L}\p{N}]/u.test(normalizedToken)) {
      continue;
    }

    const variants = new Set<string>();
    const lowerRaw = rawToken.toLowerCase();
    variants.add(normalizedToken);
    if (lowerRaw !== normalizedToken) {
      variants.add(lowerRaw);
    }

    const punctuationParts = lowerRaw
      .split(/[.,'`’"]+/)
      .map((part) => part.trim())
      .filter((part) => part.length >= 2 && /[\p{L}\p{N}]/u.test(part));
    for (const part of punctuationParts) {
      const normalizedPart = normalizeNameForComparison(part);
      if (normalizedPart && !HONORIFIC_AND_CONNECTOR_TOKENS.has(normalizedPart)) {
        variants.add(normalizedPart);
      }
      if (!HONORIFIC_AND_CONNECTOR_TOKENS.has(part)) {
        variants.add(part);
      }
    }

    if (/^[odl][a-z]{3,}$/i.test(normalizedToken)) {
      variants.add(normalizedToken.slice(1));
    } else if (/^[a-z]{2}$/i.test(normalizedToken)) {
      variants.add(`${normalizedToken[0]}.${normalizedToken[1]}`);
    }

    groups.push(Array.from(variants));
  }

  return groups;
}

const householdRecoveryCooldownMap = new Map<string, number>();

export interface ClaimedRecoveryCooldown {
  entries: ReadonlyArray<readonly [string, number]>;
}

function buildIdentifierCooldownKeysForParsed(
  parsed: ParsedRecoveryIdentifier,
  scopePrefix: string = '',
): string[] {
  const prefix = scopePrefix ? `${scopePrefix}:id:` : 'id:';
  if (parsed.kind === 'email') {
    return [`${prefix}email:${parsed.email.trim().toLowerCase()}`];
  }
  const keys = new Set<string>();
  if (parsed.normalizedName) {
    keys.add(`${prefix}name:${parsed.normalizedName}`);
  }
  if (parsed.strippedHonorificName && parsed.strippedHonorificName.split(' ').length >= 2) {
    keys.add(`${prefix}name:${parsed.strippedHonorificName}`);
  }
  return Array.from(keys);
}

function pruneExpiredRecoveryCooldowns(nowMs: number): void {
  if (householdRecoveryCooldownMap.size === 0) return;
  for (const [key, expiresAt] of householdRecoveryCooldownMap.entries()) {
    if (expiresAt <= nowMs) {
      householdRecoveryCooldownMap.delete(key);
    }
  }
  while (householdRecoveryCooldownMap.size > MAX_COOLDOWN_ENTRIES) {
    const oldestKey = householdRecoveryCooldownMap.keys().next().value;
    if (oldestKey === undefined) break;
    householdRecoveryCooldownMap.delete(oldestKey);
  }
}

export function isRecoveryIdentifierOnCooldown(
  parsed: ParsedRecoveryIdentifier,
  nowMs: number = Date.now(),
  scopePrefix: string = '',
): boolean {
  pruneExpiredRecoveryCooldowns(nowMs);
  const keys = buildIdentifierCooldownKeysForParsed(parsed, scopePrefix);
  return keys.some((key) => {
    const expiresAt = householdRecoveryCooldownMap.get(key);
    return typeof expiresAt === 'number' && expiresAt > nowMs;
  });
}

export function isHouseholdOnRecoveryCooldown(
  householdKey: string,
  nowMs: number = Date.now(),
): boolean {
  pruneExpiredRecoveryCooldowns(nowMs);
  const expiresAt = householdRecoveryCooldownMap.get(householdKey);
  return typeof expiresAt === 'number' && expiresAt > nowMs;
}

export function claimRecoveryCooldown(params: {
  householdKey: string;
  parsedIdentifier?: ParsedRecoveryIdentifier;
  invitation?: RecoverableInvitationRecord;
  cooldownMs?: number;
  nowMs?: number;
  scopePrefix?: string;
}): ClaimedRecoveryCooldown {
  const nowMs = params.nowMs ?? Date.now();
  const cooldownMs = params.cooldownMs ?? HOUSEHOLD_RECOVERY_COOLDOWN_MS;
  const scopePrefix = params.scopePrefix ?? '';
  const expiresAt = nowMs + cooldownMs;

  pruneExpiredRecoveryCooldowns(nowMs);

  const keysToClaim = new Set<string>([params.householdKey]);
  if (params.parsedIdentifier) {
    for (const key of buildIdentifierCooldownKeysForParsed(params.parsedIdentifier, scopePrefix)) {
      keysToClaim.add(key);
    }
  }
  if (params.invitation) {
    const idPrefix = scopePrefix ? `${scopePrefix}:id:` : 'id:';
    const invite = params.invitation;
    if (typeof invite.email === 'string' && invite.email.trim()) {
      keysToClaim.add(`${idPrefix}email:${invite.email.trim().toLowerCase()}`);
    }
    const extraEmail = readExtraFieldString(invite.extraFields, [
      'email',
      'Email',
      'guestEmail',
      'contactEmail',
    ]);
    if (extraEmail) {
      keysToClaim.add(`${idPrefix}email:${extraEmail.toLowerCase()}`);
    }
    if (Array.isArray(invite.members)) {
      for (const member of invite.members) {
        if (
          member &&
          member.role !== 'CHILD' &&
          typeof member.email === 'string' &&
          member.email.trim()
        ) {
          keysToClaim.add(`${idPrefix}email:${member.email.trim().toLowerCase()}`);
        }
      }
    }
    for (const candidateName of collectCandidateNameForms(invite)) {
      keysToClaim.add(`${idPrefix}name:${candidateName}`);
    }
  }

  const claimedEntries: Array<[string, number]> = [];
  for (const key of keysToClaim) {
    const existing = householdRecoveryCooldownMap.get(key);
    if (typeof existing === 'number' && existing >= expiresAt) {
      continue;
    }
    householdRecoveryCooldownMap.set(key, expiresAt);
    claimedEntries.push([key, expiresAt]);
  }
  pruneExpiredRecoveryCooldowns(nowMs);

  return { entries: claimedEntries };
}

export function clearClaimedRecoveryCooldown(
  claim: ClaimedRecoveryCooldown | null | undefined,
): void {
  if (!claim || !Array.isArray(claim.entries)) {
    return;
  }
  for (const [key, claimedExpiresAt] of claim.entries) {
    if (householdRecoveryCooldownMap.get(key) === claimedExpiresAt) {
      householdRecoveryCooldownMap.delete(key);
    }
  }
}

export function markHouseholdRecoverySent(
  householdKey: string,
  cooldownMs: number = HOUSEHOLD_RECOVERY_COOLDOWN_MS,
  nowMs: number = Date.now(),
): number {
  pruneExpiredRecoveryCooldowns(nowMs);
  const expiresAt = nowMs + cooldownMs;
  householdRecoveryCooldownMap.set(householdKey, expiresAt);
  return expiresAt;
}
