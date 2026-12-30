import type { Dict } from '../../../i18n';

export type Msg = (t: Dict) => string;

export const DRAFT_ERRORS: Record<string, Msg> = {
  not_ready: t => t.ai.notReady, numbering: t => t.ai.numbering, rate_limited: t => t.ai.rateLimited,
  busy: t => t.ai.busy, expired: t => t.ai.expired, not_found: t => t.ai.notFound, bad_letter: t => t.ai.badLetter,
};
