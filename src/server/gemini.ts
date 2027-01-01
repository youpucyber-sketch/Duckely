import { GoogleGenAI } from '@google/genai';
import type {
  CitationRef,
  DefinitionItem,
  EvaluationPayload,
  KeyConceptItem,
  QuizQuestion,
} from '../db/schema.ts';
import type { RetrievedChunkResult, RawPageContent } from '../utils/rag.ts';
import type { DocumentType } from '../utils/classify.ts';
import type { LearningStage } from '../utils/mastery.ts';
import { formatAiOperationError } from '../utils/aiModels.ts';
import {
  validateAndNormalizeTimetableOutput,
  type TimetableExtractionResult,
} from '../utils/timetable.ts';
import { AI_CONFIG } from './aiConfig.ts';
import type { AdaptiveMilestoneUpdate, RoadmapObjectiveKind } from '../utils/roadmap.ts';
import {
  buildNeutralFallbackMilestones,
  inferObjectiveKind,
  validatePedagogicalAction,
} from '../utils/roadmap.ts';
import { getDeclaredLevelLabel } from '../utils/memoryLogic.ts';

const apiKey = process.env['GEMINI_API_KEY'];

export function hasGeminiKey(): boolean {
  return Boolean(apiKey && apiKey.trim().length > 10 && apiKey !== 'MY_GEMINI_API_KEY');
}

