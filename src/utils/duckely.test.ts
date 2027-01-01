import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CLASSIFICATION_POLICY_VERSION,
  JEV_THRESHOLDS,
  buildClassificationCacheKey,
  buildLocalFallbackClassification,
  buildStructuredDocumentSample,
  buildStudentClassificationExplanation,
  computeLocalModuleSignals,
  deriveConservativeOutcome,
  isClassificationOutdated,
  normalizeAcademicText,
  parseJevDecisionsResponse,
  shouldSuggestSectionChange,
} from './jevDecision.ts';
import {
  classifyMoodleError,
  declaredLevelToInitialDifficulty,
  formatSessionLabel,
  mergeUniqueStrings,
  shouldRolloverSession,
  shouldTriggerMemorySummary,
  validatePublicMoodleUrl,
} from './memoryLogic.ts';
import {
  DEFAULT_GEMINI_LIGHT_MODEL,
  DEFAULT_GEMINI_TUTOR_MODEL,
  formatAiOperationError,
  normalizeGeminiModel,
} from './aiModels.ts';
import { validateAndNormalizeTimetableOutput } from './timetable.ts';
import {
  formatDocCategoryLabel,
  isClientClassificationOutdated,
  shouldShowDocumentWarning,
} from './documentReview.ts';
import {
  computeRoadmapProgress,
  determineInitialObjectiveMode,
  inferObjectiveKind,
  makeMilestoneStableKey,
  pickNextRoadmapMilestone,
  resolveAllowedMilestoneTransition,
  validatePedagogicalAction,
} from './roadmap.ts';

test('computeLocalModuleSignals detects matching module terms and filename codes', () => {
  const signals = computeLocalModuleSignals({
    filename: 'CS204_Chapter3_Normalization.pdf',
    textSample:
      'Relational databases rely on functional dependencies and Second Normal Form (2NF) to reduce redundancy and update anomalies across tables. '.repeat(3),
    moduleName: 'Relational Databases',
    moduleCode: 'CS-204',
    moduleDescription: 'Normalization and SQL joins',
  });
  assert.equal(signals.filenameMatchedModule, true);
  assert.ok(signals.keywordOverlap >= 0.5, `Expected overlap >= 0.5, got ${signals.keywordOverlap}`);
  assert.ok(signals.wordCount > 40);
});

test('deriveConservativeOutcome flags short unreadable text as insufficient_content', () => {
  const result = deriveConservativeOutcome({
    wordCount: 8,
    hasModule: true,
    moduleRelevance: true,
    moduleRelevanceProbability: 0.9,
    contentSufficient: false,
    contentSufficiencyProbability: 0.88,
    docCategory: 'unclear',
    categoryProbability: 0.3,
  });
  assert.equal(result.outcome, 'insufficient_content');
  assert.equal(result.needsReview, true);
});

test('deriveConservativeOutcome only flags possible_mismatch conservatively', () => {
  const strongMismatch = deriveConservativeOutcome({
    wordCount: 250,
    hasModule: true,
    moduleRelevance: false,
    moduleRelevanceProbability: 0.14,
    contentSufficient: true,
    contentSufficiencyProbability: 0.95,
    docCategory: 'lesson',
    categoryProbability: 0.86,
  });
  assert.equal(strongMismatch.outcome, 'possible_mismatch');
  assert.equal(strongMismatch.needsReview, true);

  const borderline = deriveConservativeOutcome({
    wordCount: 250,
    hasModule: true,
    moduleRelevance: false,
    moduleRelevanceProbability: 0.48,
    contentSufficient: true,
    contentSufficiencyProbability: 0.9,
    docCategory: 'lesson',
    categoryProbability: 0.72,
  });
  assert.equal(borderline.outcome, 'uncertain');
  assert.equal(borderline.needsReview, true);
});

test('buildClassificationCacheKey changes when module context changes', () => {
  const keyA = buildClassificationCacheKey({
    contentHash: 'abc123',
    subjectId: 1,
    subjectName: 'Linear Algebra',
    subjectDescription: 'Eigenvalues',
    model: 'typesafe/jev-1.16',
  });
  const keyB = buildClassificationCacheKey({
    contentHash: 'abc123',
    subjectId: 2,
    subjectName: 'Microeconomics',
    subjectDescription: 'Supply and demand',
    model: 'typesafe/jev-1.16',
  });
  assert.notEqual(keyA, keyB);
});

