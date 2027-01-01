import type {
  CitationRef,
  DefinitionItem,
  DocumentAiClassification,
  DocumentReviewState,
  DocumentSection,
  EvaluationPayload,
  KeyConceptItem,
  MoodleCourseSummary,
  QuizQuestion,
  SessionMemoryPayload,
  TutorObjectiveStatus,
  TutorSessionStatus,
} from '../db/schema.ts';
import type { DocumentType } from '../utils/classify.ts';
import type { LearningStage, MasteryStatus } from '../utils/mastery.ts';
import type {
  MilestoneDocumentRef,
  RoadmapMilestoneStatus,
  RoadmapObjectiveKind,
  RoadmapProgressSummary,
} from '../utils/roadmap.ts';

export type NavTab = 'home' | 'courses' | 'tutor' | 'practice' | 'progress' | 'settings';

export interface UserProfileRecord {
  id: number;
  email: string;
  displayName: string;
  preferredLanguage: string;
  onboardingCompleted: boolean;
  onboardingMode: 'pending' | 'moodle' | 'manual';
  universityName: string;
  academicLevel: string;
}

export interface SubjectRecord {
  id: number;
  name: string;
  code: string;
  description: string;
  accentColor: string;
  moodleCourseId?: number | null;
  moodleImported?: boolean;
  selected?: boolean;
  declaredLevel?: number | null;
  declaredLevelUpdatedAt?: string | null;
  createdAt: string;
}

export interface DocumentRecord {
  id: number;
  subjectId: number | null;
  originalFilename: string;
  displayTitle?: string;
  section: DocumentSection;
  mimeType: string;
  fileSizeBytes: number;
  contentHash: string;
  docType: DocumentType;
  classificationConfidence: number;
  classificationNeedsReview: boolean;
  reviewState?: DocumentReviewState;
  aiClassification?: DocumentAiClassification | null;
  hasOriginalFile?: boolean;
  moodleResourceId?: string | null;
  chapter: string;
  academicYear: string;
  sourceProvenance: string;
  status: 'processing' | 'ready' | 'failed';
  errorMessage: string | null;
  pageCount: number;
  wordCount: number;
  chunkCount?: number;
  extractedText?: string;
  createdAt: string;
}

export interface ConceptRecord {
  id: number;
  subjectId: number;
  name: string;
  chapter: string;
  prerequisites: string[];
  evidenceCount: number;
  correctCount: number;
  masteryScore: number | null;
  masteryStatus: MasteryStatus;
  lastAssessedAt: string | null;
  nextReviewAt: string | null;
}

export interface TutorMessageRecord {
  id: number;
  sessionId: number;
  role: 'student' | 'tutor';
  stage: LearningStage;
  content: string;
  citations: CitationRef[];
  knowledgeOrigin: 'documents' | 'mixed' | 'general';
  hintText: string | null;
  evaluation: EvaluationPayload | null;
  createdAt: string;
}

export interface TutorSessionRecord {
  id: number;
  subjectId: number | null;
  conceptId: number | null;
  roadmapId?: number | null;
  learningObjective?: string | null;
  objectiveStatus?: TutorObjectiveStatus;
  title: string;
  mode: 'tutor' | 'rag_chat';
  learningStage: LearningStage;
  difficulty: 'beginner' | 'intermediate' | 'exam_ready';
  language: string;
  status?: TutorSessionStatus;
  previousSessionId?: number | null;
  sessionNumber?: number;
  archivedAt?: string | null;
  sessionMemory?: SessionMemoryPayload | null;
  summaryExchangeCount?: number;
  updatedAt: string;
  messages?: TutorMessageRecord[];
}

export interface RoadmapMilestoneRecord {
  id: number;
  roadmapId: number;
  position: number;
  title: string;
  description: string;
  prerequisites: string[];
  documentRefs: MilestoneDocumentRef[];
  status: RoadmapMilestoneStatus;
  stableKey?: string;
  evidenceCount?: number;
  correctCount?: number;
  masteryEvidenceNote: string;
  isSelfReportedFamiliar: boolean;
  updatedAt: string;
}

