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
    declaredLevel,
  } = params;

  const sourcesBlock = formatSourcesForPrompt(retrievedChunks);
  const recentHistory = history
    .slice(-AI_CONFIG.recentMessagesWindow)
    .map((m) => `${m.role === 'student' ? 'Student' : `Tutor (${m.stage})`}: ${m.content}`)
    .join('\n\n');

  const declaredLevelNote =
    typeof declaredLevel === 'number' && declaredLevel >= 1 && declaredLevel <= 5
      ? `Student self-declared starting level for this module: ${declaredLevel}/5 (use only to calibrate initial tone and scaffolding; NEVER assume mastery without demonstrated student answers).`
      : '';

  const systemInstruction =
    mode === 'rag_chat'
      ? `You are Duckely AI Tutor operating in Source-Grounded Q&A mode for the university module "${subjectName}".
Respond in clear English unless the student explicitly writes in another language (preferred: ${language}).
${declaredLevelNote}
GROUNDING RULES (strict):
- Answer primarily from the provided course sources [S1], [S2], ...
- Cite sources inline using [S1], [S2] ONLY if the passage genuinely supports the statement.
- NEVER fabricate document names, page numbers, citations, or official exam solutions.
- If the provided sources do NOT contain enough information, state that limitation clearly first, set knowledgeOrigin to "general" or "mixed", and clearly separate course facts from supplementary general knowledge.
- Populate usedSourceIndices with 1-based integers matching ONLY the [S#] passages you relied on.`
      : `You are Duckely AI Tutor, a clear, focused university tutor for "${subjectName}" (focus concept: "${conceptName || 'general course topic'}").
Respond in clear English unless the student explicitly writes in another language (preferred: ${language}).
${declaredLevelNote}
PEDAGOGICAL LOOP:
DIAGNOSE -> EXPLAIN -> DEMONSTRATE -> QUESTION -> EVALUATE -> ADAPT -> PRACTICE -> VALIDATE.
Current stage: ${currentStage}. Current difficulty: ${difficulty}.
RULES:
- NEVER dump long textbook walls of text. Teach ONE focused concept step at a time (concise, respectful, clear).
- Always end with an engaging question or micro-task that checks real reasoning (unless giving a hint requested by the student).
- Give hints BEFORE revealing complete solutions. If requestHint is true, provide ONLY a progressive hint in hintText and guide the student to try again.
- When the student answers a previous question, fill the evaluation object honestly (verdict: correct | partial | incorrect | insufficient_answer, pinpoint any misconception, recommend difficultyAdjustment and masteryDelta: +1 for correct independent answer, 0 for partial/unclear, -1 for incorrect).
- Never claim a student mastered a topic simply because you explained it — require demonstrated reasoning.
- Use examples from the student's uploaded documents whenever available.
- Cite sources inline using [S1], [S2] ONLY from the provided sources block. Never fabricate citations.
- Distinguish clearly between uploaded document facts and supplementary general knowledge via knowledgeOrigin ("documents" | "mixed" | "general").`;

  const prompt = [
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
            description: '1-based indices of passages from RETRIEVED COURSE SOURCES actually used.',
          },
          knowledgeOrigin: {
            type: 'string',
            enum: ['documents', 'mixed', 'general'],
          },
          hintText: {
            type: 'string',
            description: 'Optional guiding hint if helpful, or empty string.',
          },
          nextStage: {
            type: 'string',
            enum: ['diagnose', 'explain', 'demonstrate', 'question', 'evaluate', 'adapt', 'practice', 'validate'],
          },
          difficulty: {
            type: 'string',
            enum: ['beginner', 'intermediate', 'exam_ready'],
          },
          conceptName: {
            type: 'string',
            description: 'Short name of the primary concept being taught (2-5 words), or empty string.',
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
        },
        required: [
          'content',
          'usedSourceIndices',
          'knowledgeOrigin',
          'hintText',
          'nextStage',
          'difficulty',
          'conceptName',
          'didEvaluateAnswer',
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

  const validStages: LearningStage[] = [
    'diagnose', 'explain', 'demonstrate', 'question', 'evaluate', 'adapt', 'practice', 'validate',
  ];
  const nextStage: LearningStage = validStages.includes(raw.nextStage) ? raw.nextStage : currentStage;
  const validDifficulties = ['beginner', 'intermediate', 'exam_ready'] as const;
  const nextDiff = validDifficulties.includes(raw.difficulty) ? raw.difficulty : difficulty;

  let evaluation: EvaluationPayload | null = null;
  if (raw.didEvaluateAnswer && raw.evaluation && mode === 'tutor') {
    evaluation = {
      verdict: raw.evaluation.verdict || 'partial',
      misconception: raw.evaluation.misconception?.trim() || null,
      feedbackSummary: raw.evaluation.feedbackSummary?.trim() || '',
      nextStage: validStages.includes(raw.evaluation.nextStage) ? raw.evaluation.nextStage : nextStage,
      difficultyAdjustment: raw.evaluation.difficultyAdjustment || 'maintain',
      masteryDelta: typeof raw.evaluation.masteryDelta === 'number' ? raw.evaluation.masteryDelta : 0,
    };
  }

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