export const ai = new GoogleGenAI({
  apiKey: apiKey || '',
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

// Dedicated v1beta client for transcription and TTS
export const audioAi = new GoogleGenAI({
  apiKey: apiKey || '',
  apiVersion: 'v1beta',
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

export class AIConfigError extends Error {
  status = 503;
  code = 'AI_NOT_CONFIGURED';
  constructor(message = 'Gemini AI is not configured on this server. Add GEMINI_API_KEY in Secrets to enable live AI generation.') {
    super(message);
  }
}

function ensureKey() {
  if (!hasGeminiKey()) {
    throw new AIConfigError();
  }
}

function chunkToCitation(chunk: RetrievedChunkResult): CitationRef {
  return {
    documentId: chunk.documentId,
    chunkId: chunk.id,
    documentName: chunk.documentName,
    docType: chunk.docType,
    pageNumber: chunk.pageNumber,
    sectionTitle: chunk.sectionTitle,
    excerpt: chunk.excerpt,
    relevanceScore: chunk.score,
  };
}

export function formatSourcesForPrompt(chunks: RetrievedChunkResult[]): string {
  if (chunks.length === 0) {
    return 'NO RELEVANT COURSE PASSAGES FOUND IN THE STUDENT LIBRARY.';
  }
  return chunks
    .map((c, idx) => {
      const pageLabel = c.pageNumber ? `p. ${c.pageNumber}` : 'section n/a';
      const secLabel = c.sectionTitle ? ` · ${c.sectionTitle}` : '';
      return `[S${idx + 1}] Document: "${c.documentName}" (${c.docType}, ${pageLabel}${secLabel})\n${c.content}`;
    })
    .join('\n\n---\n\n');
}

export async function embedTexts(texts: string[]): Promise<Array<number[] | null>> {
  if (!hasGeminiKey() || texts.length === 0) {
    return texts.map(() => null);
  }
  try {
    const results: Array<number[] | null> = [];
    // Batch conservatively to stay responsive
    for (let i = 0; i < texts.length; i += 10) {
      const slice = texts.slice(i, i + 10);
      const response = await ai.models.embedContent({
        model: AI_CONFIG.geminiEmbeddingModel,
        contents: slice,
      });
      const embeddings = response.embeddings ?? [];
      for (let j = 0; j < slice.length; j++) {
        const vals = embeddings[j]?.values;
        results.push(Array.isArray(vals) && vals.length > 0 ? vals : null);
      }
    }
    return results;
  } catch (err) {
    console.error('Embedding generation failed; falling back to lexical BM25 retrieval:', err);
    return texts.map(() => null);
  }
}

export async function classifyDocumentWithAI(
  filename: string,
  textSample: string,
): Promise<{
  docType: DocumentType;
  confidence: number;
  needsReview: boolean;
  chapter: string;
  academicYear: string;
}> {
  ensureKey();
  const interaction = await ai.interactions.create({
    model: AI_CONFIG.geminiLightModel,
    system_instruction:
      'You classify university academic documents strictly from the filename and text sample. NEVER invent a professor name, academic year, or chapter title that does not literally appear in the input. Leave chapter or academicYear as empty string if absent.',
    input: `Filename: ${filename}\n\nDocument excerpt:\n${textSample.slice(0, 2400)}`,
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          docType: {
            type: 'string',
            enum: ['course', 'chapter', 'tp', 'exam', 'correction', 'notes', 'other'],
          },
          confidence: { type: 'number', description: 'Confidence between 0 and 1' },
          chapter: { type: 'string', description: 'Empty string if not explicitly stated' },
          academicYear: { type: 'string', description: 'Empty string if not explicitly stated' },
        },
        required: ['docType', 'confidence', 'chapter', 'academicYear'],
      },
    },
  });

  const parsed = JSON.parse(interaction.output_text?.trim() || '{}');
  const validTypes: DocumentType[] = ['course', 'chapter', 'tp', 'exam', 'correction', 'notes', 'other'];
  const docType: DocumentType = validTypes.includes(parsed.docType) ? parsed.docType : 'other';
  const confidence = Math.max(0, Math.min(1, Number(parsed.confidence) || 0.5));
  return {
    docType,
    confidence,
    needsReview: confidence < 0.72,
    chapter: typeof parsed.chapter === 'string' ? parsed.chapter.trim().slice(0, 120) : '',
    academicYear: typeof parsed.academicYear === 'string' ? parsed.academicYear.trim().slice(0, 40) : '',
  };
}

export async function ocrImageWithAI(base64Data: string, mimeType: string): Promise<string> {
  ensureKey();
  try {
    const interaction = await ai.interactions.create({
      model: AI_CONFIG.geminiLightModel,
      input: [
        { type: 'image', data: base64Data, mime_type: mimeType },
        {
          type: 'text',
          text: 'Transcribe all visible text, tables (use " | " between columns), headings, equations (in plain LaTeX or Unicode), and bullet points from this academic document image faithfully. Preserve row/column layout. Do not add explanations or invent missing text.',
        },
      ],
      store: false,
    });
    return (interaction.output_text ?? '').trim();
  } catch (err) {
    throw new Error(formatAiOperationError('Image text extraction (OCR)', err), { cause: err });
  }
}

export interface TutorTurnOutput {
  content: string;
  citations: CitationRef[];
  knowledgeOrigin: 'documents' | 'mixed' | 'general';
  hintText: string | null;
  nextStage: LearningStage;
  difficulty: 'beginner' | 'intermediate' | 'exam_ready';
  evaluation: EvaluationPayload | null;
  conceptName: string | null;
  objectiveUpdate: {
    shouldUpdate: boolean;
    objective: string;
    objectiveKind: RoadmapObjectiveKind;
    isNewObjective: boolean;
  } | null;
  roadmapUpdates: AdaptiveMilestoneUpdate[];
  nextRecommendedAction: string | null;
}

export async function runTutorTurn(params: {
  mode: 'tutor' | 'rag_chat';
  currentStage: LearningStage;
  difficulty: 'beginner' | 'intermediate' | 'exam_ready';
  language: string;
  subjectName: string;
  conceptName: string;
  history: Array<{ role: 'student' | 'tutor'; content: string; stage: string }>;
  studentMessage: string;
  retrievedChunks: RetrievedChunkResult[];
  requestHint?: boolean;
  memoryContext?: string;
  roadmapContext?: string;
  learningObjective?: string;
  objectiveStatus?: 'pending' | 'confirmed';
  declaredLevel?: number | null;
}): Promise<TutorTurnOutput> {
  ensureKey();
  const {
    mode,
    currentStage,
    difficulty,
    language,
    subjectName,
    conceptName,
    history,
    studentMessage,
    retrievedChunks,
    requestHint,
    memoryContext,
    roadmapContext,
    learningObjective,
    objectiveStatus,
    declaredLevel,
  } = params;

  const sourcesBlock = formatSourcesForPrompt(retrievedChunks);
  const recentHistory = history
    .slice(-AI_CONFIG.recentMessagesWindow)
    .map((m) => `${m.role === 'student' ? 'Student' : `Tutor (${m.stage})`}: ${m.content}`)
    .join('\n\n');

  const levelLabel = getDeclaredLevelLabel(declaredLevel);
  const declaredLevelNote =
    typeof declaredLevel === 'number' && declaredLevel >= 1 && declaredLevel <= 5
      ? `Student self-declared starting level for "${subjectName}": ${declaredLevel}/5 (${levelLabel || 'Declared'}). Use this to calibrate teaching pace, starting depth, and scaffolding. NEVER overwrite or treat self-declared level as verified mastery — verified mastery comes exclusively from demonstrated student answers.`
      : '';

  const objectiveNote =
    mode === 'tutor'
      ? objectiveStatus === 'pending'
        ? `CURRENT OBJECTIVE STATUS: PENDING. The student is telling you what they want to achieve in "${subjectName}". Identify their clear goal and set objectiveUpdate.shouldUpdate=true with a concise objective string and objectiveKind, then immediately begin addressing that goal (or ask one brief clarifying question only if truly vague).`
        : `CURRENT LEARNING OBJECTIVE: "${learningObjective || 'Understand this module clearly'}". If the student explicitly asks to change their goal (e.g., "stop theory and focus on exercises", "prepare for my exam instead"), set objectiveUpdate.shouldUpdate=true and objectiveUpdate.isNewObjective=true.`
      : '';

  const systemInstruction =
    mode === 'rag_chat'
      ? `You are Duckely AI Tutor operating in Source-Grounded Course Q&A mode for the university module "${subjectName}".
Respond in clear English unless the student explicitly writes in another language (preferred: ${language}).
${declaredLevelNote}
COURSE Q&A RULES (strict — distinct from Guided Tutor):
- Answer the student's question directly and clearly using the provided course sources [S1], [S2], ...
- Do NOT force the student through tutoring exercises, Socratic steps, or pedagogical stages.
- Do NOT mutate the Learning Roadmap (always leave roadmapUpdates empty and objectiveUpdate.shouldUpdate=false).
- Cite sources inline using [S1], [S2] ONLY if the passage genuinely supports the statement.
- NEVER fabricate document names, page numbers, citations, or official exam solutions.
- If the provided sources do NOT contain enough information, state that limitation clearly first, set knowledgeOrigin to "general" or "mixed", and clearly separate course facts from supplementary general knowledge.
- Populate usedSourceIndices with 1-based integers matching ONLY the [S#] passages you relied on.`
      : `You are Duckely AI Tutor, an adaptive personal university tutor for "${subjectName}" (focus: "${conceptName || subjectName}").
Respond in clear English unless the student explicitly writes in another language (preferred: ${language}).
${declaredLevelNote}
${objectiveNote}

ADAPTIVE PEDAGOGICAL TOOLKIT (NOT A FIXED SEQUENCE):
Available methods: diagnose | explain | demonstrate | question | evaluate | adapt | practice | validate.
CRITICAL: These 8 methods are flexible teaching TOOLS, NOT mandatory numbered steps!
- You may SKIP, REPEAT, COMBINE, or REORDER any method whenever it helps the student learn faster.
- Do NOT re-explain concepts the student already said they know or already demonstrated accurately.
- If the student says "I already understand X, let's move to Y": acknowledge their self-reported familiarity, emit a roadmapUpdate with action="mark_already_familiar" for X (NEVER "mark_completed" — self-report is NOT verified mastery!), set Y to "set_in_progress", and immediately teach Y.
- If the student demonstrates an independently correct, well-reasoned answer: set didEvaluateAnswer=true, verdict="correct", emit roadmapUpdate action="mark_completed" ONLY for that milestone, raise difficulty if appropriate, and move forward immediately.
- If the student gives an incorrect or confused answer: pinpoint the misconception, set didEvaluateAnswer=true, verdict="incorrect" or "partial", return to a clearer explanation or demonstration, and mark the milestone "needs_review" when appropriate.
- If the student asks to jump directly to exercises or exam problems: switch directly to "practice" and update the roadmap nextRecommendedAction.
- For Level 5 (advanced) students: skip introductory fluff and prioritize hard problems, subtle edge cases, exam-level reasoning, and gap finding.
- For Level 1 (starting from zero) students: scaffold gently from real prerequisites and core intuition, one focused concept at a time.

TEACHING RULES:
- Never dump giant textbook walls of text. Focus on ONE clear concept or problem at a time.
- Give hints BEFORE full solutions. If requestHint is true, put a progressive hint in hintText and guide the student to try again.
- Never claim a concept is mastered merely because you explained it — require actual student reasoning.
- Use uploaded course documents and cite [S1], [S2] ONLY from the provided sources block. Never fabricate citations.
- Distinguish uploaded course facts from supplementary general knowledge via knowledgeOrigin ("documents" | "mixed" | "general").
- Populate roadmapUpdates whenever milestone status or focus should evolve (actions: set_in_progress | mark_completed | mark_needs_review | mark_already_familiar | mark_skipped_by_student | add_milestone | reorder_milestone | update_description). Use insertAfterTitle with add_milestone/reorder_milestone to place prerequisites or follow-ups in the right spot without rewriting the whole roadmap.`;

  const prompt = [
    roadmapContext ? roadmapContext : '',
    memoryContext ? memoryContext : '',
    `RETRIEVED COURSE SOURCES:\n${sourcesBlock}`,
    `RECENT CONVERSATION (Layer 1):\n${recentHistory || '(Start of session)'}`,
    requestHint ? 'The student is explicitly asking for a HINT before seeing the full solution.' : '',
    `STUDENT MESSAGE:\n${studentMessage}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const interaction = await ai.interactions.create({
    model: AI_CONFIG.geminiTutorModel,
    system_instruction: systemInstruction,
    input: prompt,
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          content: {
            type: 'string',
            description: 'Markdown response for the student. Concise, structured, citing [S1] etc. where supported.',
          },
          usedSourceIndices: {
            type: 'array',
            items: { type: 'integer' },
          },
          knowledgeOrigin: {
            type: 'string',
            enum: ['documents', 'mixed', 'general'],
          },
          hintText: {
            type: 'string',
          },
          nextStage: {
            type: 'string',
            enum: ['diagnose', 'explain', 'demonstrate', 'question', 'evaluate', 'adapt', 'practice', 'validate'],
            description: 'The primary pedagogical tool used in this reply (free choice, not linear).',
          },
          difficulty: {
            type: 'string',
            enum: ['beginner', 'intermediate', 'exam_ready'],
          },
          conceptName: {
            type: 'string',
          },
          nextRecommendedAction: {
            type: 'string',
            description: 'Short plain-English suggestion for what the student should do next.',
          },
          didEvaluateAnswer: { type: 'boolean' },
          evaluation: {
            type: 'object',
            properties: {
              verdict: {
                type: 'string',
                enum: ['correct', 'partial', 'incorrect', 'insufficient_answer'],
              },
              misconception: { type: 'string' },
              feedbackSummary: { type: 'string' },
              nextStage: {
                type: 'string',
                enum: ['diagnose', 'explain', 'demonstrate', 'question', 'evaluate', 'adapt', 'practice', 'validate'],
              },
              difficultyAdjustment: {
                type: 'string',
                enum: ['decrease', 'maintain', 'increase'],
              },
              masteryDelta: { type: 'integer' },
            },
            required: ['verdict', 'misconception', 'feedbackSummary', 'nextStage', 'difficultyAdjustment', 'masteryDelta'],
          },
          objectiveUpdate: {
            type: 'object',
            properties: {
              shouldUpdate: { type: 'boolean' },
              objective: { type: 'string' },
              objectiveKind: {
                type: 'string',
                enum: ['foundations', 'review', 'exercises', 'exam_prep', 'diagnose_gaps', 'advanced', 'custom'],
              },
              isNewObjective: { type: 'boolean' },
            },
            required: ['shouldUpdate', 'objective', 'objectiveKind', 'isNewObjective'],
          },
          roadmapUpdates: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                milestoneTitle: { type: 'string' },
                action: {
                  type: 'string',
                  enum: [
                    'set_in_progress',
                    'mark_completed',
                    'mark_needs_review',
                    'mark_already_familiar',
                    'mark_skipped_by_student',
                    'add_milestone',
                    'reorder_milestone',
                    'update_description',
                  ],
                },
                description: { type: 'string' },
                evidenceNote: { type: 'string' },
                insertAfterTitle: { type: 'string' },
              },
              required: ['milestoneTitle', 'action'],
            },
          },
        },
        required: [
          'content',
          'usedSourceIndices',
          'knowledgeOrigin',
          'hintText',
          'nextStage',
          'difficulty',
          'conceptName',
          'nextRecommendedAction',
          'didEvaluateAnswer',
          'objectiveUpdate',
          'roadmapUpdates',
        ],
      },
    },
  });

  const raw = JSON.parse(interaction.output_text?.trim() || '{}');
  const indices: number[] = Array.isArray(raw.usedSourceIndices)
    ? raw.usedSourceIndices.filter((n: unknown) => typeof n === 'number' && n >= 1 && n <= retrievedChunks.length)
    : [];
  const uniqueIndices = Array.from(new Set(indices));
  const citations: CitationRef[] = uniqueIndices.map((idx) =>
    chunkToCitation(retrievedChunks[idx - 1]),
  );

  const validOrigins = ['documents', 'mixed', 'general'] as const;
  const knowledgeOrigin =
    citations.length === 0
      ? 'general'
      : validOrigins.includes(raw.knowledgeOrigin)
        ? raw.knowledgeOrigin
        : 'documents';

  const nextStage = validatePedagogicalAction(raw.nextStage, currentStage);
  const validDifficulties = ['beginner', 'intermediate', 'exam_ready'] as const;
  const nextDiff = validDifficulties.includes(raw.difficulty) ? raw.difficulty : difficulty;

  let evaluation: EvaluationPayload | null = null;
  if (raw.didEvaluateAnswer && raw.evaluation && mode === 'tutor') {
    const validVerdicts = ['correct', 'partial', 'incorrect', 'insufficient_answer'] as const;
    const verdict = validVerdicts.includes(raw.evaluation.verdict) ? raw.evaluation.verdict : 'partial';
    const validAdj = ['decrease', 'maintain', 'increase'] as const;
    evaluation = {
      verdict,
      misconception: typeof raw.evaluation.misconception === 'string' && raw.evaluation.misconception.trim()
        ? raw.evaluation.misconception.trim().slice(0, 240)
        : null,
      feedbackSummary: typeof raw.evaluation.feedbackSummary === 'string'
        ? raw.evaluation.feedbackSummary.trim().slice(0, 280)
        : '',
      nextStage: validatePedagogicalAction(raw.evaluation.nextStage, nextStage),
      difficultyAdjustment: validAdj.includes(raw.evaluation.difficultyAdjustment)
        ? raw.evaluation.difficultyAdjustment
        : 'maintain',
      masteryDelta: typeof raw.evaluation.masteryDelta === 'number'
        ? Math.max(-1, Math.min(1, Math.round(raw.evaluation.masteryDelta)))
        : 0,
    };
  }

  const validObjKinds: RoadmapObjectiveKind[] = [
    'foundations', 'review', 'exercises', 'exam_prep', 'diagnose_gaps', 'advanced', 'custom',
  ];
  const objectiveUpdate =
    mode === 'tutor' && raw.objectiveUpdate?.shouldUpdate && typeof raw.objectiveUpdate.objective === 'string' && raw.objectiveUpdate.objective.trim()
      ? {
          shouldUpdate: true,
          objective: raw.objectiveUpdate.objective.trim().slice(0, 200),
          objectiveKind: validObjKinds.includes(raw.objectiveUpdate.objectiveKind)
            ? raw.objectiveUpdate.objectiveKind
            : inferObjectiveKind(raw.objectiveUpdate.objective),
          isNewObjective: Boolean(raw.objectiveUpdate.isNewObjective),
        }
      : null;

  const validUpdateActions = [
    'set_in_progress',
    'mark_completed',
    'mark_needs_review',
    'mark_already_familiar',
    'mark_skipped_by_student',
    'add_milestone',
    'reorder_milestone',
    'update_description',
  ] as const;

  const roadmapUpdates: AdaptiveMilestoneUpdate[] =
    mode === 'tutor' && Array.isArray(raw.roadmapUpdates)
      ? raw.roadmapUpdates
          .filter(
            (u: Record<string, unknown>) =>
              u &&
              typeof u.milestoneTitle === 'string' &&
              u.milestoneTitle.trim().length > 0 &&
              validUpdateActions.includes(u.action as (typeof validUpdateActions)[number]),
          )
          .slice(0, 5)
          .map((u: Record<string, unknown>) => ({
            milestoneTitle: String(u.milestoneTitle).trim().slice(0, 120),
            action: u.action as AdaptiveMilestoneUpdate['action'],
            description: typeof u.description === 'string' ? u.description.trim().slice(0, 240) : undefined,
            evidenceNote: typeof u.evidenceNote === 'string' ? u.evidenceNote.trim().slice(0, 180) : undefined,
            insertAfterTitle: typeof u.insertAfterTitle === 'string' ? u.insertAfterTitle.trim().slice(0, 120) : undefined,
          }))
      : [];

  return {
    content: typeof raw.content === 'string' && raw.content.trim()
      ? raw.content.trim()
      : 'I could not generate a response from the available context. Please rephrase your question.',
    citations,
    knowledgeOrigin,
    hintText: typeof raw.hintText === 'string' && raw.hintText.trim() ? raw.hintText.trim() : null,
    nextStage,
    difficulty: nextDiff,
    evaluation,
    conceptName: typeof raw.conceptName === 'string' && raw.conceptName.trim() ? raw.conceptName.trim().slice(0, 80) : null,
    objectiveUpdate,
    roadmapUpdates,
    nextRecommendedAction:
      typeof raw.nextRecommendedAction === 'string' && raw.nextRecommendedAction.trim()
        ? raw.nextRecommendedAction.trim().slice(0, 200)
        : null,
  };
}

export interface GeneratedRoadmapSpec {
  title: string;
  summary: string;
  sourceBasis: 'course_documents' | 'mixed' | 'general_curriculum';
  sourceLimitationNote: string;
  nextRecommendedAction: string;
  milestones: Array<{
    title: string;
    description: string;
    prerequisites: string[];
    documentRefNames: string[];
  }>;
}

/**
 * Generates a tailored, objective-specific Learning Roadmap grounded primarily in
 * the student's uploaded course materials (never a fixed universal syllabus).
 */
export async function generateLearningRoadmapWithAI(params: {
  subjectName: string;
  subjectDescription?: string;
  declaredLevel: number | null;
  objective: string;
  objectiveKind: RoadmapObjectiveKind;
  language: string;
  documentSummaries: Array<{ documentName: string; section: string; headings: string[]; excerpt: string }>;
  existingCompletedTitles?: string[];
  demonstratedMasterySummary?: string;
  learningProfileSummary?: string;
}): Promise<GeneratedRoadmapSpec> {
  const hasDocs = params.documentSummaries.length > 0;
  const docNames = params.documentSummaries.map((d) => d.documentName);

  if (!hasGeminiKey()) {
    return {
      title: `${params.subjectName} — Learning Path`,
      summary: `Tailored study plan for "${params.objective}".`,
      sourceBasis: hasDocs ? 'mixed' : 'general_curriculum',
      sourceLimitationNote: hasDocs
        ? 'Generated locally because live AI generation is not configured.'
        : 'No documents uploaded yet; this is a general outline until you add course files.',
      nextRecommendedAction: 'Start with the first milestone and answer the tutor check question.',
      milestones: buildNeutralFallbackMilestones(params.subjectName, params.objectiveKind, docNames).map((m) => ({
        ...m,
        documentRefNames: docNames.slice(0, 1),
      })),
    };
  }

  const docsBlock = hasDocs
    ? params.documentSummaries
        .slice(0, 8)
        .map(
          (d, i) =>
            `[D${i + 1}] "${d.documentName}" (${d.section})\nHeadings: ${d.headings.slice(0, 8).join(' | ') || 'none detected'}\nExcerpt: ${d.excerpt.slice(0, 480)}`,
        )
        .join('\n\n')
    : 'NO COURSE DOCUMENTS UPLOADED YET FOR THIS MODULE.';

  const levelDesc =
    typeof params.declaredLevel === 'number'
      ? `${params.declaredLevel}/5 (${getDeclaredLevelLabel(params.declaredLevel) || 'Declared'})`
      : 'Not yet declared';

  const interaction = await ai.interactions.create({
    model: AI_CONFIG.geminiLightModel,
    system_instruction: `You are an academic curriculum planner for Duckely.
Create a concise, practical, personalized Learning Roadmap (4 to 8 milestones) strictly tailored to the student's university module, declared level, objective, and uploaded documents.

RULES:
- Respond in ${params.language === 'fr' ? 'French' : 'English'}.
- When uploaded documents exist, base the roadmap structure PRIMARILY on the actual headings/topics inside those documents and list matching filenames in documentRefNames.
- When NO documents exist (or they don't cover the objective), set sourceBasis="general_curriculum" and explain honestly in sourceLimitationNote that no official syllabus was provided yet. NEVER invent official course codes, professors, or syllabus claims.
- Adapt milestone depth to declaredLevel and objectiveKind:
  * Level 1 / foundations: start with genuine prerequisites and core intuition, progressing smoothly to practice and independent validation.
  * exercises / exam_prep: focus on targeted checks, worked patterns, graduated exercises, and exam-level independent problems.
  * Level 5 / advanced / diagnose_gaps: skip basic definitions; prioritize hard applications, edge cases, subtle misconceptions, and demanding synthesis problems.
- Keep milestone titles short (2–6 words) and descriptions clear (1 sentence).`,
    input: [
      `Module: ${params.subjectName}`,
      params.subjectDescription ? `Module description: ${params.subjectDescription}` : '',
      `Student declared level: ${levelDesc}`,
      `Learning objective: ${params.objective} (kind: ${params.objectiveKind})`,
      params.existingCompletedTitles?.length
        ? `Already verified completed topics (preserve relevance, do not force re-learning): ${params.existingCompletedTitles.join(', ')}`
        : '',
      params.demonstratedMasterySummary
        ? `Demonstrated concept mastery evidence:\n${params.demonstratedMasterySummary}`
        : '',
      params.learningProfileSummary
        ? `Student learning profile:\n${params.learningProfileSummary}`
        : '',
      `Uploaded course material:\n${docsBlock}`,
    ]
      .filter(Boolean)
      .join('\n\n'),
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          summary: { type: 'string' },
          sourceBasis: { type: 'string', enum: ['course_documents', 'mixed', 'general_curriculum'] },
          sourceLimitationNote: { type: 'string' },
          nextRecommendedAction: { type: 'string' },
          milestones: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string' },
                description: { type: 'string' },
                prerequisites: { type: 'array', items: { type: 'string' } },
                documentRefNames: { type: 'array', items: { type: 'string' } },
              },
              required: ['title', 'description', 'prerequisites', 'documentRefNames'],
            },
          },
        },
        required: ['title', 'summary', 'sourceBasis', 'sourceLimitationNote', 'nextRecommendedAction', 'milestones'],
      },
    },
  });

  const parsed = JSON.parse(interaction.output_text?.trim() || '{}');
  const rawMilestones = Array.isArray(parsed.milestones) ? parsed.milestones : [];
  const validMilestones = rawMilestones
    .filter((m: Record<string, unknown>) => m && typeof m.title === 'string' && m.title.trim().length > 0)
    .slice(0, 10)
    .map((m: Record<string, unknown>) => ({
      title: String(m.title).trim().slice(0, 90),
      description: typeof m.description === 'string' ? m.description.trim().slice(0, 220) : '',
      prerequisites: Array.isArray(m.prerequisites)
        ? m.prerequisites.map(String).map((s) => s.trim()).filter(Boolean).slice(0, 4)
        : [],
      documentRefNames: Array.isArray(m.documentRefNames)
        ? m.documentRefNames.map(String).filter((name) => docNames.includes(name)).slice(0, 3)
        : [],
    }));

  const validBases = ['course_documents', 'mixed', 'general_curriculum'] as const;
  return {
    title: typeof parsed.title === 'string' && parsed.title.trim()
      ? parsed.title.trim().slice(0, 120)
      : `${params.subjectName} — Learning Path`,
    summary: typeof parsed.summary === 'string' ? parsed.summary.trim().slice(0, 280) : '',
    sourceBasis: hasDocs
      ? validBases.includes(parsed.sourceBasis)
        ? parsed.sourceBasis
        : 'mixed'
      : 'general_curriculum',
    sourceLimitationNote:
      typeof parsed.sourceLimitationNote === 'string'
        ? parsed.sourceLimitationNote.trim().slice(0, 260)
        : hasDocs
          ? ''
          : 'No uploaded course documents were found yet. This roadmap uses a general structure until you add your files.',
    nextRecommendedAction:
      typeof parsed.nextRecommendedAction === 'string' && parsed.nextRecommendedAction.trim()
        ? parsed.nextRecommendedAction.trim().slice(0, 200)
        : 'Begin with the first milestone.',
    milestones:
      validMilestones.length >= 2
        ? validMilestones
        : buildNeutralFallbackMilestones(params.subjectName, params.objectiveKind, docNames).map((m) => ({
            ...m,
            documentRefNames: docNames.slice(0, 1),
          })),
  };
}

/**
 * Generates the real, personalized first tutor message for a brand-new Guided Tutor
 * session so a session is NEVER opened as an empty chat screen.
 */
export async function generateInitialTutorOpeningWithAI(params: {
  subjectName: string;
  declaredLevel: number | null;
  language: string;
  retrievedChunks: RetrievedChunkResult[];
  roadmapContext?: string;
  memoryContext?: string;
  objectiveMode: 'auto_foundations' | 'ask_objective_existing' | 'ask_objective_advanced';
}): Promise<{
  content: string;
  citations: CitationRef[];
  knowledgeOrigin: 'documents' | 'mixed' | 'general';
  stage: LearningStage;
  hintText: string | null;
}> {
  ensureKey();
  const levelLabel = getDeclaredLevelLabel(params.declaredLevel) || 'Not declared';
  const sourcesBlock = formatSourcesForPrompt(params.retrievedChunks);

  const modeInstruction =
    params.objectiveMode === 'auto_foundations'
      ? `The student selected Level 1/5 ("Starting from zero"). Their objective is ALREADY CLEAR: learn "${params.subjectName}" from the fundamentals.
DO NOT ask whether they want to start from zero or configure anything.
IMMEDIATELY start teaching the first genuine prerequisite/foundation concept from the roadmap (referencing [S1] etc. when available), keep it concise and clear, and end with ONE gentle check-for-understanding question.`
      : params.objectiveMode === 'ask_objective_advanced'
        ? `The student selected Level 5/5 ("Advanced understanding").
DO NOT start explaining basic definitions from scratch!
Briefly acknowledge their advanced starting level in "${params.subjectName}" and warmly ask what they want to tackle right now (for example: exam-level problems, difficult practical exercises, uncovering subtle gaps, or deep revision of a specific topic). Keep it short (3–5 sentences) and natural.`
        : `The student selected Level ${params.declaredLevel ?? 3}/5 ("${levelLabel}").
Acknowledge their declared starting level naturally in "${params.subjectName}" without lecturing from zero.
Ask clearly what they would like to accomplish in this session (e.g., review a chapter, understand a difficult concept, practice exercises, prepare for an exam, or test their knowledge to find weak spots). Keep it short (3–5 sentences) and focused.`;

  const systemInstruction = `You are Duckely AI Tutor opening a new personalized Guided Tutor session for "${params.subjectName}".
Respond in ${params.language === 'fr' ? 'French' : 'English'}.
${modeInstruction}
GROUNDING RULES:
- Cite [S1], [S2] ONLY if directly supported by the provided course sources block. Never invent citations or course facts.
- If no course sources are available and you introduce a foundational concept, set knowledgeOrigin="general" and briefly note you can tailor even closer once they upload their course slides/PDFs.`;

  const input = [
    params.roadmapContext || '',
    params.memoryContext || '',
    `RETRIEVED COURSE SOURCES:\n${sourcesBlock}`,
    'Generate the tutor opening message now.',
  ]
    .filter(Boolean)
    .join('\n\n');

  const interaction = await ai.interactions.create({
    model: AI_CONFIG.geminiTutorModel,
    system_instruction: systemInstruction,
    input,
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          content: { type: 'string' },
          usedSourceIndices: { type: 'array', items: { type: 'integer' } },
          knowledgeOrigin: { type: 'string', enum: ['documents', 'mixed', 'general'] },
          stage: {
            type: 'string',
            enum: ['diagnose', 'explain', 'demonstrate', 'question', 'evaluate', 'adapt', 'practice', 'validate'],
          },
          hintText: { type: 'string' },
        },
        required: ['content', 'usedSourceIndices', 'knowledgeOrigin', 'stage', 'hintText'],
      },
    },
  });

  const raw = JSON.parse(interaction.output_text?.trim() || '{}');
  const indices: number[] = Array.isArray(raw.usedSourceIndices)
    ? raw.usedSourceIndices.filter((n: unknown) => typeof n === 'number' && n >= 1 && n <= params.retrievedChunks.length)
    : [];
  const citations = Array.from(new Set(indices)).map((idx) => chunkToCitation(params.retrievedChunks[idx - 1]));
  const validOrigins = ['documents', 'mixed', 'general'] as const;
  const knowledgeOrigin =
    citations.length === 0
      ? 'general'
      : validOrigins.includes(raw.knowledgeOrigin)
        ? raw.knowledgeOrigin
        : 'documents';

  return {
    content: typeof raw.content === 'string' && raw.content.trim()
      ? raw.content.trim()
      : params.objectiveMode === 'auto_foundations'
        ? `Let's start **${params.subjectName}** step by step from the fundamentals. Tell me briefly what you already recognize about the topic, and we'll jump straight into the first building block.`
        : `Welcome back to **${params.subjectName}** (starting level: ${params.declaredLevel}/5). What would you like to focus on today — reviewing a chapter, practicing exercises, preparing for an exam, or testing your knowledge?`,
    citations,
    knowledgeOrigin,
    stage: validatePedagogicalAction(raw.stage, params.objectiveMode === 'auto_foundations' ? 'explain' : 'diagnose'),
    hintText: typeof raw.hintText === 'string' && raw.hintText.trim() ? raw.hintText.trim() : null,
  };
}

export async function generateFlashcardsFromChunks(params: {
  subjectName: string;
  count: number;
  language: string;
  chunks: RetrievedChunkResult[];
}): Promise<Array<{ question: string; answer: string; conceptName: string; sourceCitation: CitationRef | null }>> {
  ensureKey();
  const interaction = await ai.interactions.create({
    model: AI_CONFIG.geminiLightModel,
    system_instruction: `Create concise, high-retention, non-overlapping academic flashcards grounded strictly in the provided course passages. Write in ${params.language}. Set sourceIndex to the 1-based passage index supporting each card (0 if none). Never fabricate definitions absent from the source.`,
    input: `Subject: ${params.subjectName}\nGenerate exactly ${params.count} flashcards.\n\nSOURCES:\n${formatSourcesForPrompt(params.chunks)}`,
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            question: { type: 'string' },
            answer: { type: 'string' },
            conceptName: { type: 'string' },
            sourceIndex: { type: 'integer' },
          },
          required: ['question', 'answer', 'conceptName', 'sourceIndex'],
        },
      },
    },
  });

  const parsed = JSON.parse(interaction.output_text?.trim() || '[]');
  if (!Array.isArray(parsed)) return [];
  return parsed.slice(0, params.count).map((item) => {
    const idx = typeof item.sourceIndex === 'number' ? item.sourceIndex : 0;
    return {
      question: String(item.question || '').trim(),
      answer: String(item.answer || '').trim(),
      conceptName: String(item.conceptName || '').trim(),
      sourceCitation:
        idx >= 1 && idx <= params.chunks.length ? chunkToCitation(params.chunks[idx - 1]) : null,
    };
  }).filter((c) => c.question && c.answer);
}

export async function generateQuizOrExamFromChunks(params: {
  subjectName: string;
  quizType: 'quiz' | 'practice_exam';
  difficulty: 'beginner' | 'intermediate' | 'exam_ready';
  questionCount: number;
  language: string;
  chunks: RetrievedChunkResult[];
}): Promise<QuizQuestion[]> {
  ensureKey();
  const interaction = await ai.interactions.create({
    model: AI_CONFIG.geminiLightModel,
    system_instruction: `Create a ${params.quizType === 'practice_exam' ? 'practice examination' : 'focused study quiz'} for "${params.subjectName}" at ${params.difficulty} level, written in ${params.language}. Mix multiple-choice ("mcq", with 4 distinct options) and short-answer ("short_answer") questions. Provide clear explanations and set sourceIndex to the supporting [S#] passage. Never present this as a prediction of the official exam.`,
    input: `Generate ${params.questionCount} questions strictly grounded in these course passages:\n\n${formatSourcesForPrompt(params.chunks)}`,
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: ['mcq', 'short_answer'] },
            prompt: { type: 'string' },
            options: { type: 'array', items: { type: 'string' } },
            correctAnswer: { type: 'string' },
            explanation: { type: 'string' },
            conceptName: { type: 'string' },
            sourceIndex: { type: 'integer' },
          },
          required: ['type', 'prompt', 'options', 'correctAnswer', 'explanation', 'conceptName', 'sourceIndex'],
        },
      },
    },
  });

  const parsed = JSON.parse(interaction.output_text?.trim() || '[]');
  if (!Array.isArray(parsed)) return [];
  return parsed.slice(0, params.questionCount).map((item, i): QuizQuestion => {
    const idx = typeof item.sourceIndex === 'number' ? item.sourceIndex : 0;
    const qType: 'mcq' | 'short_answer' = item.type === 'short_answer' ? 'short_answer' : 'mcq';
    return {
      id: `q-${Date.now()}-${i + 1}`,
      type: qType,
      prompt: String(item.prompt || '').trim(),
      options: qType === 'mcq' && Array.isArray(item.options) ? item.options.map(String) : undefined,
      correctAnswer: String(item.correctAnswer || '').trim(),
      explanation: String(item.explanation || '').trim(),
      difficulty: params.difficulty,
      conceptName: String(item.conceptName || params.subjectName).trim(),
      sourceCitation:
        idx >= 1 && idx <= params.chunks.length ? chunkToCitation(params.chunks[idx - 1]) : null,
    };
  }).filter((q) => q.prompt && q.correctAnswer);
}

