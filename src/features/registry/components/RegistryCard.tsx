import React from 'react';
import type { RegistryItem } from '../types';
import {
  getRegistryItemStatus,
  getItemTotalTargetAmount,
  getItemUnitCounts,
} from '../lib/registryStatusUtils';
import RegistryItemProgressBar from './RegistryItemProgressBar';
import { MediaImage } from '@/components/MediaImage';
import { Interactive3DCard } from '@/components/ui/Interactive3DCard';
import { formatCurrency } from '@/utils/intl';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Heading, type HeadingLevel } from '@/components/ui/Layout';
import { useShareItem } from '../hooks/useShareItem';
import { resolveEffectivePaymentHandle } from '../utils/paymentUrls';
import { withBasePath } from '@/lib/basePath';

/**
 * Props for the RegistryCard component.
 */
interface RegistryCardProps {
  /** The registry item data to display. */
  item: RegistryItem;
  /** Function to call when the card is clicked. */
  onClick: (item: RegistryItem) => void;
  /** Optional callback to warm up modal code on hover or focus. */
  onPrefetch?: () => void;
  /** Whether the user is an admin. */
  isAdmin?: boolean;
  /** Whether the groupGifting module is enabled. */
  groupGiftingEnabled?: boolean;
  /** Whether runtime Stripe card processing is configured. */
  cardCheckoutEnabled?: boolean;
  /** Optional site-wide default payment handle type fallback. */
  defaultPaymentHandleType?: string | null;
  /** Optional site-wide default payment handle fallback. */
  defaultPaymentHandle?: string | null;
  /** Function to call when the edit button is clicked. */
  onEdit?: (id: string) => void;
  /** Function to call when the delete button is clicked. */
  onDelete?: (id: string) => void;
  /** Semantic HTML heading rank for the item title. Defaults to 'h2'. */
  headingLevel?: HeadingLevel;
}

/**
 * @function RegistryCard
 * @description A card component that displays a single registry item.
 * It shows the item's name, image, price, and status (e.g., claimed, fully funded).
 * The card is clickable to open a modal for contributions, unless the item is already claimed.
 * It also provides optional controls for administrators to edit or delete the item.
 *
 * @param {RegistryCardProps} props - The props for the component.
 * @returns {React.ReactElement} The rendered registry card.
 */
