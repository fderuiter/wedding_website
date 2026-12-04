import { findSeededRegistryItemById } from '@/lib/sampleData/builder';
import { timingSafeEqualJS } from '@/utils/crypto';
import { formatCurrency } from '@/utils/intl';
import type {
  ContributorRecord,
  InvitationCodeDTO,
  RegistryItem,
  ThankYouTemplateTokens,
} from '@/features/registry';
import {
  getActiveArchetypeDataset,
  getDemoState,
  resolveDemoRegistryItemIdAlias,
} from '../../demoStore';

interface DemoStoredPaymentIntent {
  id: string;
  clientSecret: string;
  itemId: string;
  baseAmount: number;
  coverFee: boolean;
  contributorName: string;
  contributorEmail: string | null;
  contributorMessage: string | null;
  invitationCode?: string;
  addressLine1?: string;
  addressLine2?: string;
  city?: string;
  state?: string;
  zipCode?: string;
  country?: string;
}

let trackedDemoResetCounter = -1;
const demoPaymentIntents = new Map<string, DemoStoredPaymentIntent>();

export function getSyncedDemoPaymentIntents(): Map<string, DemoStoredPaymentIntent> {
  const currentCounter = getDemoState().resetCounter;
  if (currentCounter !== trackedDemoResetCounter) {
    demoPaymentIntents.clear();
    trackedDemoResetCounter = currentCounter;
  }
  return demoPaymentIntents;
}

export function verifyDemoSecretConstantTime(provided?: string, expected?: string): boolean {
  if (!provided || !expected) return false;
  const encoder = new TextEncoder();
  return timingSafeEqualJS(encoder.encode(provided), encoder.encode(expected));
}

function escapeDemoHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatDemoThankYouText(
  template: string,
  tokens: ThankYouTemplateTokens
): string {
  const guestName = tokens.guestName?.trim() || 'Friend';
  const giftName = tokens.giftName?.trim() || 'wedding gift';
  const formattedAmount =
    typeof tokens.amount === 'number'
      ? formatCurrency(tokens.amount)
      : tokens.amount?.trim() || '$0.00';

  return template
    .replace(/\{\{\s*guestName\s*\}\}/g, guestName)
    .replace(/\{\{\s*giftName\s*\}\}/g, giftName)
    .replace(/\{\{\s*amount\s*\}\}/g, formattedAmount);
}

export function formatDemoEmailHtml(text: string): string {
  const paragraphs = text
    .split(/\n{2,}/)
    .map((p) => `<p style="margin:0 0 16px;">${escapeDemoHtml(p).replace(/\n/g, '<br />')}</p>`)
    .join('');
  return `<div style="font-family:Georgia,serif;color:#1f2937;line-height:1.6;">${paragraphs}</div>`;
}

export function normalizeThankYouStatus(
  raw: unknown
): 'Unsent' | 'Sent' | 'Not Needed' {
  const normalized = String(raw ?? 'Unsent')
    .trim()
    .toLowerCase()
    .replace(/_/g, ' ');
  if (normalized === 'sent') return 'Sent';
  if (normalized === 'not needed' || normalized === 'notneeded') return 'Not Needed';
  return 'Unsent';
}

