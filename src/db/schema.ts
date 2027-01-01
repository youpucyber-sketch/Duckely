import {
  boolean,
  integer,
  jsonb,
  pgTable,
  real,
  serial,
  text,
  timestamp,
  uniqueIndex,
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
  summary?: string;
}

export type DocumentSection = 'lessons' | 'exercises';

export type ClassificationOutcome =
  | 'relevant'
  | 'uncertain'
  | 'possible_mismatch'
  | 'insufficient_content';

export type JevDocCategory = 'lesson' | 'exercise' | 'mixed' | 'other' | 'unclear';

export interface DocumentAiClassification {
  moduleRelevance: boolean | null;
  moduleRelevanceProbability: number | null;
  docCategory: JevDocCategory;
  categoryProbabilities: Record<string, number>;
  contentSufficient: boolean;
  contentSufficiencyProbability: number | null;
  outcome: ClassificationOutcome;
  confidenceLabel: 'high' | 'moderate' | 'low';
  explanation: string;
  suggestedSection: DocumentSection | null;
  needsReview: boolean;
  source: 'jev' | 'local_heuristic';
  model: string | null;
  policyVersion?: string;
  cacheKey: string;
  classifiedAt: string;
  cacheHit: boolean;
  costUsd: number | null;
  localSignals: {
    keywordOverlap: number;
    wordCount: number;
    filenameMatchedModule: boolean;
    titleMatchedModule?: boolean;
    headingMatchedModule?: boolean;
    matchedTerms?: string[];
    headingsSample?: string[];
  };
  diagnostics?: {
    envelopeKey: 'answers' | 'results' | 'none';
    requestId?: string | null;
    topLevelKeys?: string[];
    answerTypes?: Record<string, string>;
    unexpectedFields: string[];
  };
}

export interface SessionMemoryPayload {
  moduleName: string;
  topicsCovered: string[];
  explainedConcepts?: string[];
  understoodConcepts: string[];
  difficulties: string[];
  exercisesAttempted: string[];
  studentAnswersHighlights?: string[];
  misconceptions?: string[];
  evaluationsSummary: string[];
  currentTeachingStage?: string;
  effectiveDifficulty?: string;
  teachingPreferences: string[];
  topicMastery: Record<string, 'not_assessed' | 'needs_review' | 'developing' | 'solid'>;
  nextAction: string;
  updatedAt: string;
}

export type DocumentReviewState = 'pending_review' | 'accepted' | 'moved';
export type TutorSessionStatus = 'active' | 'archived';
export type LearningRoadmapStatus = 'active' | 'archived';
export type RoadmapMilestoneStatusDb =
  | 'upcoming'
  | 'in_progress'
  | 'completed'
  | 'needs_review'
  | 'skipped_by_student'
  | 'already_familiar';
export type TutorObjectiveStatus = 'pending' | 'confirmed';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  displayName: text('display_name').notNull().default('Student'),
  preferredLanguage: text('preferred_language').notNull().default('en'),
  onboardingCompleted: boolean('onboarding_completed').notNull().default(false),
  onboardingMode: text('onboarding_mode').notNull().default('pending'), // pending | moodle | manual
  universityName: text('university_name').notNull().default(''),
  academicLevel: text('academic_level').notNull().default(''),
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
  moodleCourseId: integer('moodle_course_id'),
  moodleImported: boolean('moodle_imported').notNull().default(false),
  selected: boolean('selected').notNull().default(true),
  // Student self-declared initial mastery level (1–5). NEVER overwritten automatically by AI estimates.
  declaredLevel: integer('declared_level'),
  declaredLevelUpdatedAt: timestamp('declared_level_updated_at'),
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
  displayTitle: text('display_title').notNull().default(''),
  section: text('section').notNull().default('lessons'), // lessons | exercises
  mimeType: text('mime_type').notNull(),
  fileSizeBytes: integer('file_size_bytes').notNull(),
  contentHash: text('content_hash').notNull(),
  docType: text('doc_type').notNull().default('other'), // course | chapter | tp | exam | correction | notes | other
  classificationConfidence: real('classification_confidence').notNull().default(0),
  classificationNeedsReview: boolean('classification_needs_review').notNull().default(true),
  // Independent human verification state so old AI uncertainty never overrides student acceptance/moves
  reviewState: text('review_state').notNull().default('pending_review'), // pending_review | accepted | moved
  aiClassification: jsonb('ai_classification').$type<DocumentAiClassification | null>(),
  classificationCacheKey: text('classification_cache_key'),
  hasOriginalFile: boolean('has_original_file').notNull().default(false),
  moodleResourceId: text('moodle_resource_id'),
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