test('buildLocalFallbackClassification never fabricates Jev source or probabilities', () => {
  const res = buildLocalFallbackClassification({
    filename: 'biology_notes.pdf',
    textSample: 'Mitosis and meiosis divide eukaryotic cell chromosomes through prophase metaphase anaphase and telophase. '.repeat(4),
    docType: 'course',
    moduleName: 'Organic Chemistry',
    moduleCode: 'CHEM-101',
    currentSection: 'lessons',
    cacheKey: 'k1',
  });
  assert.equal(res.source, 'local_heuristic');
  assert.equal(res.moduleRelevanceProbability, null);
  assert.ok(res.explanation.includes('OpenRouter Jev is not configured'));
});

test('buildStudentClassificationExplanation suggests switching section cleanly', () => {
  const msg = buildStudentClassificationExplanation({
    outcome: 'relevant',
    docCategory: 'exercise',
    moduleName: 'Algorithms',
    currentSection: 'lessons',
    source: 'jev',
  });
  assert.ok(msg.includes('Exercises'));
});

test('shouldTriggerMemorySummary triggers at exchange threshold or large context', () => {
  assert.equal(
    shouldTriggerMemorySummary({
      totalMessages: 8,
      unsummarizedMessages: 8,
      unsummarizedChars: 2000,
      exchangeThreshold: 10,
      charThreshold: 12000,
    }),
    false,
  );
  assert.equal(
    shouldTriggerMemorySummary({
      totalMessages: 20,
      unsummarizedMessages: 20,
      unsummarizedChars: 4000,
      exchangeThreshold: 10,
      charThreshold: 12000,
    }),
    true,
  );
  assert.equal(
    shouldTriggerMemorySummary({
      totalMessages: 8,
      unsummarizedMessages: 8,
      unsummarizedChars: 13500,
      exchangeThreshold: 10,
      charThreshold: 12000,
    }),
    true,
  );
});

test('mergeUniqueStrings deduplicates case-insensitively and preserves order', () => {
  const merged = mergeUniqueStrings(['2NF', 'Primary keys'], ['2nf', '3NF', 'Transitive dependencies'], 3);
  assert.deepEqual(merged, ['2nf', '3NF', 'Transitive dependencies']);
});

test('classifyMoodleError and validatePublicMoodleUrl behave safely', () => {
  assert.equal(classifyMoodleError('Invalid token - token expired', 'invalidtoken'), 'expired_token');
  assert.equal(classifyMoodleError('Access control exception', 'accessexception'), 'permission_denied');
  assert.equal(classifyMoodleError('Request timed out'), 'unreachable');
  assert.throws(() => validatePublicMoodleUrl('http://moodle.example.edu'));
  assert.throws(() => validatePublicMoodleUrl('https://localhost/moodle'));
  assert.equal(validatePublicMoodleUrl('https://moodle.university.edu/').hostname, 'moodle.university.edu');
});

test('normalizeGeminiModel strips models/ prefix and replaces retired gemini-2.5-flash-lite', () => {
  const retired = normalizeGeminiModel('models/gemini-2.5-flash-lite', DEFAULT_GEMINI_LIGHT_MODEL);
  assert.equal(retired.model, DEFAULT_GEMINI_LIGHT_MODEL);
  assert.equal(retired.strippedPrefix, true);
  assert.equal(retired.replacedRetired, true);

  const prefixedValid = normalizeGeminiModel('models/gemini-3.8-flash', DEFAULT_GEMINI_TUTOR_MODEL);
  assert.equal(prefixedValid.model, 'gemini-3.8-flash');
  assert.equal(prefixedValid.strippedPrefix, true);
  assert.equal(prefixedValid.replacedRetired, false);

  const empty = normalizeGeminiModel('', DEFAULT_GEMINI_TUTOR_MODEL);
  assert.equal(empty.model, DEFAULT_GEMINI_TUTOR_MODEL);
});

