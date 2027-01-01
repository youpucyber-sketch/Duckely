import { and, asc, desc, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  documents,
  learningRoadmaps,
  roadmapMilestones,
  subjects,
  tutorMessages,
  tutorSessions,
} from '../db/schema.ts';
import { extractCandidateHeadings, normalizeAcademicText } from '../utils/jevDecision.ts';
import {
  computeRoadmapProgress,
  determineInitialObjectiveMode,
  resolveAllowedMilestoneTransition,
  type AdaptiveMilestoneUpdate,
  type MilestoneDocumentRef,
  type RoadmapMilestoneStatus,
  type RoadmapObjectiveKind,
  type RoadmapProgressSummary,
} from '../utils/roadmap.ts';
import { AI_CONFIG, logAiUsage } from './aiConfig.ts';
import {
  generateInitialTutorOpeningWithAI,
  generateLearningRoadmapWithAI,
  hasGeminiKey,
} from './gemini.ts';
import { formatMemoryForTutorPrompt, getStudentLearningProfile } from './memory.ts';
import { getRetrievableChunksForUser } from './repository.ts';
import { hybridRetrieve } from '../utils/rag.ts';

export interface FullRoadmapDTO {
  id: number;
  subjectId: number;
  objective: string;
  objectiveKind: RoadmapObjectiveKind;
  title: string;
  summary: string;
  status: 'active' | 'archived';
  sourceBasis: 'course_documents' | 'mixed' | 'general_curriculum';
  sourceLimitationNote: string;
  nextRecommendedAction: string;
  currentMilestoneId: number | null;
  createdAt: Date | string;
  updatedAt: Date | string;
  milestones: Array<{
    id: number;
    roadmapId: number;
    position: number;
    title: string;
    description: string;
    prerequisites: string[];
    documentRefs: MilestoneDocumentRef[];
    status: RoadmapMilestoneStatus;
    masteryEvidenceNote: string;
    isSelfReportedFamiliar: boolean;
    updatedAt: Date | string;
  }>;
  progress: RoadmapProgressSummary;
}

function toFullRoadmapDTO(
  roadmap: typeof learningRoadmaps.$inferSelect,
  milestones: Array<typeof roadmapMilestones.$inferSelect>,
): FullRoadmapDTO {
  const ordered = [...milestones].sort((a, b) => a.position - b.position || a.id - b.id);
  const typedMilestones = ordered.map((m) => ({
    id: m.id,
    roadmapId: m.roadmapId,
    position: m.position,
    title: m.title,
    description: m.description,
    prerequisites: Array.isArray(m.prerequisites) ? m.prerequisites : [],
    documentRefs: Array.isArray(m.documentRefs) ? m.documentRefs : [],
    status: (m.status as RoadmapMilestoneStatus) || 'upcoming',
    masteryEvidenceNote: m.masteryEvidenceNote || '',
    isSelfReportedFamiliar: Boolean(m.isSelfReportedFamiliar),
    updatedAt: m.updatedAt,
  }));

  return {
    id: roadmap.id,
    subjectId: roadmap.subjectId,
    objective: roadmap.objective,
    objectiveKind: (roadmap.objectiveKind as RoadmapObjectiveKind) || 'foundations',
    title: roadmap.title,
    summary: roadmap.summary,
    status: roadmap.status === 'archived' ? 'archived' : 'active',
    sourceBasis:
      roadmap.sourceBasis === 'course_documents' || roadmap.sourceBasis === 'mixed'
        ? roadmap.sourceBasis
        : 'general_curriculum',
    sourceLimitationNote: roadmap.sourceLimitationNote || '',
    nextRecommendedAction: roadmap.nextRecommendedAction || '',
    currentMilestoneId: roadmap.currentMilestoneId ?? null,
    createdAt: roadmap.createdAt,
    updatedAt: roadmap.updatedAt,
    milestones: typedMilestones,
    progress: computeRoadmapProgress(typedMilestones),
  };
}

