export type LearningStage =
  | 'diagnose'
  | 'explain'
  | 'demonstrate'
  | 'question'
  | 'evaluate'
  | 'adapt'
  | 'practice'
  | 'validate';

export type MasteryStatus =
  | 'not_assessed'
  | 'insufficient_evidence'
  | 'emerging'
  | 'developing'
  | 'mastered';

export const LEARNING_STAGES: Array<{
  key: LearningStage;
  label: string;
  shortLabel: string;
  description: string;
}> = [
  { key: 'diagnose', label: 'Diagnose', shortLabel: 'Diagnose', description: 'Check prerequisites, gaps, and starting knowledge.' },
  { key: 'explain', label: 'Explain', shortLabel: 'Explain', description: 'Clarify one concept clearly at the right depth.' },
  { key: 'demonstrate', label: 'Demonstrate', shortLabel: 'Example', description: 'Walk through a concrete example from your courses.' },
  { key: 'question', label: 'Question', shortLabel: 'Check', description: 'Ask a targeted check-for-understanding question.' },
  { key: 'evaluate', label: 'Evaluate', shortLabel: 'Evaluate', description: 'Analyze an answer and pinpoint any misconceptions.' },
  { key: 'adapt', label: 'Adapt', shortLabel: 'Adapt', description: 'Adjust pace, analogy, scaffolding, or difficulty.' },
  { key: 'practice', label: 'Practice', shortLabel: 'Practice', description: 'Apply the concept to an exercise or exam problem.' },
  { key: 'validate', label: 'Validate', shortLabel: 'Validate', description: 'Confirm independent mastery without hints.' },
];

export const PEDAGOGICAL_TOOLS = LEARNING_STAGES;

export interface MasteryResult {
  masteryScore: number | null;
  masteryStatus: MasteryStatus;
  label: string;
}

/**
 * Honest evidence-based mastery computation.
 * Never reports a percentage mastery score when fewer than 2 graded attempts exist.
 */
export function computeMasteryState(
  evidenceCount: number,
  correctCount: number,
): MasteryResult {
  const safeEvidence = Math.max(0, Math.floor(evidenceCount));
  const safeCorrect = Math.max(0, Math.min(safeEvidence, correctCount));

  if (safeEvidence === 0) {
    return {
      masteryScore: null,
      masteryStatus: 'not_assessed',
      label: 'Not assessed yet',
    };
  }
  if (safeEvidence < 2) {
    return {
      masteryScore: null,
      masteryStatus: 'insufficient_evidence',
      label: 'Insufficient evidence (1 attempt)',
    };
  }

  const score = Math.round((safeCorrect / safeEvidence) * 100);
  if (score >= 80 && safeEvidence >= 3) {
    return {
      masteryScore: score,
      masteryStatus: 'mastered',
      label: 'Mastered',
    };
  }
  if (score >= 55) {
    return {
      masteryScore: score,
      masteryStatus: 'developing',
      label: 'Developing',
    };
  }
  return {
    masteryScore: score,
    masteryStatus: 'emerging',
    label: 'Needs review',
  };
}

/**
 * Adaptive tool selector (NOT a mandatory linear sequence).
 * Selects a sensible next pedagogical tool only when no AI-chosen tool is provided.
 */
export function nextLearningStage(
  current: LearningStage,
  verdict?: 'correct' | 'partial' | 'incorrect' | 'insufficient_answer',
): LearningStage {
  if (verdict === 'correct') {
    return current === 'practice' ? 'validate' : 'practice';
  }
  if (verdict === 'partial') {
    return 'adapt';
  }
  if (verdict === 'incorrect') {
    return 'explain';
  }
  if (verdict === 'insufficient_answer') {
    return 'question';
  }
  switch (current) {
    case 'diagnose':
      return 'explain';
    case 'question':
      return 'evaluate';
    case 'adapt':
      return 'practice';
    default:
      return current;
  }
}
