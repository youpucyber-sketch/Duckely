import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import multer from 'multer';
import path from 'path';
import { fileURLToPath } from 'url';
import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { createServer as createViteServer } from 'vite';

import { db } from './src/db/index.ts';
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
} from './src/db/schema.ts';
import { requireAuth, type AuthRequest } from './src/middleware/auth.ts';
import {
  getMoodleConnection,
  getOrCreateUser,
  getQuizAttemptsForUser,
  getRetrievableChunksForUser,
  getSessionWithMessages,
  getUserWorkspaceData,
  recordConceptEvidence,
} from './src/server/repository.ts';
import { extractDocumentContent } from './src/server/extract.ts';
import {
  AIConfigError,
  classifyDocumentWithAI,
  embedTexts,
  generateFlashcardsFromChunks,
  generateQuizOrExamFromChunks,
  generateStructuredStudyNotes,
  hasGeminiKey,
  runTutorTurn,
  synthesizeSpeechWav,
  transcribeAudioBuffer,
} from './src/server/gemini.ts';
import { heuristicClassifyDocument } from './src/utils/classify.ts';
import { chunkDocumentText, hybridRetrieve } from './src/utils/rag.ts';
import { reviewFlashcardSM2, type SM2Quality } from './src/utils/sm2.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json({ limit: '10mb' }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 15 * 1024 * 1024, // 15 MB per file
    files: 8,
  },
});

// Resolve DB user record once per authenticated API request
async function ensureDbUser(req: AuthRequest): Promise<number> {
  if (req.dbUserId) return req.dbUserId;
  const user = await getOrCreateUser(
    req.user!.uid,
    req.user!.email ?? '',
    req.user!.name,
  );
  req.dbUserId = user.id;
  return user.id;
}

function handleError(res: Response, err: unknown, fallback = 'Request failed') {
  console.error(fallback, err);
  if (err instanceof AIConfigError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  if (err instanceof z.ZodError) {
    res.status(400).json({ error: err.issues[0]?.message || 'Invalid input payload' });
    return;
  }
  const msg = err instanceof Error ? err.message : fallback;
  res.status(500).json({ error: msg });
}

// Public health/status endpoint (no sensitive internals)
app.get('/api/status', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    aiConfigured: hasGeminiKey(),
    storage: 'postgresql',
  });
});

// Workspace bootstrap (strictly per authenticated student)
app.get('/api/workspace', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const data = await getUserWorkspaceData(userId);
    const [moodle, attempts] = await Promise.all([
      getMoodleConnection(userId),
      getQuizAttemptsForUser(userId),
    ]);
    res.json({
      isDemoPreview: false,
      aiConfigured: hasGeminiKey(),
      ...data,
      moodleConnection: moodle,
      quizAttempts: attempts,
    });
  } catch (err) {
    handleError(res, err, 'Failed to load workspace');
  }
});

// Subjects CRUD
const subjectSchema = z.object({
  name: z.string().trim().min(1).max(100),
  code: z.string().trim().max(24).optional().default(''),
  description: z.string().trim().max(400).optional().default(''),
  accentColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional().default('#1E3A8A'),
});

app.post('/api/subjects', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const parsed = subjectSchema.parse(req.body);
    const [created] = await db
      .insert(subjects)
      .values({ userId, ...parsed })
      .returning();
    res.status(201).json({ subject: created });
  } catch (err) {
    handleError(res, err, 'Failed to create subject');
  }
});

app.delete('/api/subjects/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'Invalid subject ID' });
      return;
    }
    const deleted = await db
      .delete(subjects)
      .where(and(eq(subjects.id, id), eq(subjects.userId, userId)))
      .returning();
    if (!deleted.length) {
      res.status(404).json({ error: 'Subject not found' });
      return;
    }
    res.json({ deleted: true });
  } catch (err) {
    handleError(res, err, 'Failed to delete subject');
  }
});