export function toThankYouNoteDto(
  contributor: ContributorRecord,
  registryItem: RegistryItem | null,
  guestById: Map<string, InvitationCodeDTO>
) {
  const linked = contributor.invitationCodeId
    ? guestById.get(contributor.invitationCodeId) ?? null
    : null;
  return {
    id: contributor.id,
    name: contributor.name,
    email: contributor.email ?? null,
    addressLine1: contributor.addressLine1 ?? null,
    addressLine2: contributor.addressLine2 ?? null,
    city: contributor.city ?? null,
    state: contributor.state ?? null,
    zipCode: contributor.zipCode ?? null,
    country: contributor.country ?? null,
    message: contributor.message ?? null,
    amount: contributor.amount,
    refundedAmount: contributor.refundedAmount ?? 0,
    status: contributor.status ?? 'CONFIRMED',
    date: contributor.date || new Date().toISOString(),
    thankYouStatus: normalizeThankYouStatus(contributor.thankYouStatus),
    thankYouSentAt: contributor.thankYouSentAt ?? null,
    thankYouEmailSentAt: contributor.thankYouEmailSentAt ?? null,
    thankYouNote: contributor.thankYouNote ?? null,
    invitationCodeId: contributor.invitationCodeId ?? null,
    invitationCode: linked
      ? {
        id: linked.id,
        code: linked.code,
        guestName: linked.guestName,
        email: linked.email ?? null,
        householdName: linked.householdName ?? null,
        addressLine1: linked.addressLine1 ?? null,
        addressLine2: linked.addressLine2 ?? null,
        city: linked.city ?? null,
        state: linked.state ?? null,
        zipCode: linked.zipCode ?? null,
        country: linked.country ?? null,
      }
      : null,
    registryItemId: registryItem?.id ?? contributor.registryItemId ?? null,
    registryItem: registryItem
      ? {
        id: registryItem.id,
        name: registryItem.name,
        category: registryItem.category,
      }
      : null,
  };
}

export function buildDeterministicScrapeResult(rawUrl: string) {
  try {
    const parsed = new URL(rawUrl);
    const hostLabel = parsed.hostname.replace(/^www\./i, '').split('.')[0] || 'Retail';
    const slug =
      parsed.pathname
        .split('/')
        .filter(Boolean)
        .pop()
        ?.replace(/[-_]+/g, ' ')
        .replace(/\b\w/g, (ch) => ch.toUpperCase()) || 'Signature Registry Gift';
    const titleBrand = hostLabel.charAt(0).toUpperCase() + hostLabel.slice(1);
    return {
      url: rawUrl,
      name: `${titleBrand} ${slug}`.trim().slice(0, 120),
      description: `Curated registry selection from ${parsed.hostname} (previewed locally in showcase mode).`,
      price: 125,
      category: 'Home',
      imageUrl: null,
      vendorUrl: rawUrl,
    };
  } catch {
    return null;
  }
}

export function resolveDemoRegistryItemTarget(rawItemId: string): {
  existing: RegistryItem | null;
  target: RegistryItem | null;
} {
  const currentItems = getActiveArchetypeDataset().registryItems;
  const existing = resolveDemoRegistryItemIdAlias(currentItems, rawItemId);
  if (existing) {
    return { existing, target: existing };
  }
  const seeded = findSeededRegistryItemById(rawItemId, { includeContributors: true });
  return { existing: null, target: seeded ?? null };
}

