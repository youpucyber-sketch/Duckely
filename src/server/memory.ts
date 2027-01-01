import { and, asc, eq, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  studentLearningProfiles,
  tutorMessages,
  tutorSessions,
  type SessionMemoryPayload,
} from '../db/schema.ts';
import { AI_CONFIG, logAiUsage } from './aiConfig.ts';
import { ai, hasGeminiKey } from './gemini.ts';
import {
  formatSessionLabel,
  getDeclaredLevelLabel,
  mergeUniqueStrings,
  shouldTriggerContextSafeguard,
} from '../utils/memoryLogic.ts';
import { formatAiOperationError } from '../utils/aiModels.ts';

// Prevent overlapping summarization or rollover calls inside one server process
const activeSummarizations = new Set<number>();
const activeRollovers = new Set<number>();

export async function getStudentLearningProfile(userId: number, subjectId: number | null) {
  if (!subjectId) return null;
  const rows = await db
    .select()
    .from(studentLearningProfiles)
    .where(
      and(
        eq(studentLearningProfiles.userId, userId),
        eq(studentLearningProfiles.subjectId, subjectId),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

export function formatMemoryForTutorPrompt(params: {
  sessionMemory: SessionMemoryPayload | null;
  learningProfile: {
    understoodTopics: string[];
    difficulties: string[];
    teachingPreferences: string[];
    topicMastery: Record<string, string>;
    nextAction: string;
  } | null;
  declaredLevel?: number | null;
}): string {
  const parts: string[] = [];

  if (typeof params.declaredLevel === 'number' && params.declaredLevel >= 1 && params.declaredLevel <= 5) {
    const label = getDeclaredLevelLabel(params.declaredLevel);
    parts.push(
      `STUDENT DECLARED STARTING LEVEL (self-reported, separate from demonstrated mastery):\n` +
        `- ${params.declaredLevel}/5 (${label || 'Declared'})\n` +
        `- Treat this only as initial scaffolding preference; demonstrated mastery comes exclusively from evaluated student answers.`,
    );
  }

  if (params.learningProfile) {
    const p = params.learningProfile;
    if (
      p.understoodTopics.length > 0 ||
      p.difficulties.length > 0 ||
      p.teachingPreferences.length > 0 ||
      p.nextAction
    ) {
      parts.push(
        `PERSISTENT MODULE LEARNING PROFILE (Layer 3 — demonstrated student evidence):\n` +
          `- Demonstrated understood topics: ${p.understoodTopics.join(', ') || 'None confirmed yet'}\n` +
          `- Recurring difficulties / misconceptions: ${p.difficulties.join(', ') || 'None recorded'}\n` +
          `- Helpful teaching approaches: ${p.teachingPreferences.join(', ') || 'Standard step-by-step'}\n` +
          `- Recommended next action: ${p.nextAction || 'Continue current topic'}`,
      );
    }
  }

  if (params.sessionMemory) {
    const m = params.sessionMemory;
    parts.push(
      `CARRIED-OVER SESSION MEMORY (Layer 2 — structured summary from prior exchanges):\n` +
        `- Topics covered: ${m.topicsCovered.join(', ') || 'None'}\n` +
        (m.explainedConcepts?.length ? `- Concepts explained (not yet confirmed mastered unless listed below): ${m.explainedConcepts.join(', ')}\n` : '') +
        `- Demonstrated understood by student: ${m.understoodConcepts.join(', ') || 'None confirmed yet'}\n` +
        `- Current difficulties: ${m.difficulties.join(', ') || 'None noted'}\n` +
        (m.misconceptions?.length ? `- Misconceptions to watch for: ${m.misconceptions.join('; ')}\n` : '') +
        `- Exercises attempted: ${m.exercisesAttempted.join('; ') || 'None'}\n` +
        (m.studentAnswersHighlights?.length ? `- Notable student answers: ${m.studentAnswersHighlights.join('; ')}\n` : '') +
        `- Recent evaluations: ${m.evaluationsSummary.join('; ') || 'None'}\n` +
        (m.currentTeachingStage ? `- Previous stage: ${m.currentTeachingStage}\n` : '') +
        (m.effectiveDifficulty ? `- Effective difficulty: ${m.effectiveDifficulty}\n` : '') +
        `- Recommended next action: ${m.nextAction || 'Continue'}`,
    );
  }

  return parts.join('\n\n');
}

async function generateStructuredSummary(params: {
  userId: number;
  moduleName: string;
  currentStage: string;
  currentDifficulty: string;
  existingMemory: SessionMemoryPayload | null;
  messages: Array<{
    role: string;
    stage: string;
    content: string;
    evaluation: { verdict: string; misconception: string | null; feedbackSummary: string } | null;
  }>;
}): Promise<SessionMemoryPayload> {
  const transcript = params.messages
    .map((m) => {
      const evalNote = m.evaluation
        ? ` [eval: ${m.evaluation.verdict}${m.evaluation.misconception ? ` — ${m.evaluation.misconception}` : ''}${m.evaluation.feedbackSummary ? ` | ${m.evaluation.feedbackSummary}` : ''}]`
        : '';
      return `${m.role.toUpperCase()} (${m.stage}): ${m.content.slice(0, 800)}${evalNote}`;
    })
    .join('\n\n');

  const prompt = [
    `Module: ${params.moduleName}`,
    `Current teaching stage: ${params.currentStage}`,
    `Current effective difficulty: ${params.currentDifficulty}`,
    params.existingMemory
      ? `Prior carried-over session memory JSON:\n${JSON.stringify(params.existingMemory)}`
      : 'No prior session memory.',
    `Session conversation transcript to summarize:\n${transcript}`,
  ].join('\n\n');

  const interaction = await ai.interactions.create({
    model: AI_CONFIG.geminiLightModel,
    system_instruction: `Summarize a university tutoring session into strict structured JSON memory so the next tutoring session can continue seamlessly.

CRITICAL PEDAGOGICAL RULES:
- Put a concept in "understoodConcepts" or mark topicMastery as "solid" ONLY when the STUDENT actually demonstrated understanding through their own answer or exercise. NEVER mark a concept understood just because the tutor explained it.
- Keep concepts the tutor merely introduced inside "explainedConcepts".
- Preserve notable student answers, incorrect answers, misconceptions, exercises attempted, evaluations, teaching preferences, currentTeachingStage, effectiveDifficulty, and a concrete recommended nextAction.
- Be concise, accurate, and factual.`,
    input: prompt,
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          topicsCovered: { type: 'array', items: { type: 'string' } },
          explainedConcepts: { type: 'array', items: { type: 'string' } },
          understoodConcepts: { type: 'array', items: { type: 'string' } },
          difficulties: { type: 'array', items: { type: 'string' } },
          exercisesAttempted: { type: 'array', items: { type: 'string' } },
          studentAnswersHighlights: { type: 'array', items: { type: 'string' } },
          misconceptions: { type: 'array', items: { type: 'string' } },
          evaluationsSummary: { type: 'array', items: { type: 'string' } },
          teachingPreferences: { type: 'array', items: { type: 'string' } },
          currentTeachingStage: { type: 'string' },
          effectiveDifficulty: { type: 'string' },
          topicMasteryItems: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                topic: { type: 'string' },
                status: {
                  type: 'string',
                  enum: ['not_assessed', 'needs_review', 'developing', 'solid'],
                },
              },
              required: ['topic', 'status'],
            },
          },
          nextAction: { type: 'string' },
        },
        required: [
          'topicsCovered',
          'explainedConcepts',
          'understoodConcepts',
          'difficulties',
          'exercisesAttempted',
          'studentAnswersHighlights',
          'misconceptions',
          'evaluationsSummary',
          'teachingPreferences',
          'currentTeachingStage',
          'effectiveDifficulty',
          'topicMasteryItems',
          'nextAction',
        ],
      },
    },
  });

  const rawText = interaction.output_text?.trim() || '{}';
  const parsed = JSON.parse(rawText);

  const topicMastery: SessionMemoryPayload['topicMastery'] = {
    ...(params.existingMemory?.topicMastery || {}),
  };
  if (Array.isArray(parsed.topicMasteryItems)) {
    for (const item of parsed.topicMasteryItems) {
      if (
        item?.topic &&
        ['not_assessed', 'needs_review', 'developing', 'solid'].includes(item.status)
      ) {
        topicMastery[String(item.topic).slice(0, 80)] = item.status;
      }
    }
  }

  await logAiUsage({
    userId: params.userId,
    service: 'gemini_summary',
    model: AI_CONFIG.geminiLightModel,
    promptTokens: Math.ceil(prompt.length / 4),
    completionTokens: Math.ceil(rawText.length / 4),
    costUsd: null,
    cacheHit: false,
  });

  const existing = params.existingMemory;
  return {
    moduleName: params.moduleName,
    topicsCovered: mergeUniqueStrings(existing?.topicsCovered || [], Array.isArray(parsed.topicsCovered) ? parsed.topicsCovered : []),
    explainedConcepts: mergeUniqueStrings(existing?.explainedConcepts || [], Array.isArray(parsed.explainedConcepts) ? parsed.explainedConcepts : []),
    understoodConcepts: mergeUniqueStrings(existing?.understoodConcepts || [], Array.isArray(parsed.understoodConcepts) ? parsed.understoodConcepts : []),
    difficulties: mergeUniqueStrings(existing?.difficulties || [], Array.isArray(parsed.difficulties) ? parsed.difficulties : []),
    exercisesAttempted: mergeUniqueStrings(existing?.exercisesAttempted || [], Array.isArray(parsed.exercisesAttempted) ? parsed.exercisesAttempted : []),
    studentAnswersHighlights: mergeUniqueStrings(existing?.studentAnswersHighlights || [], Array.isArray(parsed.studentAnswersHighlights) ? parsed.studentAnswersHighlights : [], 10),
    misconceptions: mergeUniqueStrings(existing?.misconceptions || [], Array.isArray(parsed.misconceptions) ? parsed.misconceptions : [], 10),
    evaluationsSummary: mergeUniqueStrings(existing?.evaluationsSummary || [], Array.isArray(parsed.evaluationsSummary) ? parsed.evaluationsSummary : [], 10),
    teachingPreferences: mergeUniqueStrings(existing?.teachingPreferences || [], Array.isArray(parsed.teachingPreferences) ? parsed.teachingPreferences : [], 8),
    currentTeachingStage:
      typeof parsed.currentTeachingStage === 'string' && parsed.currentTeachingStage.trim()
        ? parsed.currentTeachingStage.trim().slice(0, 32)
        : params.currentStage,
    effectiveDifficulty:
      typeof parsed.effectiveDifficulty === 'string' && parsed.effectiveDifficulty.trim()
        ? parsed.effectiveDifficulty.trim().slice(0, 32)
        : params.currentDifficulty,
    topicMastery,
    nextAction: typeof parsed.nextAction === 'string' ? parsed.nextAction.trim().slice(0, 200) : '',
    updatedAt: new Date().toISOString(),
  };
}

