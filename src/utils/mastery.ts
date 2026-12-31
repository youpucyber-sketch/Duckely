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
  { key: 'diagnose', label: 'Diagnose', shortLabel: '1. Diagnose', description: 'Check prerequisites and starting knowledge.' },
  { key: 'explain', label: 'Explain', shortLabel: '2. Explain', description: 'Introduce one concept clearly from the basics.' },
  { key: 'demonstrate', label: 'Demonstrate', shortLabel: '3. Demonstrate', description: 'Work through a concrete example from your courses.' },
  { key: 'question', label: 'Question', shortLabel: '4. Question', description: 'Ask a targeted check-for-understanding question.' },
  { key: 'evaluate', label: 'Evaluate', shortLabel: '5. Evaluate', description: 'Analyze your answer and spot any misconceptions.' },
  { key: 'adapt', label: 'Adapt', shortLabel: '6. Adapt', description: 'Adjust pace, analogy, or difficulty level.' },
  { key: 'practice', label: 'Practice', shortLabel: '7. Practice', description: 'Apply the concept to an exercise or exam prompt.' },
  { key: 'validate', label: 'Validate', shortLabel: '8. Validate', description: 'Confirm independent mastery without hints.' },
];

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

export function nextLearningStage(
  current: LearningStage,
  verdict?: 'correct' | 'partial' | 'incorrect' | 'insufficient_answer',
): LearningStage {
  if (current === 'evaluate' && verdict) {
    if (verdict === 'correct') return 'practice';
    if (verdict === 'partial') return 'adapt';
    return 'explain';
  }
  const idx = LEARNING_STAGES.findIndex((s) => s.key === current);
  if (idx < 0 || idx === LEARNING_STAGES.length - 1) return current;
  return LEARNING_STAGES[idx + 1].key;
}
