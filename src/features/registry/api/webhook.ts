import { NextResponse, NextRequest } from 'next/server';
import Stripe from 'stripe';
import { registryService } from '../service';
import {
  dispatchLedgerAdjustmentNotification,
  preloadBroadcastMessagingHelpers,
} from '../notifications';
import {
  mapStripeMetadataToContributor,
  runAfterOrInline,
  runContributionNotifications,
  validateSettlementPaymentIntent,
} from './stripeSettlementHelpers';
import { getStripeInstance } from '@/lib/stripe';
import { getAppConfig } from '@/lib/config';
import { logger } from '@/lib/logger';
import { BoundedStreamOverflowError, readBoundedRequestText } from '@/utils/boundedStream';
import { StripeWebhookEventSchema } from '@/utils/validation';
import { withApiMiddleware } from '@/utils/withApiMiddleware';

const STRIPE_WEBHOOK_RATE_LIMIT = 120;
const STRIPE_WEBHOOK_RATE_WINDOW_MS = 60 * 1000;
const MAX_STRIPE_WEBHOOK_BYTES = 256 * 1024;

/**
 * Stripe webhook handler for registry contributions.
 * Cryptographically verifies signatures using STRIPE_WEBHOOK_SECRET.
 * Processes payment_intent.succeeded, charge.refunded, and charge.dispute.created idempotently.
 */