test('formatAiOperationError classifies errors clearly without leaking secrets', () => {
  const msg404 = formatAiOperationError('Timetable extraction', new Error('404 NOT_FOUND AIzaSySecretKey1234567890'));
  assert.ok(msg404.includes('unavailable'));
  assert.ok(!msg404.includes('AIza'));

  const msg429 = formatAiOperationError('Tutor response', new Error('429 RESOURCE_EXHAUSTED'));
  assert.ok(msg429.includes('rate limit') || msg429.includes('quota'));

  const msg401 = formatAiOperationError('Summary', new Error('401 API_KEY_INVALID sk-or-secret999999'));
  assert.ok(msg401.includes('GEMINI_API_KEY'));
  assert.ok(!msg401.includes('sk-or-'));
});

test('validateAndNormalizeTimetableOutput separates categories from real modules and excludes schedule metadata', () => {
  const res = validateAndNormalizeTimetableOutput(
    [
      { kind: 'module', name: 'Foreign Languages', confidence: 0.92 },
      { kind: 'module', name: 'French', parentCategory: 'Foreign Languages', confidence: 0.95 },
      { kind: 'module', name: 'English', parentCategory: 'Foreign Languages', confidence: 0.94 },
      { kind: 'module', name: 'Python Programming', code: 'CS101', confidence: 0.96, evidence: 'Mon 08:30 Python Programming' },
      { kind: 'module', name: 'Python Programming', code: 'CS101', confidence: 0.91 },
      { kind: 'module', name: 'Algorithms', confidence: 0.89 },
      { kind: 'schedule_metadata', name: 'Room B204', confidence: 0.9 },
      { kind: 'module', name: 'Prof. Martin', confidence: 0.8 },
      { kind: 'module', name: '08:30 - 10:00', confidence: 0.7 },
      { kind: 'uncertain_item', name: 'Workshop X', confidence: 0.52 },
    ],
    ['Sciences'],
    ['Algorithms'],
  );

  const names = res.modules.map((m) => m.name);
  assert.ok(!names.includes('Foreign Languages'), 'Category heading must not be returned as a module');
  assert.ok(res.categories.includes('Foreign Languages'));
  assert.ok(names.includes('French'));
  assert.ok(names.includes('English'));
  assert.equal(names.filter((n) => n === 'Python Programming').length, 1, 'Duplicate slots must merge');
  assert.ok(!names.includes('Room B204'));
  assert.ok(!names.includes('Prof. Martin'));
  assert.ok(!names.includes('08:30 - 10:00'));

  const algo = res.modules.find((m) => m.name === 'Algorithms');
  assert.equal(algo?.alreadyExists, true);
  assert.equal(algo?.preselected, false);

  const uncertain = res.modules.find((m) => m.name === 'Workshop X');
  assert.equal(uncertain?.needsReview, true);
  assert.equal(uncertain?.preselected, false);

  const python = res.modules.find((m) => m.name === 'Python Programming');
  assert.equal(python?.preselected, true);
});

test('shouldShowDocumentWarning hides warnings permanently for accepted or moved documents', () => {
  assert.equal(
    shouldShowDocumentWarning({
      reviewState: 'accepted',
      classificationNeedsReview: false,
      aiClassification: { outcome: 'uncertain' } as never,
    }),
    false,
  );
  assert.equal(
    shouldShowDocumentWarning({
      reviewState: 'moved',
      classificationNeedsReview: false,
      aiClassification: { outcome: 'possible_mismatch' } as never,
    }),
    false,
  );
  assert.equal(
    shouldShowDocumentWarning({
      reviewState: 'pending_review',
      classificationNeedsReview: true,
      aiClassification: { outcome: 'uncertain' } as never,
    }),
    true,
  );
});

test('buildStructuredDocumentSample includes first, middle, and last pages with headers', () => {
  const pages = Array.from({ length: 6 }, (_, i) => ({
    pageNumber: i + 1,
    text: `Page ${i + 1} content discussing eigenvalues and linear transformations. `.repeat(4),
  }));
  const sample = buildStructuredDocumentSample(pages, 1200);
  assert.ok(sample.includes('[Page 1]'));
  assert.ok(sample.includes('[Page 4]'));
  assert.ok(sample.includes('[Page 6]'));
});

test('shouldRolloverSession triggers at 20 persisted messages for active sessions only', () => {
  assert.equal(shouldRolloverSession({ totalPersistedMessages: 18, messageThreshold: 20, sessionStatus: 'active' }), false);
  assert.equal(shouldRolloverSession({ totalPersistedMessages: 20, messageThreshold: 20, sessionStatus: 'active' }), true);
  assert.equal(shouldRolloverSession({ totalPersistedMessages: 22, messageThreshold: 20, sessionStatus: 'archived' }), false);
});

