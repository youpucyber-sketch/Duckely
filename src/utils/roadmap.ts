import type { LearningStage } from './mastery.ts';

export type RoadmapMilestoneStatus =
  | 'upcoming'
  | 'in_progress'
  | 'completed'
  | 'needs_review'
  | 'skipped_by_student'
  | 'already_familiar';

export type RoadmapObjectiveKind =
  | 'foundations'
  | 'review'
  | 'exercises'
  | 'exam_prep'
  | 'diagnose_gaps'
  | 'advanced'
  | 'custom';

export type InitialObjectiveMode =
  | 'auto_foundations'
  | 'ask_objective_existing'
  | 'ask_objective_advanced';

export interface MilestoneDocumentRef {
  documentId: number;
  documentName: string;
  sectionTitle?: string | null;
}

export interface RoadmapMilestoneShape {
  id: number;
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
}

export interface RoadmapProgressSummary {
  total: number;
  completedVerified: number; // strictly backed by demonstrated evidence
  alreadyFamiliar: number; // student-reported, NOT merged into verified mastery
  skippedByStudent: number;
  needsReview: number;
  inProgress: number;
  upcoming: number;
  verifiedPercent: number; // 0..100 based strictly on verified completed milestones
  coveredPercent: number; // 0..100 including familiar/skipped for visual orientation
}

export const MILESTONE_STATUS_META: Record<
  RoadmapMilestoneStatus,
  { label: string; shortLabel: string; description: string }
> = {
  in_progress: {
    label: 'Current focus',
    shortLabel: 'Current',
    description: 'Actively studying right now.',
  },
  completed: {
    label: 'Completed',
    shortLabel: 'Done',
    description: 'Supported by your demonstrated answers or exercises.',
  },
  needs_review: {
    label: 'Needs review',
    shortLabel: 'Review',
    description: 'Worth revisiting before advancing further.',
  },
  already_familiar: {
    label: 'Already familiar',
    shortLabel: 'Familiar',
    description: 'You reported knowing this topic (not yet tested here).',
  },
  skipped_by_student: {
    label: 'Skipped',
    shortLabel: 'Skipped',
    description: 'Skipped by your choice for now.',
  },
  upcoming: {
    label: 'Upcoming',
    shortLabel: 'Next',
    description: 'Planned ahead in your path.',
  },
};

export const ADAPTIVE_PEDAGOGICAL_METHODS: LearningStage[] = [
  'diagnose',
  'explain',
  'demonstrate',
  'question',
  'evaluate',
  'adapt',
  'practice',
  'validate',
];

/**
 * Validates any pedagogical method returned by Gemini without enforcing a rigid
 * linear sequence. The 8 methods are adaptive teaching tools, not numbered stages.
 */
export function validatePedagogicalAction(
  raw: unknown,
  fallback: LearningStage = 'explain',
): LearningStage {
  if (typeof raw === 'string') {
    const clean = raw.trim().toLowerCase() as LearningStage;
    if (ADAPTIVE_PEDAGOGICAL_METHODS.includes(clean)) return clean;
  }
  return fallback;
}

/**
 * Determines how a brand-new Guided Tutor session starts based on the student's
 * self-declared level (1-5).
 * - Level 1: Start from zero immediately (no unnecessary confirmation question).
 * - Levels 2-4: Acknowledge existing knowledge and ask what they want to achieve.
 * - Level 5: Acknowledge advanced level and prioritize challenging goals.
 */
export function determineInitialObjectiveMode(
  declaredLevel: number | null | undefined,
): InitialObjectiveMode {
  if (declaredLevel === 1) return 'auto_foundations';
  if (declaredLevel === 5) return 'ask_objective_advanced';
  return 'ask_objective_existing';
}

export function getSuggestedObjectivePrompts(
  declaredLevel: number | null | undefined,
): Array<{ label: string; prompt: string; kind: RoadmapObjectiveKind }> {
  if (declaredLevel === 5) {
    return [
      { label: 'Exam-level problems', prompt: 'Challenge me with exam-level problems and hard applications.', kind: 'exam_prep' },
      { label: 'Find knowledge gaps', prompt: 'Test me with advanced questions to uncover any weak spots.', kind: 'diagnose_gaps' },
      { label: 'Difficult exercises', prompt: 'Let us solve difficult practical exercises directly.', kind: 'exercises' },
      { label: 'Revise a specific topic', prompt: 'I want to revise a specific topic in depth.', kind: 'review' },
    ];
  }
  return [
    { label: 'Review a chapter', prompt: 'I want to review a specific chapter from my courses.', kind: 'review' },
    { label: 'Practice exercises', prompt: 'I want to focus on solving exercises step by step.', kind: 'exercises' },
    { label: 'Prepare for an exam', prompt: 'Help me prepare for my upcoming exam.', kind: 'exam_prep' },
    { label: 'Find my weak spots', prompt: 'Test my current knowledge and find what I need to review.', kind: 'diagnose_gaps' },
  ];
}