// Multi-file document upload, extraction, duplicate check, classification, chunking, embedding
app.post('/api/documents/upload', requireAuth, upload.array('files', 8), async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const files = (req.files as Express.Multer.File[]) || [];
    if (files.length === 0) {
      res.status(400).json({ error: 'Please select at least one file to upload.' });
      return;
    }

    const rawSubjectId = req.body?.subjectId ? Number(req.body.subjectId) : null;
    let validSubjectId: number | null = null;
    if (rawSubjectId && Number.isInteger(rawSubjectId)) {
      const owns = await db
        .select({ id: subjects.id })
        .from(subjects)
        .where(and(eq(subjects.id, rawSubjectId), eq(subjects.userId, userId)))
        .limit(1);
      if (owns.length) validSubjectId = rawSubjectId;
    }

    const results: Array<{
      document?: unknown;
      duplicateOf?: string;
      error?: string;
      filename: string;
    }> = [];

    for (const file of files) {
      try {
        const extracted = await extractDocumentContent(
          file.buffer,
          file.originalname,
          file.mimetype,
        );

        // Duplicate detection via SHA-256 content hash
        const existingDup = await db
          .select({ id: documents.id, originalFilename: documents.originalFilename })
          .from(documents)
          .where(and(eq(documents.userId, userId), eq(documents.contentHash, extracted.contentHash)))
          .limit(1);

        if (existingDup.length > 0 && req.body?.allowDuplicates !== 'true') {
          results.push({
            filename: file.originalname,
            duplicateOf: existingDup[0].originalFilename,
            error: `Duplicate detected: identical content already exists as "${existingDup[0].originalFilename}".`,
          });
          continue;
        }

        // Classification: AI if configured, otherwise honest deterministic heuristic
        let classification = heuristicClassifyDocument(file.originalname, extracted.fullText);
        if (hasGeminiKey()) {
          try {
            classification = await classifyDocumentWithAI(file.originalname, extracted.fullText);
          } catch (classErr) {
            console.error('AI classification failed, using heuristic fallback:', classErr);
          }
        }

        const [docRow] = await db
          .insert(documents)
          .values({
            userId,
            subjectId: validSubjectId,
            originalFilename: file.originalname.slice(0, 220),
            mimeType: file.mimetype || 'application/octet-stream',
            fileSizeBytes: file.size,
            contentHash: extracted.contentHash,
            docType: classification.docType,
            classificationConfidence: classification.confidence,
            classificationNeedsReview: classification.needsReview,
            chapter: classification.chapter,
            academicYear: classification.academicYear,
            sourceProvenance: 'manual_upload',
            status: 'ready',
            pageCount: extracted.pageCount,
            wordCount: extracted.wordCount,
            extractedText: extracted.fullText.slice(0, 200000),
          })
          .returning();

        const chunks = chunkDocumentText(extracted.pages);
        const embeddings = await embedTexts(chunks.slice(0, 80).map((c) => c.content));

        if (chunks.length > 0) {
          await db.insert(documentChunks).values(
            chunks.map((c, idx) => ({
              documentId: docRow.id,
              userId,
              chunkIndex: c.chunkIndex,
              pageNumber: c.pageNumber,
              sectionTitle: c.sectionTitle,
              content: c.content,
              tokenEstimate: c.tokenEstimate,
              embedding: embeddings[idx] ?? null,
            })),
          );
        }

        results.push({
          filename: file.originalname,
          document: { ...docRow, chunkCount: chunks.length },
        });
      } catch (fileErr) {
        console.error('File processing failed:', file.originalname, fileErr);
        results.push({
          filename: file.originalname,
          error: fileErr instanceof Error ? fileErr.message : 'Failed to extract document text.',
        });
      }
    }

    res.status(201).json({ results });
  } catch (err) {
    handleError(res, err, 'Upload failed');
  }
});

