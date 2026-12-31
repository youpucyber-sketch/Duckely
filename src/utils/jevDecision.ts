import crypto from 'crypto';
import type {
  ClassificationOutcome,
  DocumentAiClassification,
  DocumentSection,
  JevDocCategory,
} from '../db/schema.ts';
import type { DocumentType } from './classify.ts';

export interface LocalDocumentSignals {
  keywordOverlap: number; // 0..1
  wordCount: number;
  filenameMatchedModule: boolean;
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

export function computeLocalModuleSignals(params: {
  filename: string;
  textSample: string;
  moduleName: string;
  moduleCode?: string;
  moduleDescription?: string;
}): LocalDocumentSignals {
  const words = params.textSample.trim().split(/\s+/).filter(Boolean);
  const wordCount = words.length;

  const moduleTokens = new Set([
    ...tokenizeSimple(params.moduleName),
    ...tokenizeSimple(params.moduleCode || ''),
    ...tokenizeSimple(params.moduleDescription || ''),
  ]);
  const docTokens = new Set([
    ...tokenizeSimple(params.filename),
    ...tokenizeSimple(params.textSample.slice(0, 4000)),
  ]);

  if (moduleTokens.size === 0) {
    return { keywordOverlap: 0, wordCount, filenameMatchedModule: false };
  }

  let matched = 0;
  for (const tok of moduleTokens) {
    if (docTokens.has(tok)) matched += 1;
  }

  const filenameLower = params.filename.toLowerCase();
  const codeHit = Boolean(
    params.moduleCode &&
      params.moduleCode.trim().length >= 3 &&
      filenameLower.includes(params.moduleCode.toLowerCase().replace(/[^a-z0-9]/g, '')),
  );
  const nameTokens = tokenizeSimple(params.moduleName);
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
  // Too short / unreadable content always flagged first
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

  // Only flag possible mismatch conservatively when probability strongly indicates irrelevance
  if (params.hasModule && params.moduleRelevance === false) {
    const p = params.moduleRelevanceProbability ?? 0.5;
    if (p <= 0.32 || p >= 0.72) {
      return {
        outcome: 'possible_mismatch',
        confidenceLabel: p <= 0.2 || p >= 0.8 ? 'high' : 'moderate',
        needsReview: true,
      };
    }
    return {
      outcome: 'uncertain',
      confidenceLabel: 'low',
      needsReview: true,
    };
  }

  if (
    params.docCategory === 'unclear' ||
    (params.categoryProbability !== null && params.categoryProbability < 0.55)
  ) {
    return {
      outcome: 'uncertain',
      confidenceLabel: 'low',
      needsReview: true,
    };
  }

  const strongRelevance =
    !params.hasModule ||
    (params.moduleRelevance === true &&
      (params.moduleRelevanceProbability === null || params.moduleRelevanceProbability >= 0.68));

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
    return `This document may not belong to ${targetName}${sourceNote}. Please review it before keeping, moving it to another module, or deleting it.`;
  }
  if (params.outcome === 'uncertain') {
    return `Duckely could not confirm with high confidence where this file fits in ${targetName}${sourceNote}. Verify its module and section below.`;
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

  // Conservative local-only relevance signal: only flag mismatch when we have zero overlap
  // AND enough text AND a meaningful module name (never invent high confidence locally).
  const likelyIrrelevant =
    hasModule &&
    signals.wordCount >= 80 &&
    !signals.filenameMatchedModule &&
    signals.keywordOverlap === 0 &&
    params.moduleName!.trim().split(/\s+/).length >= 1;

  const moduleRelevance = hasModule ? !likelyIrrelevant : null;
  const outcome: ClassificationOutcome = !contentSufficient
    ? 'insufficient_content'
    : likelyIrrelevant
      ? 'uncertain' // Local check stays cautious — never asserts hard mismatch without Jev
      : signals.filenameMatchedModule || signals.keywordOverlap >= 0.35
        ? 'relevant'
        : 'uncertain';

  const suggestedSection = mapCategoryToSuggestedSection(docCategory);
  const needsReview = outcome !== 'relevant' || Boolean(suggestedSection && suggestedSection !== params.currentSection);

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