async function upsertLayer3Profile(
  userId: number,
  subjectId: number | null,
  memory: SessionMemoryPayload,
) {
  if (!subjectId) return;
  const existingProfile = await getStudentLearningProfile(userId, subjectId);
  const mergedProfileMastery: Record<string, string> = {
    ...(existingProfile?.topicMastery || {}),
    ...memory.topicMastery,
  };
  await db
    .insert(studentLearningProfiles)
    .values({
      userId,
      subjectId,
      understoodTopics: memory.understoodConcepts,
      difficulties: memory.difficulties,
      teachingPreferences: memory.teachingPreferences,
      topicMastery: mergedProfileMastery,
      nextAction: memory.nextAction,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [studentLearningProfiles.userId, studentLearningProfiles.subjectId],
      set: {
        understoodTopics: mergeUniqueStrings(
          existingProfile?.understoodTopics || [],
          memory.understoodConcepts,
          20,
        ),
        difficulties: mergeUniqueStrings(
          existingProfile?.difficulties || [],
          memory.difficulties,
          20,
        ),
        teachingPreferences: mergeUniqueStrings(
          existingProfile?.teachingPreferences || [],
          memory.teachingPreferences,
          10,
        ),
        topicMastery: mergedProfileMastery,
        nextAction: memory.nextAction || existingProfile?.nextAction || '',
        updatedAt: new Date(),
      },
    });
}