// Get single document with extracted text and chunk preview
app.get('/api/documents/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'Invalid document ID' });
      return;
    }
    const [doc] = await db
      .select()
      .from(documents)
      .where(and(eq(documents.id, id), eq(documents.userId, userId)))
      .limit(1);
    if (!doc) {
      res.status(404).json({ error: 'Document not found' });
      return;
    }
    const chunks = await db
      .select({
        id: documentChunks.id,
        chunkIndex: documentChunks.chunkIndex,
        pageNumber: documentChunks.pageNumber,
        sectionTitle: documentChunks.sectionTitle,
        content: documentChunks.content,
        tokenEstimate: documentChunks.tokenEstimate,
      })
      .from(documentChunks)
      .where(and(eq(documentChunks.documentId, id), eq(documentChunks.userId, userId)))
      .orderBy(asc(documentChunks.chunkIndex))
      .limit(60);

    res.json({ document: doc, chunks });
  } catch (err) {
    handleError(res, err, 'Failed to fetch document');
  }
});

// Manual correction of document classification / metadata
const updateDocSchema = z.object({
  subjectId: z.number().int().nullable().optional(),
  docType: z.enum(['course', 'chapter', 'tp', 'exam', 'correction', 'notes', 'other']).optional(),
  chapter: z.string().trim().max(120).optional(),
  academicYear: z.string().trim().max(40).optional(),
  classificationNeedsReview: z.boolean().optional(),
});

app.patch('/api/documents/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'Invalid document ID' });
      return;
    }
    const parsed = updateDocSchema.parse(req.body);
    if (parsed.subjectId) {
      const owns = await db
        .select({ id: subjects.id })
        .from(subjects)
        .where(and(eq(subjects.id, parsed.subjectId), eq(subjects.userId, userId)))
        .limit(1);
      if (!owns.length) {
        res.status(400).json({ error: 'Selected subject does not exist.' });
        return;
      }
    }
    const [updated] = await db
      .update(documents)
      .set({
        ...parsed,
        classificationNeedsReview: parsed.classificationNeedsReview ?? false,
        updatedAt: new Date(),
      })
      .where(and(eq(documents.id, id), eq(documents.userId, userId)))
      .returning();

    if (!updated) {
      res.status(404).json({ error: 'Document not found' });
      return;
    }
    res.json({ document: updated });
  } catch (err) {
    handleError(res, err, 'Failed to update document');
  }
});

app.delete('/api/documents/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'Invalid document ID' });
      return;
    }
    const deleted = await db
      .delete(documents)
      .where(and(eq(documents.id, id), eq(documents.userId, userId)))
      .returning();
    if (!deleted.length) {
      res.status(404).json({ error: 'Document not found' });
      return;
    }
    res.json({ deleted: true });
  } catch (err) {
    handleError(res, err, 'Failed to delete document');
  }
});

// Direct hybrid RAG passage search endpoint
app.post('/api/rag/search', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const parsed = z
      .object({
        query: z.string().trim().min(1).max(500),
        subjectId: z.number().int().nullable().optional(),
        topK: z.number().int().min(1).max(12).optional().default(5),
      })
      .parse(req.body);

    const chunks = await getRetrievableChunksForUser(userId, parsed.subjectId);
    const [qEmb] = await embedTexts([parsed.query]);
    const hits = hybridRetrieve(parsed.query, qEmb ?? null, chunks, parsed.topK);
    res.json({ results: hits, retrievalMode: qEmb ? 'hybrid_semantic_lexical' : 'lexical_bm25' });
  } catch (err) {
    handleError(res, err, 'Search failed');
  }
});

// Tutor sessions
app.post('/api/tutor/sessions', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const parsed = z
      .object({
        subjectId: z.number().int().nullable().optional(),
        title: z.string().trim().min(1).max(140),
        mode: z.enum(['tutor', 'rag_chat']).optional().default('tutor'),
        difficulty: z.enum(['beginner', 'intermediate', 'exam_ready']).optional().default('beginner'),
        language: z.enum(['en', 'fr']).optional().default('en'),
      })
      .parse(req.body);

    const [created] = await db
      .insert(tutorSessions)
      .values({
        userId,
        subjectId: parsed.subjectId ?? null,
        title: parsed.title,
        mode: parsed.mode,
        difficulty: parsed.difficulty,
        language: parsed.language,
        learningStage: parsed.mode === 'tutor' ? 'diagnose' : 'explain',
      })
      .returning();

    res.status(201).json({ session: { ...created, messages: [] } });
  } catch (err) {
    handleError(res, err, 'Failed to create tutor session');
  }
});

