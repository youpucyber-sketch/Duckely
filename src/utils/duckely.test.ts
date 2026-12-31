import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildClassificationCacheKey,
  buildLocalFallbackClassification,
  buildStudentClassificationExplanation,
  computeLocalModuleSignals,
  deriveConservativeOutcome,
} from './jevDecision.ts';
import {
  classifyMoodleError,
  mergeUniqueStrings,
  shouldTriggerMemorySummary,
  validatePublicMoodleUrl,
} from './memoryLogic.ts';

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
  assert.ok(signals.keywordOverlap > 0.5);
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