export interface RoadmapRecord {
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
  version?: number;
  createdAt: string;
  updatedAt: string;
  milestones: RoadmapMilestoneRecord[];
  progress: RoadmapProgressSummary;
}

export interface LearningProfileRecord {
  id: number;
  subjectId: number;
  understoodTopics: string[];
  difficulties: string[];
  teachingPreferences: string[];
  topicMastery: Record<string, string>;
  nextAction: string;
  updatedAt: string;
}

export interface FlashcardRecord {
  id: number;
  subjectId: number | null;
  documentId: number | null;
  conceptId: number | null;
  question: string;
  answer: string;
  sourceCitation: CitationRef | null;
  easeFactor: number;
  intervalDays: number;
  repetitions: number;
  isDifficult: boolean;
  reviewCount: number;
  lastReviewedAt: string | null;
  nextReviewAt: string;
}

export interface StudyNoteRecord {
  id: number;
  subjectId: number | null;
  documentId: number | null;
  chapter: string;
  title: string;
  summaryMarkdown: string;
  keyConcepts: KeyConceptItem[];
  definitions: DefinitionItem[];
  citations: CitationRef[];
  createdAt: string;
}

export interface QuizRecord {
  id: number;
  subjectId: number | null;
  title: string;
  quizType: 'quiz' | 'practice_exam';
  difficulty: 'beginner' | 'intermediate' | 'exam_ready';
  questions: QuizQuestion[];
  score: number | null;
  totalQuestions: number;
  completedAt: string | null;
  createdAt: string;
}

export interface PublicAiStatus {
  geminiConfigured: boolean;
  geminiTutorModel: string;
  geminiLightModel: string;
  geminiEmbeddingModel?: string;
  openRouterConfigured: boolean;
  openRouterJevModel: string;
  memorySummaryExchangeThreshold: number;
  sessionRolloverMessageThreshold?: number;
}

export interface PublicMoodleConnection {
  id?: number;
  instanceUrl: string;
  siteName?: string | null;
  authMethod: 'webservice_token' | 'oauth_sso';
  status: 'not_configured' | 'configured_unverified' | 'connected' | 'error' | 'expired';
  hasStoredToken?: boolean;
  lastCheckedAt: string | null;
  lastError: string | null;
  enabledCourses: MoodleCourseSummary[];
}

export interface WorkspacePayload {
  isDemoPreview: boolean;
  aiConfigured: boolean;
  aiStatus?: PublicAiStatus;
  userProfile?: UserProfileRecord | null;
  subjects: SubjectRecord[];
  documents: DocumentRecord[];
  concepts: ConceptRecord[];
  sessions: TutorSessionRecord[];
  flashcards: FlashcardRecord[];
  notes: StudyNoteRecord[];
  quizzes: QuizRecord[];
  learningProfiles?: LearningProfileRecord[];
  roadmaps?: RoadmapRecord[];
  moodleConnection?: PublicMoodleConnection | null;
}

/**
 * Explicitly labeled sample preview workspace used only when a visitor inspects
 * Duckely before signing in with Google. All data stays local to the preview.
 */