export const POST = withApiMiddleware(
  async (request: NextRequest) => {
    const signature = request.headers.get('stripe-signature');
    if (!signature) {
      return new NextResponse('Missing stripe-signature header', { status: 400 });
    }

    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!webhookSecret) {
      return new NextResponse('Webhook secret is not configured', { status: 500 });
    }

    let rawBody: string;
    try {
      rawBody = await readBoundedRequestText(request, {
        maxBytes: MAX_STRIPE_WEBHOOK_BYTES,
      });
    } catch (err: unknown) {
      if (err instanceof BoundedStreamOverflowError) {
        logger.warn('Stripe webhook payload exceeded maximum byte limit', {
          maxBytes: err.maxBytes,
        });
        return new NextResponse('Webhook payload too large', { status: 413 });
      }
      logger.warn('Failed to read Stripe webhook request body', {
        reason: err instanceof Error ? err.message : 'Unknown error',
      });
      return new NextResponse('Webhook signature verification failed', { status: 400 });
    }

    let event: Stripe.Event;
    try {
      const stripe = getStripeInstance();
      event = stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
    } catch (err: unknown) {
      logger.warn('Stripe webhook signature verification failed', {
        reason: err instanceof Error ? err.message : 'Unknown error',
      });
      return new NextResponse('Webhook signature verification failed', { status: 400 });
    }

    const parsedEvent = StripeWebhookEventSchema.safeParse(event);
    if (parsedEvent.success && event.type === 'payment_intent.succeeded') {
      const paymentIntent = event.data.object as Stripe.PaymentIntent;
      const itemId = paymentIntent.metadata?.itemId;

      if (itemId) {
        const settlementResult = validateSettlementPaymentIntent(
          paymentIntent,
          {
            itemId,
            defaultSucceededStatus: true,
            errorMode: 'plain-text',
            invariantErrorPrefix: 'Webhook PaymentIntent validation failed: ',
          },
          400
        );
        if (!settlementResult.ok) return settlementResult.response;

        const { settlement } = settlementResult;
        const { name, email, message, code, unitCount, addressFields } = mapStripeMetadataToContributor(
          paymentIntent.metadata,
          { trimIdentity: false }
        );

        try {
          const configPromise = Promise.resolve()
            .then(() => getAppConfig())
            .catch(() => undefined);
          void preloadBroadcastMessagingHelpers().catch(() => undefined);

          const updatedItem = await registryService.contributeToItem(itemId, {
            name,
            email,
            amount: settlement.baseAmount,
            ...(unitCount !== undefined ? { unitCount } : {}),
            code,
            message,
            coverFee: settlement.coverFee,
            stripePaymentIntentId: settlement.stripePaymentIntentId,
            stripeChargeId: settlement.stripeChargeId,
            transactionTimestamp: settlement.transactionTimestamp,
            ...addressFields,
          });

          const config = await configPromise;

          await runContributionNotifications(
            {
              itemId,
              updatedItem,
              contribution: {
                name,
                email,
                amount: settlement.baseAmount,
                ...(unitCount !== undefined ? { unitCount } : {}),
                message,
                coverFee: settlement.coverFee,
                stripePaymentIntentId: settlement.stripePaymentIntentId,
                transactionTimestamp: settlement.transactionTimestamp,
              },
              config,
              requestUrl: request.url,
            },
            { mode: 'after' }
          );
        } catch (err: unknown) {
        // Log error without PII and return 200 to Stripe if already processed or handled gracefully
          logger.error('Error processing webhook payment_intent.succeeded', {
            itemId,
            stripePaymentIntentId: settlement.stripePaymentIntentId,
            reason: err instanceof Error ? err.message : 'Unknown error',
          });
        }
      }
    } else if (parsedEvent.success && event.type === 'charge.refunded') {
      const charge = event.data.object as Stripe.Charge;
      const stripeChargeId = typeof charge.id === 'string' && charge.id ? charge.id : null;
      const stripePaymentIntentId =
        typeof charge.payment_intent === 'string'
          ? charge.payment_intent
          : (charge.payment_intent as any)?.id || null;
      const amountRefundedCents =
        typeof charge.amount_refunded === 'number' && Number.isFinite(charge.amount_refunded)
          ? Math.max(0, charge.amount_refunded)
          : 0;
      const chargeAmountCents =
        typeof charge.amount === 'number' && Number.isFinite(charge.amount) ? charge.amount : 0;
      const forceFullReversal = Boolean(
        charge.refunded || (chargeAmountCents > 0 && amountRefundedCents >= chargeAmountCents)
      );

      if (stripeChargeId || stripePaymentIntentId) {
        try {
          const reconciled = await registryService.reconcileStripeAdjustment({
            stripeChargeId,
            stripePaymentIntentId,
            refundedCents: amountRefundedCents,
            forceFullReversal,
          });

          if (reconciled.matched && reconciled.changed && reconciled.contributor) {
            const { contributor, item, refundedAmount } = reconciled;
            const requestUrl = request.url;
            await runAfterOrInline(() =>
              dispatchLedgerAdjustmentNotification({
                eventType: contributor.status === 'REFUNDED' ? 'refund' : 'partial_refund',
                contributor,
                item,
                refundedAmount,
                requestUrl,
              })
            );
          }
        } catch (err: unknown) {
          logger.error('Error processing webhook charge.refunded', {
            stripeChargeId,
            stripePaymentIntentId,
            reason: err instanceof Error ? err.message : 'Unknown error',
          });
        }
      }
    } else if (parsedEvent.success && event.type === 'charge.dispute.created') {
      const dispute = event.data.object as Stripe.Dispute;
      const stripeChargeId =
        typeof dispute.charge === 'string'
          ? dispute.charge
          : (dispute.charge as any)?.id || null;
      const stripePaymentIntentId =
        typeof dispute.payment_intent === 'string'
          ? dispute.payment_intent
          : (dispute.payment_intent as any)?.id || null;
      const disputedCents =
        typeof dispute.amount === 'number' && Number.isFinite(dispute.amount)
          ? Math.max(0, dispute.amount)
          : 0;
      const forceFullReversal = disputedCents <= 0;

      if (stripeChargeId || stripePaymentIntentId) {
        try {
          const reconciled = await registryService.reconcileStripeAdjustment({
            stripeChargeId,
            stripePaymentIntentId,
            refundedCents: disputedCents,
            forceFullReversal,
          });

          if (reconciled.matched && reconciled.changed && reconciled.contributor) {
            const { contributor, item, refundedAmount } = reconciled;
            const requestUrl = request.url;
            await runAfterOrInline(() =>
              dispatchLedgerAdjustmentNotification({
                eventType: 'dispute',
                contributor,
                item,
                refundedAmount,
                requestUrl,
              })
            );
          }
        } catch (err: unknown) {
          logger.error('Error processing webhook charge.dispute.created', {
            stripeChargeId,
            stripePaymentIntentId,
            reason: err instanceof Error ? err.message : 'Unknown error',
          });
        }
      }
    }

    return NextResponse.json({ received: true });
  },
  {
    limit: STRIPE_WEBHOOK_RATE_LIMIT,
    windowMs: STRIPE_WEBHOOK_RATE_WINDOW_MS,
    scope: 'ip',
    preserveResponseBody: true,
  }
);
