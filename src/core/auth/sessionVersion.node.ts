import {
  getAuthoritativeAppConfig,
  getAuthoritativeSessionVersions,
  invalidateAppConfigCache,
} from '@/lib/config';
import { prisma } from '@/lib/prisma';

export type TenantSessionKind = 'admin' | 'guest';

export function isValidSessionVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

/**
 * Resolves the authoritative database-backed session version counter for a tenant
 * (`adminSessionVersion` or `guestSessionVersion`) via the projected session-version
 * reader. Fails closed (`null`) when the lookup returns `null` (DB error or static
 * export) or when the persisted value is invalid.
 */
export async function resolveActiveTenantSessionVersion(
  kind: TenantSessionKind,
  siteId?: string
): Promise<number | null> {
  const versionReader =
    typeof getAuthoritativeSessionVersions === 'function'
      ? getAuthoritativeSessionVersions
      : typeof getAuthoritativeAppConfig === 'function'
        ? getAuthoritativeAppConfig
        : null;
  if (!versionReader) {
    return null;
  }

  try {
    const targetConfigId =
      typeof siteId === 'string' && siteId.trim() ? siteId.trim() : undefined;
    const versions = await versionReader(targetConfigId);
    if (!versions) {
      return null;
    }

    const rawVersion =
      kind === 'admin' ? versions.adminSessionVersion : versions.guestSessionVersion;
    if (isValidSessionVersion(rawVersion)) {
      return rawVersion;
    }
    if (rawVersion === undefined) {
      return 1;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Resolves the active session version counter to stamp into a newly signed
 * `admin_auth` or `guest_auth` token. Prefers an explicit config value if valid,
 * then loads via `getAuthoritativeAppConfig`, falling back to `1` only when no
 * config row can be loaded yet (e.g., first-run bootstrap before AppConfig exists).
 */
export async function getSigningTenantSessionVersion(
  kind: TenantSessionKind,
  configOrSiteId?:
    | {
      id?: string;
      adminSessionVersion?: number;
      guestSessionVersion?: number;
    }
    | string
): Promise<number> {
  if (configOrSiteId && typeof configOrSiteId === 'object') {
    const explicit =
      kind === 'admin'
        ? configOrSiteId.adminSessionVersion
        : configOrSiteId.guestSessionVersion;
    if (isValidSessionVersion(explicit)) {
      return explicit;
    }
    const resolved = await resolveActiveTenantSessionVersion(kind, configOrSiteId.id);
    return resolved ?? 1;
  }

  const resolved = await resolveActiveTenantSessionVersion(kind, configOrSiteId);
  return resolved ?? 1;
}

/**
 * Atomically increments the tenant's `adminSessionVersion` or `guestSessionVersion`
 * counter in PostgreSQL and immediately invalidates the AppConfig cache so prior
 * session cookies are rejected on subsequent Node requests.
 */
export async function incrementTenantSessionVersion(
  kind: TenantSessionKind,
  options?: { siteId?: string; subdomain?: string | null }
): Promise<number> {
  const field = kind === 'admin' ? 'adminSessionVersion' : 'guestSessionVersion';
  const targetId =
    typeof options?.siteId === 'string' && options.siteId.trim()
      ? options.siteId.trim()
      : 'global';

  const updated = await prisma.appConfig.upsert({
    where: { id: targetId },
    update: {
      [field]: { increment: 1 },
    },
    create: {
      id: targetId,
      ...(options?.subdomain ? { subdomain: options.subdomain } : {}),
      [field]: 2,
    },
  });

  if (typeof invalidateAppConfigCache === 'function') {
    invalidateAppConfigCache({
      id: updated?.id || targetId,
      subdomain: updated?.subdomain ?? options?.subdomain,
    });
  }

  const nextVersion = updated?.[field];
  return isValidSessionVersion(nextVersion) ? nextVersion : 2;
}

/**
 * Atomically increments `InvitationCode.sessionVersion` for an active non-sample
 * household invitation code so previously issued `guest_invite_session` cookies
 * for that household are immediately rejected in Node runtime.
 */
export async function incrementInvitationSessionVersion(code: string): Promise<boolean> {
  const normalizedCode = code.trim().toUpperCase();
  if (!normalizedCode) {
    return false;
  }

  const delegate = prisma.invitationCode;
  if (!delegate) {
    return false;
  }

  if (typeof delegate.updateMany === 'function') {
    const result = await delegate.updateMany({
      where: {
        code: { equals: normalizedCode, mode: 'insensitive' },
        isSample: false,
      },
      data: {
        sessionVersion: { increment: 1 },
      },
    });
    return (result?.count ?? 0) > 0;
  }

  if (typeof delegate.update === 'function') {
    await delegate.update({
      where: { code: normalizedCode },
      data: {
        sessionVersion: { increment: 1 },
      },
    });
    return true;
  }

  return false;
}
