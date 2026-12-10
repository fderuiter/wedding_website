import type { InvitationCodeDTO } from '@/features/registry';
import type {
  StaticDemoPageOverrides,
  StaticDemoSavedSetupConfig,
} from './runtime';
import type { StaticDemoStore } from './types';

export function installStaticDemoFetchRouter(): StaticDemoStore | null {
  return null;
}

export function ensureStaticDemoRuntime(): StaticDemoStore | null {
  return null;
}

export function useStaticDemoPageOverrides(): StaticDemoPageOverrides | null {
  return null;
}

export function getStaticDemoSavedSetupConfig():
  | StaticDemoSavedSetupConfig
  | undefined {
  return undefined;
}

export function completeStaticDemoSetup(): void {
  // No-op in standalone server builds
}

export function isStaticDemoRuntimeActive(): boolean {
  return false;
}

export function setStaticDemoRuntimeFlagForTests(_active: boolean | null): void {
  // No-op in standalone server builds
}

export function isStaticDemoAdminSession(): boolean {
  return false;
}

export function findStaticDemoGuestByCode(_rawCode: string): InvitationCodeDTO | null {
  return null;
}
