import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  aiUsageLogs,
  concepts,
  documentChunks,
  documents,
  flashcards,
  moodleConnections,
  quizAttempts,
  quizzes,
  studentLearningProfiles,
  studyNotes,
  subjects,
  tutorMessages,
  tutorSessions,
  users,
} from '../db/schema.ts';
import { computeMasteryState } from '../utils/mastery.ts';
import type { RetrievableChunk } from '../utils/rag.ts';
import { getAllActiveRoadmapsForUser } from './roadmap.ts';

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

export async function getUserProfile(userId: number) {
  const [row] = await db
    .select({
      id: users.id,
      email: users.email,
      displayName: users.displayName,
      preferredLanguage: users.preferredLanguage,
      onboardingCompleted: users.onboardingCompleted,
      onboardingMode: users.onboardingMode,
      universityName: users.universityName,
      academicLevel: users.academicLevel,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row ?? null;
}

export async function getUserWorkspaceData(userId: number) {
  const [
    userProfile,
    userSubjects,
    userDocs,
    userConcepts,
    userSessions,
    userCards,
    userNotes,
    userQuizzes,
    userLearningProfiles,
    userRoadmaps,
    chunkCounts,
  ] = await Promise.all([
    getUserProfile(userId),
    db.select().from(subjects).where(eq(subjects.userId, userId)).orderBy(asc(subjects.createdAt)),
    db
      .select({
        id: documents.id,
        subjectId: documents.subjectId,
        originalFilename: documents.originalFilename,
        displayTitle: documents.displayTitle,
        section: documents.section,
        mimeType: documents.mimeType,
        fileSizeBytes: documents.fileSizeBytes,
        contentHash: documents.contentHash,
        docType: documents.docType,
        classificationConfidence: documents.classificationConfidence,
        classificationNeedsReview: documents.classificationNeedsReview,
        reviewState: documents.reviewState,
        aiClassification: documents.aiClassification,
        hasOriginalFile: documents.hasOriginalFile,
        moodleResourceId: documents.moodleResourceId,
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
    db.select().from(studentLearningProfiles).where(eq(studentLearningProfiles.userId, userId)).orderBy(desc(studentLearningProfiles.updatedAt)),
    getAllActiveRoadmapsForUser(userId),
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
    userProfile,
    subjects: userSubjects,
    documents: userDocs.map((d) => ({ ...d, chunkCount: chunkCountMap.get(d.id) ?? 0 })),
    concepts: userConcepts,
    sessions: userSessions,
    flashcards: userCards,
    notes: userNotes,
    quizzes: userQuizzes,
    learningProfiles: userLearningProfiles,
    roadmaps: userRoadmaps,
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

// Public-safe Moodle connection projection (NEVER returns encryptedToken, tokenIv, or tokenAuthTag!)
export async function getPublicMoodleConnection(userId: number) {
  const rows = await db
    .select({
      id: moodleConnections.id,
      instanceUrl: moodleConnections.instanceUrl,
      siteName: moodleConnections.siteName,
      authMethod: moodleConnections.authMethod,
      status: moodleConnections.status,
      hasStoredToken: sql<boolean>`(${moodleConnections.encryptedToken} IS NOT NULL)`,
      tokenExpiresAt: moodleConnections.tokenExpiresAt,
      lastCheckedAt: moodleConnections.lastCheckedAt,
      lastError: moodleConnections.lastError,
      enabledCourses: moodleConnections.enabledCourses,
      updatedAt: moodleConnections.updatedAt,
    })
    .from(moodleConnections)
    .where(eq(moodleConnections.userId, userId))
    .limit(1);
  return rows[0] ?? null;
}

// Backend-only internal fetch including encrypted token columns
export async function getInternalMoodleConnection(userId: number) {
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

export async function getAiUsageSummary(userId: number) {
  const rows = await db
    .select({
      service: aiUsageLogs.service,
      model: aiUsageLogs.model,
      requests: sql<number>`count(*)::int`,
      cacheHits: sql<number>`sum(case when ${aiUsageLogs.cacheHit} then 1 else 0 end)::int`,
      promptTokens: sql<number>`coalesce(sum(${aiUsageLogs.promptTokens}), 0)::int`,
      completionTokens: sql<number>`coalesce(sum(${aiUsageLogs.completionTokens}), 0)::int`,
      totalCostUsd: sql<number | null>`sum(${aiUsageLogs.costUsd})`,
    })
    .from(aiUsageLogs)
    .where(eq(aiUsageLogs.userId, userId))
    .groupBy(aiUsageLogs.service, aiUsageLogs.model);

  const totals = rows.reduce(
    (acc, r) => ({
      requests: acc.requests + (r.requests || 0),
      cacheHits: acc.cacheHits + (r.cacheHits || 0),
      promptTokens: acc.promptTokens + (r.promptTokens || 0),
      completionTokens: acc.completionTokens + (r.completionTokens || 0),
      totalCostUsd: acc.totalCostUsd + (typeof r.totalCostUsd === 'number' ? r.totalCostUsd : 0),
    }),
    { requests: 0, cacheHits: 0, promptTokens: 0, completionTokens: 0, totalCostUsd: 0 },
  );

  return { byService: rows, totals };
}
