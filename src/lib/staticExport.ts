/**
 * Detects whether the current process is executing a static export build.
 *
 * Intentionally zero-dependency (no imports) so it can be safely imported from
 * Node.js, Edge runtimes, server components, client-adjacent modules, and `next.config.ts`
 * without pulling Zod, Prisma, or server-only modules into any bundle.
 */
export function isStaticExportBuild(): boolean {
  if (typeof process === 'undefined' || !process.env) {
    return false;
  }
  return (
    process.env.STATIC_EXPORT === 'true' ||
    process.env.STATIC_EXPORT === '1' ||
    process.env.npm_lifecycle_event === 'build:export'
  );
}
