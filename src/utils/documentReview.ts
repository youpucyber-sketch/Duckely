import type { DocumentAiClassification } from '../db/schema.ts';

export type DocumentReviewState = 'pending_review' | 'accepted' | 'moved';

/**
 * Browser-safe single source of truth separating AI classification from student verification.
 * Accepted or moved human decisions ALWAYS override old AI uncertainty/mismatch warnings.
 */
export function shouldShowDocumentWarning(doc: {
  reviewState?: DocumentReviewState | string | null;
  classificationNeedsReview?: boolean | null;
  aiClassification?: DocumentAiClassification | null;
}): boolean {
  if (doc.reviewState === 'accepted' || doc.reviewState === 'moved') {
    return false;
  }
  if (doc.reviewState === 'pending_review') {
    return true;
  }
  return Boolean(doc.classificationNeedsReview);
}
