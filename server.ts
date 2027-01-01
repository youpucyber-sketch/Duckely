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
  documentFiles,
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
  type DocumentSection,
  type MoodleCourseSummary,
} from './src/db/schema.ts';
import { requireAuth, type AuthRequest } from './src/middleware/auth.ts';
import {
  getAiUsageSummary,
  getInternalMoodleConnection,
  getOrCreateUser,
  getPublicMoodleConnection,
  getQuizAttemptsForUser,
  getRetrievableChunksForUser,
  getSessionWithMessages,
  getUserWorkspaceData,
  recordConceptEvidence,
} from './src/server/repository.ts';
import { extractDocumentContent } from './src/server/extract.ts';
import {
  AI_CONFIG,
  getPublicAiStatus,
  logAiUsage,
} from './src/server/aiConfig.ts';
import { classifyDocumentWithJev } from './src/server/jev.ts';
import {
  formatMemoryForTutorPrompt,
  getStudentLearningProfile,
  maybeCompressSessionMemory,
  summarizeFullSessionForRollover,
  updateProfileFromEvaluation,
} from './src/server/memory.ts';
import {
  canEncryptTokens,
  decryptSecret,
  encryptSecret,
} from './src/server/crypto.ts';
import {
  MoodleApiError,
  fetchMoodleCourseResources,
  fetchMoodleEnrolledCourses,
  verifyMoodleConnection,
} from './src/server/moodle.ts';
import {
  AIConfigError,
  classifyDocumentWithAI,
  embedTexts,
  extractModulesFromTimetable,
  generateFlashcardsFromChunks,
  generateQuizOrExamFromChunks,
  generateStructuredStudyNotes,
  hasGeminiKey,
  runTutorTurn,
  synthesizeSpeechWav,
  transcribeAudioBuffer,
} from './src/server/gemini.ts';
import { heuristicClassifyDocument } from './src/utils/classify.ts';
import { formatAiOperationError } from './src/utils/aiModels.ts';
import {
  declaredLevelToInitialDifficulty,
  formatSessionLabel,
  shouldRolloverSession,
  validatePublicMoodleUrl,
} from './src/utils/memoryLogic.ts';
import { isClassificationOutdated } from './src/utils/jevDecision.ts';
import {
  advanceToNextMilestone,
  applyAdaptiveRoadmapUpdates,
  ensureInitialTutorMessage,
  formatRoadmapForTutorPrompt,
  generateAndSaveRoadmap,
  getActiveRoadmapForSubject,
  getRoadmapById,
  updateMilestoneByStudent,
} from './src/server/roadmap.ts';
import { inferObjectiveKind } from './src/utils/roadmap.ts';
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

// Public health/status endpoint (no secrets or internals)
app.get('/api/status', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    aiConfigured: hasGeminiKey(),
    aiStatus: getPublicAiStatus(hasGeminiKey()),
    storage: 'postgresql',
  });
});

// Workspace bootstrap (strictly isolated to authenticated student)
app.get('/api/workspace', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const data = await getUserWorkspaceData(userId);
    const [moodle, attempts] = await Promise.all([
      getPublicMoodleConnection(userId),
      getQuizAttemptsForUser(userId),
    ]);
    res.json({
      isDemoPreview: false,
      aiConfigured: hasGeminiKey(),
      aiStatus: getPublicAiStatus(hasGeminiKey()),
      ...data,
      moodleConnection: moodle,
      quizAttempts: attempts,
    });
  } catch (err) {
    handleError(res, err, 'Failed to load workspace');
  }
});

// AI Usage summary for Settings / cost monitoring
app.get('/api/usage', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const summary = await getAiUsageSummary(userId);
    res.json({
      ...summary,
      aiStatus: getPublicAiStatus(hasGeminiKey()),
    });
  } catch (err) {
    handleError(res, err, 'Failed to load AI usage summary');
  }
});

// Onboarding completion & university profile
const onboardingSchema = z.object({
  onboardingMode: z.enum(['moodle', 'manual']),
  universityName: z.string().trim().max(140).optional().default(''),
  academicLevel: z.string().trim().max(100).optional().default(''),
});

app.post('/api/onboarding/complete', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const parsed = onboardingSchema.parse(req.body);
    const [updated] = await db
      .update(users)
      .set({
        onboardingCompleted: true,
        onboardingMode: parsed.onboardingMode,
        universityName: parsed.universityName,
        academicLevel: parsed.academicLevel,
      })
      .where(eq(users.id, userId))
      .returning({
        id: users.id,
        email: users.email,
        displayName: users.displayName,
        preferredLanguage: users.preferredLanguage,
        onboardingCompleted: users.onboardingCompleted,
        onboardingMode: users.onboardingMode,
        universityName: users.universityName,
        academicLevel: users.academicLevel,
      });
    res.json({ userProfile: updated });
  } catch (err) {
    handleError(res, err, 'Failed to save onboarding settings');
  }
});

// Optional timetable upload during manual onboarding (extracts structured modules vs categories for student confirmation)
app.post('/api/onboarding/timetable', requireAuth, upload.single('file'), async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: 'Please select a timetable or syllabus file.' });
      return;
    }
    const extracted = await extractDocumentContent(file.buffer, file.originalname, file.mimetype);
    if (!extracted.fullText || extracted.wordCount < 5) {
      res.status(400).json({ error: 'Could not read enough text from that timetable file. You can add modules manually instead.' });
      return;
    }
    if (!hasGeminiKey()) {
      res.status(503).json({
        error: 'Automatic module extraction requires GEMINI_API_KEY on the server. Add your modules manually below.',
        code: 'AI_NOT_CONFIGURED',
      });
      return;
    }
    const existingRows = await db
      .select({ name: subjects.name })
      .from(subjects)
      .where(eq(subjects.userId, userId));
    const result = await extractModulesFromTimetable(
      extracted.pages,
      existingRows.map((r) => r.name),
    );
    await logAiUsage({
      userId,
      service: 'gemini_light',
      model: AI_CONFIG.geminiLightModel,
      promptTokens: Math.ceil(extracted.fullText.slice(0, 14000).length / 4),
      completionTokens: Math.ceil(JSON.stringify(result).length / 4),
    });
    res.json({
      modules: result.modules,
      categories: result.categories,
      excludedMetadataCount: result.excludedMetadataCount,
      wordCount: extracted.wordCount,
    });
  } catch (err) {
    handleError(res, err, 'Failed to parse timetable');
  }
});

// Subjects / Modules CRUD
const subjectSchema = z.object({
  name: z.string().trim().min(1).max(100),
  code: z.string().trim().max(24).optional().default(''),
  description: z.string().trim().max(400).optional().default(''),
  accentColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional().default('#1E3A8A'),
  selected: z.boolean().optional().default(true),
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
    handleError(res, err, 'Failed to create module');
  }
});

