import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  concepts,
  documentChunks,
  documents,
  flashcards,
  moodleConnections,
  quizAttempts,
  quizzes,
  studyNotes,
  subjects,
  tutorMessages,
  tutorSessions,
  users,
} from '../db/schema.ts';
import { computeMasteryState } from '../utils/mastery.ts';
import type { RetrievableChunk } from '../utils/rag.ts';

export async function getOrCreateUser(uid: string, email: string, displayName?: string) {
  try {
    const safeName = (displayName || email.split('@')[0] || 'Student').slice(0, 80);
    const [row] = await db
      .insert(users)
      .values({ uid, email: email || 'unknown@local', displayName: safeName })
      .onConflictDoUpdate({
        target: users.uid,
        set: { email: email || 'unknown@local' },
      })
      .returning();
    return row;
  } catch (error) {
    console.error('Database user upsert failed:', error);
    throw new Error('Database operation failed. Please try again.', { cause: error });
  }
}

export async function getUserWorkspaceData(userId: number) {
  const [userSubjects, userDocs, userConcepts, userSessions, userCards, userNotes, userQuizzes, chunkCounts] =
    await Promise.all([
      db.select().from(subjects).where(eq(subjects.userId, userId)).orderBy(asc(subjects.createdAt)),
      db
        .select({
          id: documents.id,
          subjectId: documents.subjectId,
          originalFilename: documents.originalFilename,
          mimeType: documents.mimeType,
          fileSizeBytes: documents.fileSizeBytes,
          contentHash: documents.contentHash,
          docType: documents.docType,
          classificationConfidence: documents.classificationConfidence,
          classificationNeedsReview: documents.classificationNeedsReview,
          chapter: documents.chapter,
          academicYear: documents.academicYear,
          sourceProvenance: documents.sourceProvenance,
          status: documents.status,
          errorMessage: documents.errorMessage,
          pageCount: documents.pageCount,
          wordCount: documents.wordCount,
          createdAt: documents.createdAt,
        })
        .from(documents)
        .where(eq(documents.userId, userId))
        .orderBy(desc(documents.createdAt)),
      db.select().from(concepts).where(eq(concepts.userId, userId)).orderBy(desc(concepts.lastAssessedAt), asc(concepts.name)),
      db.select().from(tutorSessions).where(eq(tutorSessions.userId, userId)).orderBy(desc(tutorSessions.updatedAt)),
      db.select().from(flashcards).where(eq(flashcards.userId, userId)).orderBy(asc(flashcards.nextReviewAt), desc(flashcards.createdAt)),
      db.select().from(studyNotes).where(eq(studyNotes.userId, userId)).orderBy(desc(studyNotes.updatedAt)),
      db.select().from(quizzes).where(eq(quizzes.userId, userId)).orderBy(desc(quizzes.createdAt)),
      db
        .select({
          documentId: documentChunks.documentId,
          count: sql<number>`count(*)::int`,
        })
        .from(documentChunks)
        .where(eq(documentChunks.userId, userId))
        .groupBy(documentChunks.documentId),
    ]);

  const chunkCountMap = new Map<number, number>();
  for (const row of chunkCounts) {
    chunkCountMap.set(row.documentId, row.count);
  }

  return {
    subjects: userSubjects,
    documents: userDocs.map((d) => ({ ...d, chunkCount: chunkCountMap.get(d.id) ?? 0 })),
    concepts: userConcepts,
    sessions: userSessions,
    flashcards: userCards,
    notes: userNotes,
    quizzes: userQuizzes,
  };
}

export async function getRetrievableChunksForUser(
  userId: number,
  subjectId?: number | null,
  documentIds?: number[],
): Promise<RetrievableChunk[]> {
  const conditions = [eq(documentChunks.userId, userId), eq(documents.status, 'ready')];
  if (subjectId) {
    conditions.push(eq(documents.subjectId, subjectId));
  }
  if (documentIds && documentIds.length > 0) {
    conditions.push(inArray(documents.id, documentIds));
  }

  const rows = await db
    .select({
      id: documentChunks.id,
      documentId: documentChunks.documentId,
      documentName: documents.originalFilename,
      docType: documents.docType,
      pageNumber: documentChunks.pageNumber,
      sectionTitle: documentChunks.sectionTitle,
      content: documentChunks.content,
      embedding: documentChunks.embedding,
    })
    .from(documentChunks)
    .innerJoin(documents, eq(documentChunks.documentId, documents.id))
    .where(and(...conditions))
    .limit(400);

  return rows;
}

export async function recordConceptEvidence(
  userId: number,
  subjectId: number | null,
  conceptName: string,
  chapter: string,
  isCorrect: boolean,
) {
  if (!subjectId || !conceptName.trim()) return null;
  const normalizedName = conceptName.trim().slice(0, 90);
  const existing = await db
    .select()
    .from(concepts)
    .where(and(eq(concepts.userId, userId), eq(concepts.subjectId, subjectId), eq(concepts.name, normalizedName)))
    .limit(1);

  if (existing.length > 0) {
    const row = existing[0];
    const nextEvidence = row.evidenceCount + 1;
    const nextCorrect = row.correctCount + (isCorrect ? 1 : 0);
    const computed = computeMasteryState(nextEvidence, nextCorrect);
    const daysAhead = computed.masteryStatus === 'mastered' ? 7 : computed.masteryStatus === 'developing' ? 3 : 1;
    const [updated] = await db
      .update(concepts)
      .set({
        evidenceCount: nextEvidence,
        correctCount: nextCorrect,
        masteryScore: computed.masteryScore,
        masteryStatus: computed.masteryStatus,
        lastAssessedAt: new Date(),
        nextReviewAt: new Date(Date.now() + daysAhead * 86400 * 1000),
      })
      .where(and(eq(concepts.id, row.id), eq(concepts.userId, userId)))
      .returning();
    return updated;
  }

  const computed = computeMasteryState(1, isCorrect ? 1 : 0);
  const [inserted] = await db
    .insert(concepts)
    .values({
      userId,
      subjectId,
      name: normalizedName,
      chapter: chapter.slice(0, 120),
      prerequisites: [],
      evidenceCount: 1,
      correctCount: isCorrect ? 1 : 0,
      masteryScore: computed.masteryScore,
      masteryStatus: computed.masteryStatus,
      lastAssessedAt: new Date(),
      nextReviewAt: new Date(Date.now() + 86400 * 1000),
    })
    .returning();
  return inserted;
}

export async function getMoodleConnection(userId: number) {
  const rows = await db
    .select()
    .from(moodleConnections)
    .where(eq(moodleConnections.userId, userId))
    .limit(1);
  return rows[0] ?? null;
}

export async function getSessionWithMessages(userId: number, sessionId: number) {
  const [session] = await db
    .select()
    .from(tutorSessions)
    .where(and(eq(tutorSessions.id, sessionId), eq(tutorSessions.userId, userId)))
    .limit(1);
  if (!session) return null;

  const messages = await db
    .select()
    .from(tutorMessages)
    .where(and(eq(tutorMessages.sessionId, sessionId), eq(tutorMessages.userId, userId)))
    .orderBy(asc(tutorMessages.createdAt), asc(tutorMessages.id));

  return { ...session, messages };
}

export async function getQuizAttemptsForUser(userId: number) {
  return db
    .select()
    .from(quizAttempts)
    .where(eq(quizAttempts.userId, userId))
    .orderBy(desc(quizAttempts.createdAt))
    .limit(30);
}