export function applyDemoRegistryItemPatch(
  target: RegistryItem,
  body: Record<string, unknown>
): RegistryItem {
  const nextName = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : target.name;
  const nextItemType =
    body.itemType === 'CASH_FUND' ||
    body.itemType === 'EXPERIENCE_FUND' ||
    body.itemType === 'PHYSICAL'
      ? body.itemType
      : target.itemType;

  let nextImage = target.image ?? null;
  let nextImageId = target.imageId ?? null;
  const hasImageUrlField = 'imageUrl' in body;
  const rawImageUrl = typeof body.imageUrl === 'string' ? body.imageUrl.trim() : '';

  if (body.image && typeof body.image === 'object' && !Array.isArray(body.image)) {
    const imgObj = body.image as Record<string, unknown>;
    const imgUrl = typeof imgObj.url === 'string' ? imgObj.url.trim() : nextImage?.url || '';
    if (imgUrl) {
      const resolvedId =
        typeof imgObj.id === 'string' && imgObj.id ? imgObj.id : nextImage?.id || `${target.id}-img`;
      nextImageId = resolvedId;
      nextImage = {
        id: resolvedId,
        url: imgUrl,
        altText:
          typeof imgObj.altText === 'string'
            ? imgObj.altText
            : nextImage?.altText || nextName,
        isDecorative:
          typeof imgObj.isDecorative === 'boolean'
            ? imgObj.isDecorative
            : Boolean(nextImage?.isDecorative),
        isSample: false,
      };
    }
  } else if (hasImageUrlField) {
    if (rawImageUrl) {
      const resolvedId = nextImage?.id || `${target.id}-img`;
      nextImageId = resolvedId;
      nextImage = {
        id: resolvedId,
        url: rawImageUrl,
        altText:
          typeof body.imageAlt === 'string'
            ? body.imageAlt
            : nextImage?.altText || nextName,
        isDecorative:
          typeof body.imageDecorative === 'boolean'
            ? body.imageDecorative
            : Boolean(nextImage?.isDecorative),
        isSample: false,
      };
    } else if (body.imageUrl === null || body.imageUrl === '') {
      nextImage = null;
      nextImageId = null;
    }
  } else if (
    nextImage &&
    (typeof body.imageAlt === 'string' || typeof body.imageDecorative === 'boolean')
  ) {
    nextImage = {
      ...nextImage,
      ...(typeof body.imageAlt === 'string' ? { altText: body.imageAlt } : {}),
      ...(typeof body.imageDecorative === 'boolean' ? { isDecorative: body.imageDecorative } : {}),
    };
  }

  const resolvedIsFund = nextItemType === 'CASH_FUND' || nextItemType === 'EXPERIENCE_FUND';
  const resolvedPrice =
    typeof body.price === 'number' && Number.isFinite(body.price) ? body.price : target.price;
  const resolvedQuantity = resolvedIsFund
    ? 1
    : typeof body.quantity === 'number' && Number.isFinite(body.quantity)
      ? Math.max(1, Math.floor(body.quantity))
      : Math.max(1, Math.floor(target.quantity || 1));
  const resolvedIsGroupGift = resolvedIsFund
    ? true
    : typeof body.isGroupGift === 'boolean'
      ? body.isGroupGift
      : Boolean(target.isGroupGift);

  const activeContributedCents = Array.isArray(target.contributors) && target.contributors.length > 0
    ? target.contributors.reduce((sum, contributor) => {
      const status = String(contributor.status || 'CONFIRMED').toUpperCase();
      if (status !== 'RESERVED' && status !== 'CONFIRMED') return sum;
      const gross = Math.max(0, Math.round((Number(contributor.amount) || 0) * 100));
      const refunded = Math.max(0, Math.round((Number(contributor.refundedAmount) || 0) * 100));
      return sum + Math.max(0, gross - refunded);
    }, 0)
    : Math.max(0, Math.round((Number(target.amountContributed) || 0) * 100));

  const totalTargetCents = Math.round(resolvedPrice * 100) * resolvedQuantity;
  const resolvedPurchased = totalTargetCents > 0 ? activeContributedCents >= totalTargetCents : false;

  return {
    ...target,
    name: nextName,
    ...(typeof body.description === 'string' ? { description: body.description } : {}),
    ...(typeof body.category === 'string' ? { category: body.category } : {}),
    price: resolvedPrice,
    quantity: resolvedQuantity,
    itemType: nextItemType,
    isGroupGift: resolvedIsGroupGift,
    amountContributed: activeContributedCents / 100,
    purchased: resolvedPurchased,
    ...(typeof body.isMostWanted === 'boolean' ? { isMostWanted: body.isMostWanted } : {}),
    ...(typeof body.displayOrder === 'number' && Number.isFinite(body.displayOrder)
      ? { displayOrder: body.displayOrder }
      : {}),
    ...(body.vendorUrl === null || typeof body.vendorUrl === 'string'
      ? { vendorUrl: body.vendorUrl }
      : {}),
    ...(body.paymentHandleType === null || typeof body.paymentHandleType === 'string'
      ? { paymentHandleType: body.paymentHandleType }
      : {}),
    ...(body.paymentHandle === null || typeof body.paymentHandle === 'string'
      ? { paymentHandle: body.paymentHandle }
      : {}),
    ...(typeof body.imageId === 'string' || body.imageId === null
      ? { imageId: body.imageId }
      : { imageId: nextImageId }),
    image: nextImage,
    isSample: false,
  };
}