app.get('/api/tutor/sessions/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'Invalid session ID' });
      return;
    }
    const session = await getSessionWithMessages(userId, id);
    if (!session) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }
    res.json({ session });
  } catch (err) {
    handleError(res, err, 'Failed to load tutor session');
  }
});

app.delete('/api/tutor/sessions/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const id = Number(req.params.id);
    await db
      .delete(tutorSessions)
      .where(and(eq(tutorSessions.id, id), eq(tutorSessions.userId, userId)));
    res.json({ deleted: true });
  } catch (err) {
    handleError(res, err, 'Failed to delete session');
  }
});

// Send message in Tutor or Source-Grounded Q&A mode
app.post('/api/tutor/sessions/:id/message', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const sessionId = Number(req.params.id);
    const parsed = z
      .object({
        message: z.string().trim().min(1).max(3000),
        requestHint: z.boolean().optional().default(false),
        language: z.enum(['en', 'fr']).optional(),
      })
      .parse(req.body);

    const sessionData = await getSessionWithMessages(userId, sessionId);
    if (!sessionData) {
      res.status(404).json({ error: 'Tutor session not found' });
      return;
    }

    let subjectName = 'General Studies';
    if (sessionData.subjectId) {
      const [subj] = await db
        .select({ name: subjects.name })
        .from(subjects)
        .where(and(eq(subjects.id, sessionData.subjectId), eq(subjects.userId, userId)))
        .limit(1);
      if (subj) subjectName = subj.name;
    }

    // Persist student message first
    const [studentMsg] = await db
      .insert(tutorMessages)
      .values({
        sessionId,
        userId,
        role: 'student',
        stage: sessionData.learningStage,
        content: parsed.message,
        citations: [],
        knowledgeOrigin: 'documents',
      })
      .returning();

    // Retrieve relevant document passages scoped to this student (and subject if set)
    const candidateChunks = await getRetrievableChunksForUser(userId, sessionData.subjectId);
    const [qEmb] = await embedTexts([`${parsed.message} ${sessionData.title}`]);
    const retrieved = hybridRetrieve(parsed.message, qEmb ?? null, candidateChunks, 5);

    const turn = await runTutorTurn({
      mode: sessionData.mode as 'tutor' | 'rag_chat',
      currentStage: sessionData.learningStage as never,
      difficulty: sessionData.difficulty as 'beginner' | 'intermediate' | 'exam_ready',
      language: parsed.language || sessionData.language || 'en',
      subjectName,
      conceptName: sessionData.title,
      history: sessionData.messages.map((m) => ({
        role: m.role as 'student' | 'tutor',
        content: m.content,
        stage: m.stage,
      })),
      studentMessage: parsed.message,
      retrievedChunks: retrieved,
      requestHint: parsed.requestHint,
    });

    const [tutorMsg] = await db
      .insert(tutorMessages)
      .values({
        sessionId,
        userId,
        role: 'tutor',
        stage: turn.nextStage,
        content: turn.content,
        citations: turn.citations,
        knowledgeOrigin: turn.knowledgeOrigin,
        hintText: turn.hintText,
        evaluation: turn.evaluation,
      })
      .returning();

    // Update mastery evidence honestly when tutor evaluated a real answer
    let updatedConcept = null;
    if (turn.evaluation && turn.evaluation.verdict !== 'insufficient_answer' && sessionData.subjectId) {
      updatedConcept = await recordConceptEvidence(
        userId,
        sessionData.subjectId,
        turn.conceptName || sessionData.title,
        '',
        turn.evaluation.verdict === 'correct',
      );
    }

    const [updatedSession] = await db
      .update(tutorSessions)
      .set({
        learningStage: turn.nextStage,
        difficulty: turn.difficulty,
        conceptId: updatedConcept?.id ?? sessionData.conceptId,
        updatedAt: new Date(),
      })
      .where(and(eq(tutorSessions.id, sessionId), eq(tutorSessions.userId, userId)))
      .returning();

    res.json({
      studentMessage: studentMsg,
      tutorMessage: tutorMsg,
      session: updatedSession,
      updatedConcept,
      retrievedCount: retrieved.length,
    });
  } catch (err) {
    handleError(res, err, 'Failed to process tutor turn');
  }
});