export function buildSamplePreviewWorkspace(): WorkspacePayload {
  const now = new Date().toISOString();
  const sampleCite1: CitationRef = {
    documentId: 101,
    chunkId: 1001,
    documentName: 'CS204_Relational_Databases_Ch3.pdf',
    docType: 'course',
    pageNumber: 14,
    sectionTitle: '3.2 Functional Dependencies & 2NF',
    excerpt:
      'A relation in First Normal Form (1NF) is in Second Normal Form (2NF) if and only if every non-prime attribute is fully functionally dependent on every candidate key.',
    relevanceScore: 0.94,
  };
  const sampleCite2: CitationRef = {
    documentId: 102,
    chunkId: 1002,
    documentName: 'CS204_TP3_SQL_Normalization.pdf',
    docType: 'tp',
    pageNumber: 2,
    sectionTitle: 'Exercise 2: OrderLine Schema',
    excerpt:
      'Given OrderLine(order_id, product_id, product_name, unit_price, quantity), identify the partial dependency causing update anomalies when a product name changes.',
    relevanceScore: 0.89,
  };
  const sampleCite3: CitationRef = {
    documentId: 103,
    chunkId: 1003,
    documentName: 'MATH201_Eigenvalues_Notes.md',
    docType: 'course',
    pageNumber: 1,
    sectionTitle: 'Characteristic Polynomial',
    excerpt:
      'A nonzero vector v is an eigenvector of square matrix A if Av = λv for some scalar eigenvalue λ. Solving det(A - λI) = 0 yields the eigenvalues.',
    relevanceScore: 0.91,
  };

  return {
    isDemoPreview: true,
    aiConfigured: false,
    aiStatus: {
      geminiConfigured: false,
      geminiTutorModel: 'gemini-3.8-flash',
      geminiLightModel: 'gemini-3.5-flash-lite',
      geminiEmbeddingModel: 'gemini-embedding-2',
      openRouterConfigured: false,
      openRouterJevModel: 'typesafe/jev-1.16',
      memorySummaryExchangeThreshold: 10,
      sessionRolloverMessageThreshold: 20,
    },
    userProfile: {
      id: 0,
      email: 'preview@duckely.local',
      displayName: 'Preview Student',
      preferredLanguage: 'en',
      onboardingCompleted: true,
      onboardingMode: 'manual',
      universityName: 'Sample University',
      academicLevel: 'Year 2 Undergraduate',
    },
    subjects: [
      {
        id: 1,
        name: 'Relational Databases',
        code: 'CS-204',
        description: 'Normalization, SQL joins, indexing, and ACID transaction isolation.',
        accentColor: '#1E3A8A',
        moodleImported: false,
        selected: true,
        declaredLevel: 2,
        createdAt: now,
      },
      {
        id: 2,
        name: 'Linear Algebra',
        code: 'MATH-201',
        description: 'Vector spaces, matrices, determinants, eigenvalues, and diagonalization.',
        accentColor: '#0F766E',
        moodleImported: false,
        selected: true,
        declaredLevel: null,
        createdAt: now,
      },
    ],
    documents: [
      {
        id: 101,
        subjectId: 1,
        originalFilename: 'CS204_Relational_Databases_Ch3.pdf',
        displayTitle: 'Chapter 3 — Normalization',
        section: 'lessons',
        mimeType: 'application/pdf',
        fileSizeBytes: 842100,
        contentHash: 'sample-hash-101',
        docType: 'course',
        classificationConfidence: 0.95,
        classificationNeedsReview: false,
        reviewState: 'accepted',
        hasOriginalFile: false,
        aiClassification: {
          moduleRelevance: true,
          moduleRelevanceProbability: 0.95,
          docCategory: 'lesson',
          categoryProbabilities: { lesson: 0.92, exercise: 0.05 },
          contentSufficient: true,
          contentSufficiencyProbability: 0.97,
          outcome: 'relevant',
          confidenceLabel: 'high',
          explanation: 'Matches "Relational Databases" and is structured as a lesson chapter (sample preview).',
          suggestedSection: 'lessons',
          needsReview: false,
          source: 'local_heuristic',
          model: null,
          cacheKey: 'sample-101',
          classifiedAt: now,
          cacheHit: false,
          costUsd: null,
          localSignals: { keywordOverlap: 0.8, wordCount: 5120, filenameMatchedModule: true },
        },
        chapter: 'Chapter 3: Normalization',
        academicYear: '2026-2027',
        sourceProvenance: 'manual_upload',
        status: 'ready',
        errorMessage: null,
        pageCount: 24,
        wordCount: 5120,
        chunkCount: 18,
        extractedText: `${sampleCite1.sectionTitle}\n\n${sampleCite1.excerpt}\n\nTransitive dependencies occur when a non-prime attribute depends on another non-prime attribute, which Third Normal Form (3NF) removes.`,
        createdAt: now,
      },
      {
        id: 102,
        subjectId: 1,
        originalFilename: 'CS204_TP3_SQL_Normalization.pdf',
        displayTitle: 'TP3 — SQL Normalization Exercises',
        section: 'exercises',
        mimeType: 'application/pdf',
        fileSizeBytes: 294500,
        contentHash: 'sample-hash-102',
        docType: 'tp',
        classificationConfidence: 0.88,
        classificationNeedsReview: false,
        reviewState: 'accepted',
        hasOriginalFile: false,
        aiClassification: {
          moduleRelevance: true,
          moduleRelevanceProbability: 0.89,
          docCategory: 'exercise',
          categoryProbabilities: { exercise: 0.88, lesson: 0.08 },
          contentSufficient: true,
          contentSufficiencyProbability: 0.94,
          outcome: 'relevant',
          confidenceLabel: 'high',
          explanation: 'Matches "Relational Databases" and belongs in Exercises (sample preview).',
          suggestedSection: 'exercises',
          needsReview: false,
          source: 'local_heuristic',
          model: null,
          cacheKey: 'sample-102',
          classifiedAt: now,
          cacheHit: false,
          costUsd: null,
          localSignals: { keywordOverlap: 0.72, wordCount: 980, filenameMatchedModule: true },
        },
        chapter: 'Chapter 3: Normalization',
        academicYear: '',
        sourceProvenance: 'manual_upload',
        status: 'ready',
        errorMessage: null,
        pageCount: 5,
        wordCount: 980,
        chunkCount: 6,
        extractedText: `${sampleCite2.sectionTitle}\n\n${sampleCite2.excerpt}`,
        createdAt: now,
      },
      {
        id: 103,
        subjectId: 2,
        originalFilename: 'MATH201_Eigenvalues_Notes.md',
        displayTitle: 'Eigenvalues & Characteristic Polynomial',
        section: 'lessons',
        mimeType: 'text/markdown',
        fileSizeBytes: 18420,
        contentHash: 'sample-hash-103',
        docType: 'course',
        classificationConfidence: 0.61,
        classificationNeedsReview: true,
        reviewState: 'pending_review',
        hasOriginalFile: false,
        aiClassification: {
          moduleRelevance: true,
          moduleRelevanceProbability: null,
          docCategory: 'lesson',
          categoryProbabilities: {},
          contentSufficient: true,
          contentSufficiencyProbability: null,
          outcome: 'uncertain',
          confidenceLabel: 'low',
          explanation: 'Example warning: Duckely could not confirm with high confidence where this file fits in "Linear Algebra". Verify its module and section below.',
          suggestedSection: 'lessons',
          needsReview: true,
          source: 'local_heuristic',
          model: null,
          cacheKey: 'sample-103',
          classifiedAt: now,
          cacheHit: false,
          costUsd: null,
          localSignals: { keywordOverlap: 0.42, wordCount: 640, filenameMatchedModule: false },
        },
        chapter: 'Chapter 4: Eigenvalues',
        academicYear: '',
        sourceProvenance: 'manual_upload',
        status: 'ready',
        errorMessage: null,
        pageCount: 1,
        wordCount: 640,
        chunkCount: 4,
        extractedText: `${sampleCite3.sectionTitle}\n\n${sampleCite3.excerpt}`,
        createdAt: now,
      },
    ],
    concepts: [
      {
        id: 11,
        subjectId: 1,
        name: 'First Normal Form (1NF)',
        chapter: 'Chapter 3',
        prerequisites: ['Primary Keys'],
        evidenceCount: 4,
        correctCount: 4,
        masteryScore: 100,
        masteryStatus: 'mastered',
        lastAssessedAt: now,
        nextReviewAt: now,
      },
      {
        id: 12,
        subjectId: 1,
        name: 'Second Normal Form (2NF)',
        chapter: 'Chapter 3',
        prerequisites: ['First Normal Form (1NF)', 'Composite Keys'],
        evidenceCount: 3,
        correctCount: 2,
        masteryScore: 67,
        masteryStatus: 'developing',
        lastAssessedAt: now,
        nextReviewAt: now,
      },
      {
        id: 13,
        subjectId: 1,
        name: 'Third Normal Form (3NF)',
        chapter: 'Chapter 3',
        prerequisites: ['Second Normal Form (2NF)', 'Transitive Dependencies'],
        evidenceCount: 4,
        correctCount: 1,
        masteryScore: 25,
        masteryStatus: 'emerging',
        lastAssessedAt: now,
        nextReviewAt: now,
      },
      {
        id: 14,
        subjectId: 2,
        name: 'Eigenvalues & Eigenvectors',
        chapter: 'Chapter 4',
        prerequisites: ['Determinants', 'Matrix Multiplication'],
        evidenceCount: 1,
        correctCount: 1,
        masteryScore: null,
        masteryStatus: 'insufficient_evidence',
        lastAssessedAt: now,
        nextReviewAt: now,
      },
    ],
    learningProfiles: [
      {
        id: 1,
        subjectId: 1,
        understoodTopics: ['First Normal Form (1NF)', 'Composite primary keys'],
        difficulties: ['Spotting transitive dependencies for 3NF'],
        teachingPreferences: ['Step-by-step table decomposition examples'],
        topicMastery: {
          'First Normal Form (1NF)': 'solid',
          'Second Normal Form (2NF)': 'developing',
          'Third Normal Form (3NF)': 'needs_review',
        },
        nextAction: 'Practice separating transitive dependencies in a worked 3NF example.',
        updatedAt: now,
      },
    ],
    roadmaps: [
      {
        id: 1,
        subjectId: 1,
        objective: 'Master relational normalization up to 3NF and solve TP3 cleanly',
        objectiveKind: 'exam_prep',
        title: 'Relational Normalization Roadmap',
        summary: 'Guided sequence from composite primary keys through 2NF and 3NF using your uploaded Chapter 3 and TP3 documents.',
        status: 'active',
        sourceBasis: 'course_documents',
        sourceLimitationNote: '',
        nextRecommendedAction: 'Split OrderLine into two tables to eliminate the partial dependency.',
        currentMilestoneId: 2,
        createdAt: now,
        updatedAt: now,
        progress: {
          total: 4,
          completedVerified: 1,
          alreadyFamiliar: 0,
          skippedByStudent: 0,
          needsReview: 1,
          inProgress: 1,
          upcoming: 1,
          verifiedPercent: 25,
          coveredPercent: 25,
        },
        milestones: [
          {
            id: 1,
            roadmapId: 1,
            position: 1,
            title: 'Keys & First Normal Form (1NF)',
            description: 'Identify candidate keys, composite primary keys, and atomic attributes.',
            prerequisites: [],
            documentRefs: [{ documentId: 101, documentName: 'CS204_Relational_Databases_Ch3.pdf' }],
            status: 'completed',
            masteryEvidenceNote: 'Correctly identified (order_id, product_id) as the composite primary key.',
            isSelfReportedFamiliar: false,
            updatedAt: now,
          },
          {
            id: 2,
            roadmapId: 1,
            position: 2,
            title: 'Partial Dependencies & 2NF',
            description: 'Spot attributes depending on only part of a composite key and decompose safely.',
            prerequisites: ['Keys & First Normal Form (1NF)'],
            documentRefs: [
              { documentId: 101, documentName: 'CS204_Relational_Databases_Ch3.pdf' },
              { documentId: 102, documentName: 'CS204_TP3_SQL_Normalization.pdf' },
            ],
            status: 'in_progress',
            masteryEvidenceNote: 'Working through OrderLine decomposition from TP3 Exercise 2.',
            isSelfReportedFamiliar: false,
            updatedAt: now,
          },
          {
            id: 3,
            roadmapId: 1,
            position: 3,
            title: 'Transitive Dependencies & 3NF',
            description: 'Remove non-key attributes that depend on other non-key attributes.',
            prerequisites: ['Partial Dependencies & 2NF'],
            documentRefs: [{ documentId: 101, documentName: 'CS204_Relational_Databases_Ch3.pdf' }],
            status: 'needs_review',
            masteryEvidenceNote: 'Earlier quiz showed difficulty spotting transitive dependencies.',
            isSelfReportedFamiliar: false,
            updatedAt: now,
          },
          {
            id: 4,
            roadmapId: 1,
            position: 4,
            title: 'Full TP3 Exam-Style Check',
            description: 'Normalize a multi-entity schema from raw table to 3NF without hints.',
            prerequisites: ['Transitive Dependencies & 3NF'],
            documentRefs: [{ documentId: 102, documentName: 'CS204_TP3_SQL_Normalization.pdf' }],
            status: 'upcoming',
            masteryEvidenceNote: '',
            isSelfReportedFamiliar: false,
            updatedAt: now,
          },
        ],
      },
    ],
    sessions: [
      {
        id: 501,
        subjectId: 1,
        conceptId: 12,
        roadmapId: 1,
        learningObjective: 'Master relational normalization up to 3NF and solve TP3 cleanly',
        objectiveStatus: 'confirmed',
        title: 'Session 1',
        mode: 'tutor',
        learningStage: 'question',
        difficulty: 'beginner',
        language: 'en',
        status: 'active',
        sessionNumber: 1,
        previousSessionId: null,
        summaryExchangeCount: 1,
        sessionMemory: {
          moduleName: 'Relational Databases',
          topicsCovered: ['Composite keys', 'Second Normal Form (2NF)', 'Partial dependencies'],
          understoodConcepts: ['Composite primary key in OrderLine'],
          difficulties: ['Removing partial dependencies cleanly into separate tables'],
          exercisesAttempted: ['TP3 Exercise 2: OrderLine schema'],
          evaluationsSummary: ['Correctly identified (order_id, product_id) composite key'],
          teachingPreferences: ['Concrete table examples'],
          topicMastery: { 'Composite primary keys': 'solid', 'Second Normal Form (2NF)': 'developing' },
          nextAction: 'Split OrderLine into two normalized tables.',
          updatedAt: now,
        },
        updatedAt: now,
        messages: [
          {
            id: 1,
            sessionId: 501,
            role: 'tutor',
            stage: 'diagnose',
            content:
              'Before we normalize tables to **Second Normal Form (2NF)**, let us check one quick prerequisite from your notes: in `OrderLine(order_id, product_id, product_name, unit_price, quantity)`, what is the composite primary key?',
            citations: [sampleCite2],
            knowledgeOrigin: 'documents',
            hintText: 'Think about which pair of columns uniquely identifies one item inside one specific order.',
            evaluation: null,
            createdAt: now,
          },
          {
            id: 2,
            sessionId: 501,
            role: 'student',
            stage: 'diagnose',
            content: 'The composite primary key is (order_id, product_id).',
            citations: [],
            knowledgeOrigin: 'documents',
            hintText: null,
            evaluation: null,
            createdAt: now,
          },
          {
            id: 3,
            sessionId: 501,
            role: 'tutor',
            stage: 'explain',
            content:
              'Spot on! `(order_id, product_id)` uniquely identifies each line.\n\nNow look at your course definition **[S1]**: a relation in 1NF reaches **2NF** when *every non-key attribute depends on the whole candidate key* — not just part of it.\n\nIn the `OrderLine` exercise **[S2]**, `quantity` depends on both `order_id` and `product_id`. By contrast, `product_name` only depends on `product_id` — that is a **partial dependency**.\n\n**Your turn:** How would you split `OrderLine` into two tables to remove that partial dependency?',
            citations: [sampleCite1, sampleCite2],
            knowledgeOrigin: 'documents',
            hintText: 'Keep the columns that depend only on product_id in their own table with product_id as the primary key.',
            evaluation: {
              verdict: 'correct',
              misconception: null,
              feedbackSummary: 'Correctly identified the composite primary key prerequisite.',
              nextStage: 'explain',
              difficultyAdjustment: 'maintain',
              masteryDelta: 1,
            },
            createdAt: now,
          },
        ],
      },
    ],
    flashcards: [
      {
        id: 201,
        subjectId: 1,
        documentId: 101,
        conceptId: 12,
        question: 'When does a 1NF relation satisfy Second Normal Form (2NF)?',
        answer: 'When every non-prime attribute is fully functionally dependent on every candidate key (no partial dependencies on part of a composite key).',
        sourceCitation: sampleCite1,
        easeFactor: 2.5,
        intervalDays: 1,
        repetitions: 1,
        isDifficult: false,
        reviewCount: 1,
        lastReviewedAt: now,
        nextReviewAt: now,
      },
      {
        id: 202,
        subjectId: 1,
        documentId: 102,
        conceptId: 12,
        question: 'In OrderLine(order_id, product_id, product_name, quantity), why does product_name violate 2NF?',
        answer: 'Because product_name depends only on product_id (part of the composite key), creating a partial dependency and update anomaly.',
        sourceCitation: sampleCite2,
        easeFactor: 2.3,
        intervalDays: 0,
        repetitions: 0,
        isDifficult: true,
        reviewCount: 1,
        lastReviewedAt: now,
        nextReviewAt: now,
      },
      {
        id: 203,
        subjectId: 2,
        documentId: 103,
        conceptId: 14,
        question: 'Which equation defines the eigenvalues λ of a square matrix A?',
        answer: 'The characteristic equation det(A − λI) = 0.',
        sourceCitation: sampleCite3,
        easeFactor: 2.5,
        intervalDays: 0,
        repetitions: 0,
        isDifficult: false,
        reviewCount: 0,
        lastReviewedAt: null,
        nextReviewAt: now,
      },
    ],
    notes: [
      {
        id: 301,
        subjectId: 1,
        documentId: 101,
        chapter: 'Chapter 3: Normalization',
        title: 'Functional Dependencies & 2NF Summary',
        summaryMarkdown:
          '### Core Idea\nSecond Normal Form (**2NF**) removes **partial dependencies** where a non-key attribute depends only on a subset of a composite primary key [S1].\n\n### Practical Workflow (from TP3)\n1. Identify the candidate key — e.g. `(order_id, product_id)` [S2].\n2. Test every non-key attribute against subsets of that key.\n3. Move partially dependent attributes (`product_name`) into a separate table keyed by `product_id`.',
        keyConcepts: [
          { name: 'Partial Dependency', explanation: 'A non-prime attribute depends on only part of a composite key.', sourceRef: 'CS204_Relational_Databases_Ch3.pdf · p. 14' },
          { name: 'Update Anomaly', explanation: 'Changing a repeated value in one row leaves stale copies elsewhere.', sourceRef: 'CS204_TP3_SQL_Normalization.pdf · p. 2' },
        ],
        definitions: [
          { term: 'Second Normal Form (2NF)', definition: 'A 1NF relation with no partial functional dependencies of non-prime attributes on any candidate key.', sourceRef: 'CS204_Relational_Databases_Ch3.pdf · p. 14' },
        ],
        citations: [sampleCite1, sampleCite2],
        createdAt: now,
      },
    ],
    quizzes: [
      {
        id: 401,
        subjectId: 1,
        title: 'Chapter 3 — Normalization Checkpoint',
        quizType: 'quiz',
        difficulty: 'intermediate',
        questions: [
          {
            id: 'sq-1',
            type: 'mcq',
            prompt: 'In OrderLine(order_id, product_id, product_name, quantity), which dependency violates 2NF?',
            options: [
              '(order_id, product_id) -> quantity',
              'product_id -> product_name',
              '(order_id, product_id) -> product_name',
              'quantity -> order_id',
            ],
            correctAnswer: 'product_id -> product_name',
            explanation: 'product_name depends solely on product_id, a proper subset of the composite primary key (order_id, product_id).',
            difficulty: 'intermediate',
            conceptName: 'Second Normal Form (2NF)',
            sourceCitation: sampleCite2,
          },
          {
            id: 'sq-2',
            type: 'short_answer',
            prompt: 'In one sentence, state the condition for a 1NF relation to also be in 2NF.',
            correctAnswer: 'Every non-prime attribute must be fully functionally dependent on every candidate key.',
            explanation: 'This directly matches the definition given in CS204_Relational_Databases_Ch3.pdf p. 14.',
            difficulty: 'intermediate',
            conceptName: 'Second Normal Form (2NF)',
            sourceCitation: sampleCite1,
          },
        ],
        score: 2,
        totalQuestions: 2,
        completedAt: now,
        createdAt: now,
      },
    ],
  };
}