/**
 * Internal context-size safeguard ONLY (keeps unusually long messages compressed
 * before the visible 20-message session rollover without closing the session).
 */
export async function maybeCompressSessionMemory(params: {
  userId: number;
  sessionId: number;
  subjectId: number | null;
  moduleName: string;
}): Promise<SessionMemoryPayload | null> {
  if (!hasGeminiKey()) return null;
  if (activeSummarizations.has(params.sessionId)) return null;

  const [session] = await db
    .select()
    .from(tutorSessions)
    .where(and(eq(tutorSessions.id, params.sessionId), eq(tutorSessions.userId, params.userId)))
    .limit(1);
  if (!session || session.status !== 'active') return session?.sessionMemory ?? null;

  const allMessages = await db
    .select()
    .from(tutorMessages)
    .where(and(eq(tutorMessages.sessionId, params.sessionId), eq(tutorMessages.userId, params.userId)))
    .orderBy(asc(tutorMessages.id));

  const lastSummarizedId = session.summarizedUpToMessageId ?? 0;
  const unsummarized = allMessages.filter((m) => m.id > lastSummarizedId);
  const unsummarizedChars = unsummarized.reduce((sum, m) => sum + m.content.length, 0);

  if (
    !shouldTriggerContextSafeguard({
      unsummarizedMessages: unsummarized.length,
      unsummarizedChars,
      charThreshold: AI_CONFIG.memoryCharThreshold,
    })
  ) {
    return session.sessionMemory ?? null;
  }

  const keepTail = Math.min(4, Math.floor(unsummarized.length / 3));
  const messagesToCompress = unsummarized.slice(0, unsummarized.length - keepTail);
  if (messagesToCompress.length < 4) return session.sessionMemory ?? null;
  const upToId = messagesToCompress[messagesToCompress.length - 1].id;
  if (upToId <= lastSummarizedId) return session.sessionMemory ?? null;

  activeSummarizations.add(params.sessionId);
  try {
    const updatedMemory = await generateStructuredSummary({
      userId: params.userId,
      moduleName: params.moduleName,
      currentStage: session.learningStage,
      currentDifficulty: session.difficulty,
      existingMemory: session.sessionMemory ?? null,
      messages: messagesToCompress,
    });

    await db
      .update(tutorSessions)
      .set({
        sessionMemory: updatedMemory,
        summarizedUpToMessageId: upToId,
        summaryExchangeCount: Math.floor(allMessages.length / 2),
        updatedAt: new Date(),
      })
      .where(and(eq(tutorSessions.id, params.sessionId), eq(tutorSessions.userId, params.userId)));

    await upsertLayer3Profile(params.userId, params.subjectId, updatedMemory);
    return updatedMemory;
  } catch (err) {
    console.warn(
      'Session context safeguard skipped:',
      formatAiOperationError('Session memory compression', err),
    );
    return session.sessionMemory ?? null;
  } finally {
    activeSummarizations.delete(params.sessionId);
  }
}