app.patch('/api/subjects/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'Invalid module ID' });
      return;
    }
    const parsed = z
      .object({
        name: z.string().trim().min(1).max(100).optional(),
        code: z.string().trim().max(24).optional(),
        description: z.string().trim().max(400).optional(),
        accentColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
        selected: z.boolean().optional(),
      })
      .parse(req.body);

    const [updated] = await db
      .update(subjects)
      .set(parsed)
      .where(and(eq(subjects.id, id), eq(subjects.userId, userId)))
      .returning();

    if (!updated) {
      res.status(404).json({ error: 'Module not found' });
      return;
    }
    res.json({ subject: updated });
  } catch (err) {
    handleError(res, err, 'Failed to update module');
  }
});

// Persist student's self-declared starting level (1-5) for a module.
// Stored separately from demonstrated AI mastery and NEVER overwritten automatically.
app.post('/api/subjects/:id/declared-level', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'Invalid module ID' });
      return;
    }
    const parsed = z
      .object({
        declaredLevel: z.number().int().min(1).max(5),
      })
      .parse(req.body);

    const [updated] = await db
      .update(subjects)
      .set({
        declaredLevel: parsed.declaredLevel,
        declaredLevelUpdatedAt: new Date(),
      })
      .where(and(eq(subjects.id, id), eq(subjects.userId, userId)))
      .returning();

    if (!updated) {
      res.status(404).json({ error: 'Module not found' });
      return;
    }
    res.json({ subject: updated });
  } catch (err) {
    handleError(res, err, 'Failed to save declared level');
  }
});

app.delete('/api/subjects/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'Invalid module ID' });
      return;
    }
    const deleted = await db
      .delete(subjects)
      .where(and(eq(subjects.id, id), eq(subjects.userId, userId)))
      .returning();
    if (!deleted.length) {
      res.status(404).json({ error: 'Module not found' });
      return;
    }
    res.json({ deleted: true });
  } catch (err) {
    handleError(res, err, 'Failed to delete module');
  }
});

// Multi-file document upload, extraction, duplicate check, Jev 1.16 verification, binary storage, chunking & embeddings
app.post('/api/documents/upload', requireAuth, upload.array('files', 8), async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const files = (req.files as Express.Multer.File[]) || [];
    if (files.length === 0) {
      res.status(400).json({ error: 'Please select at least one file to upload.' });
      return;
    }

    const rawSection = req.body?.section === 'exercises' ? 'exercises' : 'lessons';
    const currentSection: DocumentSection = rawSection;

    const rawSubjectId = req.body?.subjectId ? Number(req.body.subjectId) : null;
    let targetSubject: { id: number; name: string; code: string; description: string } | null = null;
    if (rawSubjectId && Number.isInteger(rawSubjectId)) {
      const owns = await db
        .select({
          id: subjects.id,
          name: subjects.name,
          code: subjects.code,
          description: subjects.description,
        })
        .from(subjects)
        .where(and(eq(subjects.id, rawSubjectId), eq(subjects.userId, userId)))
        .limit(1);
      if (owns.length) targetSubject = owns[0];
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

        // Inexpensive local pre-filter first
        let classification = heuristicClassifyDocument(file.originalname, extracted.fullText);
        if (hasGeminiKey()) {
          try {
            classification = await classifyDocumentWithAI(file.originalname, extracted.fullText);
          } catch (classErr) {
            console.warn('Gemini metadata classification skipped; using heuristic:', classErr instanceof Error ? classErr.message : classErr);
          }
        }

        // Structured document verification via OpenRouter Jev 1.16 Decisions API (multi-page sample)
        const cleanTitle = file.originalname.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim().slice(0, 140);
        const jevResult = await classifyDocumentWithJev({
          userId,
          filename: file.originalname,
          displayTitle: cleanTitle,
          textSample: extracted.fullText,
          pages: extracted.pages,
          contentHash: extracted.contentHash,
          localDocType: classification.docType,
          moduleId: targetSubject?.id ?? null,
          moduleName: targetSubject?.name ?? null,
          moduleCode: targetSubject?.code,
          moduleDescription: targetSubject?.description,
          currentSection,
        });

        const shouldStoreOriginal = file.buffer.length <= AI_CONFIG.maxStoredFileBytes;
        const initialReviewState = jevResult.needsReview ? 'pending_review' : 'accepted';

        const [docRow] = await db
          .insert(documents)
          .values({
            userId,
            subjectId: targetSubject?.id ?? null,
            originalFilename: file.originalname.slice(0, 220),
            displayTitle: cleanTitle,
            section: currentSection,
            mimeType: file.mimetype || 'application/octet-stream',
            fileSizeBytes: file.size,
            contentHash: extracted.contentHash,
            docType: classification.docType,
            classificationConfidence:
              jevResult.moduleRelevanceProbability ??
              classification.confidence,
            classificationNeedsReview: jevResult.needsReview,
            reviewState: initialReviewState,
            aiClassification: jevResult,
            classificationCacheKey: jevResult.cacheKey,
            hasOriginalFile: shouldStoreOriginal,
            chapter: classification.chapter,
            academicYear: classification.academicYear,
            sourceProvenance: 'manual_upload',
            status: 'ready',
            pageCount: extracted.pageCount,
            wordCount: extracted.wordCount,
            extractedText: extracted.fullText.slice(0, 200000),
          })
          .returning();

        // Store original bytes in isolated table so in-app PDF viewer renders genuine pages
        if (shouldStoreOriginal) {
          await db.insert(documentFiles).values({
            documentId: docRow.id,
            userId,
            mimeType: file.mimetype || 'application/octet-stream',
            dataBase64: file.buffer.toString('base64'),
          });
        }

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

// Stream original PDF / document bytes safely for integrated viewer (user-isolated)
app.get('/api/documents/:id/file', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'Invalid document ID' });
      return;
    }

    const [fileRow] = await db
      .select({
        mimeType: documentFiles.mimeType,
        dataBase64: documentFiles.dataBase64,
        filename: documents.originalFilename,
      })
      .from(documentFiles)
      .innerJoin(documents, eq(documentFiles.documentId, documents.id))
      .where(and(eq(documentFiles.documentId, id), eq(documentFiles.userId, userId)))
      .limit(1);

    if (!fileRow) {
      res.status(404).json({ error: 'Original file binary is not stored for this document.' });
      return;
    }

    const buffer = Buffer.from(fileRow.dataBase64, 'base64');
    res.setHeader('Content-Type', fileRow.mimeType || 'application/octet-stream');
    res.setHeader('Content-Length', buffer.length);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `inline; filename="${fileRow.filename.replace(/["\r\n]/g, '')}"`);
    res.send(buffer);
  } catch (err) {
    handleError(res, err, 'Failed to stream document file');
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

// Rename, move module/section, accept/dismiss warning, or correct classification
const updateDocSchema = z.object({
  subjectId: z.number().int().nullable().optional(),
  displayTitle: z.string().trim().min(1).max(160).optional(),
  section: z.enum(['lessons', 'exercises']).optional(),
  docType: z.enum(['course', 'chapter', 'tp', 'exam', 'correction', 'notes', 'other']).optional(),
  chapter: z.string().trim().max(120).optional(),
  academicYear: z.string().trim().max(40).optional(),
  classificationNeedsReview: z.boolean().optional(),
  reviewState: z.enum(['pending_review', 'accepted', 'moved']).optional(),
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

    const [existing] = await db
      .select()
      .from(documents)
      .where(and(eq(documents.id, id), eq(documents.userId, userId)))
      .limit(1);
    if (!existing) {
      res.status(404).json({ error: 'Document not found' });
      return;
    }

    if (parsed.subjectId) {
      const owns = await db
        .select({ id: subjects.id })
        .from(subjects)
        .where(and(eq(subjects.id, parsed.subjectId), eq(subjects.userId, userId)))
        .limit(1);
      if (!owns.length) {
        res.status(400).json({ error: 'Selected module does not exist.' });
        return;
      }
    }

    const didMove =
      (parsed.subjectId !== undefined && parsed.subjectId !== existing.subjectId) ||
      (parsed.section !== undefined && parsed.section !== existing.section);

    // Separate student verification decision from original AI diagnostic (never mutate aiClassification!)
    let nextReviewState = existing.reviewState || 'pending_review';
    let nextNeedsReview = existing.classificationNeedsReview;

    if (parsed.reviewState) {
      nextReviewState = parsed.reviewState;
      nextNeedsReview = parsed.reviewState === 'pending_review';
    } else if (didMove) {
      nextReviewState = 'moved';
      nextNeedsReview = false;
    } else if (parsed.classificationNeedsReview === false) {
      nextReviewState = 'accepted';
      nextNeedsReview = false;
    } else if (parsed.classificationNeedsReview === true) {
      nextReviewState = 'pending_review';
      nextNeedsReview = true;
    }

    const [updated] = await db
      .update(documents)
      .set({
        ...(parsed.subjectId !== undefined ? { subjectId: parsed.subjectId } : {}),
        ...(parsed.displayTitle !== undefined ? { displayTitle: parsed.displayTitle } : {}),
        ...(parsed.section !== undefined ? { section: parsed.section } : {}),
        ...(parsed.docType !== undefined ? { docType: parsed.docType } : {}),
        ...(parsed.chapter !== undefined ? { chapter: parsed.chapter } : {}),
        ...(parsed.academicYear !== undefined ? { academicYear: parsed.academicYear } : {}),
        reviewState: nextReviewState,
        classificationNeedsReview: nextNeedsReview,
        updatedAt: new Date(),
      })
      .where(and(eq(documents.id, id), eq(documents.userId, userId)))
      .returning();

    res.json({ document: updated });
  } catch (err) {
    handleError(res, err, 'Failed to update document');
  }
});