export async function getActiveRoadmapForSubject(
  userId: number,
  subjectId: number | null,
): Promise<FullRoadmapDTO | null> {
  if (!subjectId) return null;
  const [roadmap] = await db
    .select()
    .from(learningRoadmaps)
    .where(
      and(
        eq(learningRoadmaps.userId, userId),
        eq(learningRoadmaps.subjectId, subjectId),
        eq(learningRoadmaps.status, 'active'),
      ),
    )
    .orderBy(desc(learningRoadmaps.updatedAt), desc(learningRoadmaps.id))
    .limit(1);
  if (!roadmap) return null;

  const milestones = await db
    .select()
    .from(roadmapMilestones)
    .where(and(eq(roadmapMilestones.roadmapId, roadmap.id), eq(roadmapMilestones.userId, userId)))
    .orderBy(asc(roadmapMilestones.position), asc(roadmapMilestones.id));

  return toFullRoadmapDTO(roadmap, milestones);
}

export async function getRoadmapById(
  userId: number,
  roadmapId: number | null,
): Promise<FullRoadmapDTO | null> {
  if (!roadmapId) return null;
  const [roadmap] = await db
    .select()
    .from(learningRoadmaps)
    .where(and(eq(learningRoadmaps.id, roadmapId), eq(learningRoadmaps.userId, userId)))
    .limit(1);
  if (!roadmap) return null;

  const milestones = await db
    .select()
    .from(roadmapMilestones)
    .where(and(eq(roadmapMilestones.roadmapId, roadmap.id), eq(roadmapMilestones.userId, userId)))
    .orderBy(asc(roadmapMilestones.position), asc(roadmapMilestones.id));

  return toFullRoadmapDTO(roadmap, milestones);
}

export async function getAllActiveRoadmapsForUser(userId: number): Promise<FullRoadmapDTO[]> {
  const maps = await db
    .select()
    .from(learningRoadmaps)
    .where(and(eq(learningRoadmaps.userId, userId), eq(learningRoadmaps.status, 'active')))
    .orderBy(desc(learningRoadmaps.updatedAt));
  if (maps.length === 0) return [];

  const allMilestones = await db
    .select()
    .from(roadmapMilestones)
    .where(eq(roadmapMilestones.userId, userId))
    .orderBy(asc(roadmapMilestones.position), asc(roadmapMilestones.id));

  const byRoadmap = new Map<number, Array<typeof roadmapMilestones.$inferSelect>>();
  for (const m of allMilestones) {
    const arr = byRoadmap.get(m.roadmapId) || [];
    arr.push(m);
    byRoadmap.set(m.roadmapId, arr);
  }

  return maps.map((r) => toFullRoadmapDTO(r, byRoadmap.get(r.id) || []));
}

