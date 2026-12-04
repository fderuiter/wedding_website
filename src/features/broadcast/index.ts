// Self-contained single-line exports (paired with `merge=union` in `.gitattributes`)
// so concurrent broadcast PRs merge cleanly without multi-line block boundary conflicts.
export * from './types';
export * from './schemas';
export * from './template';
export * from './audience';
export { BroadcastService } from './service';
export { formatEmailHtmlBody } from './providers';
export { MultiChannelMessagingProvider } from './providers';