// Re-run Jev 1.16 verification explicitly (bypasses stale cache on manual Re-check and resets reviewState)
app.post('/api/documents/:id/reclassify', requireAuth, async (req: AuthRequest, res: Response) => {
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

    let subj: { id: number; name: string; code: string; description: string } | null = null;
    if (doc.subjectId) {
      const [found] = await db
        .select({ id: subjects.id, name: subjects.name, code: subjects.code, description: subjects.description })
        .from(subjects)
        .where(and(eq(subjects.id, doc.subjectId), eq(subjects.userId, userId)))
        .limit(1);
      if (found) subj = found;
    }

    const jevResult = await classifyDocumentWithJev({
      userId,
      filename: doc.originalFilename,
      displayTitle: doc.displayTitle || undefined,
      textSample: doc.extractedText,
      contentHash: doc.contentHash,
      localDocType: doc.docType as never,
      moduleId: subj?.id ?? null,
      moduleName: subj?.name ?? null,
      moduleCode: subj?.code,
      moduleDescription: subj?.description,
      currentSection: (doc.section === 'exercises' ? 'exercises' : 'lessons') as DocumentSection,
      cachedClassification: doc.aiClassification,
      forceRefresh: true,
    });

    // Preserve prior human review decisions unless the new classification explicitly flags a module mismatch
    const hadHumanDecision = doc.reviewState === 'accepted' || doc.reviewState === 'moved';
    const nextReviewState =
      hadHumanDecision && jevResult.outcome !== 'possible_mismatch'
        ? doc.reviewState
        : jevResult.needsReview
          ? 'pending_review'
          : 'accepted';
    const nextNeedsReview = nextReviewState === 'pending_review';

    const [updated] = await db
      .update(documents)
      .set({
        aiClassification: jevResult,
        classificationConfidence: jevResult.moduleRelevanceProbability ?? doc.classificationConfidence,
        classificationCacheKey: jevResult.cacheKey,
        classificationNeedsReview: nextNeedsReview,
        reviewState: nextReviewState,
        updatedAt: new Date(),
      })
      .where(and(eq(documents.id, id), eq(documents.userId, userId)))
      .returning();

    res.json({ document: updated });
  } catch (err) {
    handleError(res, err, 'Failed to re-check document');
  }
});