// Flashcards CRUD + AI generation + SM-2 review
app.post('/api/flashcards', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const parsed = z
      .object({
        subjectId: z.number().int().nullable().optional(),
        question: z.string().trim().min(1).max(600),
        answer: z.string().trim().min(1).max(1600),
      })
      .parse(req.body);
    const [card] = await db
      .insert(flashcards)
      .values({ userId, subjectId: parsed.subjectId ?? null, question: parsed.question, answer: parsed.answer })
      .returning();
    res.status(201).json({ flashcard: card });
  } catch (err) {
    handleError(res, err, 'Failed to create flashcard');
  }
});

app.post('/api/flashcards/generate', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const parsed = z
      .object({
        subjectId: z.number().int(),
        count: z.number().int().min(1).max(12).optional().default(5),
        language: z.enum(['en', 'fr']).optional().default('en'),
      })
      .parse(req.body);

    const [subj] = await db
      .select()
      .from(subjects)
      .where(and(eq(subjects.id, parsed.subjectId), eq(subjects.userId, userId)))
      .limit(1);
    if (!subj) {
      res.status(404).json({ error: 'Subject not found' });
      return;
    }

    const chunks = await getRetrievableChunksForUser(userId, parsed.subjectId);
    if (chunks.length === 0) {
      res.status(400).json({ error: 'Upload at least one course document in this subject before generating flashcards.' });
      return;
    }

    const generated = await generateFlashcardsFromChunks({
      subjectName: subj.name,
      count: parsed.count,
      language: parsed.language,
      chunks: chunks.slice(0, 14).map((c) => ({
        ...c,
        score: 1,
        semanticScore: 0,
        lexicalScore: 1,
        excerpt: c.content.slice(0, 260),
      })),
    });

    if (generated.length === 0) {
      res.status(500).json({ error: 'Could not generate flashcards from the available content.' });
      return;
    }

    const inserted = await db
      .insert(flashcards)
      .values(
        generated.map((c) => ({
          userId,
          subjectId: parsed.subjectId,
          documentId: c.sourceCitation?.documentId ?? null,
          question: c.question,
          answer: c.answer,
          sourceCitation: c.sourceCitation,
        })),
      )
      .returning();

    res.status(201).json({ flashcards: inserted });
  } catch (err) {
    handleError(res, err, 'Failed to generate flashcards');
  }
});

app.patch('/api/flashcards/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const id = Number(req.params.id);
    const parsed = z
      .object({
        question: z.string().trim().min(1).max(600).optional(),
        answer: z.string().trim().min(1).max(1600).optional(),
        isDifficult: z.boolean().optional(),
      })
      .parse(req.body);
    const [updated] = await db
      .update(flashcards)
      .set(parsed)
      .where(and(eq(flashcards.id, id), eq(flashcards.userId, userId)))
      .returning();
    if (!updated) {
      res.status(404).json({ error: 'Flashcard not found' });
      return;
    }
    res.json({ flashcard: updated });
  } catch (err) {
    handleError(res, err, 'Failed to update flashcard');
  }
});

app.post('/api/flashcards/:id/review', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const id = Number(req.params.id);
    const parsed = z.object({ quality: z.union([z.literal(0), z.literal(3), z.literal(4), z.literal(5)]) }).parse(req.body);
    const [existing] = await db
      .select()
      .from(flashcards)
      .where(and(eq(flashcards.id, id), eq(flashcards.userId, userId)))
      .limit(1);
    if (!existing) {
      res.status(404).json({ error: 'Flashcard not found' });
      return;
    }

    const next = reviewFlashcardSM2(existing, parsed.quality as SM2Quality);
    const [updated] = await db
      .update(flashcards)
      .set({
        easeFactor: next.easeFactor,
        intervalDays: next.intervalDays,
        repetitions: next.repetitions,
        isDifficult: next.isDifficult,
        reviewCount: existing.reviewCount + 1,
        lastReviewedAt: new Date(),
        nextReviewAt: next.nextReviewAt,
      })
      .where(and(eq(flashcards.id, id), eq(flashcards.userId, userId)))
      .returning();

    res.json({ flashcard: updated });
  } catch (err) {
    handleError(res, err, 'Failed to review flashcard');
  }
});