export interface SessionRolloverResult {
  rolledOver: boolean;
  archivedSession: typeof tutorSessions.$inferSelect | null;
  nextSession: typeof tutorSessions.$inferSelect | null;
  summary: SessionMemoryPayload | null;
  notice?: { title: string; message: string };
  error?: string;
}

/**
 * Performs an idempotent, transactional session rollover once a session reaches
 * the persisted-message threshold (production default: 20 messages).
 *
 * Guarantees:
 * - Summarizes the full session BEFORE archiving or creating the next session.
 * - If summarization fails, preserves the current session active and all messages intact.
 * - Uses conditional UPDATE ... WHERE status = 'active' inside a transaction so retries
 *   or concurrent requests never create duplicate successor sessions.
 * - NEVER deletes or duplicates raw tutor_messages.
 */
export async function summarizeFullSessionForRollover(params: {
  userId: number;
  sessionId: number;
  subjectId: number | null;
  moduleName: string;
  customSummaryGenerator?: (input: {
    moduleName: string;
    currentStage: string;
    currentDifficulty: string;
    existingMemory: SessionMemoryPayload | null;
    messages: Array<{
      role: string;
      stage: string;
      content: string;
      evaluation: { verdict: string; misconception: string | null; feedbackSummary: string } | null;
    }>;
  }) => Promise<SessionMemoryPayload>;
}): Promise<SessionRolloverResult> {
  if (activeRollovers.has(params.sessionId)) {
    return {
      rolledOver: false,
      archivedSession: null,
      nextSession: null,
      summary: null,
    };
  }

  activeRollovers.add(params.sessionId);
  try {
    const [session] = await db
      .select()
      .from(tutorSessions)
      .where(and(eq(tutorSessions.id, params.sessionId), eq(tutorSessions.userId, params.userId)))
      .limit(1);

    if (!session) {
      return { rolledOver: false, archivedSession: null, nextSession: null, summary: null };
    }

    // Already archived — idempotent return of existing successor session if present
    if (session.status !== 'active') {
      const [existingNext] = await db
        .select()
        .from(tutorSessions)
        .where(
          and(
            eq(tutorSessions.userId, params.userId),
            eq(tutorSessions.previousSessionId, session.id),
          ),
        )
        .limit(1);
      return {
        rolledOver: false,
        archivedSession: session,
        nextSession: existingNext ?? null,
        summary: session.sessionMemory ?? null,
      };
    }

    const allMessages = await db
      .select()
      .from(tutorMessages)
      .where(and(eq(tutorMessages.sessionId, params.sessionId), eq(tutorMessages.userId, params.userId)))
      .orderBy(asc(tutorMessages.id));

    if (allMessages.length < AI_CONFIG.sessionRolloverMessageThreshold) {
      return { rolledOver: false, archivedSession: null, nextSession: null, summary: session.sessionMemory ?? null };
    }

    if (!params.customSummaryGenerator && !hasGeminiKey()) {
      return {
        rolledOver: false,
        archivedSession: null,
        nextSession: null,
        summary: session.sessionMemory ?? null,
        error: 'Session summarization requires GEMINI_API_KEY; keeping current session open.',
      };
    }

    // Step 1: Generate summary BEFORE touching session status or creating a new session!
    let summary: SessionMemoryPayload;
    try {
      summary = params.customSummaryGenerator
        ? await params.customSummaryGenerator({
            moduleName: params.moduleName,
            currentStage: session.learningStage,
            currentDifficulty: session.difficulty,
            existingMemory: session.sessionMemory ?? null,
            messages: allMessages,
          })
        : await generateStructuredSummary({
            userId: params.userId,
            moduleName: params.moduleName,
            currentStage: session.learningStage,
            currentDifficulty: session.difficulty,
            existingMemory: session.sessionMemory ?? null,
            messages: allMessages,
          });
    } catch (sumErr) {
      const safeMsg = formatAiOperationError('Session summarization', sumErr);
      console.warn('Session rollover aborted safely (original session preserved):', safeMsg);
      return {
        rolledOver: false,
        archivedSession: null,
        nextSession: null,
        summary: session.sessionMemory ?? null,
        error: safeMsg,
      };
    }

    const lastMessageId = allMessages[allMessages.length - 1]?.id ?? null;

    // Step 2: Atomic transaction to archive old session and create exactly one successor
    const txResult = await db.transaction(async (tx) => {
      const [archived] = await tx
        .update(tutorSessions)
        .set({
          sessionMemory: summary,
          summarizedUpToMessageId: lastMessageId,
          summaryExchangeCount: Math.floor(allMessages.length / 2),
          status: 'archived',
          archivedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(tutorSessions.id, session.id),
            eq(tutorSessions.userId, params.userId),
            eq(tutorSessions.status, 'active'),
          ),
        )
        .returning();

      // Another concurrent worker already archived this session — abort creating duplicate!
      if (!archived) {
        const [existingNext] = await tx
          .select()
          .from(tutorSessions)
          .where(
            and(
              eq(tutorSessions.userId, params.userId),
              eq(tutorSessions.previousSessionId, session.id),
            ),
          )
          .limit(1);
        return { archived: null, nextSession: existingNext ?? null };
      }

      // Compute clean per-module sequential session number
      const seqResult = await tx
        .select({
          maxNum: sql<number>`coalesce(max(${tutorSessions.sessionNumber}), 0)::int`,
        })
        .from(tutorSessions)
        .where(
          session.subjectId
            ? and(
                eq(tutorSessions.userId, params.userId),
                eq(tutorSessions.subjectId, session.subjectId),
              )
            : eq(tutorSessions.userId, params.userId),
        );

      const nextNum = (seqResult[0]?.maxNum ?? 0) + 1;
      const validDifficulty =
        summary.effectiveDifficulty === 'intermediate' || summary.effectiveDifficulty === 'exam_ready'
          ? summary.effectiveDifficulty
          : session.difficulty;
      const validStages = [
        'diagnose',
        'explain',
        'demonstrate',
        'question',
        'evaluate',
        'adapt',
        'practice',
        'validate',
      ];
      const nextStage =
        summary.currentTeachingStage && validStages.includes(summary.currentTeachingStage)
          ? summary.currentTeachingStage
          : session.learningStage;

      const [nextSession] = await tx
        .insert(tutorSessions)
        .values({
          userId: params.userId,
          subjectId: session.subjectId,
          conceptId: session.conceptId,
          roadmapId: session.roadmapId,
          learningObjective: session.learningObjective,
          objectiveStatus: session.objectiveStatus,
          title: formatSessionLabel(nextNum),
          mode: session.mode,
          learningStage: nextStage,
          difficulty: validDifficulty,
          language: session.language,
          status: 'active',
          previousSessionId: session.id,
          sessionNumber: nextNum,
          sessionMemory: summary,
          summarizedUpToMessageId: null,
          summaryExchangeCount: 0,
        })
        .returning();

      return { archived, nextSession };
    });

    if (!txResult.archived || !txResult.nextSession) {
      return {
        rolledOver: false,
        archivedSession: null,
        nextSession: txResult.nextSession ?? null,
        summary,
      };
    }

    // Step 3: Persist Layer 3 learning profile (outside tx so non-fatal errors can't revert rollover)
    await upsertLayer3Profile(params.userId, params.subjectId, summary).catch((err) => {
      console.warn('Layer 3 profile update after rollover skipped:', err instanceof Error ? err.message : err);
    });

    return {
      rolledOver: true,
      archivedSession: txResult.archived,
      nextSession: txResult.nextSession,
      summary,
      notice: {
        title: 'Session summarized',
        message:
          'Your previous conversation has been saved. Your tutor has retained your learning progress and started a new session.',
      },
    };
  } finally {
    activeRollovers.delete(params.sessionId);
  }
}

