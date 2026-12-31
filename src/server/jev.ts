import { AI_CONFIG, getOpenRouterKey, hasOpenRouterKey, logAiUsage } from './aiConfig.ts';
import type { DocumentAiClassification, DocumentSection, JevDocCategory } from '../db/schema.ts';
import type { DocumentType } from '../utils/classify.ts';
import type { RawPageContent } from '../utils/rag.ts';
import {
  buildClassificationCacheKey,
  buildLocalFallbackClassification,
  buildStructuredDocumentSample,
  buildStudentClassificationExplanation,
  computeLocalModuleSignals,
  deriveConservativeOutcome,
  mapCategoryToSuggestedSection,
} from '../utils/jevDecision.ts';

interface JevNoulResult {
  type: 'noul';
  answer: boolean;
  probability: number;
  confidence?: number;
}

interface JevChoiceResult {
  type: 'choice';
  answer: string;
  probabilities?: Record<string, number>;
  confidence?: number;
}

interface JevDecisionResponse {
  id?: string;
  model?: string;
  object?: string;
  results?: {
    module_relevance?: JevNoulResult;
    document_category?: JevChoiceResult;
    content_sufficient?: JevNoulResult;
  };
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    cost?: number;
  };
}

async function callOpenRouterDecisionsWithRetry(
  body: Record<string, unknown>,
  apiKey: string,
): Promise<JevDecisionResponse> {
  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= AI_CONFIG.jevMaxRetries; attempt++) {
    try {
      const response = await fetch(AI_CONFIG.openRouterBaseUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(AI_CONFIG.jevTimeoutMs),
      });

      if (response.status === 429 || response.status >= 500) {
        lastError = new Error(`OpenRouter Jev returned HTTP ${response.status}`);
        if (attempt < AI_CONFIG.jevMaxRetries) {
          await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
          continue;
        }
        throw lastError;
      }

      if (!response.ok) {
        const errText = await response.text().catch(() => '');
        throw new Error(`OpenRouter Jev request failed (HTTP ${response.status}): ${errText.slice(0, 200)}`);
      }

      return (await response.json()) as JevDecisionResponse;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (attempt >= AI_CONFIG.jevMaxRetries) {
        throw lastError;
      }
      await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
    }
  }

  throw lastError || new Error('OpenRouter Jev request failed');
}

/**
 * Verifies document relevance, category (lesson vs exercise vs mixed vs other vs unclear),
 * and content sufficiency using OpenRouter Jev 1.16 Decisions API (`POST /api/v1/decisions`).
 * Samples across multiple pages preserving page numbers and headings.
 * Keeps content-hash + module-context caching unless `forceRefresh` is explicitly requested.
 */