test('formatSessionLabel and declaredLevelToInitialDifficulty produce expected values', () => {
  assert.equal(formatSessionLabel(1), 'Session 1');
  assert.equal(formatSessionLabel(4), 'Session 4');
  assert.equal(formatSessionLabel(undefined), 'Session 1');
  assert.equal(declaredLevelToInitialDifficulty(1), 'beginner');
  assert.equal(declaredLevelToInitialDifficulty(2), 'beginner');
  assert.equal(declaredLevelToInitialDifficulty(3), 'intermediate');
  assert.equal(declaredLevelToInitialDifficulty(4), 'exam_ready');
  assert.equal(declaredLevelToInitialDifficulty(5), 'exam_ready');
});

test('parseJevDecisionsResponse parses OpenRouter v1 answers envelope and results fallback', () => {
  const fromAnswers = parseJevDecisionsResponse({
    model: 'typesafe/jev-1.16',
    answers: {
      module_relevance: { answer: 'yes', probability: 0.91 },
      document_category: { answer: 'lesson', probabilities: { lesson: 0.84, exercise: 0.1 } },
      content_sufficient: { answer: true, probability: 0.98 },
    },
  });
  assert.equal(fromAnswers.envelopeKey, 'answers');
  assert.equal(fromAnswers.moduleRelevance?.answer, true);
  assert.equal(fromAnswers.moduleRelevance?.probability, 0.91);
  assert.equal(fromAnswers.docCategory?.answer, 'lesson');
  assert.equal(fromAnswers.contentSufficient?.answer, true);

  const fromResults = parseJevDecisionsResponse({
    results: {
      module_relevance: { answer: 'no', probability: 0.12 },
      document_category: { answer: 'exercise', probability: 0.77 },
      content_sufficient: { answer: 'true', probability: 0.95 },
    },
  });
  assert.equal(fromResults.envelopeKey, 'results');
  assert.equal(fromResults.moduleRelevance?.answer, false);
  assert.equal(fromResults.docCategory?.answer, 'exercise');

  const emptyEnvelope = parseJevDecisionsResponse({ id: 'dec-123' });
  assert.equal(emptyEnvelope.envelopeKey, 'none');
  assert.equal(emptyEnvelope.moduleRelevance, null);
  assert.equal(emptyEnvelope.docCategory, null);
  assert.equal(emptyEnvelope.contentSufficient, null);
});

test('deriveConservativeOutcome keeps relevant document calm even when docCategory is unclear', () => {
  // Regression test for chafai 2.pptx in Electromagnétisme
  const result = deriveConservativeOutcome({
    wordCount: 817,
    hasModule: true,
    moduleRelevance: true,
    moduleRelevanceProbability: 0.92,
    contentSufficient: true,
    contentSufficiencyProbability: 0.96,
    docCategory: 'unclear',
    categoryProbability: 0.35,
  });
  assert.equal(result.outcome, 'relevant');
  assert.equal(result.needsReview, false);
});

test('normalizeAcademicText and computeLocalModuleSignals handle French accents and full-document text', () => {
  assert.equal(normalizeAcademicText('Électromagnétisme'), normalizeAcademicText('ELECTROMAGNETISME'));
  const padding = 'Introduction générale au cours de physique universitaire. '.repeat(250);
  const tailTopic = 'Les équations de Maxwell en électromagnétisme décrivent le champ magnétique et le flux électrique.';
  const signals = computeLocalModuleSignals({
    filename: 'chafai 2.pptx',
    displayTitle: 'chafai 2',
    textSample: `${padding}\n\n${tailTopic}`,
    moduleName: 'Electromagnétisme',
    moduleCode: '',
    moduleDescription: 'Champ électrique, magnétique, équations de Maxwell',
  });
  assert.ok(signals.keywordOverlap >= 0.5, `Expected full-document overlap >= 0.5, got ${signals.keywordOverlap}`);
  assert.equal(signals.filenameMatchedModule, false);
  assert.ok((signals.matchedTerms?.length ?? 0) > 0);
});