app.delete('/api/flashcards/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const id = Number(req.params.id);
    await db.delete(flashcards).where(and(eq(flashcards.id, id), eq(flashcards.userId, userId)));
    res.json({ deleted: true });
  } catch (err) {
    handleError(res, err, 'Failed to delete flashcard');
  }
});

// Study Notes generation & management
app.post('/api/notes/generate', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const parsed = z
      .object({
        subjectId: z.number().int(),
        chapter: z.string().trim().max(120).optional().default(''),
        language: z.enum(['en', 'fr']).optional().default('en'),
      })
      .parse(req.body);

    const [subj] = await db
      .select()
      .from(subjects)
      .where(and(eq(subjects.id, parsed.subjectId), eq(subjects.userId, userId)))
      .limit(1);
    if (!subj) {
      res.status(404).json({ error: 'Subject not found' });
      return;
    }
    const chunks = await getRetrievableChunksForUser(userId, parsed.subjectId);
    if (chunks.length === 0) {
      res.status(400).json({ error: 'Upload course documents in this subject before generating study notes.' });
      return;
    }
    const retrieved = parsed.chapter
      ? hybridRetrieve(parsed.chapter, null, chunks, 10)
      : chunks.slice(0, 10).map((c) => ({
          ...c,
          score: 1,
          semanticScore: 0,
          lexicalScore: 1,
          excerpt: c.content.slice(0, 260),
        }));

    const generated = await generateStructuredStudyNotes({
      subjectName: subj.name,
      chapter: parsed.chapter,
      language: parsed.language,
      chunks: retrieved,
    });

    const [note] = await db
      .insert(studyNotes)
      .values({
        userId,
        subjectId: parsed.subjectId,
        chapter: parsed.chapter || 'Course Overview',
        title: generated.title,
        summaryMarkdown: generated.summaryMarkdown,
        keyConcepts: generated.keyConcepts,
        definitions: generated.definitions,
        citations: generated.citations,
      })
      .returning();

    res.status(201).json({ note });
  } catch (err) {
    handleError(res, err, 'Failed to generate study notes');
  }
});

app.delete('/api/notes/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const id = Number(req.params.id);
    await db.delete(studyNotes).where(and(eq(studyNotes.id, id), eq(studyNotes.userId, userId)));
    res.json({ deleted: true });
  } catch (err) {
    handleError(res, err, 'Failed to delete study note');
  }
});

// Quizzes & Practice Exams
app.post('/api/quizzes/generate', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const parsed = z
      .object({
        subjectId: z.number().int(),
        quizType: z.enum(['quiz', 'practice_exam']).optional().default('quiz'),
        difficulty: z.enum(['beginner', 'intermediate', 'exam_ready']).optional().default('intermediate'),
        questionCount: z.number().int().min(2).max(12).optional().default(5),
        language: z.enum(['en', 'fr']).optional().default('en'),
      })
      .parse(req.body);

    const [subj] = await db
      .select()
      .from(subjects)
      .where(and(eq(subjects.id, parsed.subjectId), eq(subjects.userId, userId)))
      .limit(1);
    if (!subj) {
      res.status(404).json({ error: 'Subject not found' });
      return;
    }

    const chunks = await getRetrievableChunksForUser(userId, parsed.subjectId);
    if (chunks.length === 0) {
      res.status(400).json({ error: 'Upload course materials in this subject before generating a quiz.' });
      return;
    }

    const questions = await generateQuizOrExamFromChunks({
      subjectName: subj.name,
      quizType: parsed.quizType,
      difficulty: parsed.difficulty,
      questionCount: parsed.questionCount,
      language: parsed.language,
      chunks: chunks.slice(0, 14).map((c) => ({
        ...c,
        score: 1,
        semanticScore: 0,
        lexicalScore: 1,
        excerpt: c.content.slice(0, 260),
      })),
    });

    if (questions.length === 0) {
      res.status(500).json({ error: 'Failed to generate quiz questions from the course materials.' });
      return;
    }

    const [quiz] = await db
      .insert(quizzes)
      .values({
        userId,
        subjectId: parsed.subjectId,
        title: `${subj.name} — ${parsed.quizType === 'practice_exam' ? 'Practice Exam' : 'Study Quiz'}`,
        quizType: parsed.quizType,
        difficulty: parsed.difficulty,
        questions,
        totalQuestions: questions.length,
      })
      .returning();

    res.status(201).json({ quiz });
  } catch (err) {
    handleError(res, err, 'Failed to generate quiz');
  }
});

