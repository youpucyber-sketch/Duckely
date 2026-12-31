import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bm25Score,
  chunkDocumentText,
  cosineSimilarity,
  hybridRetrieve,
} from './rag';
import { reviewFlashcardSM2 } from './sm2';
import { computeMasteryState, nextLearningStage } from './mastery';
import { heuristicClassifyDocument } from './classify';

test('chunkDocumentText preserves page numbers and detects section titles', () => {
  const chunks = chunkDocumentText(
    [
      {
        pageNumber: 1,
        text: 'Chapter 1: Relational Normalization\n\nFirst Normal Form requires atomic attribute values in every relation.\n\nSecond Normal Form removes partial dependencies on composite primary keys.',
      },
      {
        pageNumber: 2,
        text: 'Chapter 2: Indexing\n\nB-Tree indexes allow logarithmic lookup times for range queries in PostgreSQL.',
      },
    ],
    220,
    30,
  );
  assert.ok(chunks.length >= 2);
  assert.equal(chunks[0].pageNumber, 1);
  assert.equal(chunks[0].sectionTitle, 'Chapter 1: Relational Normalization');
  const page2Chunk = chunks.find((c) => c.pageNumber === 2);
  assert.ok(page2Chunk);
  assert.equal(page2Chunk.sectionTitle, 'Chapter 2: Indexing');
});

test('cosineSimilarity handles identical, orthogonal, and mismatched vectors', () => {
  assert.ok(Math.abs(cosineSimilarity([1, 0, 1], [1, 0, 1]) - 1) < 1e-9);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  assert.equal(cosineSimilarity([1, 0], [1, 0, 1]), 0);
  assert.equal(cosineSimilarity(null, [1, 0]), 0);
});

test('hybridRetrieve finds relevant academic chunk lexically when embeddings are absent', () => {
  const results = hybridRetrieve(
    'partial dependencies second normal form',
    null,
    [
      {
        id: 1,
        documentId: 10,
        documentName: 'db_course.pdf',
        docType: 'course',
        pageNumber: 3,
        sectionTitle: 'Normalization',
        content: 'Second Normal Form (2NF) eliminates partial dependencies on a composite primary key.',
        embedding: null,
      },
      {
        id: 2,
        documentId: 10,
        documentName: 'db_course.pdf',
        docType: 'course',
        pageNumber: 7,
        sectionTitle: 'Transactions',
        content: 'ACID properties guarantee durability and isolation during concurrent writes.',
        embedding: null,
      },
    ],
    2,
  );
  assert.ok(results.length >= 1);
  assert.equal(results[0].id, 1);
  assert.equal(results[0].pageNumber, 3);
});

test('bm25Score boosts matching technical terms', () => {
  const high = bm25Score(['dijkstra', 'shortest'], 'Dijkstra algorithm finds shortest paths in weighted graphs.');
  const low = bm25Score(['dijkstra', 'shortest'], 'Bubble sort swaps adjacent array items.');
  assert.ok(high > low);
});

test('reviewFlashcardSM2 applies spaced repetition intervals and guards ease factor', () => {
  const baseDate = new Date('2026-01-01T00:00:00Z');
  const firstGood = reviewFlashcardSM2({ easeFactor: 2.5, intervalDays: 0, repetitions: 0 }, 4, baseDate);
  assert.equal(firstGood.repetitions, 1);
  assert.equal(firstGood.intervalDays, 1);
  assert.equal(firstGood.isDifficult, false);

  const secondGood = reviewFlashcardSM2(firstGood, 4, baseDate);
  assert.equal(secondGood.repetitions, 2);
  assert.equal(secondGood.intervalDays, 6);

  const lapse = reviewFlashcardSM2(secondGood, 0, baseDate);
  assert.equal(lapse.repetitions, 0);
  assert.equal(lapse.intervalDays, 1);
  assert.equal(lapse.isDifficult, true);
  assert.ok(lapse.easeFactor >= 1.3);
});

test('computeMasteryState refuses misleading percentages below 2 attempts', () => {
  assert.equal(computeMasteryState(0, 0).masteryScore, null);
  assert.equal(computeMasteryState(0, 0).masteryStatus, 'not_assessed');

  assert.equal(computeMasteryState(1, 1).masteryScore, null);
  assert.equal(computeMasteryState(1, 1).masteryStatus, 'insufficient_evidence');

  const mastered = computeMasteryState(4, 4);
  assert.equal(mastered.masteryScore, 100);
  assert.equal(mastered.masteryStatus, 'mastered');

  const needsReview = computeMasteryState(4, 1);
  assert.equal(needsReview.masteryScore, 25);
  assert.equal(needsReview.masteryStatus, 'emerging');
});

test('nextLearningStage adapts pedagogically based on evaluation verdict', () => {
  assert.equal(nextLearningStage('evaluate', 'correct'), 'practice');
  assert.equal(nextLearningStage('evaluate', 'partial'), 'adapt');
  assert.equal(nextLearningStage('evaluate', 'incorrect'), 'explain');
  assert.equal(nextLearningStage('diagnose'), 'explain');
});

test('heuristicClassifyDocument classifies accurately without fabricating missing years', () => {
  const tp = heuristicClassifyDocument('TP2_SQL_Joins.pdf', 'Travaux pratiques: SQL inner join queries');
  assert.equal(tp.docType, 'tp');
  assert.equal(tp.academicYear, '');

  const exam = heuristicClassifyDocument('Examen_Algo_2025-2026.pdf', 'Examen final de structures de donnees');
  assert.equal(exam.docType, 'exam');
  assert.equal(exam.academicYear, '2025-2026');

  const unknown = heuristicClassifyDocument('misc.txt', 'Unstructured administrative snippet.');
  assert.equal(unknown.docType, 'other');
  assert.equal(unknown.needsReview, true);
});
