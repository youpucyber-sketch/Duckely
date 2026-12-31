export type DocumentType =
  | 'course'
  | 'chapter'
  | 'tp'
  | 'exam'
  | 'correction'
  | 'notes'
  | 'other';

export interface ClassificationSuggestion {
  docType: DocumentType;
  confidence: number;
  needsReview: boolean;
  chapter: string;
  academicYear: string;
}

export const DOCUMENT_TYPE_LABELS: Record<DocumentType, string> = {
  course: 'Course',
  chapter: 'Chapter',
  tp: 'Practical Exercise (TP)',
  exam: 'Exam',
  correction: 'Exam Correction',
  notes: 'Personal Notes',
  other: 'Other Document',
};

/**
 * Deterministic fallback document classifier that never invents metadata
 * (chapter or academicYear remain empty unless literally detected in the text or filename).
 */
export function heuristicClassifyDocument(
  filename: string,
  textSample: string,
): ClassificationSuggestion {
  const combined = `${filename} ${textSample.slice(0, 1800)}`.toLowerCase();

  let docType: DocumentType = 'other';
  let confidence = 0.42;

  if (/\b(corrig[eé]|solution|answer key|bar[eè]me|correction)\b/i.test(combined)) {
    docType = 'correction';
    confidence = 0.82;
  } else if (/\b(examen|exam|partiel|contr[oô]le|midterm|final exam|ds\b|devoir surveill[eé])\b/i.test(combined)) {
    docType = 'exam';
    confidence = 0.8;
  } else if (/\b(tp\b|td\b|travaux pratiques|travaux dirig[eé]s|lab\b|workshop|practical exercise|exercice)\b/i.test(combined)) {
    docType = 'tp';
    confidence = 0.78;
  } else if (/\b(chapitre|chapter|section\s+\d)\b/i.test(filename.toLowerCase())) {
    docType = 'chapter';
    confidence = 0.72;
  } else if (/\b(notes?|r[eé]sum[eé]|summary|fiche|memo|cheat\s*sheet)\b/i.test(combined)) {
    docType = 'notes';
    confidence = 0.68;
  } else if (/\b(cours|lecture|syllabus|introduction|th[eé]orie|theorem|definition|d[eé]finition)\b/i.test(combined)) {
    docType = 'course';
    confidence = 0.72;
  }

  // Only extract year if literally present (handles underscore-delimited filenames like Examen_Algo_2025-2026.pdf)
  const yearRangeMatch = combined.match(/(?:^|\D)(20[12]\d)\s*[-–/]\s*(20[12]\d)(?:\D|$)/);
  const singleYearMatch = combined.match(/(?:^|\D)(20[12]\d)(?:\D|$)/);
  const academicYear = yearRangeMatch
    ? `${yearRangeMatch[1]}-${yearRangeMatch[2]}`
    : singleYearMatch
      ? singleYearMatch[1]
      : '';

  // Only extract chapter label if explicitly titled
  const chapterMatch = `${filename.replace(/\.[^.]+$/, '')}\n${textSample.slice(0, 600)}`.match(
    /(?:chapter|chapitre)\s*(\d{1,2}(?:\s*[:\-–]\s*[^\n.]{3,50})?)/i,
  );
  const chapter = chapterMatch ? `Chapter ${chapterMatch[1].trim()}` : '';

  return {
    docType,
    confidence,
    needsReview: confidence < 0.7,
    chapter,
    academicYear,
  };
}