const RegistryCard: React.FC<RegistryCardProps> = ({
  item,
  onClick,
  onPrefetch,
  isAdmin,
  groupGiftingEnabled = true,
  cardCheckoutEnabled,
  defaultPaymentHandleType,
  defaultPaymentHandle,
  onEdit,
  onDelete,
  headingLevel = 'h2',
}) => {
  const status = getRegistryItemStatus(item);
  const isClaimed = status === 'claimed' || status === 'fullyFunded';
  const isFund = item.itemType === 'CASH_FUND' || item.itemType === 'EXPERIENCE_FUND';
  const effectiveIsFund = groupGiftingEnabled && isFund;
  const effectiveIsGroupGift = groupGiftingEnabled && item.isGroupGift;
  const isPayableGroupGift = Boolean(effectiveIsFund || effectiveIsGroupGift);
  const effectiveHandle = groupGiftingEnabled
    ? resolveEffectivePaymentHandle(item, {
      defaultPaymentHandleType,
      defaultPaymentHandle,
    })
    : { paymentHandleType: null, paymentHandle: null };
  const isUnconfiguredGroupGift =
    isPayableGroupGift &&
    !item.isSample &&
    !effectiveHandle.paymentHandle &&
    cardCheckoutEnabled === false;
  const canContribute = !isClaimed && !isAdmin;
  const isClickable = !isAdmin;
  const cardClasses = `border border-card-border rounded-[var(--radius-card)] overflow-hidden shadow-card transition relative bg-card text-foreground focus-visible:ring-4 focus-visible:ring-primary outline-none block w-full text-left ${isClickable ? 'hover:shadow-[var(--shadow-lg)] hover:scale-105' : ''}`;
  const { handleShare, copied } = useShareItem(item);

  const { requestedUnits, remainingUnits } = getItemUnitCounts(item);
  const totalTargetAmount = getItemTotalTargetAmount(item);
  const fundingPercentage = totalTargetAmount > 0
    ? Math.min(100, Math.round(((item.amountContributed || 0) / totalTargetAmount) * 100))
    : 0;

  const handleEdit = (e: React.MouseEvent) => {
    e.stopPropagation();
    onEdit?.(item.id);
  };

  const handleDelete = (e: React.MouseEvent) => {
    e.stopPropagation();
    onDelete?.(item.id);
  };

  const handleContribute = (e: React.MouseEvent) => {
    e.stopPropagation();
    onClick(item);
  };

  const innerContent = (
    <>
      {/* Display a placeholder if image path is invalid or missing */}
      <div
        data-testid="registry-card-media"
        className="relative w-full aspect-square overflow-hidden bg-card border-b border-card-border rounded-t-[var(--radius-card)]"
      >
        {item.isMostWanted && (
          <span
            className="absolute top-3 left-3 z-30 inline-flex items-center gap-1.5 bg-amber-400 text-slate-950 text-xs font-bold px-3 py-1 rounded-full shadow-[var(--shadow-sm)]"
            data-testid="most-wanted-badge"
          >
            <Icon name="Star" className="w-3.5 h-3.5 fill-current" />
            Most Wanted
          </span>
        )}
        {item.isSample && (
          <span
            className={`absolute ${item.isMostWanted ? 'top-10 left-3' : 'top-3 left-3'} z-30 inline-flex items-center gap-1 bg-badge text-badge-text border border-card-border text-xs font-bold px-2.5 py-0.5 rounded-full shadow-[var(--shadow-xs)]`}
            data-testid="sample-item-badge"
          >
            Sample
          </span>
        )}
        <div
          data-testid="registry-card-image-layer"
          className={`relative w-full h-full ${isClaimed ? 'opacity-60' : ''}`}
        >
          {/* Blurred Background Layer via CSS */}
          <div
            className="absolute inset-0 bg-cover bg-center opacity-50 scale-125 blur-2xl"
            style={{ backgroundImage: `url("${withBasePath(item.image?.url || '/images/placeholder.png')}")` }}
            aria-hidden="true"
          />
          {/* Main Image Layer */}
          <MediaImage
            media={item.image}
            fallbackAlt={item.name}
            className="object-contain relative z-10 w-full h-full"
            loading="lazy"
          />
        </div>
        {/* Visual overlay for claimed/fully funded isolated strictly to the photo layer */}
        {isClaimed && (
          <div
            data-testid="registry-card-claimed-overlay"
            className="absolute inset-0 bg-black/40 flex items-center justify-center z-20 pointer-events-none"
          >
            <span className="bg-primary text-[var(--btn-primary-text,#ffffff)] text-base font-bold px-4 py-2 rounded-full shadow-[var(--shadow-lg)]">
              {status === 'fullyFunded' ? 'Fully Funded' : 'Claimed'}
            </span>
          </div>
        )}
        <Button
          variant="ghost"
          size="sm"
          className="absolute top-3 right-3 z-30 p-2 rounded-full bg-card hover:bg-card text-foreground border border-card-border shadow-[var(--shadow-sm)] focus-visible:ring-2 focus-visible:ring-primary"
          onClick={handleShare}
          aria-label={`Share ${item.name}`}
          title={`Share ${item.name}`}
        >
          <Icon name={copied ? 'Check' : 'Share2'} className="w-5 h-5" />
        </Button>
      </div>
      <div className="p-[var(--card-padding)] pb-16 relative z-20 flex flex-col gap-2">
        <Heading
          as={headingLevel}
          variant="none"
          unstyledColor
          className="text-2xl font-extrabold break-words text-primary"
          title={item.name}
        >
          {item.name}
        </Heading>
        <div className="flex items-center justify-between gap-2">
          <p className="text-base text-muted font-medium">{item.category}</p>
          {effectiveIsFund && item.itemType === 'CASH_FUND' && (
            <span className="bg-badge text-badge-text border border-card-border text-xs font-bold px-2 py-0.5 rounded-full">
              Cash Fund
            </span>
          )}
          {effectiveIsFund && item.itemType === 'EXPERIENCE_FUND' && (
            <span className="bg-badge text-badge-text border border-card-border text-xs font-bold px-2 py-0.5 rounded-full">
              Experience Fund
            </span>
          )}
        </div>
        <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
          <p className="text-lg text-foreground font-bold">{formatCurrency(item.price)}</p>
          {requestedUnits > 1 && (
            <span
              data-testid="registry-card-unit-badge"
              className="bg-badge text-badge-text border border-card-border text-xs font-bold px-2.5 py-0.5 rounded-full"
            >
              {remainingUnits} of {requestedUnits} remaining
            </span>
          )}
        </div>
        {effectiveIsGroupGift && !isClaimed && (
          <div className="mt-1 flex flex-col gap-1">
            <div className="flex items-center justify-between text-base text-secondary font-semibold">
              <span>
                Group Gift: <span className="font-bold">{formatCurrency(item.amountContributed)}</span> contributed
              </span>
              <span className="bg-badge text-badge-text border border-card-border text-xs font-bold px-2.5 py-0.5 rounded-full ml-2">
                {fundingPercentage}%
              </span>
            </div>
            <RegistryItemProgressBar contributed={item.amountContributed} total={totalTargetAmount} />
          </div>
        )}
        {isClaimed && (
          <p className="text-base text-[var(--form-success-text,#15803d)] font-semibold mt-1">
            {status === 'fullyFunded' ? 'Fully Funded!' : 'Claimed!'}
          </p>
        )}
        {!isClaimed && isUnconfiguredGroupGift && (
          <p
            data-testid="unconfigured-fund-card-warning"
            className="text-xs font-semibold text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700 rounded px-2.5 py-1 mt-1"
          >
            {isAdmin
              ? 'Warning: Add a payment handle or Stripe keys to enable checkout'
              : 'Online checkout currently unavailable'}
          </p>
        )}
        {isAdmin && (
          <div className="absolute bottom-4 right-4 flex gap-2 z-20">
            <Button
              variant="primary"
              size="sm"
              onClick={handleEdit}
              aria-label={`Edit ${item.name}`}
            >
              Edit
            </Button>
            <Button
              variant="danger"
              size="sm"
              onClick={handleDelete}
              aria-label={`Delete ${item.name}`}
            >
              Delete
            </Button>
          </div>
        )}
        {canContribute && (
          <div className="absolute bottom-4 right-4 z-20">
            <Button
              variant="primary"
              size="sm"
              onClick={handleContribute}
              aria-label={
                isPayableGroupGift ? `Contribute to ${item.name}` : `Claim Gift: ${item.name}`
              }
            >
              {isPayableGroupGift ? 'Contribute' : 'Claim Gift'}
            </Button>
          </div>
        )}
        {isClaimed && !isAdmin && (
          <div className="absolute bottom-4 right-4 z-20">
            <Button
              variant="outline"
              size="sm"
              onClick={handleContribute}
              aria-label={`View details for ${item.name}`}
            >
              View Details
            </Button>
          </div>
        )}
      </div>
    </>
  );

  const commonProps = {
    className: `${cardClasses} h-full`,
    style: { cursor: isClickable ? 'pointer' : 'default', minHeight: 'calc(340px * var(--scale-factor, 1))' },
    'data-testid': 'registry-card',
    tabIndex: isClickable ? -1 : undefined,
  };

  if (isAdmin) {
    return <article {...commonProps}>{innerContent}</article>;
  }

  return (
    <Interactive3DCard
      as="article"
      {...commonProps}
      onClick={isClickable ? () => onClick(item) : undefined}
      onPointerEnter={isClickable ? onPrefetch : undefined}
      onMouseEnter={isClickable ? onPrefetch : undefined}
      onFocus={isClickable ? onPrefetch : undefined}
    >
      {innerContent}
    </Interactive3DCard>
  );
};

export default React.memo(RegistryCard);