export async function classifyDocumentWithJev(params: {
  userId: number;
  filename: string;
  displayTitle?: string;
  textSample: string;
  pages?: RawPageContent[];
  contentHash: string;
  localDocType: DocumentType;
  moduleId: number | null;
  moduleName: string | null;
  moduleCode?: string;
  moduleDescription?: string;
  currentSection: DocumentSection;
  cachedClassification?: DocumentAiClassification | null;
  forceRefresh?: boolean;
}): Promise<DocumentAiClassification> {
  const model = AI_CONFIG.openRouterJevModel;
  const cacheKey = buildClassificationCacheKey({
    contentHash: params.contentHash,
    subjectId: params.moduleId,
    subjectName: params.moduleName || '',
    subjectDescription: params.moduleDescription || '',
    model,
  });

  // Return cached result when content hash + module context + model match (unless user clicked Re-check)
  if (
    !params.forceRefresh &&
    params.cachedClassification &&
    params.cachedClassification.cacheKey === cacheKey
  ) {
    await logAiUsage({
      userId: params.userId,
      service: 'openrouter_jev',
      model: params.cachedClassification.model || model,
      promptTokens: 0,
      completionTokens: 0,
      costUsd: 0,
      cacheHit: true,
    });
    return { ...params.cachedClassification, cacheHit: true };
  }

  const structuredSample =
    params.pages && params.pages.length > 0
      ? buildStructuredDocumentSample(params.pages, 4200)
      : buildStructuredDocumentSample([{ pageNumber: 1, text: params.textSample }], 4200);

  const localSignals = computeLocalModuleSignals({
    filename: params.filename,
    textSample: `${params.displayTitle || ''} ${params.textSample}`,
    moduleName: params.moduleName || '',
    moduleCode: params.moduleCode,
    moduleDescription: params.moduleDescription,
  });

  // Short-circuit unreadable/near-empty documents to avoid unnecessary API calls
  if (localSignals.wordCount < 20) {
    return buildLocalFallbackClassification({
      filename: params.filename,
      textSample: params.textSample,
      docType: params.localDocType,
      moduleName: params.moduleName,
      moduleCode: params.moduleCode,
      moduleDescription: params.moduleDescription,
      currentSection: params.currentSection,
      cacheKey,
    });
  }

  if (!hasOpenRouterKey()) {
    return buildLocalFallbackClassification({
      filename: params.filename,
      textSample: params.textSample,
      docType: params.localDocType,
      moduleName: params.moduleName,
      moduleCode: params.moduleCode,
      moduleDescription: params.moduleDescription,
      currentSection: params.currentSection,
      cacheKey,
    });
  }

  const state = [
    `University module: ${params.moduleName || 'Not yet assigned'}${params.moduleCode ? ` (${params.moduleCode})` : ''}`,
    params.moduleDescription ? `Module description: ${params.moduleDescription.slice(0, 260)}` : '',
    `Filename: ${params.filename}`,
    params.displayTitle ? `Document title: ${params.displayTitle}` : '',
    `Current section chosen by student: ${params.currentSection}`,
    `Total word count: ${localSignals.wordCount}`,
    `Keyword overlap score (title + sampled content vs module): ${localSignals.keywordOverlap}`,
    `Filename matches module name/code: ${localSignals.filenameMatchedModule ? 'yes' : 'no'}`,
    `Multi-page structured document excerpt (headings and page markers preserved):\n${structuredSample}`,
  ]
    .filter(Boolean)
    .join('\n');

  const questions: Record<string, unknown> = {
    document_category: {
      type: 'choice',
      instructions: 'Classify the academic role of this university document based on headings, structure, and content across the sampled pages.',
      criteria: {
        lesson: 'Lecture slides, course notes, textbook chapter, theory explanation, definitions, or summary sheet (e.g., Cours1.pdf, Chapter 1).',
        exercise: 'Problem set, practical lab (TP/TD), worksheet, quiz, past exam, or worked solution/correction.',
        mixed: 'Contains both substantial lesson theory and multiple practice exercises/problems in the same file.',
        other: 'Administrative syllabus, timetable, cover page, bibliography, or unrelated material.',
        unclear: 'Too fragmented, garbled, or ambiguous to classify reliably.',
      },
    },
    content_sufficient: {
      type: 'noul',
      instructions: 'Does this document contain enough readable, coherent academic text to be studied with an AI tutor?',
      criteria: {
        true: 'Readable academic content with clear sentences, headings, formulas, or exercises suitable for studying.',
        false: 'Mostly empty, corrupted OCR, unreadable symbols, or too little substance to teach from.',
      },
    },
  };

  if (params.moduleName) {
    questions.module_relevance = {
      type: 'noul',
      instructions: `Does this document plausibly belong to or support the university module "${params.moduleName}"? Treat generic filenames (like Cours1.pdf) or broad introductory theory as plausible unless the content clearly belongs to a completely different academic discipline.`,
      criteria: {
        true: 'The document topics, terminology, concepts, or exercises match or reasonably support the specified module (including French/English translations of the subject name).',
        false: 'Clear, direct contradictory evidence that this document belongs to an unrelated academic discipline (for example, organic chemistry notes inside a Java programming module).',
      },
    };
  }

  try {
    const apiKey = getOpenRouterKey();
    const res = await callOpenRouterDecisionsWithRetry({ model, state, questions }, apiKey);

    const rel = res.results?.module_relevance;
    const cat = res.results?.document_category;
    const suf = res.results?.content_sufficient;

    const validCategories: JevDocCategory[] = ['lesson', 'exercise', 'mixed', 'other', 'unclear'];
    const docCategory: JevDocCategory =
      cat && validCategories.includes(cat.answer as JevDocCategory)
        ? (cat.answer as JevDocCategory)
        : 'unclear';
    const categoryProbabilities = cat?.probabilities || {};
    const categoryProb =
      typeof categoryProbabilities[docCategory] === 'number'
        ? categoryProbabilities[docCategory]
        : typeof cat?.confidence === 'number'
          ? cat.confidence
          : null;

    const contentSufficient = suf ? Boolean(suf.answer) : localSignals.wordCount >= 25;
    const contentSufficiencyProbability = suf && typeof suf.probability === 'number' ? suf.probability : null;
    const moduleRelevance = params.moduleName && rel ? Boolean(rel.answer) : null;
    const moduleRelevanceProbability =
      params.moduleName && rel && typeof rel.probability === 'number' ? rel.probability : null;

    const { outcome, confidenceLabel, needsReview } = deriveConservativeOutcome({
      wordCount: localSignals.wordCount,
      hasModule: Boolean(params.moduleName),
      moduleRelevance,
      moduleRelevanceProbability,
      contentSufficient,
      contentSufficiencyProbability,
      docCategory,
      categoryProbability: categoryProb,
    });

    const suggestedSection = mapCategoryToSuggestedSection(docCategory);
    const sectionMismatch = Boolean(suggestedSection && suggestedSection !== params.currentSection);
    const costUsd = typeof res.usage?.cost === 'number' ? res.usage.cost : null;

    await logAiUsage({
      userId: params.userId,
      service: 'openrouter_jev',
      model: res.model || model,
      promptTokens: res.usage?.prompt_tokens ?? 0,
      completionTokens: res.usage?.completion_tokens ?? 0,
      costUsd,
      cacheHit: false,
    });

    return {
      moduleRelevance,
      moduleRelevanceProbability,
      docCategory,
      categoryProbabilities,
      contentSufficient,
      contentSufficiencyProbability,
      outcome,
      confidenceLabel,
      explanation: buildStudentClassificationExplanation({
        outcome,
        docCategory,
        moduleName: params.moduleName,
        currentSection: params.currentSection,
        source: 'jev',
      }),
      suggestedSection,
      needsReview: needsReview || sectionMismatch,
      source: 'jev',
      model: res.model || model,
      cacheKey,
      classifiedAt: new Date().toISOString(),
      cacheHit: false,
      costUsd,
      localSignals,
    };
  } catch (err) {
    console.warn(
      'OpenRouter Jev 1.16 verification failed; falling back to local heuristic:',
      err instanceof Error ? err.message : err,
    );
    return buildLocalFallbackClassification({
      filename: params.filename,
      textSample: params.textSample,
      docType: params.localDocType,
      moduleName: params.moduleName,
      moduleCode: params.moduleCode,
      moduleDescription: params.moduleDescription,
      currentSection: params.currentSection,
      cacheKey,
    });
  }
}
