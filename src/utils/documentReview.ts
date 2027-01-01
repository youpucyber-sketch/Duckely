import type { DocumentAiClassification } from '../db/schema.ts';

export type DocumentReviewState = 'pending_review' | 'accepted' | 'moved';

export const CLIENT_CLASSIFICATION_POLICY_VERSION = 'v3-noul-choice-thresholds';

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

/**
 * Returns true if the document's cached classification was produced by an older
 * policy version or dropped both relevance boolean and probability from Jev.
 */
export function isClientClassificationOutdated(
  ai: DocumentAiClassification | null | undefined,
): boolean {
  if (!ai) return true;
  if (ai.policyVersion !== CLIENT_CLASSIFICATION_POLICY_VERSION) return true;
  if (
    ai.source === 'jev' &&
    ai.moduleRelevance === null &&
    ai.moduleRelevanceProbability === null
  ) {
    return true;
  }
  return false;
}

export function formatDocCategoryLabel(category: string | null | undefined): string {
  switch (category) {
    case 'lesson':
      return 'Lesson';
    case 'exercise':
      return 'Exercise';
    case 'mixed':
      return 'Mixed (lesson & exercises)';
    case 'other':
      return 'Other';
    case 'unclear':
      return 'Unknown type';
    default:
      return 'Unknown type';
  }
}