/**
 * Honest milestone-based roadmap progress computation.
 * NEVER computes progress from assistant message counts, and NEVER merges
 * student-reported familiarity or skips into verified completion.
 */
export function computeRoadmapProgress(
  milestones: Array<{ status: string }>,
): RoadmapProgressSummary {
  const total = milestones.length;
  let completedVerified = 0;
  let alreadyFamiliar = 0;
  let skippedByStudent = 0;
  let needsReview = 0;
  let inProgress = 0;
  let upcoming = 0;

  for (const m of milestones) {
    switch (m.status) {
      case 'completed':
        completedVerified += 1;
        break;
      case 'already_familiar':
        alreadyFamiliar += 1;
        break;
      case 'skipped_by_student':
        skippedByStudent += 1;
        break;
      case 'needs_review':
        needsReview += 1;
        break;
      case 'in_progress':
        inProgress += 1;
        break;
      default:
        upcoming += 1;
        break;
    }
  }

  const verifiedPercent = total > 0 ? Math.round((completedVerified / total) * 100) : 0;
  const coveredPercent =
    total > 0
      ? Math.round(((completedVerified + alreadyFamiliar + skippedByStudent) / total) * 100)
      : 0;

  return {
    total,
    completedVerified,
    alreadyFamiliar,
    skippedByStudent,
    needsReview,
    inProgress,
    upcoming,
    verifiedPercent,
    coveredPercent,
  };
}

export interface AdaptiveMilestoneUpdate {
  milestoneTitle: string;
  action:
    | 'set_in_progress'
    | 'mark_completed'
    | 'mark_needs_review'
    | 'mark_already_familiar'
    | 'mark_skipped_by_student'
    | 'add_milestone'
    | 'reorder_milestone'
    | 'update_description';
  description?: string;
  evidenceNote?: string;
  insertAfterTitle?: string;
}

