/**
 * Zod-free client leaf entrypoint for `/guest/claim`.
 *
 * Re-exports only the client components needed by `GuestClaimClient.tsx` so the
 * public claim route avoids importing `src/features/registry/index.ts` (which
 * pulls Zod schemas, server services, and API route handlers into the graph).
 */
export { ClaimFulfillmentHub } from './components/ClaimFulfillmentHub';
export { GuestSessionProvider } from './context/GuestSessionContext';
