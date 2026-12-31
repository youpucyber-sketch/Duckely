import {
  boolean,
  integer,
  jsonb,
  pgTable,
  real,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

export interface CitationRef {
  documentId: number;
  chunkId: number;
  documentName: string;
  docType: string;
  pageNumber: number | null;
  sectionTitle: string | null;
  excerpt: string;
  relevanceScore: number;
}

export interface EvaluationPayload {
  verdict: 'correct' | 'partial' | 'incorrect' | 'insufficient_answer';
  misconception: string | null;
  feedbackSummary: string;
  nextStage: string;
  difficultyAdjustment: 'decrease' | 'maintain' | 'increase';
  masteryDelta: number;
}

export interface QuizQuestion {
  id: string;
  type: 'mcq' | 'short_answer';
  prompt: string;
  options?: string[];
  correctAnswer: string;
  explanation: string;
  difficulty: 'beginner' | 'intermediate' | 'exam_ready';
  conceptName: string;
  sourceCitation: CitationRef | null;
}

export interface KeyConceptItem {
  name: string;
  explanation: string;
  sourceRef: string | null;
}

export interface DefinitionItem {
  term: string;
  definition: string;
  sourceRef: string | null;
}

export interface MoodleCourseSummary {
  id: number;
  shortName: string;
  fullName: string;
  selected: boolean;
}

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  displayName: text('display_name').notNull().default('Student'),
  preferredLanguage: text('preferred_language').notNull().default('en'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const subjects = pgTable('subjects', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  name: text('name').notNull(),
  code: text('code').notNull().default(''),
  description: text('description').notNull().default(''),
  accentColor: text('accent_color').notNull().default('#1E3A8A'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const documents = pgTable('documents', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  subjectId: integer('subject_id').references(() => subjects.id, {
    onDelete: 'set null',
  }),
  originalFilename: text('original_filename').notNull(),
  mimeType: text('mime_type').notNull(),
  fileSizeBytes: integer('file_size_bytes').notNull(),
  contentHash: text('content_hash').notNull(),
  docType: text('doc_type').notNull().default('other'), // course | chapter | tp | exam | correction | notes | other
  classificationConfidence: real('classification_confidence').notNull().default(0),
  classificationNeedsReview: boolean('classification_needs_review').notNull().default(true),
  chapter: text('chapter').notNull().default(''),
  academicYear: text('academic_year').notNull().default(''),
  sourceProvenance: text('source_provenance').notNull().default('manual_upload'),
  status: text('status').notNull().default('processing'), // processing | ready | failed
  errorMessage: text('error_message'),
  pageCount: integer('page_count').notNull().default(1),
  wordCount: integer('word_count').notNull().default(0),
  extractedText: text('extracted_text').notNull().default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const documentChunks = pgTable('document_chunks', {
  id: serial('id').primaryKey(),
  documentId: integer('document_id')
    .references(() => documents.id, { onDelete: 'cascade' })
    .notNull(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  chunkIndex: integer('chunk_index').notNull(),
  pageNumber: integer('page_number'),
  sectionTitle: text('section_title'),
  content: text('content').notNull(),
  tokenEstimate: integer('token_estimate').notNull().default(0),
  embedding: jsonb('embedding').$type<number[] | null>(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const concepts = pgTable('concepts', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  subjectId: integer('subject_id')
    .references(() => subjects.id, { onDelete: 'cascade' })
    .notNull(),
  name: text('name').notNull(),
  chapter: text('chapter').notNull().default(''),
  prerequisites: jsonb('prerequisites').$type<string[]>().notNull().default([]),
  evidenceCount: integer('evidence_count').notNull().default(0),
  correctCount: integer('correct_count').notNull().default(0),
  masteryScore: integer('mastery_score'), // null when evidenceCount < 2
  masteryStatus: text('mastery_status').notNull().default('not_assessed'), // not_assessed | insufficient_evidence | emerging | developing | mastered
  lastAssessedAt: timestamp('last_assessed_at'),
  nextReviewAt: timestamp('next_review_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const tutorSessions = pgTable('tutor_sessions', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  subjectId: integer('subject_id').references(() => subjects.id, {
    onDelete: 'set null',
  }),
  conceptId: integer('concept_id').references(() => concepts.id, {
    onDelete: 'set null',
  }),
  title: text('title').notNull(),
  mode: text('mode').notNull().default('tutor'), // tutor | rag_chat
  learningStage: text('learning_stage').notNull().default('diagnose'), // diagnose | explain | demonstrate | question | evaluate | adapt | practice | validate
  difficulty: text('difficulty').notNull().default('beginner'), // beginner | intermediate | exam_ready
  language: text('language').notNull().default('en'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const tutorMessages = pgTable('tutor_messages', {
  id: serial('id').primaryKey(),
  sessionId: integer('session_id')
    .references(() => tutorSessions.id, { onDelete: 'cascade' })
    .notNull(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  role: text('role').notNull(), // student | tutor
  stage: text('stage').notNull().default('explain'),
  content: text('content').notNull(),
  citations: jsonb('citations').$type<CitationRef[]>().notNull().default([]),
  knowledgeOrigin: text('knowledge_origin').notNull().default('documents'), // documents | mixed | general
  hintText: text('hint_text'),
  evaluation: jsonb('evaluation').$type<EvaluationPayload | null>(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const flashcards = pgTable('flashcards', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  subjectId: integer('subject_id').references(() => subjects.id, {
    onDelete: 'set null',
  }),
  documentId: integer('document_id').references(() => documents.id, {
    onDelete: 'set null',
  }),
  conceptId: integer('concept_id').references(() => concepts.id, {
    onDelete: 'set null',
  }),
  question: text('question').notNull(),
  answer: text('answer').notNull(),
  sourceCitation: jsonb('source_citation').$type<CitationRef | null>(),
  easeFactor: real('ease_factor').notNull().default(2.5),
  intervalDays: integer('interval_days').notNull().default(0),
  repetitions: integer('repetitions').notNull().default(0),
  isDifficult: boolean('is_difficult').notNull().default(false),
  reviewCount: integer('review_count').notNull().default(0),
  lastReviewedAt: timestamp('last_reviewed_at'),
  nextReviewAt: timestamp('next_review_at').defaultNow().notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const studyNotes = pgTable('study_notes', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  subjectId: integer('subject_id').references(() => subjects.id, {
    onDelete: 'set null',
  }),
  documentId: integer('document_id').references(() => documents.id, {
    onDelete: 'set null',
  }),
  chapter: text('chapter').notNull().default(''),
  title: text('title').notNull(),
  summaryMarkdown: text('summary_markdown').notNull(),
  keyConcepts: jsonb('key_concepts').$type<KeyConceptItem[]>().notNull().default([]),
  definitions: jsonb('definitions').$type<DefinitionItem[]>().notNull().default([]),
  citations: jsonb('citations').$type<CitationRef[]>().notNull().default([]),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const quizzes = pgTable('quizzes', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  subjectId: integer('subject_id').references(() => subjects.id, {
    onDelete: 'set null',
  }),
  title: text('title').notNull(),
  quizType: text('quiz_type').notNull().default('quiz'), // quiz | practice_exam
  difficulty: text('difficulty').notNull().default('intermediate'),
  questions: jsonb('questions').$type<QuizQuestion[]>().notNull().default([]),
  score: integer('score'),
  totalQuestions: integer('total_questions').notNull().default(0),
  completedAt: timestamp('completed_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const quizAttempts = pgTable('quiz_attempts', {
  id: serial('id').primaryKey(),
  quizId: integer('quiz_id')
    .references(() => quizzes.id, { onDelete: 'cascade' })
    .notNull(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  answers: jsonb('answers').$type<Record<string, string>>().notNull().default({}),
  feedback: jsonb('feedback').$type<Record<string, { correct: boolean; explanation: string }>>().notNull().default({}),
  score: integer('score').notNull(),
  totalQuestions: integer('total_questions').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const moodleConnections = pgTable('moodle_connections', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  instanceUrl: text('instance_url').notNull().default(''),
  authMethod: text('auth_method').notNull().default('webservice_token'), // webservice_token | oauth_sso
  status: text('status').notNull().default('not_configured'), // not_configured | configured_unverified | connected | error
  lastCheckedAt: timestamp('last_checked_at'),
  lastError: text('last_error'),
  enabledCourses: jsonb('enabled_courses').$type<MoodleCourseSummary[]>().notNull().default([]),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});