export function makeMilestoneStableKey(title: string): string {
  return title
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

/**
 * Picks the next appropriate milestone to study without forcing skipped/familiar
 * topics to be repeated. Prioritizes active needs_review, then upcoming after the
 * current position, then any remaining upcoming/needs_review milestone.
 */
export function pickNextRoadmapMilestone<
  T extends { id: number; position: number; status: string },
>(milestones: T[], currentMilestoneId: number | null): T | null {
  const ordered = [...milestones].sort((a, b) => a.position - b.position || a.id - b.id);
  const currentIdx = currentMilestoneId !== null
    ? ordered.findIndex((m) => m.id === currentMilestoneId)
    : -1;

  const afterCurrent = currentIdx >= 0 ? ordered.slice(currentIdx + 1) : ordered;
  const candidateAfter =
    afterCurrent.find((m) => m.status === 'needs_review') ||
    afterCurrent.find((m) => m.status === 'upcoming') ||
    afterCurrent.find((m) => m.status === 'in_progress');
  if (candidateAfter) return candidateAfter;

  return (
    ordered.find((m) => m.id !== currentMilestoneId && m.status === 'in_progress') ||
    ordered.find((m) => m.id !== currentMilestoneId && m.status === 'needs_review') ||
    ordered.find((m) => m.id !== currentMilestoneId && m.status === 'upcoming') ||
    null
  );
}

/**
 * Server-side guardrails for AI-proposed roadmap milestone updates:
 * - `mark_completed` is downgraded to `in_progress` unless backed by an actual
 *   evaluated correct student answer (`hasVerifiedCorrectEvidence === true`).
 * - `mark_already_familiar` NEVER sets `completed`; it marks `already_familiar`
 *   with `isSelfReportedFamiliar: true`.
 * - Previously `completed` milestones are never downgraded or erased unless
 *   explicitly marked `needs_review` due to an incorrect evaluation.
 */
export function resolveAllowedMilestoneTransition(params: {
  currentStatus: RoadmapMilestoneStatus;
  requestedAction: AdaptiveMilestoneUpdate['action'];
  hasVerifiedCorrectEvidence: boolean;
  hasIncorrectEvidence: boolean;
}): {
  status: RoadmapMilestoneStatus;
  isSelfReportedFamiliar: boolean;
  allowed: boolean;
} {
  const { currentStatus, requestedAction, hasVerifiedCorrectEvidence, hasIncorrectEvidence } = params;

  if (requestedAction === 'mark_completed') {
    if (hasVerifiedCorrectEvidence) {
      return { status: 'completed', isSelfReportedFamiliar: false, allowed: true };
    }
    // Never certify completion merely because Gemini explained a concept
    if (currentStatus === 'completed') {
      return { status: 'completed', isSelfReportedFamiliar: false, allowed: false };
    }
    return { status: 'in_progress', isSelfReportedFamiliar: false, allowed: true };
  }

  if (requestedAction === 'mark_already_familiar') {
    if (currentStatus === 'completed') {
      return { status: 'completed', isSelfReportedFamiliar: false, allowed: false };
    }
    return { status: 'already_familiar', isSelfReportedFamiliar: true, allowed: true };
  }

  if (requestedAction === 'mark_skipped_by_student') {
    if (currentStatus === 'completed') {
      return { status: 'completed', isSelfReportedFamiliar: false, allowed: false };
    }
    return { status: 'skipped_by_student', isSelfReportedFamiliar: true, allowed: true };
  }

  if (requestedAction === 'mark_needs_review') {
    if (currentStatus === 'completed' && !hasIncorrectEvidence) {
      return { status: 'completed', isSelfReportedFamiliar: false, allowed: false };
    }
    return { status: 'needs_review', isSelfReportedFamiliar: false, allowed: true };
  }

  if (requestedAction === 'set_in_progress') {
    if (currentStatus === 'completed' && !hasIncorrectEvidence) {
      return { status: 'completed', isSelfReportedFamiliar: false, allowed: false };
    }
    return { status: 'in_progress', isSelfReportedFamiliar: false, allowed: true };
  }

  return { status: currentStatus, isSelfReportedFamiliar: false, allowed: false };
}

/**
 * Classifies a student's free-text goal into a structured objective kind.
 */
export function inferObjectiveKind(text: string): RoadmapObjectiveKind {
  const clean = text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (/(zero|scratch|beginner|debut|bases|fundamentals|foundation|commencer|apprendre tout)/.test(clean)) {
    return 'foundations';
  }
  if (/(exam|examen|partiel|test prep|final|midterm|revision examen)/.test(clean)) {
    return 'exam_prep';
  }
  if (/(exercis|exercice|practice|pratiq|problem|probleme|td|tp|solve|drill)/.test(clean)) {
    return 'exercises';
  }
  if (/(gap|weak|lacune|missing|diagno|test my|quiz me|evalu)/.test(clean)) {
    return 'diagnose_gaps';
  }
  if (/(advanced|hard|challeng|difficile|approfond|expert)/.test(clean)) {
    return 'advanced';
  }
  if (/(review|revise|revoir|chapter|chapitre|topic|sujet|understand|comprendre)/.test(clean)) {
    return 'review';
  }
  return 'custom';
}

/**
 * Builds deterministic fallback roadmap milestones only when Gemini is unavailable
 * or returns invalid JSON, clearly noting general-curriculum basis.
 */
export function buildNeutralFallbackMilestones(
  subjectName: string,
  objectiveKind: RoadmapObjectiveKind,
  documentNames: string[],
): Array<{ title: string; description: string; prerequisites: string[] }> {
  const docHint = documentNames.length > 0 ? ` (using ${documentNames[0]})` : '';
  if (objectiveKind === 'exercises' || objectiveKind === 'exam_prep') {
    return [
      { title: 'Core concepts check', description: `Quick diagnostic of key rules in ${subjectName}${docHint}.`, prerequisites: [] },
      { title: 'Guided practice problems', description: `Work through structured problems step by step with hints.`, prerequisites: ['Core concepts check'] },
      { title: 'Targeted weak-spot review', description: `Address any misconceptions uncovered during practice.`, prerequisites: ['Guided practice problems'] },
      { title: 'Independent exam-style problem', description: `Solve a full problem independently without hints.`, prerequisites: ['Targeted weak-spot review'] },
    ];
  }
  if (objectiveKind === 'advanced' || objectiveKind === 'diagnose_gaps') {
    return [
      { title: 'Diagnostic challenge', description: `Probe advanced concepts in ${subjectName} to spot real gaps.`, prerequisites: [] },
      { title: 'Deep-dive on weak areas', description: `Focus strictly on concepts that show gaps or uncertainty.`, prerequisites: ['Diagnostic challenge'] },
      { title: 'Applied synthesis problem', description: `Combine multiple concepts in a demanding problem.`, prerequisites: ['Deep-dive on weak areas'] },
      { title: 'Independent validation', description: `Confirm solid mastery with an unassisted challenge.`, prerequisites: ['Applied synthesis problem'] },
    ];
  }
  return [
    { title: 'Module foundations', description: `Essential prerequisites and core vocabulary for ${subjectName}${docHint}.`, prerequisites: [] },
    { title: 'Core principles & definitions', description: `Understand the central ideas one step at a time.`, prerequisites: ['Module foundations'] },
    { title: 'Worked examples', description: `Trace concrete examples connecting theory to practice.`, prerequisites: ['Core principles & definitions'] },
    { title: 'Guided exercises', description: `Apply concepts with progressive hints before solutions.`, prerequisites: ['Worked examples'] },
    { title: 'Independent check', description: `Verify real understanding without assistance.`, prerequisites: ['Guided exercises'] },
  ];
}