export async function generateStructuredStudyNotes(params: {
  subjectName: string;
  chapter: string;
  language: string;
  chunks: RetrievedChunkResult[];
}): Promise<{
  title: string;
  summaryMarkdown: string;
  keyConcepts: KeyConceptItem[];
  definitions: DefinitionItem[];
  citations: CitationRef[];
}> {
  ensureKey();
  const interaction = await ai.interactions.create({
    model: AI_CONFIG.geminiLightModel,
    system_instruction: `Create structured, chapter-organized study notes strictly grounded in the provided course passages. Respond in ${params.language}. Cite passages inline as [S1], [S2]. Never invent facts or references not supported by the source.`,
    input: `Subject: ${params.subjectName}\nChapter: ${params.chapter || 'General overview'}\n\nSOURCES:\n${formatSourcesForPrompt(params.chunks)}`,
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          summaryMarkdown: { type: 'string' },
          keyConcepts: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                explanation: { type: 'string' },
                sourceRef: { type: 'string' },
              },
              required: ['name', 'explanation', 'sourceRef'],
            },
          },
          definitions: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                term: { type: 'string' },
                definition: { type: 'string' },
                sourceRef: { type: 'string' },
              },
              required: ['term', 'definition', 'sourceRef'],
            },
          },
        },
        required: ['title', 'summaryMarkdown', 'keyConcepts', 'definitions'],
      },
    },
  });

  const parsed = JSON.parse(interaction.output_text?.trim() || '{}');
  return {
    title: String(parsed.title || `${params.subjectName} — Study Notes`).trim(),
    summaryMarkdown: String(parsed.summaryMarkdown || '').trim(),
    keyConcepts: Array.isArray(parsed.keyConcepts) ? parsed.keyConcepts : [],
    definitions: Array.isArray(parsed.definitions) ? parsed.definitions : [],
    citations: params.chunks.slice(0, 6).map(chunkToCitation),
  };
}