test('policy version marks legacy null-answer Jev records as outdated and invalidates cache key', () => {
  const legacyRecord = {
    policyVersion: undefined,
    source: 'jev',
    moduleRelevance: null,
    docCategory: 'unclear',
  } as never;
  assert.equal(isClassificationOutdated(legacyRecord), true);
  assert.equal(isClientClassificationOutdated(legacyRecord), true);

  const freshRecord = {
    policyVersion: CLASSIFICATION_POLICY_VERSION,
    source: 'jev',
    moduleRelevance: true,
    docCategory: 'lesson',
  } as never;
  assert.equal(isClassificationOutdated(freshRecord), false);
  assert.equal(isClientClassificationOutdated(freshRecord), false);
  assert.equal(formatDocCategoryLabel('unclear'), 'Unknown type');
  assert.equal(formatDocCategoryLabel('lesson'), 'Lesson');
});

test('roadmap objective mode, progress separation, and strict completion guardrails', () => {
  assert.equal(determineInitialObjectiveMode(1), 'auto_foundations');
  assert.equal(determineInitialObjectiveMode(3), 'ask_objective_existing');
  assert.equal(determineInitialObjectiveMode(5), 'ask_objective_advanced');

  // Cannot mark completed without verified evaluated student evidence
  const blockedComplete = resolveAllowedMilestoneTransition({
    currentStatus: 'in_progress',
    requestedAction: 'mark_completed',
    hasVerifiedCorrectEvidence: false,
    hasIncorrectEvidence: false,
  });
  assert.equal(blockedComplete.status, 'in_progress');

  const allowedComplete = resolveAllowedMilestoneTransition({
    currentStatus: 'in_progress',
    requestedAction: 'mark_completed',
    hasVerifiedCorrectEvidence: true,
    hasIncorrectEvidence: false,
  });
  assert.equal(allowedComplete.status, 'completed');
  assert.equal(allowedComplete.isSelfReportedFamiliar, false);

  // Self-reported familiarity never sets completed
  const familiar = resolveAllowedMilestoneTransition({
    currentStatus: 'upcoming',
    requestedAction: 'mark_already_familiar',
    hasVerifiedCorrectEvidence: false,
    hasIncorrectEvidence: false,
  });
  assert.equal(familiar.status, 'already_familiar');
  assert.equal(familiar.isSelfReportedFamiliar, true);

  // Progress separates verified completion from self-reported familiar / skipped
  const progress = computeRoadmapProgress([
    { status: 'completed' },
    { status: 'already_familiar' },
    { status: 'skipped_by_student' },
    { status: 'in_progress' },
  ]);
  assert.equal(progress.completedVerified, 1);
  assert.equal(progress.alreadyFamiliar, 1);
  assert.equal(progress.skippedByStudent, 1);
  assert.equal(progress.verifiedPercent, 25);
  assert.equal(progress.coveredPercent, 75);

  assert.equal(validatePedagogicalAction('practice'), 'practice');
  assert.equal(validatePedagogicalAction('invalid_method', 'explain'), 'explain');
  assert.equal(inferObjectiveKind('Prepare for my final exam next week'), 'exam_prep');
  assert.equal(inferObjectiveKind('Start from scratch with basics'), 'foundations');
});

test('parseJevDecisionsResponse parses OpenRouter Decisions API v1 noul and choice fields', () => {
  const high = parseJevDecisionsResponse({
    id: 'req-jev-001',
    model: 'typesafe/jev-1.16',
    answers: {
      module_relevance: { noul: 0.91 },
      document_category: {
        choice: 'lesson',
        probabilities: { lesson: 0.88, exercise: 0.06, mixed: 0.04, other: 0.02 },
        confidence: 0.89,
      },
      content_sufficient: { noul: 0.96 },
    },
  });
  assert.equal(high.envelopeKey, 'answers');
  assert.equal(high.requestId, 'req-jev-001');
  assert.deepEqual(high.topLevelKeys, ['id', 'model', 'answers']);
  assert.deepEqual(high.answerTypes, {
    module_relevance: 'noul',
    content_sufficient: 'noul',
    document_category: 'choice',
  });
  assert.equal(high.moduleRelevance?.answer, true);
  assert.equal(high.moduleRelevance?.probability, 0.91);
  assert.equal(high.docCategory?.answer, 'lesson');
  assert.equal(high.docCategory?.confidence, 0.89);
  assert.equal(high.contentSufficient?.answer, true);
  assert.equal(high.unexpectedFields.length, 0);

  const borderline = parseJevDecisionsResponse({
    answers: {
      module_relevance: { noul: 0.5 },
      document_category: { choice: 'unclear', probabilities: { unclear: 0.51 } },
      content_sufficient: { noul: 0.85 },
    },
  });
  assert.equal(borderline.moduleRelevance?.answer, null);
  assert.equal(borderline.moduleRelevance?.probability, 0.5);
  assert.equal(borderline.moduleRelevance?.answerType, 'noul');

  const low = parseJevDecisionsResponse({
    answers: {
      module_relevance: { noul: 0.12 },
      document_category: { choice: 'exercise', probabilities: { exercise: 0.82 } },
      content_sufficient: { noul: 0.18 },
    },
  });
  assert.equal(low.moduleRelevance?.answer, false);
  assert.equal(low.moduleRelevance?.probability, 0.12);
  assert.equal(low.contentSufficient?.answer, false);
  assert.equal(low.contentSufficient?.probability, 0.18);
});