// Controlled batch re-evaluation for outdated classifications (user-scoped, bounded, preserves human review decisions)
app.post('/api/documents/reclassify-outdated', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const parsed = z
      .object({
        limit: z.number().int().min(1).max(10).optional().default(10),
        subjectId: z.number().int().nullable().optional(),
      })
      .parse(req.body ?? {});

    const allDocs = await db
      .select()
      .from(documents)
      .where(
        parsed.subjectId
          ? and(eq(documents.userId, userId), eq(documents.subjectId, parsed.subjectId))
          : eq(documents.userId, userId),
      );

    const outdated = allDocs
      .filter((d) => d.status === 'ready' && isClassificationOutdated(d.aiClassification))
      .slice(0, parsed.limit);

    const userSubjects = await db
      .select({ id: subjects.id, name: subjects.name, code: subjects.code, description: subjects.description })
      .from(subjects)
      .where(eq(subjects.userId, userId));
    const subjectMap = new Map(userSubjects.map((s) => [s.id, s]));

    const updatedDocs: unknown[] = [];
    for (const doc of outdated) {
      const subj = doc.subjectId ? subjectMap.get(doc.subjectId) ?? null : null;
      const jevResult = await classifyDocumentWithJev({
        userId,
        filename: doc.originalFilename,
        displayTitle: doc.displayTitle || undefined,
        textSample: doc.extractedText,
        contentHash: doc.contentHash,
        localDocType: doc.docType as never,
        moduleId: subj?.id ?? null,
        moduleName: subj?.name ?? null,
        moduleCode: subj?.code,
        moduleDescription: subj?.description,
        currentSection: (doc.section === 'exercises' ? 'exercises' : 'lessons') as DocumentSection,
        cachedClassification: doc.aiClassification,
        forceRefresh: true,
      });

      const hadHumanDecision = doc.reviewState === 'accepted' || doc.reviewState === 'moved';
      const nextReviewState =
        hadHumanDecision && jevResult.outcome !== 'possible_mismatch'
          ? doc.reviewState
          : jevResult.needsReview
            ? 'pending_review'
            : 'accepted';

      const [updated] = await db
        .update(documents)
        .set({
          aiClassification: jevResult,
          classificationConfidence: jevResult.moduleRelevanceProbability ?? doc.classificationConfidence,
          classificationCacheKey: jevResult.cacheKey,
          classificationNeedsReview: nextReviewState === 'pending_review',
          reviewState: nextReviewState,
          updatedAt: new Date(),
        })
        .where(and(eq(documents.id, doc.id), eq(documents.userId, userId)))
        .returning();
      if (updated) updatedDocs.push(updated);
    }

    res.json({
      reclassifiedCount: updatedDocs.length,
      remainingOutdated: Math.max(0, allDocs.filter((d) => d.status === 'ready' && isClassificationOutdated(d.aiClassification)).length - outdated.length),
      documents: updatedDocs,
    });
  } catch (err) {
    handleError(res, err, 'Failed to re-evaluate outdated documents');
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

// Learning Roadmap endpoints (module-scoped, user-isolated)
app.get('/api/subjects/:subjectId/roadmap', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const subjectId = Number(req.params.subjectId);
    if (!Number.isInteger(subjectId)) {
      res.status(400).json({ error: 'Invalid module ID' });
      return;
    }
    const roadmap = await getActiveRoadmapForSubject(userId, subjectId);
    res.json({ roadmap });
  } catch (err) {
    handleError(res, err, 'Failed to load learning roadmap');
  }
});

app.post('/api/subjects/:subjectId/roadmap', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const subjectId = Number(req.params.subjectId);
    if (!Number.isInteger(subjectId)) {
      res.status(400).json({ error: 'Invalid module ID' });
      return;
    }
    const parsed = z
      .object({
        objective: z.string().trim().min(2).max(240),
        objectiveKind: z
          .enum(['foundations', 'review', 'exercises', 'exam_prep', 'diagnose_gaps', 'advanced', 'custom'])
          .optional(),
        language: z.enum(['en', 'fr']).optional().default('en'),
        sessionId: z.number().int().nullable().optional(),
        idempotencyKey: z.string().trim().max(120).optional(),
      })
      .parse(req.body);

    const roadmap = await generateAndSaveRoadmap({
      userId,
      subjectId,
      objective: parsed.objective,
      objectiveKind: parsed.objectiveKind ?? inferObjectiveKind(parsed.objective),
      language: parsed.language,
      idempotencyKey: parsed.idempotencyKey ?? null,
      replaceExisting: true,
    });

    if (parsed.sessionId) {
      await db
        .update(tutorSessions)
        .set({
          roadmapId: roadmap.id,
          learningObjective: roadmap.objective,
          objectiveStatus: 'confirmed',
          updatedAt: new Date(),
        })
        .where(and(eq(tutorSessions.id, parsed.sessionId), eq(tutorSessions.userId, userId)));
    }

    res.status(201).json({ roadmap });
  } catch (err) {
    handleError(res, err, 'Failed to create learning roadmap');
  }
});

app.patch('/api/roadmaps/:id/milestones/:milestoneId', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const roadmapId = Number(req.params.id);
    const milestoneId = Number(req.params.milestoneId);
    if (!Number.isInteger(roadmapId) || !Number.isInteger(milestoneId)) {
      res.status(400).json({ error: 'Invalid roadmap or milestone ID' });
      return;
    }
    // Students cannot self-certify `completed` without verified evaluated evidence
    const parsed = z
      .object({
        status: z.enum([
          'in_progress',
          'already_familiar',
          'skipped_by_student',
          'needs_review',
          'upcoming',
        ]),
      })
      .parse(req.body);

    const roadmap = await updateMilestoneByStudent({
      userId,
      roadmapId,
      milestoneId,
      status: parsed.status,
    });
    if (!roadmap) {
      res.status(404).json({ error: 'Roadmap milestone not found' });
      return;
    }
    res.json({ roadmap });
  } catch (err) {
    handleError(res, err, 'Failed to update roadmap milestone');
  }
});

app.post('/api/roadmaps/:id/continue', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const roadmapId = Number(req.params.id);
    if (!Number.isInteger(roadmapId)) {
      res.status(400).json({ error: 'Invalid roadmap ID' });
      return;
    }
    const result = await advanceToNextMilestone({ userId, roadmapId });
    if (!result.roadmap) {
      res.status(404).json({ error: 'Roadmap not found' });
      return;
    }
    res.json(result);
  } catch (err) {
    handleError(res, err, 'Failed to advance roadmap');
  }
});

