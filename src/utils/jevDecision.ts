import crypto from 'crypto';
import type {
  ClassificationOutcome,
  DocumentAiClassification,
  DocumentSection,
  JevDocCategory,
} from '../db/schema.ts';
import type { DocumentType } from './classify.ts';
import type { RawPageContent } from './rag.ts';

export type { DocumentReviewState } from './documentReview.ts';
export { shouldShowDocumentWarning } from './documentReview.ts';

export interface LocalDocumentSignals {
  keywordOverlap: number; // 0..1
  wordCount: number;
  filenameMatchedModule: boolean;
}

/**
 * Builds a representative sample across first, middle, and final pages while preserving
 * page numbers and headings so Jev sees the real structure of multi-page courses.
 */
export function buildStructuredDocumentSample(
  pages: RawPageContent[],
  maxChars = 4200,
): string {
  const cleanPages = pages
    .map((p) => ({ pageNumber: p.pageNumber, text: p.text.replace(/[ \t]+/g, ' ').trim() }))
    .filter((p) => p.text.length > 0);

  if (cleanPages.length === 0) return '';
  if (cleanPages.length === 1) {
    const p = cleanPages[0];
    const body = p.text.length <= maxChars ? p.text : `${p.text.slice(0, Math.floor(maxChars * 0.7))}\n...\n${p.text.slice(-Math.floor(maxChars * 0.25))}`;
    return `[Page ${p.pageNumber}]\n${body}`;
  }

  // Pick evenly spread pages (first, second if short, middle, last)
  const pickedIndices = new Set<number>([0]);
  if (cleanPages.length >= 2) pickedIndices.add(cleanPages.length - 1);
  if (cleanPages.length >= 3) pickedIndices.add(Math.floor(cleanPages.length / 2));
  if (cleanPages.length >= 5) pickedIndices.add(1);
  if (cleanPages.length >= 7) pickedIndices.add(Math.floor(cleanPages.length * 0.75));

  const ordered = Array.from(pickedIndices).sort((a, b) => a - b);
  const perPageBudget = Math.max(400, Math.floor(maxChars / ordered.length) - 30);

  const sections = ordered.map((idx) => {
    const p = cleanPages[idx];
    const excerpt = p.text.slice(0, perPageBudget).trim();
    return `[Page ${p.pageNumber}]\n${excerpt}`;
  });

  return sections.join('\n\n').slice(0, maxChars);
}