export async function extractModulesFromTimetable(
  pagesOrText: RawPageContent[] | string,
  existingModuleNames: string[] = [],
): Promise<TimetableExtractionResult> {
  ensureKey();

  const structuredText = Array.isArray(pagesOrText)
    ? pagesOrText
        .filter((p) => p.text.trim())
        .map((p) => `--- Page ${p.pageNumber} ---\n${p.text.trim()}`)
        .join('\n\n')
        .slice(0, 14000)
    : pagesOrText.slice(0, 14000);

  try {
    const interaction = await ai.interactions.create({
      model: AI_CONFIG.geminiLightModel,
      system_instruction: `You are an academic timetable structure analyzer for a university learning platform.
Your job is to distinguish ACTUAL TEACHABLE MODULES/SUBJECTS from broad academic CATEGORIES and TIMETABLE METADATA.

STRICT CLASSIFICATION RULES:
1. "module": An individual university subject/course a student actually studies and takes exams in (examples: "French", "English", "Python Programming", "Object-Oriented Programming", "Probability", "Thermodynamics").
2. "category": A broad grouping heading, teaching unit (UE), or department banner that contains multiple subordinate modules (examples: "Foreign Languages", "Langues étrangères", "Fundamental Modules", "UE Fondamentale", "Professional Skills", "Computer Science", "Sciences fondamentales").
   - CRITICAL EXAMPLE: If a row/heading says "Foreign Languages" and lists "French" and "English" underneath or alongside it, "Foreign Languages" MUST have kind="category", while "French" and "English" MUST each have kind="module" with parentCategory="Foreign Languages".
3. "schedule_metadata": Professor/instructor names, room numbers, amphitheatres, days, hours, groups (TD/TP/CM labels), semesters, ECTS credits, coefficients, or administrative titles.
4. "uncertain_item": Any entry where you cannot confidently tell whether it is an individual module or a heading/label. Set needsReview=true.

ADDITIONAL RULES:
- Interpret table columns separated by " | " and page markers "--- Page N ---".
- Merge repeated appearances of the same module across multiple days/slots into a single entry.
- Preserve module names and codes EXACTLY as written when present; leave code as "" if not explicitly printed.
- NEVER invent modules, codes, categories, or professors not present in the timetable.
- Include short verbatim evidence from the timetable row/line for every module or uncertain_item.`,
      input: `TIMETABLE CONTENT (preserving page boundaries and " | " column separators):\n\n${structuredText}`,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            categories: {
              type: 'array',
              items: { type: 'string' },
              description: 'General academic grouping headings found in the timetable (NOT individual modules).',
            },
            items: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  kind: {
                    type: 'string',
                    enum: ['module', 'category', 'schedule_metadata', 'uncertain_item'],
                  },
                  name: { type: 'string' },
                  code: { type: 'string', description: 'Exact course code if printed, otherwise empty string.' },
                  parentCategory: { type: 'string', description: 'Enclosing category heading if present, otherwise empty string.' },
                  evidence: { type: 'string', description: 'Brief line snippet from the timetable supporting this item.' },
                  confidence: { type: 'number', description: 'Confidence from 0 to 1.' },
                  needsReview: { type: 'boolean' },
                },
                required: ['kind', 'name', 'code', 'parentCategory', 'evidence', 'confidence', 'needsReview'],
              },
            },
          },
          required: ['categories', 'items'],
        },
      },
    });

    const parsed = JSON.parse(interaction.output_text?.trim() || '{}');
    const rawItems = Array.isArray(parsed.items) ? parsed.items : [];
    const rawCategories = Array.isArray(parsed.categories) ? parsed.categories : [];
    return validateAndNormalizeTimetableOutput(rawItems, rawCategories, existingModuleNames);
  } catch (err) {
    throw new Error(formatAiOperationError('Timetable extraction', err), { cause: err });
  }
}

