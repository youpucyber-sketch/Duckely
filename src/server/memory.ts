import { and, asc, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  studentLearningProfiles,
  tutorMessages,
  tutorSessions,
  type SessionMemoryPayload,
} from '../db/schema.ts';
import { AI_CONFIG, logAiUsage } from './aiConfig.ts';
import { ai, hasGeminiKey } from './gemini.ts';
import { mergeUniqueStrings, shouldTriggerMemorySummary } from '../utils/memoryLogic.ts';

// Prevent overlapping summarization calls for the same session inside one server process
const activeSummarizations = new Set<number>();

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
}): string {
  const parts: string[] = [];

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
      `COMPRESSED SESSION MEMORY (Layer 2 — earlier exchanges preserved):\n` +
        `- Topics covered: ${m.topicsCovered.join(', ') || 'None'}\n` +
        `- Understood by student: ${m.understoodConcepts.join(', ') || 'None confirmed yet'}\n` +
        `- Current difficulties: ${m.difficulties.join(', ') || 'None noted'}\n` +
        `- Exercises attempted: ${m.exercisesAttempted.join('; ') || 'None'}\n` +
        `- Recent evaluations: ${m.evaluationsSummary.join('; ') || 'None'}\n` +
        `- Next action: ${m.nextAction || 'Continue'}`,
    );
  }

  return parts.join('\n\n');
}

