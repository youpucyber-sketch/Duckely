export type SM2Quality = 0 | 3 | 4 | 5; // 0=Again, 3=Hard, 4=Good, 5=Easy

export interface SM2CardState {
  easeFactor: number;
  intervalDays: number;
  repetitions: number;
}

export interface SM2ReviewResult extends SM2CardState {
  isDifficult: boolean;
  nextReviewAt: Date;
}

/**
 * Pure SM-2 spaced repetition calculation.
 * Never returns an easeFactor below 1.3 or negative intervals.
 */
export function reviewFlashcardSM2(
  card: SM2CardState,
  quality: SM2Quality,
  now: Date = new Date(),
): SM2ReviewResult {
  let { easeFactor, intervalDays, repetitions } = card;
  easeFactor = Number.isFinite(easeFactor) ? Math.max(1.3, easeFactor) : 2.5;
  intervalDays = Number.isFinite(intervalDays) ? Math.max(0, intervalDays) : 0;
  repetitions = Number.isFinite(repetitions) ? Math.max(0, repetitions) : 0;

  let isDifficult = false;

  if (quality < 3) {
    repetitions = 0;
    intervalDays = 1;
    isDifficult = true;
  } else {
    if (repetitions === 0) {
      intervalDays = quality === 3 ? 1 : quality === 4 ? 1 : 3;
    } else if (repetitions === 1) {
      intervalDays = quality === 3 ? 3 : quality === 4 ? 6 : 8;
    } else {
      const modifier = quality === 3 ? 0.85 : quality === 5 ? 1.3 : 1.0;
      intervalDays = Math.max(1, Math.round(intervalDays * easeFactor * modifier));
    }
    repetitions += 1;
    if (quality === 3) {
      isDifficult = true;
    }
  }

  const efDelta = 0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02);
  easeFactor = Math.max(1.3, Number((easeFactor + efDelta).toFixed(2)));

  const nextReviewAt = new Date(now.getTime() + intervalDays * 24 * 60 * 60 * 1000);

  return {
    easeFactor,
    intervalDays,
    repetitions,
    isDifficult,
    nextReviewAt,
  };
}