export async function transcribeAudioBuffer(base64Audio: string, mimeType: string): Promise<string> {
  ensureKey();
  const interaction = await audioAi.interactions.create({
    model: AI_CONFIG.geminiTranscribeModel,
    input: [
      {
        type: 'audio',
        data: base64Audio,
        mime_type: mimeType || 'audio/webm',
      },
      {
        type: 'text',
        text: 'Transcribe the student speech verbatim in its original language. Return only the transcript.',
      },
    ],
    store: false,
  });
  return (interaction.output_text ?? '').trim();
}

export async function synthesizeSpeechWav(
  text: string,
  language = 'en',
  voice = 'Kore',
): Promise<{ data: string; mimeType: string }> {
  ensureKey();
  const cleanText = text.replace(/[#*_`>[\]]/g, '').slice(0, 1400).trim();
  const interaction = await audioAi.interactions.create({
    model: AI_CONFIG.geminiTtsModel,
    input: [
      {
        type: 'text',
        text: cleanText,
        annotations: [
          {
            type: 'speech_metadata',
            style: 'Warm, clear, patient university tutor explaining step by step',
          },
        ],
      },
    ],
    response_format: { type: 'audio' },
    generation_config: {
      speech_config: [
        {
          language: language === 'fr' ? 'fr-FR' : 'en-US',
          voice,
        },
      ],
    },
    store: false,
  });

  const audio = interaction.output_audio;
  if (!audio?.data) {
    throw new Error('Speech synthesis returned empty audio.');
  }
  return {
    data: audio.data,
    mimeType: audio.mime_type || 'audio/wav',
  };
}