/**
 * Checks whether the session has crossed the Layer 2 compression threshold and, if so,
 * runs an idempotent Gemini summarization call while NEVER deleting raw tutor_messages.
 * Also merges demonstrated strengths and difficulties into Layer 3 (student_learning_profiles).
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
  if (!session) return null;

  const allMessages = await db
    .select()
    .from(tutorMessages)
    .where(and(eq(tutorMessages.sessionId, params.sessionId), eq(tutorMessages.userId, params.userId)))
    .orderBy(asc(tutorMessages.id));

  const lastSummarizedId = session.summarizedUpToMessageId ?? 0;
  const unsummarized = allMessages.filter((m) => m.id > lastSummarizedId);
  const unsummarizedChars = unsummarized.reduce((sum, m) => sum + m.content.length, 0);

  const shouldSummarize = shouldTriggerMemorySummary({
    totalMessages: allMessages.length,
    unsummarizedMessages: unsummarized.length,
    unsummarizedChars,
    exchangeThreshold: AI_CONFIG.memorySummaryExchangeThreshold,
    charThreshold: AI_CONFIG.memoryCharThreshold,
  });

  if (!shouldSummarize) {
    return session.sessionMemory ?? null;
  }

  // Keep the most recent tail messages verbatim in Layer 1; summarize everything up to that boundary
  const keepTail = Math.min(4, Math.floor(unsummarized.length / 3));
  const messagesToCompress = unsummarized.slice(0, unsummarized.length - keepTail);
  if (messagesToCompress.length < 4) return session.sessionMemory ?? null;

  const upToId = messagesToCompress[messagesToCompress.length - 1].id;
  if (upToId <= lastSummarizedId) return session.sessionMemory ?? null;

  activeSummarizations.add(params.sessionId);
  try {
    const existingMemory = session.sessionMemory;
    const transcript = messagesToCompress
      .map((m) => {
        const evalNote = m.evaluation ? ` [eval: ${m.evaluation.verdict}${m.evaluation.misconception ? ` — ${m.evaluation.misconception}` : ''}]` : '';
        return `${m.role.toUpperCase()} (${m.stage}): ${m.content.slice(0, 700)}${evalNote}`;
      })
      .join('\n\n');

    const prompt = [
      `Module: ${params.moduleName}`,
      existingMemory ? `Existing session memory JSON:\n${JSON.stringify(existingMemory)}` : 'No prior session memory.',
      `New exchanges to fold into memory:\n${transcript}`,
    ].join('\n\n');

    const interaction = await ai.interactions.create({
      model: AI_CONFIG.geminiLightModel,
      system_instruction:
        'Summarize a university tutoring session into strict structured JSON memory. CRITICAL RULE: Only put a concept in understoodConcepts or mark topicMastery as "solid" when the STUDENT demonstrated understanding through their own answer or exercise — NEVER merely because the tutor explained it. Be concise and factual.',
      input: prompt,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            topicsCovered: { type: 'array', items: { type: 'string' } },
            understoodConcepts: { type: 'array', items: { type: 'string' } },
            difficulties: { type: 'array', items: { type: 'string' } },
            exercisesAttempted: { type: 'array', items: { type: 'string' } },
            evaluationsSummary: { type: 'array', items: { type: 'string' } },
            teachingPreferences: { type: 'array', items: { type: 'string' } },
            topicMasteryItems: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  topic: { type: 'string' },
                  status: { type: 'string', enum: ['not_assessed', 'needs_review', 'developing', 'solid'] },
                },
                required: ['topic', 'status'],
              },
            },
            nextAction: { type: 'string' },
          },
          required: [
            'topicsCovered',
            'understoodConcepts',
            'difficulties',
            'exercisesAttempted',
            'evaluationsSummary',
            'teachingPreferences',
            'topicMasteryItems',
            'nextAction',
          ],
        },
      },
    });

    const parsed = JSON.parse(interaction.output_text?.trim() || '{}');
    const topicMastery: SessionMemoryPayload['topicMastery'] = {
      ...(existingMemory?.topicMastery || {}),
    };
    if (Array.isArray(parsed.topicMasteryItems)) {
      for (const item of parsed.topicMasteryItems) {
        if (item?.topic && ['not_assessed', 'needs_review', 'developing', 'solid'].includes(item.status)) {
          topicMastery[String(item.topic).slice(0, 80)] = item.status;
        }
      }
    }

    const updatedMemory: SessionMemoryPayload = {
      moduleName: params.moduleName,
      topicsCovered: mergeUniqueStrings(existingMemory?.topicsCovered || [], Array.isArray(parsed.topicsCovered) ? parsed.topicsCovered : []),
      understoodConcepts: mergeUniqueStrings(existingMemory?.understoodConcepts || [], Array.isArray(parsed.understoodConcepts) ? parsed.understoodConcepts : []),
      difficulties: mergeUniqueStrings(existingMemory?.difficulties || [], Array.isArray(parsed.difficulties) ? parsed.difficulties : []),
      exercisesAttempted: mergeUniqueStrings(existingMemory?.exercisesAttempted || [], Array.isArray(parsed.exercisesAttempted) ? parsed.exercisesAttempted : []),
      evaluationsSummary: mergeUniqueStrings(existingMemory?.evaluationsSummary || [], Array.isArray(parsed.evaluationsSummary) ? parsed.evaluationsSummary : [], 10),
      teachingPreferences: mergeUniqueStrings(existingMemory?.teachingPreferences || [], Array.isArray(parsed.teachingPreferences) ? parsed.teachingPreferences : [], 8),
      topicMastery,
      nextAction: typeof parsed.nextAction === 'string' ? parsed.nextAction.trim().slice(0, 180) : '',
      updatedAt: new Date().toISOString(),
    };

    // Update Layer 2 on the session (raw messages remain completely intact!)
    await db
      .update(tutorSessions)
      .set({
        sessionMemory: updatedMemory,
        summarizedUpToMessageId: upToId,
        summaryExchangeCount: Math.floor(allMessages.length / 2),
        updatedAt: new Date(),
      })
      .where(and(eq(tutorSessions.id, params.sessionId), eq(tutorSessions.userId, params.userId)));

    // Log token estimate for usage visibility
    await logAiUsage({
      userId: params.userId,
      service: 'gemini_summary',
      model: AI_CONFIG.geminiLightModel,
      promptTokens: Math.ceil(prompt.length / 4),
      completionTokens: Math.ceil((interaction.output_text?.length || 0) / 4),
      costUsd: null,
      cacheHit: false,
    });

    // Update Layer 3 persistent student learning profile scoped to user + module
    if (params.subjectId) {
      const existingProfile = await getStudentLearningProfile(params.userId, params.subjectId);
      const mergedProfileMastery: Record<string, string> = {
        ...(existingProfile?.topicMastery || {}),
        ...topicMastery,
      };
      await db
        .insert(studentLearningProfiles)
        .values({
          userId: params.userId,
          subjectId: params.subjectId,
          understoodTopics: updatedMemory.understoodConcepts,
          difficulties: updatedMemory.difficulties,
          teachingPreferences: updatedMemory.teachingPreferences,
          topicMastery: mergedProfileMastery,
          nextAction: updatedMemory.nextAction,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [studentLearningProfiles.userId, studentLearningProfiles.subjectId],
          set: {
            understoodTopics: mergeUniqueStrings(existingProfile?.understoodTopics || [], updatedMemory.understoodConcepts, 20),
            difficulties: mergeUniqueStrings(existingProfile?.difficulties || [], updatedMemory.difficulties, 20),
            teachingPreferences: mergeUniqueStrings(existingProfile?.teachingPreferences || [], updatedMemory.teachingPreferences, 10),
            topicMastery: mergedProfileMastery,
            nextAction: updatedMemory.nextAction || existingProfile?.nextAction || '',
            updatedAt: new Date(),
          },
        });
    }

    return updatedMemory;
  } catch (err) {
    console.warn('Session memory compression skipped:', err instanceof Error ? err.message : err);
    return session.sessionMemory ?? null;
  } finally {
    activeSummarizations.delete(params.sessionId);
  }
}

/**
 * Lightweight deterministic update to Layer 3 profile immediately after an evaluated tutor turn
 * (ensures My Progress reflects real demonstrated evidence even before 10 exchanges accumulate).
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
    params.verdict === 'correct' ? 'solid' : params.verdict === 'partial' ? 'developing' : 'needs_review';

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