// Tutor sessions (module-first with automatic readable numbering "Session 1", "Session 2", ...)
app.post('/api/tutor/sessions', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const parsed = z
      .object({
        subjectId: z.number().int().nullable().optional(),
        title: z.string().trim().min(1).max(140).optional(),
        mode: z.enum(['tutor', 'rag_chat']).optional().default('tutor'),
        difficulty: z.enum(['beginner', 'intermediate', 'exam_ready']).optional(),
        language: z.enum(['en', 'fr']).optional().default('en'),
        initIdempotencyKey: z.string().trim().max(120).optional(),
        deferInit: z.boolean().optional().default(false),
      })
      .parse(req.body);

    // Prevent duplicate session creation on network retry or double-click
    if (parsed.initIdempotencyKey) {
      const [existingByKey] = await db
        .select()
        .from(tutorSessions)
        .where(
          and(
            eq(tutorSessions.userId, userId),
            eq(tutorSessions.initIdempotencyKey, parsed.initIdempotencyKey),
          ),
        )
        .limit(1);
      if (existingByKey) {
        const hydrated = await getSessionWithMessages(userId, existingByKey.id);
        const roadmap = existingByKey.roadmapId
          ? await getRoadmapById(userId, existingByKey.roadmapId)
          : await getActiveRoadmapForSubject(userId, existingByKey.subjectId);
        res.json({ session: hydrated ?? { ...existingByKey, messages: [] }, roadmap });
        return;
      }
    }

    let initialDifficulty: 'beginner' | 'intermediate' | 'exam_ready' = parsed.difficulty ?? 'beginner';
    let nextSessionNumber = 1;
    let subjectName = 'General Studies';
    let declaredLevel: number | null = null;

    if (parsed.subjectId) {
      const [subj] = await db
        .select({
          id: subjects.id,
          name: subjects.name,
          declaredLevel: subjects.declaredLevel,
        })
        .from(subjects)
        .where(and(eq(subjects.id, parsed.subjectId), eq(subjects.userId, userId)))
        .limit(1);
      if (!subj) {
        res.status(404).json({ error: 'Selected module not found.' });
        return;
      }
      subjectName = subj.name;
      declaredLevel = subj.declaredLevel ?? null;
      if (!parsed.difficulty && subj.declaredLevel) {
        initialDifficulty = declaredLevelToInitialDifficulty(subj.declaredLevel);
      }

      const existingSessions = await db
        .select({ sessionNumber: tutorSessions.sessionNumber })
        .from(tutorSessions)
        .where(and(eq(tutorSessions.userId, userId), eq(tutorSessions.subjectId, parsed.subjectId)));
      const maxNum = existingSessions.reduce((m, s) => Math.max(m, s.sessionNumber || 0), 0);
      nextSessionNumber = Math.max(maxNum + 1, existingSessions.length + 1);
    }

    const sessionTitle = parsed.title?.trim() || formatSessionLabel(nextSessionNumber);

    // Preserve previous active tutor session as archived read-only history (never delete messages/summaries)
    if (parsed.mode === 'tutor' && parsed.subjectId) {
      await db
        .update(tutorSessions)
        .set({
          status: 'archived',
          archivedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(tutorSessions.userId, userId),
            eq(tutorSessions.subjectId, parsed.subjectId),
            eq(tutorSessions.mode, 'tutor'),
            eq(tutorSessions.status, 'active'),
          ),
        );
    }

    const [created] = await db
      .insert(tutorSessions)
      .values({
        userId,
        subjectId: parsed.subjectId ?? null,
        title: sessionTitle,
        mode: parsed.mode,
        difficulty: initialDifficulty,
        language: parsed.language,
        learningStage: parsed.mode === 'tutor' ? 'diagnose' : 'explain',
        status: 'active',
        sessionNumber: nextSessionNumber,
        objectiveStatus: parsed.mode === 'tutor' ? 'pending' : 'confirmed',
        initIdempotencyKey: parsed.initIdempotencyKey ?? null,
      })
      .returning();

    let firstMessage = null;
    let roadmap = parsed.subjectId ? await getActiveRoadmapForSubject(userId, parsed.subjectId) : null;
    let finalObjectiveStatus = created.objectiveStatus;
    let finalLearningObjective = created.learningObjective;
    let needsInit = false;

    if (parsed.mode === 'tutor' && parsed.subjectId) {
      if (parsed.deferInit) {
        // Fast path: return immediately so the UI switches to the new session right away,
        // then calls POST /api/tutor/sessions/:id/init to generate & persist the opening message.
        needsInit = true;
      } else {
        const openingResult = await ensureInitialTutorMessage({
          userId,
          sessionId: created.id,
          subjectId: parsed.subjectId,
          subjectName,
          declaredLevel,
          language: parsed.language,
          allowFallbackOnAiError: true,
        });
        firstMessage = openingResult.firstMessage;
        roadmap = openingResult.roadmap ?? roadmap;
        finalObjectiveStatus = openingResult.objectiveStatus;
        finalLearningObjective = openingResult.learningObjective;
      }
    }

    res.status(201).json({
      session: {
        ...created,
        roadmapId: roadmap?.id ?? created.roadmapId,
        learningObjective: finalLearningObjective,
        objectiveStatus: finalObjectiveStatus,
        messages: firstMessage ? [firstMessage] : [],
      },
      roadmap,
      needsInit,
    });
  } catch (err) {
    handleError(res, err, 'Failed to create tutor session');
  }
});

// Idempotent opening-message & initial-roadmap initialization for a freshly created session
app.post('/api/tutor/sessions/:id/init', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'Invalid session ID' });
      return;
    }
    const parsed = z
      .object({
        allowFallback: z.boolean().optional().default(false),
      })
      .parse(req.body ?? {});

    const session = await getSessionWithMessages(userId, id);
    if (!session) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }

    if (session.mode !== 'tutor' || !session.subjectId) {
      const roadmap = session.subjectId
        ? await getActiveRoadmapForSubject(userId, session.subjectId)
        : null;
      res.json({ session, roadmap, aiInitFallback: false });
      return;
    }

    // Already initialized — return existing persisted message idempotently
    if (session.messages.length > 0) {
      const roadmap = session.roadmapId
        ? await getRoadmapById(userId, session.roadmapId)
        : await getActiveRoadmapForSubject(userId, session.subjectId);
      res.json({ session, roadmap, aiInitFallback: false, alreadyInitialized: true });
      return;
    }

    const [subj] = await db
      .select({ name: subjects.name, declaredLevel: subjects.declaredLevel })
      .from(subjects)
      .where(and(eq(subjects.id, session.subjectId), eq(subjects.userId, userId)))
      .limit(1);
    if (!subj) {
      res.status(404).json({ error: 'Module not found for session' });
      return;
    }

    let openingResult;
    try {
      openingResult = await ensureInitialTutorMessage({
        userId,
        sessionId: session.id,
        subjectId: session.subjectId,
        subjectName: subj.name,
        declaredLevel: subj.declaredLevel ?? null,
        language: session.language || 'en',
        allowFallbackOnAiError: parsed.allowFallback,
      });
    } catch (aiErr) {
      res.status(502).json({
        error: formatAiOperationError('Tutor session initialization', aiErr),
        code: 'AI_INIT_FAILED',
      });
      return;
    }

    const hydrated = await getSessionWithMessages(userId, session.id);
    const learningProfile = await getStudentLearningProfile(userId, session.subjectId);
    res.json({
      session: hydrated ?? {
        ...session,
        roadmapId: openingResult.roadmap?.id ?? session.roadmapId,
        objectiveStatus: openingResult.objectiveStatus,
        learningObjective: openingResult.learningObjective,
        messages: openingResult.firstMessage ? [openingResult.firstMessage] : [],
      },
      roadmap: openingResult.roadmap,
      learningProfile,
      aiInitFallback: Boolean(openingResult.aiInitFallback),
    });
  } catch (err) {
    handleError(res, err, 'Failed to initialize tutor session');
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
    let session = await getSessionWithMessages(userId, id);
    if (!session) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }

    // Backfill opening message cleanly for legacy empty active Guided Tutor sessions
    let roadmap = session.roadmapId
      ? await getRoadmapById(userId, session.roadmapId)
      : await getActiveRoadmapForSubject(userId, session.subjectId);

    if (
      session.mode === 'tutor' &&
      session.status === 'active' &&
      session.subjectId &&
      session.messages.length === 0
    ) {
      const [subj] = await db
        .select({ name: subjects.name, declaredLevel: subjects.declaredLevel })
        .from(subjects)
        .where(and(eq(subjects.id, session.subjectId), eq(subjects.userId, userId)))
        .limit(1);
      if (subj) {
        const openingResult = await ensureInitialTutorMessage({
          userId,
          sessionId: session.id,
          subjectId: session.subjectId,
          subjectName: subj.name,
          declaredLevel: subj.declaredLevel ?? null,
          language: session.language || 'en',
        });
        roadmap = openingResult.roadmap ?? roadmap;
        session = (await getSessionWithMessages(userId, id)) ?? session;
      }
    }

    const learningProfile = await getStudentLearningProfile(userId, session.subjectId);
    res.json({ session, learningProfile, roadmap });
  } catch (err) {
    handleError(res, err, 'Failed to load tutor session');
  }
});