app.post('/api/quizzes/:id/submit', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const quizId = Number(req.params.id);
    const parsed = z.object({ answers: z.record(z.string(), z.string()) }).parse(req.body);

    const [quiz] = await db
      .select()
      .from(quizzes)
      .where(and(eq(quizzes.id, quizId), eq(quizzes.userId, userId)))
      .limit(1);
    if (!quiz) {
      res.status(404).json({ error: 'Quiz not found' });
      return;
    }

    let score = 0;
    const feedback: Record<string, { correct: boolean; explanation: string }> = {};

    for (const q of quiz.questions) {
      const studentAns = (parsed.answers[q.id] || '').trim().toLowerCase();
      const target = q.correctAnswer.trim().toLowerCase();
      let isCorrect = false;
      if (q.type === 'mcq') {
        isCorrect = studentAns === target;
      } else {
        // Honest lexical keyword overlap check for short-answer questions
        const targetWords = target.split(/\W+/).filter((w) => w.length >= 4);
        const matches = targetWords.filter((w) => studentAns.includes(w)).length;
        isCorrect = studentAns.length >= 4 && (studentAns === target || (targetWords.length > 0 && matches / targetWords.length >= 0.45));
      }
      if (isCorrect) score += 1;
      feedback[q.id] = { correct: isCorrect, explanation: q.explanation };
      if (quiz.subjectId) {
        await recordConceptEvidence(userId, quiz.subjectId, q.conceptName, '', isCorrect);
      }
    }

    const [attempt] = await db
      .insert(quizAttempts)
      .values({
        quizId,
        userId,
        answers: parsed.answers,
        feedback,
        score,
        totalQuestions: quiz.questions.length,
      })
      .returning();

    const [updatedQuiz] = await db
      .update(quizzes)
      .set({ score, completedAt: new Date() })
      .where(and(eq(quizzes.id, quizId), eq(quizzes.userId, userId)))
      .returning();

    res.json({ attempt, quiz: updatedQuiz, feedback });
  } catch (err) {
    handleError(res, err, 'Failed to grade quiz');
  }
});

// Moodle Web Services integration boundary (NEVER stores Moodle passwords!)
app.get('/api/moodle', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const conn = await getMoodleConnection(userId);
    res.json({ connection: conn });
  } catch (err) {
    handleError(res, err, 'Failed to load Moodle configuration');
  }
});

app.put('/api/moodle', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const parsed = z
      .object({
        instanceUrl: z
          .string()
          .trim()
          .max(260)
          .refine((val) => !val || val.startsWith('https://'), 'Moodle instance URL must use HTTPS.'),
        authMethod: z.enum(['webservice_token', 'oauth_sso']),
      })
      .parse(req.body);

    const status = parsed.instanceUrl ? 'configured_unverified' : 'not_configured';
    const [saved] = await db
      .insert(moodleConnections)
      .values({
        userId,
        instanceUrl: parsed.instanceUrl,
        authMethod: parsed.authMethod,
        status,
        lastCheckedAt: null,
        lastError: null,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: moodleConnections.userId,
        set: {
          instanceUrl: parsed.instanceUrl,
          authMethod: parsed.authMethod,
          status,
          lastError: null,
          updatedAt: new Date(),
        },
      })
      .returning();

    res.json({ connection: saved });
  } catch (err) {
    handleError(res, err, 'Failed to save Moodle configuration');
  }
});