export function buildClassificationCacheKey(params: {
  contentHash: string;
  subjectId: number | null;
  subjectName: string;
  subjectDescription: string;
  model: string;
}): string {
  const payload = JSON.stringify({
    h: params.contentHash,
    s: params.subjectId ?? 0,
    n: params.subjectName.trim().toLowerCase(),
    d: params.subjectDescription.trim().toLowerCase().slice(0, 200),
    m: params.model,
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

function tokenizeSimple(input: string): string[] {
  return input
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3);
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'into', 'from', 'des', 'les', 'une', 'sur', 'dans', 'pour', 'par', 'aux', 'cours', 'chapitre', 'chapter', 'lecture', 'notes', 'page', 'pdf',
]);

export function computeLocalModuleSignals(params: {
  filename: string;
  textSample: string;
  moduleName: string;
  moduleCode?: string;
  moduleDescription?: string;
}): LocalDocumentSignals {
  const words = params.textSample.trim().split(/\s+/).filter(Boolean);
  const wordCount = words.length;

  const moduleTokens = new Set(
    [
      ...tokenizeSimple(params.moduleName),
      ...tokenizeSimple(params.moduleCode || ''),
      ...tokenizeSimple(params.moduleDescription || ''),
    ].filter((w) => !STOP_WORDS.has(w)),
  );
  const docTokens = new Set([
    ...tokenizeSimple(params.filename),
    ...tokenizeSimple(params.textSample.slice(0, 6000)),
  ]);

  if (moduleTokens.size === 0) {
    return { keywordOverlap: 0, wordCount, filenameMatchedModule: false };
  }

  let matched = 0;
  for (const tok of moduleTokens) {
    if (docTokens.has(tok)) matched += 1;
  }

  const filenameLower = params.filename
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  const codeCompact = (params.moduleCode || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const codeHit = Boolean(codeCompact.length >= 3 && filenameLower.replace(/[^a-z0-9]/g, '').includes(codeCompact));
  const nameTokens = tokenizeSimple(params.moduleName).filter((w) => !STOP_WORDS.has(w));
  const filenameMatchedModule =
    codeHit || nameTokens.some((tok) => tok.length >= 4 && filenameLower.includes(tok));

  return {
    keywordOverlap: Number((matched / moduleTokens.size).toFixed(3)),
    wordCount,
    filenameMatchedModule,
  };
}

export function mapDocTypeToJevCategory(docType: DocumentType): JevDocCategory {
  if (docType === 'tp' || docType === 'exam' || docType === 'correction') return 'exercise';
  if (docType === 'course' || docType === 'chapter' || docType === 'notes') return 'lesson';
  return 'other';
}

export function mapCategoryToSuggestedSection(category: JevDocCategory): DocumentSection | null {
  if (category === 'lesson') return 'lessons';
  if (category === 'exercise') return 'exercises';
  return null;
}

export function deriveConservativeOutcome(params: {
  wordCount: number;
  hasModule: boolean;
  moduleRelevance: boolean | null;
  moduleRelevanceProbability: number | null;
  contentSufficient: boolean;
  contentSufficiencyProbability: number | null;
  docCategory: JevDocCategory;
  categoryProbability: number | null;
}): {
  outcome: ClassificationOutcome;
  confidenceLabel: 'high' | 'moderate' | 'low';
  needsReview: boolean;
} {
  // Situation 3a: Too little readable content — never treat as a subject mismatch
  if (
    params.wordCount < 25 ||
    (!params.contentSufficient && (params.contentSufficiencyProbability ?? 0.5) >= 0.45)
  ) {
    return {
      outcome: 'insufficient_content',
      confidenceLabel: params.wordCount < 15 ? 'high' : 'moderate',
      needsReview: true,
    };
  }

  // Situation 2: Strong contradictory evidence ONLY (never treat borderline/insufficient uncertainty as mismatch)
  if (params.hasModule && params.moduleRelevance === false) {
    const p = params.moduleRelevanceProbability ?? 0.5;
    // OpenRouter noul returns probability of the TRUE class or confidence depending on answer;
    // require strong probability away from 0.5 AND sufficient content before flagging possible_mismatch.
    const strongIrrelevance = params.wordCount >= 60 && (p <= 0.28 || p >= 0.78);
    if (strongIrrelevance) {
      return {
        outcome: 'possible_mismatch',
        confidenceLabel: p <= 0.2 || p >= 0.85 ? 'high' : 'moderate',
        needsReview: true,
      };
    }
    return {
      outcome: 'uncertain',
      confidenceLabel: 'low',
      needsReview: true,
    };
  }

  // Situation 3b: Insufficient evidence to classify category confidently
  if (
    params.docCategory === 'unclear' ||
    (params.categoryProbability !== null && params.categoryProbability < 0.52)
  ) {
    return {
      outcome: 'uncertain',
      confidenceLabel: 'low',
      needsReview: true,
    };
  }

  // Situation 1: Document clearly matches module
  const strongRelevance =
    !params.hasModule ||
    (params.moduleRelevance === true &&
      (params.moduleRelevanceProbability === null || params.moduleRelevanceProbability >= 0.65));

  if (strongRelevance) {
    return {
      outcome: 'relevant',
      confidenceLabel:
        (params.moduleRelevanceProbability ?? 0.8) >= 0.8 &&
        (params.categoryProbability ?? 0.8) >= 0.75
          ? 'high'
          : 'moderate',
      needsReview: false,
    };
  }

  return {
    outcome: 'uncertain',
    confidenceLabel: 'low',
    needsReview: true,
  };
}

export function buildStudentClassificationExplanation(params: {
  outcome: ClassificationOutcome;
  docCategory: JevDocCategory;
  moduleName: string | null;
  currentSection: DocumentSection;
  source: 'jev' | 'local_heuristic';
}): string {
  const targetName = params.moduleName ? `"${params.moduleName}"` : 'this module';
  const sourceNote =
    params.source === 'local_heuristic'
      ? ' (checked locally because OpenRouter Jev is not configured)'
      : '';

  if (params.outcome === 'insufficient_content') {
    return `Too little readable text was extracted to verify this file reliably${sourceNote}. You can open it to inspect, keep it, or upload a clearer copy.`;
  }
  if (params.outcome === 'possible_mismatch') {
    return `This document appears to cover a different topic than ${targetName}${sourceNote}. Please review it before keeping, moving it to another module, or deleting it.`;
  }
  if (params.outcome === 'uncertain') {
    return `There wasn't enough clear evidence to confirm automatically whether this belongs in ${targetName}${sourceNote}. That does not mean it is wrong — click Keep if it is in the right place.`;
  }

  const suggested = mapCategoryToSuggestedSection(params.docCategory);
  if (suggested && suggested !== params.currentSection) {
    const label = suggested === 'lessons' ? 'Lessons' : 'Exercises';
    return `Looks relevant to ${targetName}, though its structure looks closer to ${label}${sourceNote}.`;
  }
  if (params.docCategory === 'mixed') {
    return `Relevant to ${targetName} and contains both lesson material and practice exercises${sourceNote}.`;
  }
  return `Matches ${targetName} and looks ready for study${sourceNote}.`;
}

export function buildLocalFallbackClassification(params: {
  filename: string;
  textSample: string;
  docType: DocumentType;
  moduleName: string | null;
  moduleCode?: string;
  moduleDescription?: string;
  currentSection: DocumentSection;
  cacheKey: string;
}): DocumentAiClassification {
  const signals = computeLocalModuleSignals({
    filename: params.filename,
    textSample: params.textSample,
    moduleName: params.moduleName || '',
    moduleCode: params.moduleCode,
    moduleDescription: params.moduleDescription,
  });

  const docCategory = mapDocTypeToJevCategory(params.docType);
  const contentSufficient = signals.wordCount >= 25;
  const hasModule = Boolean(params.moduleName && params.moduleName.trim().length > 0);

  const likelyIrrelevant =
    hasModule &&
    signals.wordCount >= 80 &&
    !signals.filenameMatchedModule &&
    signals.keywordOverlap === 0;

  const moduleRelevance = hasModule ? !likelyIrrelevant : null;
  const outcome: ClassificationOutcome = !contentSufficient
    ? 'insufficient_content'
    : likelyIrrelevant
      ? 'uncertain' // Local check stays cautious — never asserts hard mismatch without Jev
      : signals.filenameMatchedModule || signals.keywordOverlap >= 0.3
        ? 'relevant'
        : 'uncertain';

  const suggestedSection = mapCategoryToSuggestedSection(docCategory);
  const needsReview =
    outcome !== 'relevant' || Boolean(suggestedSection && suggestedSection !== params.currentSection);

  return {
    moduleRelevance,
    moduleRelevanceProbability: null,
    docCategory,
    categoryProbabilities: {},
    contentSufficient,
    contentSufficiencyProbability: null,
    outcome,
    confidenceLabel: 'low',
    explanation: buildStudentClassificationExplanation({
      outcome,
      docCategory,
      moduleName: params.moduleName,
      currentSection: params.currentSection,
      source: 'local_heuristic',
    }),
    suggestedSection,
    needsReview,
    source: 'local_heuristic',
    model: null,
    cacheKey: params.cacheKey,
    classifiedAt: new Date().toISOString(),
    cacheHit: false,
    costUsd: null,
    localSignals: signals,
  };
}