app.patch('/api/tutor/sessions/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const id = Number(req.params.id);
    const parsed = z
      .object({
        mode: z.enum(['tutor', 'rag_chat']).optional(),
        language: z.enum(['en', 'fr']).optional(),
      })
      .parse(req.body);
    const [updated] = await db
      .update(tutorSessions)
      .set({ ...parsed, updatedAt: new Date() })
      .where(and(eq(tutorSessions.id, id), eq(tutorSessions.userId, userId)))
      .returning();
    if (!updated) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }
    res.json({ session: updated });
  } catch (err) {
    handleError(res, err, 'Failed to update session');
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

// Send message in AI Tutor with 3-Layer Memory & Automatic 20-Message Session Rollover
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

    if (sessionData.status === 'archived') {
      res.status(409).json({
        error: 'This session has been summarized and saved. Continue in the newer active session.',
        code: 'SESSION_ARCHIVED',
      });
      return;
    }

    let subjectName = 'General Studies';
    let declaredLevel: number | null = null;
    if (sessionData.subjectId) {
      const [subj] = await db
        .select({ name: subjects.name, declaredLevel: subjects.declaredLevel })
        .from(subjects)
        .where(and(eq(subjects.id, sessionData.subjectId), eq(subjects.userId, userId)))
        .limit(1);
      if (subj) {
        subjectName = subj.name;
        declaredLevel = subj.declaredLevel ?? null;
      }
    }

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

    const candidateChunks = await getRetrievableChunksForUser(userId, sessionData.subjectId);
    const [qEmb] = await embedTexts([`${parsed.message} ${subjectName}`]);
    const retrieved = hybridRetrieve(parsed.message, qEmb ?? null, candidateChunks, 5);

    // Load Layer 2 & Layer 3 memory context + active Learning Roadmap (kept out of Course Q&A)
    const learningProfile = await getStudentLearningProfile(userId, sessionData.subjectId);
    const memoryContext = formatMemoryForTutorPrompt({
      sessionMemory: sessionData.sessionMemory ?? null,
      learningProfile,
      declaredLevel,
    });
    let activeRoadmap =
      sessionData.mode === 'tutor'
        ? sessionData.roadmapId
          ? await getRoadmapById(userId, sessionData.roadmapId)
          : await getActiveRoadmapForSubject(userId, sessionData.subjectId)
        : null;
    const roadmapContext =
      sessionData.mode === 'tutor' ? formatRoadmapForTutorPrompt(activeRoadmap) : '';

    let turn;
    try {
      turn = await runTutorTurn({
        mode: sessionData.mode as 'tutor' | 'rag_chat',
        currentStage: sessionData.learningStage as never,
        difficulty: sessionData.difficulty as 'beginner' | 'intermediate' | 'exam_ready',
        language: parsed.language || sessionData.language || 'en',
        subjectName,
        conceptName: sessionData.title.startsWith('Session ') ? subjectName : sessionData.title,
        history: sessionData.messages.map((m) => ({
          role: m.role as 'student' | 'tutor',
          content: m.content,
          stage: m.stage,
        })),
        studentMessage: parsed.message,
        retrievedChunks: retrieved,
        requestHint: parsed.requestHint,
        memoryContext,
        roadmapContext,
        learningObjective: sessionData.learningObjective || '',
        objectiveStatus: sessionData.objectiveStatus === 'confirmed' ? 'confirmed' : 'pending',
        declaredLevel,
      });
    } catch (aiErr) {
      res.status(502).json({ error: formatAiOperationError('Tutor response', aiErr) });
      return;
    }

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

    await logAiUsage({
      userId,
      service: 'gemini_tutor',
      model: AI_CONFIG.geminiTutorModel,
      promptTokens: Math.ceil(
        (parsed.message.length +
          memoryContext.length +
          roadmapContext.length +
          retrieved.reduce((s, c) => s + c.content.length, 0)) /
          4,
      ),
      completionTokens: Math.ceil(turn.content.length / 4),
    });

    // Update mastery evidence & Layer 3 profile honestly when tutor evaluates an actual student answer
    // (NEVER modifies subject.declaredLevel!)
    let updatedConcept = null;
    if (turn.evaluation && turn.evaluation.verdict !== 'insufficient_answer' && sessionData.subjectId) {
      updatedConcept = await recordConceptEvidence(
        userId,
        sessionData.subjectId,
        turn.conceptName || subjectName,
        '',
        turn.evaluation.verdict === 'correct',
      );
      await updateProfileFromEvaluation({
        userId,
        subjectId: sessionData.subjectId,
        conceptName: turn.conceptName || subjectName,
        verdict: turn.evaluation.verdict,
        misconception: turn.evaluation.misconception,
      });
    }

    // Create or adapt Learning Roadmap ONLY for Guided Tutor mode (Course Q&A never mutates roadmap!)
    let nextRoadmapId = sessionData.roadmapId ?? activeRoadmap?.id ?? null;
    let nextLearningObjective = sessionData.learningObjective ?? '';
    let nextObjectiveStatus: 'pending' | 'confirmed' =
      sessionData.objectiveStatus === 'confirmed' ? 'confirmed' : 'pending';

    if (sessionData.mode === 'tutor' && sessionData.subjectId) {
      if (turn.objectiveUpdate?.shouldUpdate) {
        try {
          activeRoadmap = await generateAndSaveRoadmap({
            userId,
            subjectId: sessionData.subjectId,
            objective: turn.objectiveUpdate.objective,
            objectiveKind: turn.objectiveUpdate.objectiveKind,
            language: parsed.language || sessionData.language || 'en',
            replaceExisting: Boolean(turn.objectiveUpdate.isNewObjective || !activeRoadmap),
          });
          nextRoadmapId = activeRoadmap.id;
          nextLearningObjective = activeRoadmap.objective;
          nextObjectiveStatus = 'confirmed';
        } catch (roadErr) {
          console.warn('Roadmap creation/update skipped:', roadErr instanceof Error ? roadErr.message : roadErr);
        }
      } else if (activeRoadmap && (turn.roadmapUpdates.length > 0 || turn.nextRecommendedAction)) {
        try {
          activeRoadmap = await applyAdaptiveRoadmapUpdates({
            userId,
            roadmapId: activeRoadmap.id,
            updates: turn.roadmapUpdates,
            nextRecommendedAction: turn.nextRecommendedAction || null,
            hasVerifiedCorrectEvidence: Boolean(turn.evaluation?.verdict === 'correct'),
            hasIncorrectEvidence: Boolean(turn.evaluation?.verdict === 'incorrect'),
          });
          nextRoadmapId = activeRoadmap?.id ?? nextRoadmapId;
        } catch (roadErr) {
          console.warn('Adaptive roadmap update skipped:', roadErr instanceof Error ? roadErr.message : roadErr);
        }
      }
    }

    const [updatedSession] = await db
      .update(tutorSessions)
      .set({
        learningStage: turn.nextStage,
        difficulty: turn.difficulty,
        conceptId: updatedConcept?.id ?? sessionData.conceptId,
        roadmapId: nextRoadmapId,
        learningObjective: nextLearningObjective,
        objectiveStatus: nextObjectiveStatus,
        updatedAt: new Date(),
      })
      .where(and(eq(tutorSessions.id, sessionId), eq(tutorSessions.userId, userId)))
      .returning();

    // Count persisted messages (existing + studentMsg + tutorMsg)
    const totalPersistedMessages = sessionData.messages.length + 2;
    let rolloverResult = null;
    let safeguardMemory = null;

    if (
      shouldRolloverSession({
        totalPersistedMessages,
        messageThreshold: AI_CONFIG.sessionRolloverMessageThreshold,
        sessionStatus: updatedSession.status,
      })
    ) {
      rolloverResult = await summarizeFullSessionForRollover({
        userId,
        sessionId,
        subjectId: sessionData.subjectId,
        moduleName: subjectName,
      });
    } else {
      // Internal context-size safeguard only (does not archive/switch session prematurely)
      safeguardMemory = await maybeCompressSessionMemory({
        userId,
        sessionId,
        subjectId: sessionData.subjectId,
        moduleName: subjectName,
      });
    }

    const refreshedProfile = await getStudentLearningProfile(userId, sessionData.subjectId);

    res.json({
      studentMessage: studentMsg,
      tutorMessage: tutorMsg,
      session: {
        ...updatedSession,
        ...(rolloverResult?.archivedSession ? rolloverResult.archivedSession : {}),
        sessionMemory:
          rolloverResult?.summary ?? safeguardMemory ?? updatedSession.sessionMemory,
      },
      roadmap: activeRoadmap,
      rolledOver: Boolean(rolloverResult?.rolledOver),
      archivedSession: rolloverResult?.archivedSession ?? null,
      nextSession: rolloverResult?.nextSession
        ? { ...rolloverResult.nextSession, messages: [] }
        : null,
      rolloverNotice: rolloverResult?.notice ?? null,
      rolloverError: rolloverResult?.error ?? null,
      learningProfile: refreshedProfile,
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
      res.status(404).json({ error: 'Module not found' });
      return;
    }

    const chunks = await getRetrievableChunksForUser(userId, parsed.subjectId);
    if (chunks.length === 0) {
      res.status(400).json({ error: 'Upload at least one document in this module before generating flashcards.' });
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
      res.status(404).json({ error: 'Module not found' });
      return;
    }
    const chunks = await getRetrievableChunksForUser(userId, parsed.subjectId);
    if (chunks.length === 0) {
      res.status(400).json({ error: 'Upload documents in this module before generating study notes.' });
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
      res.status(404).json({ error: 'Module not found' });
      return;
    }

    const chunks = await getRetrievableChunksForUser(userId, parsed.subjectId);
    if (chunks.length === 0) {
      res.status(400).json({ error: 'Upload materials in this module before generating a quiz.' });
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
        const targetWords = target.split(/\W+/).filter((w) => w.length >= 4);
        const matches = targetWords.filter((w) => studentAns.includes(w)).length;
        isCorrect =
          studentAns.length >= 4 &&
          (studentAns === target || (targetWords.length > 0 && matches / targetWords.length >= 0.45));
      }
      if (isCorrect) score += 1;
      feedback[q.id] = { correct: isCorrect, explanation: q.explanation };
      if (quiz.subjectId) {
        await recordConceptEvidence(userId, quiz.subjectId, q.conceptName, '', isCorrect);
        await updateProfileFromEvaluation({
          userId,
          subjectId: quiz.subjectId,
          conceptName: q.conceptName,
          verdict: isCorrect ? 'correct' : 'incorrect',
          misconception: isCorrect ? null : `Review ${q.conceptName} (missed on quiz).`,
        });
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

// Moodle Web Services Integration — NEVER stores Moodle passwords!
app.get('/api/moodle', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const conn = await getPublicMoodleConnection(userId);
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
    await db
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
      });

    const publicConn = await getPublicMoodleConnection(userId);
    res.json({ connection: publicConn });
  } catch (err) {
    handleError(res, err, 'Failed to save Moodle configuration');
  }
});