app.post('/api/moodle/test', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const conn = await getMoodleConnection(userId);
    if (!conn || !conn.instanceUrl) {
      res.status(400).json({ error: 'Save your institutional HTTPS Moodle URL first.' });
      return;
    }

    const token = typeof req.body?.serviceToken === 'string' ? req.body.serviceToken.trim() : '';
    if (!token) {
      res.status(400).json({
        error:
          'Provide an officially issued Moodle Web Service token for a live check. Tokens are used only for this request and never stored or substituted with passwords.',
      });
      return;
    }

    // Validate strict HTTPS & block private loopback/metadata hosts
    const url = new URL(conn.instanceUrl);
    if (url.protocol !== 'https:' || /^(localhost|127\.|10\.|192\.168\.|169\.254\.)/.test(url.hostname)) {
      res.status(400).json({ error: 'Only public institutional HTTPS Moodle hosts are permitted.' });
      return;
    }

    const endpoint = `${url.origin}${url.pathname.replace(/\/$/, '')}/webservice/rest/server.php?wstoken=${encodeURIComponent(token)}&wsfunction=core_webservice_get_site_info&moodlewsrestformat=json`;
    const response = await fetch(endpoint, { method: 'GET', signal: AbortSignal.timeout(7000) });
    if (!response.ok) {
      throw new Error(`Moodle responded with HTTP ${response.status}. Verify Web Services are enabled by your administrator.`);
    }
    const payload = (await response.json()) as { exception?: string; message?: string; sitename?: string };
    if (payload.exception) {
      throw new Error(payload.message || 'Moodle rejected the Web Service token.');
    }

    const [updated] = await db
      .update(moodleConnections)
      .set({ status: 'connected', lastCheckedAt: new Date(), lastError: null, updatedAt: new Date() })
      .where(eq(moodleConnections.userId, userId))
      .returning();

    res.json({ connection: updated, siteName: payload.sitename || 'Moodle Instance' });
  } catch (err) {
    const userId = await ensureDbUser(req);
    const msg = err instanceof Error ? err.message : 'Unable to reach Moodle Web Services.';
    await db
      .update(moodleConnections)
      .set({ status: 'error', lastCheckedAt: new Date(), lastError: msg, updatedAt: new Date() })
      .where(eq(moodleConnections.userId, userId));
    res.status(502).json({ error: msg });
  }
});

// Voice Tutor endpoints (Gemini Transcription & TTS WAV)
app.post('/api/voice/transcribe', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const parsed = z
      .object({
        audioBase64: z.string().min(16),
        mimeType: z.string().max(80).optional().default('audio/webm'),
      })
      .parse(req.body);
    const transcript = await transcribeAudioBuffer(parsed.audioBase64, parsed.mimeType);
    res.json({ transcript });
  } catch (err) {
    handleError(res, err, 'Voice transcription failed');
  }
});

app.post('/api/voice/tts', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const parsed = z
      .object({
        text: z.string().trim().min(1).max(1600),
        language: z.enum(['en', 'fr']).optional().default('en'),
        voice: z.enum(['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr']).optional().default('Kore'),
      })
      .parse(req.body);
    const audio = await synthesizeSpeechWav(parsed.text, parsed.language, parsed.voice);
    res.json(audio);
  } catch (err) {
    handleError(res, err, 'Speech synthesis failed');
  }
});

// Concept delete/update helper
app.delete('/api/concepts/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const id = Number(req.params.id);
    await db.delete(concepts).where(and(eq(concepts.id, id), eq(concepts.userId, userId)));
    res.json({ deleted: true });
  } catch (err) {
    handleError(res, err, 'Failed to delete concept');
  }
});

const isProd = process.env['NODE_ENV'] === 'production';
const port = Number(process.env['PORT'] || 3000);

async function startServer() {
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get(/^(?!\/api\/).*/, (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`Studley AI Tutor server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
