import { AI_CONFIG, getOpenRouterKey, hasOpenRouterKey, logAiUsage } from './aiConfig.ts';
import type { DocumentAiClassification, DocumentSection, JevDocCategory } from '../db/schema.ts';
import type { DocumentType } from '../utils/classify.ts';
import type { RawPageContent } from '../utils/rag.ts';
import {
  CLASSIFICATION_POLICY_VERSION,
  buildClassificationCacheKey,
  buildLocalFallbackClassification,
  buildStructuredDocumentSample,
  buildStudentClassificationExplanation,
  computeLocalModuleSignals,
  deriveConservativeOutcome,
  isClassificationOutdated,
  mapCategoryToSuggestedSection,
  parseJevDecisionsResponse,
  shouldSuggestSectionChange,
} from '../utils/jevDecision.ts';

async function callOpenRouterDecisionsWithRetry(
  body: Record<string, unknown>,
  apiKey: string,
): Promise<unknown> {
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

      return await response.json();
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
 * Verifies document relevance (Dimension A) independently from academic category
 * (Dimension B: lesson vs exercise vs mixed vs other vs unclear) using OpenRouter
 * Jev 1.16 Decisions API (`POST /api/v1/decisions`).
 *
 * Uses policy-versioned caching so stale v1 results (which ignored `answers` or
 * conflated category uncertainty with module mismatch) are never silently reused.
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
    policyVersion: CLASSIFICATION_POLICY_VERSION,
  });

  // Return cached result ONLY when content hash + module context + model + policy version match
  if (
    !params.forceRefresh &&
    params.cachedClassification &&
    !isClassificationOutdated(params.cachedClassification) &&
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
      ? buildStructuredDocumentSample(params.pages, 4800)
      : buildStructuredDocumentSample([{ pageNumber: 1, text: params.textSample }], 4800);

  // Full-document local evidence (accent-insensitive, includes title, headings, filename)
  const localSignals = computeLocalModuleSignals({
    filename: params.filename,
    displayTitle: params.displayTitle,
    textSample: params.textSample,
    moduleName: params.moduleName || '',
    moduleCode: params.moduleCode,
    moduleDescription: params.moduleDescription,
  });

  // Short-circuit unreadable/near-empty documents to avoid unnecessary API calls
  if (localSignals.wordCount < 20) {
    return buildLocalFallbackClassification({
      filename: params.filename,
      displayTitle: params.displayTitle,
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
      displayTitle: params.displayTitle,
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
    `Full-document keyword overlap with module (accent-normalized): ${localSignals.keywordOverlap}`,
    localSignals.matchedTerms?.length
      ? `Matched module terms found: ${localSignals.matchedTerms.join(', ')}`
      : '',
    localSignals.headingsSample?.length
      ? `Extracted document headings: ${localSignals.headingsSample.join(' | ')}`
      : '',
    `Filename matches module name/code: ${localSignals.filenameMatchedModule ? 'yes' : 'no'}`,
    `Multi-page structured document excerpt (headings and page markers preserved):\n${structuredSample}`,
  ]
    .filter(Boolean)
    .join('\n');

  const questions: Record<string, unknown> = {
    document_category: {
      type: 'choice',
      instructions: 'Classify the academic role of this university document independently of which module it belongs to.',
      criteria: {
        lesson: 'Lecture slides, course notes, textbook chapter, theory explanation, definitions, or summary sheet (e.g., Cours1.pdf, Chapter 1).',
        exercise: 'Problem set, practical lab (TP/TD), worksheet, quiz, past exam, or worked solution/correction.',
        mixed: 'Contains both substantial lesson theory and multiple practice exercises/problems in the same file.',
        other: 'Administrative syllabus, timetable, cover page, bibliography, or unrelated material.',
        unclear: 'Too fragmented, garbled, or ambiguous to determine whether it is a lesson or an exercise.',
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
      instructions: `Does this document belong to or support the university module "${params.moduleName}"? Judge ONLY topical relevance (ignore generic filenames like "chafai 2.pptx" or "Cours1.pdf", and ignore whether the document is a lesson vs an exercise). Accept French/English variants and accented/unaccented names.`,
      criteria: {
        true: 'The document headings, concepts, vocabulary, or exercises belong to or support the specified module (including French/English translations).',
        false: 'Clear, direct contradictory evidence that this document belongs to a completely unrelated academic discipline.',
      },
    };
  }

  try {
    const apiKey = getOpenRouterKey();
    const rawResponse = await callOpenRouterDecisionsWithRetry({ model, state, questions }, apiKey);
    const parsed = parseJevDecisionsResponse(rawResponse);

    const validCategories: JevDocCategory[] = ['lesson', 'exercise', 'mixed', 'other', 'unclear'];
    const rawCat = parsed.docCategory?.answer;
    const docCategory: JevDocCategory =
      rawCat && validCategories.includes(rawCat as JevDocCategory)
        ? (rawCat as JevDocCategory)
        : 'unclear';
    const categoryProbabilities = parsed.docCategory?.probabilities || {};
    const categoryProb =
      typeof categoryProbabilities[docCategory] === 'number'
        ? categoryProbabilities[docCategory]
        : parsed.docCategory?.confidence ?? null;

    const contentSufficient: boolean | null = parsed.contentSufficient
      ? parsed.contentSufficient.answer
      : null;
    const contentSufficiencyProbability = parsed.contentSufficient?.probability ?? null;
    const moduleRelevance: boolean | null =
      params.moduleName && parsed.moduleRelevance ? parsed.moduleRelevance.answer : null;
    const moduleRelevanceProbability =
      params.moduleName && parsed.moduleRelevance ? parsed.moduleRelevance.probability : null;

    const { outcome, confidenceLabel, needsReview } = deriveConservativeOutcome({
      wordCount: localSignals.wordCount,
      hasModule: Boolean(params.moduleName),
      moduleRelevance,
      moduleRelevanceProbability,
      contentSufficient,
      contentSufficiencyProbability,
      docCategory,
      categoryProbability: categoryProb,
      localSignals,
    });

    // When docCategory === 'unclear' or category probability is low, NEVER raise a section-mismatch warning.
    const suggestedSection = mapCategoryToSuggestedSection(docCategory);
    const sectionMismatch = shouldSuggestSectionChange({
      outcome,
      docCategory,
      categoryProbability: categoryProb,
      currentSection: params.currentSection,
    });

    // Sanitized diagnostic record: NEVER logs API keys or private document contents.
    console.info('[Jev] decision response', {
      envelopeKey: parsed.envelopeKey,
      requestId: parsed.requestId,
      model: parsed.model || model,
      topLevelKeys: parsed.topLevelKeys,
      answerTypes: parsed.answerTypes,
      moduleRelevance,
      moduleRelevanceProbability,
      docCategory,
      categoryProbability: categoryProb,
      contentSufficient,
      contentSufficiencyProbability,
      outcome,
      sectionMismatch,
      unexpectedFields: parsed.unexpectedFields,
    });

    await logAiUsage({
      userId: params.userId,
      service: 'openrouter_jev',
      model: parsed.model || model,
      promptTokens: parsed.promptTokens,
      completionTokens: parsed.completionTokens,
      costUsd: parsed.costUsd,
      cacheHit: false,
    });

    if (parsed.unexpectedFields.length > 0) {
      console.warn(
        `OpenRouter Jev response diagnostics for "${params.filename}" (envelope=${parsed.envelopeKey}):`,
        parsed.unexpectedFields.join(', '),
      );
    }

    return {
      moduleRelevance,
      moduleRelevanceProbability,
      docCategory,
      categoryProbabilities,
      contentSufficient: contentSufficient ?? localSignals.wordCount >= 25,
      contentSufficiencyProbability,
      outcome,
      confidenceLabel,
      explanation: buildStudentClassificationExplanation({
        outcome,
        docCategory,
        categoryProbability: categoryProb,
        moduleName: params.moduleName,
        currentSection: params.currentSection,
        source: 'jev',
      }),
      suggestedSection: sectionMismatch || docCategory !== 'unclear' ? suggestedSection : null,
      needsReview: needsReview || sectionMismatch,
      source: 'jev',
      model: parsed.model || model,
      policyVersion: CLASSIFICATION_POLICY_VERSION,
      cacheKey,
      classifiedAt: new Date().toISOString(),
      cacheHit: false,
      costUsd: parsed.costUsd,
      localSignals,
      diagnostics: {
        envelopeKey: parsed.envelopeKey,
        requestId: parsed.requestId,
        topLevelKeys: parsed.topLevelKeys,
        answerTypes: parsed.answerTypes,
        unexpectedFields: parsed.unexpectedFields,
      },
    };
  } catch (err) {
    console.warn(
      'OpenRouter Jev 1.16 verification failed; falling back to local heuristic:',
      err instanceof Error ? err.message : err,
    );
    return buildLocalFallbackClassification({
      filename: params.filename,
      displayTitle: params.displayTitle,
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