app.post('/api/moodle/connect', requireAuth, async (req: AuthRequest, res: Response) => {
  const userId = await ensureDbUser(req);
  try {
    const parsed = z
      .object({
        instanceUrl: z.string().trim().min(8).max(260),
        serviceToken: z.string().trim().min(8).max(512),
        authMethod: z.enum(['webservice_token', 'oauth_sso']).optional().default('webservice_token'),
      })
      .parse(req.body);

    validatePublicMoodleUrl(parsed.instanceUrl);
    const siteInfo = await verifyMoodleConnection(parsed.instanceUrl, parsed.serviceToken);

    let courses: MoodleCourseSummary[] = [];
    let courseWarning: string | null = null;
    if (siteInfo.userId) {
      try {
        courses = await fetchMoodleEnrolledCourses(parsed.instanceUrl, parsed.serviceToken, siteInfo.userId);
      } catch (courseErr) {
        courseWarning =
          courseErr instanceof Error
            ? `Connected to Moodle, though listing courses failed: ${courseErr.message}`
            : 'Connected to Moodle, though your token may lack permission to list enrolled courses.';
      }
    }

    const tokenFields = canEncryptTokens()
      ? (() => {
          const enc = encryptSecret(parsed.serviceToken);
          return {
            encryptedToken: enc.encrypted,
            tokenIv: enc.iv,
            tokenAuthTag: enc.authTag,
          };
        })()
      : {
          encryptedToken: null,
          tokenIv: null,
          tokenAuthTag: null,
        };

    await db
      .insert(moodleConnections)
      .values({
        userId,
        instanceUrl: parsed.instanceUrl,
        siteName: siteInfo.siteName,
        authMethod: parsed.authMethod,
        status: 'connected',
        ...tokenFields,
        lastCheckedAt: new Date(),
        lastError: courseWarning,
        enabledCourses: courses,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: moodleConnections.userId,
        set: {
          instanceUrl: parsed.instanceUrl,
          siteName: siteInfo.siteName,
          authMethod: parsed.authMethod,
          status: 'connected',
          ...tokenFields,
          lastCheckedAt: new Date(),
          lastError: courseWarning,
          enabledCourses: courses,
          updatedAt: new Date(),
        },
      });

    const publicConn = await getPublicMoodleConnection(userId);
    res.json({
      connection: publicConn,
      siteName: siteInfo.siteName,
      courses,
      tokenPersisted: canEncryptTokens(),
      warning: courseWarning,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to connect to Moodle Web Services.';
    const nextStatus = err instanceof MoodleApiError && err.kind === 'expired_token' ? 'expired' : 'error';
    await db
      .update(moodleConnections)
      .set({ status: nextStatus, lastCheckedAt: new Date(), lastError: msg, updatedAt: new Date() })
      .where(eq(moodleConnections.userId, userId));
    res.status(err instanceof MoodleApiError && err.kind === 'expired_token' ? 401 : 502).json({ error: msg });
  }
});

// Keep legacy /api/moodle/test endpoint compatible (one-time verification without storing token)
app.post('/api/moodle/test', requireAuth, async (req: AuthRequest, res: Response) => {
  const userId = await ensureDbUser(req);
  try {
    const conn = await getInternalMoodleConnection(userId);
    if (!conn || !conn.instanceUrl) {
      res.status(400).json({ error: 'Save your institutional HTTPS Moodle URL first.' });
      return;
    }

    const token =
      typeof req.body?.serviceToken === 'string' && req.body.serviceToken.trim()
        ? req.body.serviceToken.trim()
        : conn.encryptedToken && conn.tokenIv && conn.tokenAuthTag && canEncryptTokens()
          ? decryptSecret(conn.encryptedToken, conn.tokenIv, conn.tokenAuthTag)
          : '';

    if (!token) {
      res.status(400).json({
        error: 'Provide an officially issued Moodle Web Service token. Passwords are never requested or stored.',
      });
      return;
    }

    const info = await verifyMoodleConnection(conn.instanceUrl, token);
    await db
      .update(moodleConnections)
      .set({ status: 'connected', siteName: info.siteName, lastCheckedAt: new Date(), lastError: null, updatedAt: new Date() })
      .where(eq(moodleConnections.userId, userId));

    const publicConn = await getPublicMoodleConnection(userId);
    res.json({ connection: publicConn, siteName: info.siteName });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to reach Moodle Web Services.';
    const nextStatus = err instanceof MoodleApiError && err.kind === 'expired_token' ? 'expired' : 'error';
    await db
      .update(moodleConnections)
      .set({ status: nextStatus, lastCheckedAt: new Date(), lastError: msg, updatedAt: new Date() })
      .where(eq(moodleConnections.userId, userId));
    res.status(502).json({ error: msg });
  }
});

// Import selected Moodle modules into My Courses (and inspect accessible resources)
app.post('/api/moodle/import-modules', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    const parsed = z.object({ courseIds: z.array(z.number().int()).min(1).max(40) }).parse(req.body);
    const conn = await getInternalMoodleConnection(userId);
    if (!conn || !conn.instanceUrl) {
      res.status(400).json({ error: 'Connect your Moodle account before importing modules.' });
      return;
    }

    const palette = ['#1E3A8A', '#0F766E', '#4338CA', '#B45309', '#334155', '#0E7490'];
    const selectedSet = new Set(parsed.courseIds);
    const updatedEnabledCourses = conn.enabledCourses.map((c) => ({
      ...c,
      selected: selectedSet.has(c.id),
    }));

    const existingSubjects = await db.select().from(subjects).where(eq(subjects.userId, userId));
    const existingByMoodleId = new Map<number, number>();
    for (const s of existingSubjects) {
      if (s.moodleCourseId) existingByMoodleId.set(s.moodleCourseId, s.id);
    }

    const createdModules = [];
    const resourceCounts: Record<number, number> = {};
    const hasToken = Boolean(conn.encryptedToken && conn.tokenIv && conn.tokenAuthTag && canEncryptTokens());
    const token = hasToken
      ? decryptSecret(conn.encryptedToken!, conn.tokenIv!, conn.tokenAuthTag!)
      : null;

    let idx = existingSubjects.length;
    for (const course of conn.enabledCourses.filter((c) => selectedSet.has(c.id))) {
      if (!existingByMoodleId.has(course.id)) {
        const [subj] = await db
          .insert(subjects)
          .values({
            userId,
            name: course.fullName.slice(0, 100),
            code: course.shortName.slice(0, 24),
            description: (course.summary || '').slice(0, 400),
            accentColor: palette[idx % palette.length],
            moodleCourseId: course.id,
            moodleImported: true,
            selected: true,
          })
          .returning();
        createdModules.push(subj);
        idx += 1;
      }

      if (token) {
        try {
          const resources = await fetchMoodleCourseResources(conn.instanceUrl, token, course.id);
          resourceCounts[course.id] = resources.length;
        } catch {
          resourceCounts[course.id] = 0;
        }
      }
    }

    await db
      .update(moodleConnections)
      .set({ enabledCourses: updatedEnabledCourses, updatedAt: new Date() })
      .where(eq(moodleConnections.userId, userId));

    res.json({ importedModules: createdModules, resourceCounts, enabledCourses: updatedEnabledCourses });
  } catch (err) {
    handleError(res, err, 'Failed to import Moodle modules');
  }
});

// Disconnect Moodle & wipe encrypted token
app.delete('/api/moodle/disconnect', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await ensureDbUser(req);
    await db
      .update(moodleConnections)
      .set({
        status: 'not_configured',
        encryptedToken: null,
        tokenIv: null,
        tokenAuthTag: null,
        tokenExpiresAt: null,
        siteName: null,
        lastError: null,
        enabledCourses: [],
        updatedAt: new Date(),
      })
      .where(eq(moodleConnections.userId, userId));
    const publicConn = await getPublicMoodleConnection(userId);
    res.json({ disconnected: true, connection: publicConn });
  } catch (err) {
    handleError(res, err, 'Failed to disconnect Moodle');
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
    console.log(`Duckely server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
