'use client';

import React, { useEffect } from 'react';
import { Elements, PaymentElement, useStripe, useElements } from '@stripe/react-stripe-js';
import type { Stripe, StripeElements, StripeElementsOptions } from '@stripe/stripe-js';
import { FormGroup, Label } from '@/components/ui/forms';

export interface StripeControllerHandle {
  stripe: Stripe | null;
  elements: StripeElements | null;
}

interface StripeElementsCheckoutProps {
  stripePromise: Promise<Stripe | null> | null;
  options: StripeElementsOptions;
  controllerRef: React.RefObject<StripeControllerHandle | null>;
}

/**
 * Child component rendered strictly inside <Elements> when Card Checkout mode is active.
 */
const StripeCardPaymentSection: React.FC<{
  controllerRef: React.RefObject<StripeControllerHandle | null>;
}> = ({ controllerRef }) => {
  const stripe = useStripe();
  const elements = useElements();

  useEffect(() => {
    controllerRef.current = { stripe, elements };
    return () => {
      controllerRef.current = null;
    };
  }, [stripe, elements, controllerRef]);

  return (
    <FormGroup group className="mb-4">
      <Label className="block mb-1.5 font-medium text-sm text-gray-800 dark:text-gray-200">
        Card &amp; Digital Wallet Details
      </Label>
      <div className="p-3 bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-700 min-h-[50px]">
        <PaymentElement id="stripe-payment-element" />
      </div>
    </FormGroup>
  );
};

export function StripeElementsCheckout({
  stripePromise,
  options,
  controllerRef,
}: StripeElementsCheckoutProps) {
  return (
    <Elements stripe={stripePromise} options={options}>
      <StripeCardPaymentSection controllerRef={controllerRef} />
    </Elements>
  );
}
