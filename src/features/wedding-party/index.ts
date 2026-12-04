// Self-contained single-line named exports (paired with `merge=union` in `.gitattributes`)
// so concurrent wedding-party PRs merge cleanly without multi-line block boundary conflicts.
export { WeddingPartyAdminService } from './admin.service';
export { WeddingPartyInputSchema } from './schemas';
export { WeddingPartyMemberSchema } from './schemas';
export { weddingPartyRepository } from './repository';
export { WeddingPartyUpdateInputSchema } from './schemas';
export type { WeddingPartyMemberDTO } from './schemas';
export type { WeddingPartySide } from './schemas';