/**
 * Lightweight deterministic update to Layer 3 profile immediately after an evaluated tutor turn
 * (ensures My Progress reflects real demonstrated evidence even before rollover).
 */
export async function updateProfileFromEvaluation(params: {
  userId: number;
  subjectId: number | null;
  conceptName: string | null;
  verdict: 'correct' | 'partial' | 'incorrect' | 'insufficient_answer';
  misconception: string | null;
}) {
  if (!params.subjectId || params.verdict === 'insufficient_answer') return;
  const concept = (params.conceptName || '').trim().slice(0, 90);
  if (!concept) return;

  const existing = await getStudentLearningProfile(params.userId, params.subjectId);
  const understood = existing?.understoodTopics || [];
  const diffs = existing?.difficulties || [];
  const mastery = { ...(existing?.topicMastery || {}) };

  const nextUnderstood =
    params.verdict === 'correct' ? mergeUniqueStrings(understood, [concept], 20) : understood;
  const nextDiffs =
    params.verdict === 'incorrect' || params.verdict === 'partial'
      ? mergeUniqueStrings(diffs, [params.misconception || concept], 20)
      : diffs;

  mastery[concept] =
    params.verdict === 'correct'
      ? 'solid'
      : params.verdict === 'partial'
        ? 'developing'
        : 'needs_review';

  const nextAction =
    params.verdict === 'correct'
      ? `Try an exam-style practice question on ${concept}.`
      : `Review ${concept} with a guided example before advancing.`;

  await db
    .insert(studentLearningProfiles)
    .values({
      userId: params.userId,
      subjectId: params.subjectId,
      understoodTopics: nextUnderstood,
      difficulties: nextDiffs,
      teachingPreferences: existing?.teachingPreferences || [],
      topicMastery: mastery,
      nextAction,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [studentLearningProfiles.userId, studentLearningProfiles.subjectId],
      set: {
        understoodTopics: nextUnderstood,
        difficulties: nextDiffs,
        topicMastery: mastery,
        nextAction,
        updatedAt: new Date(),
      },
    });
}