// Binary storage for original PDFs / uploaded files so the in-app PDF viewer can render real pages
export const documentFiles = pgTable('document_files', {
  id: serial('id').primaryKey(),
  documentId: integer('document_id')
    .references(() => documents.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  mimeType: text('mime_type').notNull(),
  dataBase64: text('data_base64').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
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

// Normalized Learning Roadmaps scoped to authenticated student + module
export const learningRoadmaps = pgTable('learning_roadmaps', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  subjectId: integer('subject_id')
    .references(() => subjects.id, { onDelete: 'cascade' })
    .notNull(),
  objective: text('objective').notNull(),
  objectiveKind: text('objective_kind').notNull().default('foundations'), // foundations | review | exercises | exam_prep | diagnose_gaps | advanced | custom
  title: text('title').notNull(),
  summary: text('summary').notNull().default(''),
  status: text('status').notNull().default('active'), // active | archived
  sourceBasis: text('source_basis').notNull().default('general_curriculum'), // course_documents | mixed | general_curriculum
  sourceLimitationNote: text('source_limitation_note').notNull().default(''),
  nextRecommendedAction: text('next_recommended_action').notNull().default(''),
  currentMilestoneId: integer('current_milestone_id'),
  version: integer('version').notNull().default(1),
  idempotencyKey: text('idempotency_key'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const roadmapMilestones = pgTable('roadmap_milestones', {
  id: serial('id').primaryKey(),
  roadmapId: integer('roadmap_id')
    .references(() => learningRoadmaps.id, { onDelete: 'cascade' })
    .notNull(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  position: integer('position').notNull().default(1),
  title: text('title').notNull(),
  description: text('description').notNull().default(''),
  prerequisites: jsonb('prerequisites').$type<string[]>().notNull().default([]),
  documentRefs: jsonb('document_refs')
    .$type<Array<{ documentId: number; documentName: string; sectionTitle?: string | null }>>()
    .notNull()
    .default([]),
  status: text('status').notNull().default('upcoming'), // upcoming | in_progress | completed | needs_review | skipped_by_student | already_familiar
  stableKey: text('stable_key').notNull().default(''),
  evidenceCount: integer('evidence_count').notNull().default(0),
  correctCount: integer('correct_count').notNull().default(0),
  masteryEvidenceNote: text('mastery_evidence_note').notNull().default(''),
  isSelfReportedFamiliar: boolean('is_self_reported_familiar').notNull().default(false),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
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
  roadmapId: integer('roadmap_id').references(() => learningRoadmaps.id, {
    onDelete: 'set null',
  }),
  learningObjective: text('learning_objective').notNull().default(''),
  objectiveStatus: text('objective_status').notNull().default('pending'), // pending | confirmed
  initIdempotencyKey: text('init_idempotency_key'),
  title: text('title').notNull(),
  mode: text('mode').notNull().default('tutor'), // tutor | rag_chat
  learningStage: text('learning_stage').notNull().default('diagnose'), // adaptive pedagogical method tool (NOT a linear stage)
  difficulty: text('difficulty').notNull().default('beginner'), // beginner | intermediate | exam_ready
  language: text('language').notNull().default('en'),
  status: text('status').notNull().default('active'), // active | archived
  previousSessionId: integer('previous_session_id'),
  sessionNumber: integer('session_number').notNull().default(1),
  archivedAt: timestamp('archived_at'),
  sessionMemory: jsonb('session_memory').$type<SessionMemoryPayload | null>(),
  summarizedUpToMessageId: integer('summarized_up_to_message_id'),
  summaryExchangeCount: integer('summary_exchange_count').notNull().default(0),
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

// Layer 3 persistent student learning profile scoped to user + module
export const studentLearningProfiles = pgTable(
  'student_learning_profiles',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    subjectId: integer('subject_id')
      .references(() => subjects.id, { onDelete: 'cascade' })
      .notNull(),
    understoodTopics: jsonb('understood_topics').$type<string[]>().notNull().default([]),
    difficulties: jsonb('difficulties').$type<string[]>().notNull().default([]),
    teachingPreferences: jsonb('teaching_preferences').$type<string[]>().notNull().default([]),
    topicMastery: jsonb('topic_mastery').$type<Record<string, string>>().notNull().default({}),
    nextAction: text('next_action').notNull().default(''),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [uniqueIndex('student_profile_user_subject_idx').on(table.userId, table.subjectId)],
);

// Centralized AI API usage and cost tracking (never stores prompts or secrets)
export const aiUsageLogs = pgTable('ai_usage_logs', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  service: text('service').notNull(), // gemini_tutor | gemini_summary | gemini_light | openrouter_jev
  model: text('model').notNull(),
  promptTokens: integer('prompt_tokens').notNull().default(0),
  completionTokens: integer('completion_tokens').notNull().default(0),
  costUsd: real('cost_usd'),
  cacheHit: boolean('cache_hit').notNull().default(false),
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

// Moodle Web Services connection — NEVER stores Moodle passwords!
// Only optional AES-256-GCM encrypted Web Service tokens are stored server-side.
export const moodleConnections = pgTable('moodle_connections', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  instanceUrl: text('instance_url').notNull().default(''),
  siteName: text('site_name'),
  authMethod: text('auth_method').notNull().default('webservice_token'), // webservice_token | oauth_sso
  status: text('status').notNull().default('not_configured'), // not_configured | configured_unverified | connected | error | expired
  encryptedToken: text('encrypted_token'),
  tokenIv: text('token_iv'),
  tokenAuthTag: text('token_auth_tag'),
  tokenExpiresAt: timestamp('token_expires_at'),
  lastCheckedAt: timestamp('last_checked_at'),
  lastError: text('last_error'),
  enabledCourses: jsonb('enabled_courses').$type<MoodleCourseSummary[]>().notNull().default([]),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});