test('parseJevDecisionsResponse rejects malformed answers without fabricating negative decisions', () => {
  const malformed = parseJevDecisionsResponse({
    id: 'req-bad',
    answers: {
      module_relevance: { noul: 'bad' },
      document_category: { choice: 123 },
      content_sufficient: { noul: 1.7 },
    },
  });
  assert.equal(malformed.moduleRelevance, null);
  assert.equal(malformed.docCategory, null);
  assert.equal(malformed.contentSufficient, null);
  assert.ok(malformed.unexpectedFields.includes('invalid_module_relevance'));
  assert.ok(malformed.unexpectedFields.includes('invalid_document_category'));
  assert.ok(malformed.unexpectedFields.includes('invalid_content_sufficient'));

  const missingEnvelope = parseJevDecisionsResponse('not-an-object');
  assert.equal(missingEnvelope.envelopeKey, 'none');
  assert.ok(missingEnvelope.unexpectedFields.includes('missing_answers_envelope'));
});

test('deriveConservativeOutcome fixes inverted Noul probabilities for relevance and sufficiency', () => {
  // High P(true) contradicting false must NOT become possible_mismatch
  const contradicted = deriveConservativeOutcome({
    wordCount: 300,
    hasModule: true,
    moduleRelevance: false,
    moduleRelevanceProbability: 0.88,
    contentSufficient: true,
    contentSufficiencyProbability: 0.9,
    docCategory: 'lesson',
    categoryProbability: 0.85,
  });
  assert.equal(contradicted.outcome, 'uncertain');
  assert.equal(contradicted.needsReview, true);

  // Low P(true) below mismatchMaxProb flags possible_mismatch for unrelated readable doc
  const unrelated = deriveConservativeOutcome({
    wordCount: 300,
    hasModule: true,
    moduleRelevance: false,
    moduleRelevanceProbability: 0.14,
    contentSufficient: true,
    contentSufficiencyProbability: 0.92,
    docCategory: 'lesson',
    categoryProbability: 0.82,
  });
  assert.equal(unrelated.outcome, 'possible_mismatch');
  assert.equal(unrelated.needsReview, true);

  // Low P(content_sufficient = true) indicates insufficient content
  const lowSufficiency = deriveConservativeOutcome({
    wordCount: 120,
    hasModule: true,
    moduleRelevance: true,
    moduleRelevanceProbability: 0.72,
    contentSufficient: false,
    contentSufficiencyProbability: 0.12,
    docCategory: 'unclear',
    categoryProbability: 0.25,
  });
  assert.equal(lowSufficiency.outcome, 'insufficient_content');
  assert.equal(lowSufficiency.needsReview, true);

  // High P(content_sufficient = true) stays readable and relevant
  const highSufficiency = deriveConservativeOutcome({
    wordCount: 250,
    hasModule: true,
    moduleRelevance: true,
    moduleRelevanceProbability: 0.84,
    contentSufficient: true,
    contentSufficiencyProbability: 0.9,
    docCategory: 'lesson',
    categoryProbability: 0.81,
  });
  assert.equal(highSufficiency.outcome, 'relevant');
  assert.equal(highSufficiency.needsReview, false);

  // Borderline Noul near 0.5 stays uncertain with needsReview
  const nearHalf = deriveConservativeOutcome({
    wordCount: 220,
    hasModule: true,
    moduleRelevance: null,
    moduleRelevanceProbability: 0.5,
    contentSufficient: true,
    contentSufficiencyProbability: 0.88,
    docCategory: 'lesson',
    categoryProbability: 0.7,
  });
  assert.equal(nearHalf.outcome, 'uncertain');
  assert.equal(nearHalf.needsReview, true);
});