export function formatRoadmapForTutorPrompt(roadmap: FullRoadmapDTO | null): string {
  if (!roadmap) return '';
  const lines = roadmap.milestones.map((m) => {
    const marker =
      m.status === 'completed'
        ? '[COMPLETED — verified]'
        : m.status === 'in_progress'
          ? '[CURRENT FOCUS]'
          : m.status === 'needs_review'
            ? '[NEEDS REVIEW]'
            : m.status === 'already_familiar'
              ? '[ALREADY FAMILIAR — student-reported, NOT tested]'
              : m.status === 'skipped_by_student'
                ? '[SKIPPED BY STUDENT]'
                : '[UPCOMING]';
    const note = m.masteryEvidenceNote ? ` (${m.masteryEvidenceNote})` : '';
    return `${m.position}. ${marker} ${m.title}${note} — ${m.description}`;
  });

  return [
    `ACTIVE LEARNING ROADMAP: "${roadmap.title}"`,
    `Learning objective: ${roadmap.objective}`,
    `Progress: ${roadmap.progress.completedVerified}/${roadmap.progress.total} verified complete · ${roadmap.progress.alreadyFamiliar} self-reported familiar · ${roadmap.progress.needsReview} need review`,
    roadmap.sourceLimitationNote ? `Source note: ${roadmap.sourceLimitationNote}` : '',
    `Milestones:\n${lines.join('\n')}`,
    roadmap.nextRecommendedAction ? `Next recommended action: ${roadmap.nextRecommendedAction}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Generates and persists a tailored Learning Roadmap grounded in the module's uploaded
 * documents. Archives any prior active roadmap while preserving completed evidence on
 * matching topics (never deletes completed learning evidence!).
 */
export async function generateAndSaveRoadmap(params: {
  userId: number;
  subjectId: number;
  objective: string;
  objectiveKind: RoadmapObjectiveKind;
  language: string;
  idempotencyKey?: string | null;
  replaceExisting?: boolean;
}): Promise<FullRoadmapDTO> {
  // Idempotency check — prevent duplicate roadmaps on retried requests
  if (params.idempotencyKey) {
    const [existingByKey] = await db
      .select()
      .from(learningRoadmaps)
      .where(
        and(
          eq(learningRoadmaps.userId, params.userId),
          eq(learningRoadmaps.subjectId, params.subjectId),
          eq(learningRoadmaps.idempotencyKey, params.idempotencyKey),
        ),
      )
      .limit(1);
    if (existingByKey) {
      const full = await getRoadmapById(params.userId, existingByKey.id);
      if (full) return full;
    }
  }

  const [subj] = await db
    .select()
    .from(subjects)
    .where(and(eq(subjects.id, params.subjectId), eq(subjects.userId, params.userId)))
    .limit(1);
  if (!subj) {
    throw new Error('Selected module not found.');
  }

  // Inspect existing active roadmap to preserve completed learning evidence across objective changes
  const previousActive = await getActiveRoadmapForSubject(params.userId, params.subjectId);
  if (previousActive && !params.replaceExisting) {
    return previousActive;
  }

  const completedEvidenceMap = new Map<string, { status: RoadmapMilestoneStatus; note: string }>();
  if (previousActive) {
    for (const m of previousActive.milestones) {
      if (m.status === 'completed' || m.status === 'already_familiar') {
        completedEvidenceMap.set(normalizeAcademicText(m.title), {
          status: m.status,
          note: m.masteryEvidenceNote || (m.status === 'completed' ? 'Carried over verified progress' : 'Self-reported familiar'),
        });
      }
    }
  }

  const docs = await db
    .select({
      id: documents.id,
      originalFilename: documents.originalFilename,
      section: documents.section,
      extractedText: documents.extractedText,
    })
    .from(documents)
    .where(
      and(
        eq(documents.userId, params.userId),
        eq(documents.subjectId, params.subjectId),
        eq(documents.status, 'ready'),
      ),
    )
    .orderBy(desc(documents.createdAt))
    .limit(8);

  const docByName = new Map(docs.map((d) => [d.originalFilename, d]));
  const documentSummaries = docs.map((d) => ({
    documentName: d.originalFilename,
    section: d.section,
    headings: extractCandidateHeadings(d.extractedText || '', 8),
    excerpt: (d.extractedText || '').replace(/\s+/g, ' ').trim().slice(0, 600),
  }));

  const completedTitles = Array.from(completedEvidenceMap.entries())
    .filter(([, v]) => v.status === 'completed')
    .map(([k]) => k);

  const spec = await generateLearningRoadmapWithAI({
    subjectName: subj.name,
    subjectDescription: subj.description,
    declaredLevel: subj.declaredLevel ?? null,
    objective: params.objective,
    objectiveKind: params.objectiveKind,
    language: params.language,
    documentSummaries,
    existingCompletedTitles: completedTitles,
  });

  if (hasGeminiKey()) {
    await logAiUsage({
      userId: params.userId,
      service: 'gemini_light',
      model: AI_CONFIG.geminiLightModel,
      promptTokens: Math.ceil(
        (params.objective.length + documentSummaries.reduce((s, d) => s + d.excerpt.length, 0)) / 4,
      ),
      completionTokens: Math.ceil(JSON.stringify(spec).length / 4),
    });
  }

  const createdFull = await db.transaction(async (tx) => {
    // Archive previous active roadmap without deleting its rows or evidence
    if (previousActive) {
      await tx
        .update(learningRoadmaps)
        .set({ status: 'archived', updatedAt: new Date() })
        .where(and(eq(learningRoadmaps.id, previousActive.id), eq(learningRoadmaps.userId, params.userId)));
    }

    const [roadmap] = await tx
      .insert(learningRoadmaps)
      .values({
        userId: params.userId,
        subjectId: params.subjectId,
        objective: params.objective,
        objectiveKind: params.objectiveKind,
        title: spec.title,
        summary: spec.summary,
        status: 'active',
        sourceBasis: spec.sourceBasis,
        sourceLimitationNote: spec.sourceLimitationNote,
        nextRecommendedAction: spec.nextRecommendedAction,
        idempotencyKey: params.idempotencyKey ?? null,
      })
      .returning();

    let firstIncompleteId: number | null = null;
    const insertedMilestones: Array<typeof roadmapMilestones.$inferSelect> = [];

    for (let i = 0; i < spec.milestones.length; i++) {
      const m = spec.milestones[i];
      const normTitle = normalizeAcademicText(m.title);
      const carried = completedEvidenceMap.get(normTitle);
      const status: RoadmapMilestoneStatus =
        carried?.status === 'completed'
          ? 'completed'
          : carried?.status === 'already_familiar'
            ? 'already_familiar'
            : firstIncompleteId === null
              ? 'in_progress'
              : 'upcoming';

      const refs: MilestoneDocumentRef[] = m.documentRefNames
        .map((name) => docByName.get(name))
        .filter((d): d is NonNullable<typeof d> => Boolean(d))
        .map((d) => ({
          documentId: d.id,
          documentName: d.originalFilename,
        }));

      const insertedRows: Array<typeof roadmapMilestones.$inferSelect> = await tx
        .insert(roadmapMilestones)
        .values({
          roadmapId: roadmap.id,
          userId: params.userId,
          position: i + 1,
          title: m.title,
          description: m.description,
          prerequisites: m.prerequisites,
          documentRefs: refs,
          status,
          masteryEvidenceNote: carried?.note || '',
          isSelfReportedFamiliar: carried?.status === 'already_familiar',
        })
        .returning();
      const row = insertedRows[0];

      if (status === 'in_progress' && firstIncompleteId === null) {
        firstIncompleteId = row.id;
      }
      insertedMilestones.push(row);
    }

    const [finalRoadmap] = await tx
      .update(learningRoadmaps)
      .set({
        currentMilestoneId: firstIncompleteId ?? insertedMilestones[0]?.id ?? null,
        updatedAt: new Date(),
      })
      .where(eq(learningRoadmaps.id, roadmap.id))
      .returning();

    return toFullRoadmapDTO(finalRoadmap, insertedMilestones);
  });

  return createdFull;
}

/**
 * Applies validated AI-proposed adaptive updates to the active Learning Roadmap.
 * Enforces strict server-side guardrails:
 * - `completed` requires actual evaluated correct student evidence.
 * - `already_familiar` is never merged into `completed`.
 */
export async function applyAdaptiveRoadmapUpdates(params: {
  userId: number;
  roadmapId: number;
  updates: AdaptiveMilestoneUpdate[];
  nextRecommendedAction?: string | null;
  hasVerifiedCorrectEvidence: boolean;
  hasIncorrectEvidence: boolean;
}): Promise<FullRoadmapDTO | null> {
  const existing = await getRoadmapById(params.userId, params.roadmapId);
  if (!existing) return null;

  await db.transaction(async (tx) => {
    let rows = await tx
      .select()
      .from(roadmapMilestones)
      .where(
        and(eq(roadmapMilestones.roadmapId, params.roadmapId), eq(roadmapMilestones.userId, params.userId)),
      )
      .orderBy(asc(roadmapMilestones.position), asc(roadmapMilestones.id));

    let currentMilestoneId = existing.currentMilestoneId;

    for (const upd of params.updates) {
      const targetNorm = normalizeAcademicText(upd.milestoneTitle);
      if (upd.action === 'add_milestone') {
        const already = rows.some((r) => normalizeAcademicText(r.title) === targetNorm);
        if (!already && rows.length < 14) {
          const nextPos = rows.length + 1;
          const [inserted] = await tx
            .insert(roadmapMilestones)
            .values({
              roadmapId: params.roadmapId,
              userId: params.userId,
              position: nextPos,
              title: upd.milestoneTitle.slice(0, 90),
              description: (upd.description || '').slice(0, 220),
              prerequisites: [],
              documentRefs: [],
              status: 'upcoming',
              masteryEvidenceNote: '',
              isSelfReportedFamiliar: false,
            })
            .returning();
          rows.push(inserted);
        }
        continue;
      }

      // Fuzzy match milestone by exact or partial normalized title
      const match =
        rows.find((r) => normalizeAcademicText(r.title) === targetNorm) ||
        rows.find((r) => {
          const rn = normalizeAcademicText(r.title);
          return rn.includes(targetNorm) || targetNorm.includes(rn);
        });

      if (!match) continue;

      const decision = resolveAllowedMilestoneTransition({
        currentStatus: (match.status as RoadmapMilestoneStatus) || 'upcoming',
        requestedAction: upd.action,
        hasVerifiedCorrectEvidence: params.hasVerifiedCorrectEvidence,
        hasIncorrectEvidence: params.hasIncorrectEvidence,
      });

      if (!decision.allowed) continue;

      const note =
        upd.evidenceNote?.trim() ||
        (decision.status === 'already_familiar'
          ? 'Self-reported familiar (not yet tested)'
          : decision.status === 'completed'
            ? 'Verified by student answer'
            : decision.status === 'skipped_by_student'
              ? 'Skipped by student'
              : match.masteryEvidenceNote);

      const [updatedRow] = await tx
        .update(roadmapMilestones)
        .set({
          status: decision.status,
          isSelfReportedFamiliar: decision.isSelfReportedFamiliar,
          masteryEvidenceNote: note.slice(0, 180),
          updatedAt: new Date(),
        })
        .where(and(eq(roadmapMilestones.id, match.id), eq(roadmapMilestones.userId, params.userId)))
        .returning();

      rows = rows.map((r) => (r.id === updatedRow.id ? updatedRow : r));

      if (decision.status === 'in_progress') {
        currentMilestoneId = updatedRow.id;
      }
    }

    // If current milestone finished/skipped/familiar, auto-advance pointer to next upcoming/needs_review
    const curRow = rows.find((r) => r.id === currentMilestoneId);
    if (!curRow || ['completed', 'already_familiar', 'skipped_by_student'].includes(curRow.status)) {
      const nextFocus =
        rows.find((r) => r.status === 'in_progress') ||
        rows.find((r) => r.status === 'needs_review') ||
        rows.find((r) => r.status === 'upcoming');
      currentMilestoneId = nextFocus?.id ?? currentMilestoneId;
    }

    await tx
      .update(learningRoadmaps)
      .set({
        currentMilestoneId,
        ...(params.nextRecommendedAction
          ? { nextRecommendedAction: params.nextRecommendedAction.slice(0, 200) }
          : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(learningRoadmaps.id, params.roadmapId), eq(learningRoadmaps.userId, params.userId)));
  });

  return getRoadmapById(params.userId, params.roadmapId);
}

/**
 * Allows the student to manually update a milestone status in the Learning Roadmap panel.
 * Strictly forbids self-certifying `completed` without demonstrated evidence!
 */
export async function updateMilestoneByStudent(params: {
  userId: number;
  roadmapId: number;
  milestoneId: number;
  status: 'in_progress' | 'already_familiar' | 'skipped_by_student' | 'needs_review' | 'upcoming';
}): Promise<FullRoadmapDTO | null> {
  const existing = await getRoadmapById(params.userId, params.roadmapId);
  if (!existing) return null;

  const target = existing.milestones.find((m) => m.id === params.milestoneId);
  if (!target) return null;

  // Never erase verified completion via a casual skip/familiar click; allow moving to needs_review to re-practice
  if (target.status === 'completed' && (params.status === 'already_familiar' || params.status === 'skipped_by_student')) {
    return existing;
  }

  const isFamiliar = params.status === 'already_familiar' || params.status === 'skipped_by_student';
  const note =
    params.status === 'already_familiar'
      ? 'You marked this as familiar (not yet tested)'
      : params.status === 'skipped_by_student'
        ? 'Skipped for now'
        : params.status === 'needs_review'
          ? 'Marked for review'
          : target.masteryEvidenceNote;

  await db.transaction(async (tx) => {
    await tx
      .update(roadmapMilestones)
      .set({
        status: params.status,
        isSelfReportedFamiliar: isFamiliar,
        masteryEvidenceNote: note,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(roadmapMilestones.id, params.milestoneId),
          eq(roadmapMilestones.roadmapId, params.roadmapId),
          eq(roadmapMilestones.userId, params.userId),
        ),
      );

    await tx
      .update(learningRoadmaps)
      .set({
        ...(params.status === 'in_progress' ? { currentMilestoneId: params.milestoneId } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(learningRoadmaps.id, params.roadmapId), eq(learningRoadmaps.userId, params.userId)));
  });

  return getRoadmapById(params.userId, params.roadmapId);
}

/**
 * Guarantees every new Guided Tutor session has a real, persisted first tutor message
 * stored in PostgreSQL (NEVER a fake frontend-only welcome banner).
 * Safe against concurrent retries via existing-message check.
 */
export async function ensureInitialTutorMessage(params: {
  userId: number;
  sessionId: number;
  subjectId: number;
  subjectName: string;
  declaredLevel: number | null;
  language: string;
}): Promise<{
  firstMessage: typeof tutorMessages.$inferSelect | null;
  roadmap: FullRoadmapDTO | null;
  objectiveStatus: 'pending' | 'confirmed';
  learningObjective: string;
}> {
  const existingMsgs = await db
    .select()
    .from(tutorMessages)
    .where(and(eq(tutorMessages.sessionId, params.sessionId), eq(tutorMessages.userId, params.userId)))
    .orderBy(asc(tutorMessages.id))
    .limit(1);

  const [session] = await db
    .select()
    .from(tutorSessions)
    .where(and(eq(tutorSessions.id, params.sessionId), eq(tutorSessions.userId, params.userId)))
    .limit(1);

  if (existingMsgs.length > 0 && session) {
    const roadmap = session.roadmapId
      ? await getRoadmapById(params.userId, session.roadmapId)
      : await getActiveRoadmapForSubject(params.userId, params.subjectId);
    return {
      firstMessage: existingMsgs[0],
      roadmap,
      objectiveStatus: session.objectiveStatus === 'confirmed' ? 'confirmed' : 'pending',
      learningObjective: session.learningObjective || '',
    };
  }

  const objectiveMode = determineInitialObjectiveMode(params.declaredLevel);
  let roadmap = await getActiveRoadmapForSubject(params.userId, params.subjectId);
  let objectiveStatus: 'pending' | 'confirmed' = 'pending';
  let learningObjective = '';

  if (objectiveMode === 'auto_foundations') {
    objectiveStatus = 'confirmed';
    learningObjective = `Learn ${params.subjectName} from the fundamentals`;
    if (!roadmap) {
      roadmap = await generateAndSaveRoadmap({
        userId: params.userId,
        subjectId: params.subjectId,
        objective: learningObjective,
        objectiveKind: 'foundations',
        language: params.language,
        idempotencyKey: `session-${params.sessionId}-foundations`,
        replaceExisting: false,
      });
    }
  } else if (roadmap) {
    objectiveStatus = 'confirmed';
    learningObjective = roadmap.objective;
  }

  const learningProfile = await getStudentLearningProfile(params.userId, params.subjectId);
  const candidateChunks = await getRetrievableChunksForUser(params.userId, params.subjectId);
  const retrievedChunks =
    objectiveMode === 'auto_foundations'
      ? hybridRetrieve(`${params.subjectName} introduction fundamentals definitions`, null, candidateChunks, 4)
      : [];

  const memoryContext = formatMemoryForTutorPrompt({
    sessionMemory: session?.sessionMemory ?? null,
    learningProfile,
    declaredLevel: params.declaredLevel,
  });
  const roadmapContext = formatRoadmapForTutorPrompt(roadmap);

  let opening: Awaited<ReturnType<typeof generateInitialTutorOpeningWithAI>>;
  if (hasGeminiKey()) {
    try {
      opening = await generateInitialTutorOpeningWithAI({
        subjectName: params.subjectName,
        declaredLevel: params.declaredLevel,
        language: params.language,
        retrievedChunks,
        roadmapContext,
        memoryContext,
        objectiveMode,
      });
    } catch (err) {
      console.warn('Initial AI opening fallback triggered:', err instanceof Error ? err.message : err);
      opening = buildPlainOpeningFallback(params.subjectName, params.declaredLevel, params.language, objectiveMode);
    }
  } else {
    opening = buildPlainOpeningFallback(params.subjectName, params.declaredLevel, params.language, objectiveMode);
  }

  // Final idempotency guard right before inserting the opening message
  const [doubleCheck] = await db
    .select()
    .from(tutorMessages)
    .where(and(eq(tutorMessages.sessionId, params.sessionId), eq(tutorMessages.userId, params.userId)))
    .orderBy(asc(tutorMessages.id))
    .limit(1);
  if (doubleCheck) {
    return {
      firstMessage: doubleCheck,
      roadmap,
      objectiveStatus,
      learningObjective,
    };
  }

  const [savedMsg] = await db
    .insert(tutorMessages)
    .values({
      sessionId: params.sessionId,
      userId: params.userId,
      role: 'tutor',
      stage: opening.stage,
      content: opening.content,
      citations: opening.citations,
      knowledgeOrigin: opening.knowledgeOrigin,
      hintText: opening.hintText,
      evaluation: null,
    })
    .returning();

  await db
    .update(tutorSessions)
    .set({
      learningStage: opening.stage,
      roadmapId: roadmap?.id ?? null,
      learningObjective,
      objectiveStatus,
      updatedAt: new Date(),
    })
    .where(and(eq(tutorSessions.id, params.sessionId), eq(tutorSessions.userId, params.userId)));

  if (hasGeminiKey()) {
    await logAiUsage({
      userId: params.userId,
      service: 'gemini_tutor',
      model: AI_CONFIG.geminiTutorModel,
      promptTokens: Math.ceil((memoryContext.length + roadmapContext.length) / 4),
      completionTokens: Math.ceil(opening.content.length / 4),
    });
  }

  return {
    firstMessage: savedMsg,
    roadmap,
    objectiveStatus,
    learningObjective,
  };
}

function buildPlainOpeningFallback(
  subjectName: string,
  declaredLevel: number | null,
  language: string,
  objectiveMode: 'auto_foundations' | 'ask_objective_existing' | 'ask_objective_advanced',
): {
  content: string;
  citations: [];
  knowledgeOrigin: 'general';
  stage: 'diagnose' | 'explain';
  hintText: null;
} {
  if (language === 'fr') {
    if (objectiveMode === 'auto_foundations') {
      return {
        content: `Commençons **${subjectName}** depuis les bases, étape par étape. Pour démarrer, peux-tu me dire en une phrase ce que ce module évoque déjà pour toi (même si c’est très vague) ?`,
        citations: [],
        knowledgeOrigin: 'general',
        stage: 'explain',
        hintText: null,
      };
    }
    if (objectiveMode === 'ask_objective_advanced') {
      return {
        content: `Tu as indiqué un niveau avancé (**5/5**) en **${subjectName}** — on va donc sauter les bases. Quel objectif veux-tu viser aujourd’hui : des problèmes niveau examen, des exercices difficiles, une révision ciblée ou la détection de lacunes subtiles ?`,
        citations: [],
        knowledgeOrigin: 'general',
        stage: 'diagnose',
        hintText: null,
      };
    }
    return {
      content: `Parfait pour **${subjectName}** (niveau déclaré **${declaredLevel ?? 3}/5**). Que veux-tu travailler dans cette session : revoir un chapitre précis, faire des exercices, préparer un examen ou tester tes connaissances ?`,
      citations: [],
      knowledgeOrigin: 'general',
      stage: 'diagnose',
      hintText: null,
    };
  }

  if (objectiveMode === 'auto_foundations') {
    return {
      content: `Let's start **${subjectName}** from the fundamentals, one step at a time. To calibrate our first building block, tell me briefly if anything in this module already sounds familiar (it's completely fine if nothing does yet!).`,
      citations: [],
      knowledgeOrigin: 'general',
      stage: 'explain',
      hintText: null,
    };
  }
  if (objectiveMode === 'ask_objective_advanced') {
    return {
      content: `You rated yourself at an advanced level (**5/5**) in **${subjectName}**, so we'll skip the introductory basics. What would you like to tackle first — exam-level problems, challenging exercises, targeted topic revision, or uncovering subtle knowledge gaps?`,
      citations: [],
      knowledgeOrigin: 'general',
      stage: 'diagnose',
      hintText: null,
    };
  }
  return {
    content: `Welcome to **${subjectName}** (declared level **${declaredLevel ?? 3}/5**). What would you like to accomplish today — reviewing a specific chapter, practicing exercises, preparing for an exam, or testing your understanding to spot weak areas?`,
    citations: [],
    knowledgeOrigin: 'general',
    stage: 'diagnose',
    hintText: null,
  };
}