test('bilingual FR/EN academic variations match Electromagnetism module signals', () => {
  const signals = computeLocalModuleSignals({
    filename: 'ELECTROMAGNETISME_Ch1.pdf',
    displayTitle: 'ELECTROMAGNETISME — Cours complet',
    textSample:
      'Maxwell equations describe electric and magnetic fields, Faraday induction, and electromagnetic waves. '.repeat(4),
    moduleName: 'Electromagnetism',
    moduleCode: 'PHYS-201',
    moduleDescription: 'Electric fields, magnetic flux, and Maxwell equations',
  });
  assert.equal(signals.filenameMatchedModule, true);
  assert.equal(signals.titleMatchedModule, true);
  assert.ok(signals.keywordOverlap >= 0.4, `Expected bilingual overlap >= 0.4, got ${signals.keywordOverlap}`);
});

test('shouldSuggestSectionChange respects confidence threshold and current section', () => {
  // Confident lesson in Lessons -> no suggestion
  assert.equal(
    shouldSuggestSectionChange({
      outcome: 'relevant',
      docCategory: 'lesson',
      categoryProbability: 0.91,
      currentSection: 'lessons',
    }),
    false,
  );
  // Confident exercise in Exercises -> no suggestion
  assert.equal(
    shouldSuggestSectionChange({
      outcome: 'relevant',
      docCategory: 'exercise',
      categoryProbability: 0.87,
      currentSection: 'exercises',
    }),
    false,
  );
  // Low-confidence opposite category -> no suggestion
  assert.equal(
    shouldSuggestSectionChange({
      outcome: 'relevant',
      docCategory: 'exercise',
      categoryProbability: JEV_THRESHOLDS.categorySuggestionMinProb - 0.18,
      currentSection: 'lessons',
    }),
    false,
  );
  // High-confidence opposite category -> suggest section move
  assert.equal(
    shouldSuggestSectionChange({
      outcome: 'relevant',
      docCategory: 'exercise',
      categoryProbability: 0.82,
      currentSection: 'lessons',
    }),
    true,
  );
  // Explanation must not suggest moving when category probability is low
  const calmMsg = buildStudentClassificationExplanation({
    outcome: 'relevant',
    docCategory: 'exercise',
    categoryProbability: 0.42,
    moduleName: 'Electromagnetism',
    currentSection: 'lessons',
    source: 'jev',
  });
  assert.ok(!calmMsg.includes('closer to Exercises'), `Unexpected move hint: ${calmMsg}`);
  // Unclear category on relevant doc must not warn about wrong module
  const unclearCategoryMsg = buildStudentClassificationExplanation({
    outcome: 'relevant',
    docCategory: 'unclear',
    categoryProbability: 0.3,
    moduleName: 'Electromagnetism',
    currentSection: 'lessons',
    source: 'jev',
  });
  assert.ok(unclearCategoryMsg.includes('Matches "Electromagnetism"'));
  assert.ok(!unclearCategoryMsg.includes('different topic'));
});

test('roadmap helpers generate stable keys and auto-advance past familiar or skipped milestones', () => {
  assert.equal(makeMilestoneStableKey('Équations de Maxwell !'), 'equations-de-maxwell');
  const milestones = [
    { id: 1, title: 'Vectors', status: 'completed' as const, position: 0 },
    { id: 2, title: 'Electrostatics', status: 'already_familiar' as const, position: 1 },
    { id: 3, title: 'Magnetostatics', status: 'skipped_by_student' as const, position: 2 },
    { id: 4, title: 'Faraday Law', status: 'needs_review' as const, position: 3 },
    { id: 5, title: 'Maxwell Equations', status: 'upcoming' as const, position: 4 },
  ];
  assert.equal(pickNextRoadmapMilestone(milestones, 2)?.id, 4);
  const onlyUpcoming = milestones.map((m) => (m.id === 4 ? { ...m, status: 'completed' as const } : m));
  assert.equal(pickNextRoadmapMilestone(onlyUpcoming, 2)?.id, 5);
});


