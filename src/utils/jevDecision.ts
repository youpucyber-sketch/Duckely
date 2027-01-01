import crypto from 'crypto';
import type {
  ClassificationOutcome,
  DocumentAiClassification,
  DocumentSection,
  JevDocCategory,
} from '../db/schema.ts';
import type { DocumentType } from './classify.ts';
import type { RawPageContent } from './rag.ts';

export type { DocumentReviewState } from './documentReview.ts';
export { shouldShowDocumentWarning } from './documentReview.ts';

/**
 * Policy version baked into every classification cache key.
 * Increment whenever classification rules or API response parsing change so stale
 * cached records produced by incompatible logic are cleanly flagged.
 */
export const CLASSIFICATION_POLICY_VERSION = 'v2-independent-dimensions';

export interface LocalDocumentSignals {
  keywordOverlap: number; // 0..1 across full document text + title + headings
  wordCount: number;
  filenameMatchedModule: boolean;
  titleMatchedModule?: boolean;
  headingMatchedModule?: boolean;
  matchedTerms?: string[];
  headingsSample?: string[];
}

export interface ParsedJevNoul {
  answer: boolean;
  probability: number | null;
  confidence: number | null;
}

export interface ParsedJevChoice {
  answer: string;
  probabilities: Record<string, number>;
  confidence: number | null;
}

export interface ParsedJevResponse {
  envelopeKey: 'answers' | 'results' | 'none';
  model: string | null;
  costUsd: number | null;
  promptTokens: number;
  completionTokens: number;
  moduleRelevance: ParsedJevNoul | null;
  contentSufficient: ParsedJevNoul | null;
  docCategory: ParsedJevChoice | null;
  unexpectedFields: string[];
}

/**
 * Normalizes French/English academic text for accent-insensitive, ligature-safe comparison.
 * Example: "Électromagnétisme" -> "electromagnetisme", "Cœur" -> "coeur".
 */
export function normalizeAcademicText(input: string): string {
  return input
    .toLowerCase()
    .replace(/œ/g, 'oe')
    .replace(/æ/g, 'ae')
    .replace(/[’‘`]/g, "'")
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function tokenizeSimple(input: string): string[] {
  return normalizeAcademicText(input)
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3);
}

/**
 * Light French/English academic stem matching so inflected variants
 * ("électromagnétique" / "électromagnétisme", "probabilités" / "probabilité",
 * "orientée" / "orienté") count as genuine evidence without false positives.
 */
function stemsMatch(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length >= 5 && b.length >= 5) {
    const minLen = Math.min(a.length, b.length);
    const prefixLen = Math.min(8, Math.max(5, Math.floor(minLen * 0.72)));
    if (a.slice(0, prefixLen) === b.slice(0, prefixLen)) return true;
  }
  return false;
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'into', 'from', 'that', 'this', 'your', 'about',
  'des', 'les', 'une', 'sur', 'dans', 'pour', 'par', 'aux', 'avec', 'est', 'sont',
  'cours', 'course', 'chapitre', 'chapter', 'lecture', 'notes', 'note', 'page',
  'pdf', 'pptx', 'docx', 'doc', 'document', 'file', 'fichier', 'final', 'partie',
  'part', 'module', 'univ', 'universite', 'university', 'introduction', 'intro',
  'exercices', 'exercice', 'exercise', 'exercises', 'corrige', 'correction',
]);

/**
 * Extracts likely headings across multi-page slides, lecture notes, and syllabi.
 */
export function extractCandidateHeadings(textSample: string, maxHeadings = 16): string[] {
  const lines = textSample
    .split(/\r?\n/)
    .map((l) => l.replace(/[ \t]+/g, ' ').trim())
    .filter((l) => l.length >= 3 && l.length <= 120);

  const headings: string[] = [];
  const seen = new Set<string>();

  for (const line of lines) {
    const stripped = line.replace(/^#{1,6}\s+/, '').trim();
    const isMarkdownHeading = /^#{1,6}\s+/.test(line);
    const isNumberedHeading = /^(chapter|chapitre|section|partie|module|unit|td|tp)\s*[\dIVX]+[:.\-\s]/i.test(stripped);
    const lettersOnly = stripped.replace(/[^A-Za-zÀ-ÖØ-öø-ÿ]/g, '');
    const isUpperHeading =
      lettersOnly.length >= 5 &&
      stripped.length <= 80 &&
      lettersOnly === lettersOnly.toUpperCase();

    if (isMarkdownHeading || isNumberedHeading || isUpperHeading) {
      const key = normalizeAcademicText(stripped);
      if (!seen.has(key)) {
        seen.add(key);
        headings.push(stripped);
        if (headings.length >= maxHeadings) break;
      }
    }
  }
  return headings;
}

/**
 * Builds a representative sample across first, second, middle, and final pages
 * while preserving page numbers and headings so Jev sees the real structure.
 */
export function buildStructuredDocumentSample(
  pages: RawPageContent[],
  maxChars = 4800,
): string {
  const cleanPages = pages
    .map((p) => ({ pageNumber: p.pageNumber, text: p.text.replace(/[ \t]+/g, ' ').trim() }))
    .filter((p) => p.text.length > 0);

  if (cleanPages.length === 0) return '';
  if (cleanPages.length === 1) {
    const p = cleanPages[0];
    const body =
      p.text.length <= maxChars
        ? p.text
        : `${p.text.slice(0, Math.floor(maxChars * 0.65))}\n...\n${p.text.slice(-Math.floor(maxChars * 0.25))}`;
    return `[Page ${p.pageNumber}]\n${body}`;
  }

  const pickedIndices = new Set<number>([0]);
  if (cleanPages.length >= 2) pickedIndices.add(1);
  if (cleanPages.length >= 3) pickedIndices.add(Math.floor(cleanPages.length / 2));
  if (cleanPages.length >= 5) pickedIndices.add(Math.floor(cleanPages.length * 0.75));
  if (cleanPages.length >= 2) pickedIndices.add(cleanPages.length - 1);

  const ordered = Array.from(pickedIndices).sort((a, b) => a - b);
  const perPageBudget = Math.max(420, Math.floor(maxChars / ordered.length) - 30);

  const sections = ordered.map((idx) => {
    const p = cleanPages[idx];
    const excerpt = p.text.slice(0, perPageBudget).trim();
    return `[Page ${p.pageNumber}]\n${excerpt}`;
  });

  return sections.join('\n\n').slice(0, maxChars);
}

export function buildClassificationCacheKey(params: {
  contentHash: string;
  subjectId: number | null;
  subjectName: string;
  subjectDescription: string;
  model: string;
  policyVersion?: string;
}): string {
  const payload = JSON.stringify({
    v: params.policyVersion || CLASSIFICATION_POLICY_VERSION,
    h: params.contentHash,
    s: params.subjectId ?? 0,
    n: normalizeAcademicText(params.subjectName.trim()),
    d: normalizeAcademicText(params.subjectDescription.trim()).slice(0, 200),
    m: params.model,
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

export function isClassificationOutdated(classification: DocumentAiClassification | null | undefined): boolean {
  if (!classification) return true;
  if (classification.policyVersion !== CLASSIFICATION_POLICY_VERSION) return true;
  if (classification.source === 'jev' && classification.moduleRelevance === null) return true;
  return false;
}

/**
 * Computes inexpensive local evidence across the ENTIRE extracted document
 * (headings, title, filename, and all pages), not just an initial 6k slice.
 */
export function computeLocalModuleSignals(params: {
  filename: string;
  displayTitle?: string;
  textSample: string;
  moduleName: string;
  moduleCode?: string;
  moduleDescription?: string;
}): LocalDocumentSignals {
  const fullText = params.textSample || '';
  const words = fullText.trim().split(/\s+/).filter(Boolean);
  const wordCount = words.length;

  const moduleNameTokens = tokenizeSimple(params.moduleName).filter((w) => !STOP_WORDS.has(w));
  const moduleTokens = new Set([
    ...moduleNameTokens,
    ...tokenizeSimple(params.moduleCode || '').filter((w) => !STOP_WORDS.has(w)),
    ...tokenizeSimple(params.moduleDescription || '').filter((w) => !STOP_WORDS.has(w)),
  ]);

  const headingsSample = extractCandidateHeadings(fullText, 12);

  if (moduleTokens.size === 0) {
    return {
      keywordOverlap: 0,
      wordCount,
      filenameMatchedModule: false,
      titleMatchedModule: false,
      headingMatchedModule: false,
      matchedTerms: [],
      headingsSample,
    };
  }

  // Inspect the FULL document text (not truncated to 6000 chars)
  const docTokenSet = new Set([
    ...tokenizeSimple(params.filename),
    ...tokenizeSimple(params.displayTitle || ''),
    ...tokenizeSimple(fullText),
  ]);
  const docTokensList = Array.from(docTokenSet);

  const matchedTerms: string[] = [];
  for (const modTok of moduleTokens) {
    if (docTokenSet.has(modTok) || docTokensList.some((dt) => stemsMatch(modTok, dt))) {
      matchedTerms.push(modTok);
    }
  }

  const filenameNorm = normalizeAcademicText(params.filename);
  const codeCompact = normalizeAcademicText(params.moduleCode || '').replace(/[^a-z0-9]/g, '');
  const codeHit = Boolean(codeCompact.length >= 3 && filenameNorm.replace(/[^a-z0-9]/g, '').includes(codeCompact));
  const filenameMatchedModule =
    codeHit || moduleNameTokens.some((tok) => tok.length >= 4 && filenameNorm.includes(tok));

  const titleTokens = tokenizeSimple(params.displayTitle || '');
  const titleMatchedModule =
    moduleNameTokens.length > 0 &&
    moduleNameTokens.some((modTok) => titleTokens.some((tt) => stemsMatch(modTok, tt)));

  const headingTokens = headingsSample.flatMap((h) => tokenizeSimple(h));
  const headingMatchedModule =
    moduleNameTokens.length > 0 &&
    moduleNameTokens.some((modTok) => headingTokens.some((ht) => stemsMatch(modTok, ht)));

  return {
    keywordOverlap: Number((matchedTerms.length / moduleTokens.size).toFixed(3)),
    wordCount,
    filenameMatchedModule,
    titleMatchedModule,
    headingMatchedModule,
    matchedTerms: matchedTerms.slice(0, 12),
    headingsSample: headingsSample.slice(0, 6),
  };
}

function clampProb(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value < 0 || value > 1) return null;
  return Number(value.toFixed(4));
}

function parseNoulEntry(entry: unknown): ParsedJevNoul | null {
  if (!entry || typeof entry !== 'object') return null;
  const obj = entry as Record<string, unknown>;
  let answer: boolean | null = null;
  if (typeof obj.answer === 'boolean') {
    answer = obj.answer;
  } else if (typeof obj.answer === 'string') {
    const norm = obj.answer.trim().toLowerCase();
    if (norm === 'true' || norm === 'yes') answer = true;
    else if (norm === 'false' || norm === 'no') answer = false;
  }
  const probability = clampProb(obj.probability);
  const confidence = clampProb(obj.confidence);

  // If answer boolean is missing but a calibrated probability exists, do NOT guess near 0.5
  if (answer === null) {
    if (probability !== null && probability >= 0.7) answer = true;
    else if (probability !== null && probability <= 0.3) answer = false;
    else return null;
  }

  return { answer, probability, confidence };
}

function parseChoiceEntry(entry: unknown): ParsedJevChoice | null {
  if (!entry || typeof entry !== 'object') return null;
  const obj = entry as Record<string, unknown>;
  const rawAnswer = typeof obj.answer === 'string' ? obj.answer.trim().toLowerCase() : '';
  if (!rawAnswer) return null;

  const probs: Record<string, number> = {};
  if (obj.probabilities && typeof obj.probabilities === 'object' && !Array.isArray(obj.probabilities)) {
    for (const [k, v] of Object.entries(obj.probabilities as Record<string, unknown>)) {
      const p = clampProb(v);
      if (p !== null) probs[k.trim().toLowerCase()] = p;
    }
  }
  return {
    answer: rawAnswer,
    probabilities: probs,
    confidence: clampProb(obj.confidence),
  };
}

/**
 * Strictly parses OpenRouter Decisions API v1 responses.
 * Primary envelope is `answers` (per OpenRouter /api/v1/decisions spec); also accepts
 * `results` as a compatibility fallback. Missing/malformed entries return null so
 * downstream code never manufactures false confidence.
 */
export function parseJevDecisionsResponse(raw: unknown): ParsedJevResponse {
  const empty: ParsedJevResponse = {
    envelopeKey: 'none',
    model: null,
    costUsd: null,
    promptTokens: 0,
    completionTokens: 0,
    moduleRelevance: null,
    contentSufficient: null,
    docCategory: null,
    unexpectedFields: [],
  };

  if (!raw || typeof raw !== 'object') return empty;
  const obj = raw as Record<string, unknown>;

  let map: Record<string, unknown> | null = null;
  let envelopeKey: 'answers' | 'results' | 'none' = 'none';
  if (obj.answers && typeof obj.answers === 'object' && !Array.isArray(obj.answers)) {
    map = obj.answers as Record<string, unknown>;
    envelopeKey = 'answers';
  } else if (obj.results && typeof obj.results === 'object' && !Array.isArray(obj.results)) {
    map = obj.results as Record<string, unknown>;
    envelopeKey = 'results';
  }

  const unexpectedFields: string[] = [];
  if (!map) {
    unexpectedFields.push('missing_answers_envelope');
  }

  const moduleRelevance = map ? parseNoulEntry(map.module_relevance) : null;
  const contentSufficient = map ? parseNoulEntry(map.content_sufficient) : null;
  const docCategory = map ? parseChoiceEntry(map.document_category) : null;

  if (map) {
    if ('module_relevance' in map && !moduleRelevance) unexpectedFields.push('invalid_module_relevance');
    if ('content_sufficient' in map && !contentSufficient) unexpectedFields.push('invalid_content_sufficient');
    if ('document_category' in map && !docCategory) unexpectedFields.push('invalid_document_category');
  }

  const usage = obj.usage && typeof obj.usage === 'object' ? (obj.usage as Record<string, unknown>) : null;
  const costUsd = usage && typeof usage.cost === 'number' && Number.isFinite(usage.cost) ? usage.cost : null;

  return {
    envelopeKey,
    model: typeof obj.model === 'string' && obj.model.trim() ? obj.model.trim() : null,
    costUsd,
    promptTokens: usage && typeof usage.prompt_tokens === 'number' ? Math.max(0, Math.round(usage.prompt_tokens)) : 0,
    completionTokens: usage && typeof usage.completion_tokens === 'number' ? Math.max(0, Math.round(usage.completion_tokens)) : 0,
    moduleRelevance,
    contentSufficient,
    docCategory,
    unexpectedFields,
  };
}

export function mapDocTypeToJevCategory(docType: DocumentType): JevDocCategory {
  if (docType === 'tp' || docType === 'exam' || docType === 'correction') return 'exercise';
  if (docType === 'course' || docType === 'chapter' || docType === 'notes') return 'lesson';
  return 'other';
}

export function mapCategoryToSuggestedSection(category: JevDocCategory): DocumentSection | null {
  if (category === 'lesson') return 'lessons';
  if (category === 'exercise') return 'exercises';
  return null;
}

/**
 * Evaluates Dimension A (module relevance) COMPLETELY INDEPENDENTLY from Dimension B
 * (document category: lesson / exercise / mixed / other / unclear).
 *
 * `docCategory === 'unclear'` or low category probability MUST NEVER turn a
 * relevant document into `uncertain` or raise a wrong-module warning.
 */
export function deriveConservativeOutcome(params: {
  wordCount: number;
  hasModule: boolean;
  moduleRelevance: boolean | null;
  moduleRelevanceProbability: number | null;
  contentSufficient: boolean;
  contentSufficiencyProbability: number | null;
  docCategory: JevDocCategory;
  categoryProbability: number | null;
  localSignals?: LocalDocumentSignals;
}): {
  outcome: ClassificationOutcome;
  confidenceLabel: 'high' | 'moderate' | 'low';
  needsReview: boolean;
} {
  // 1. Insufficient readable content — distinct from subject mismatch
  if (
    params.wordCount < 25 ||
    (!params.contentSufficient && (params.contentSufficiencyProbability ?? 0.5) >= 0.45)
  ) {
    return {
      outcome: 'insufficient_content',
      confidenceLabel: params.wordCount < 15 ? 'high' : 'moderate',
      needsReview: true,
    };
  }

  const localStrongMatch = Boolean(
    params.localSignals &&
      (params.localSignals.headingMatchedModule ||
        params.localSignals.titleMatchedModule ||
        (params.localSignals.filenameMatchedModule && params.localSignals.keywordOverlap >= 0.5) ||
        params.localSignals.keywordOverlap >= 0.8),
  );

  // 2. Module relevance = false -> check if contradictory evidence is genuinely strong
  if (params.hasModule && params.moduleRelevance === false) {
    const p = params.moduleRelevanceProbability ?? 0.5;
    // In Decisions API noul, probability is calibrated P(true) (so false is low p).
    // Guard against providers returning confidence instead of P(true) by requiring p far from 0.5.
    const strongIrrelevance = params.wordCount >= 60 && (p <= 0.28 || p >= 0.78);
    // Do not hard-flag mismatch if strong local headings/keywords directly match the module
    if (strongIrrelevance && !localStrongMatch) {
      return {
        outcome: 'possible_mismatch',
        confidenceLabel: p <= 0.2 || p >= 0.85 ? 'high' : 'moderate',
        needsReview: true,
      };
    }
    return {
      outcome: 'uncertain',
      confidenceLabel: 'low',
      needsReview: true,
    };
  }

  // 3. Module relevance = true -> RELEVANT regardless of whether docCategory is 'unclear'!
  if (!params.hasModule) {
    return {
      outcome: 'relevant',
      confidenceLabel: (params.categoryProbability ?? 0.7) >= 0.75 ? 'high' : 'moderate',
      needsReview: false,
    };
  }

  if (params.moduleRelevance === true) {
    const relProb = params.moduleRelevanceProbability;
    const confidentRelevance =
      relProb === null || relProb >= 0.6 || (relProb >= 0.52 && localStrongMatch);

    if (confidentRelevance) {
      return {
        outcome: 'relevant',
        confidenceLabel: (relProb ?? 0.75) >= 0.8 ? 'high' : 'moderate',
        needsReview: false,
      };
    }
  }

  // 4. Missing/unexpected moduleRelevance (null) or weak borderline probability:
  // Do NOT turn missing API data into false high confidence.
  return {
    outcome: 'uncertain',
    confidenceLabel: 'low',
    needsReview: true,
  };
}

export function buildStudentClassificationExplanation(params: {
  outcome: ClassificationOutcome;
  docCategory: JevDocCategory;
  moduleName: string | null;
  currentSection: DocumentSection;
  source: 'jev' | 'local_heuristic';
}): string {
  const targetName = params.moduleName ? `"${params.moduleName}"` : 'this module';
  const sectionLabel = params.currentSection === 'exercises' ? 'Exercises' : 'Lessons';
  const sourceNote =
    params.source === 'local_heuristic'
      ? ' (checked locally because OpenRouter Jev is not configured)'
      : '';

  if (params.outcome === 'insufficient_content') {
    return `Too little readable text was extracted to verify this file reliably${sourceNote}. You can open it to inspect, keep it, or upload a clearer copy.`;
  }
  if (params.outcome === 'possible_mismatch') {
    return `This document appears to cover a different topic than ${targetName}${sourceNote}. Please review it before keeping, moving it to another module, or deleting it.`;
  }
  if (params.outcome === 'uncertain') {
    return `There wasn't enough clear evidence to confirm automatically whether this belongs in ${targetName}${sourceNote}. That does not mean it is wrong — click Keep if it is in the right place.`;
  }

  // Outcome is 'relevant': category uncertainty NEVER causes a wrong-module warning
  if (params.docCategory === 'unclear') {
    return `Matches ${targetName}${sourceNote}. Kept in ${sectionLabel} because the file type could not be identified clearly.`;
  }
  const suggested = mapCategoryToSuggestedSection(params.docCategory);
  if (suggested && suggested !== params.currentSection) {
    const label = suggested === 'lessons' ? 'Lessons' : 'Exercises';
    return `Matches ${targetName}, though its structure looks closer to ${label}${sourceNote}.`;
  }
  if (params.docCategory === 'mixed') {
    return `Matches ${targetName} and contains both lesson material and practice exercises${sourceNote}.`;
  }
  return `Matches ${targetName} and looks ready for study${sourceNote}.`;
}

export function buildLocalFallbackClassification(params: {
  filename: string;
  displayTitle?: string;
  textSample: string;
  docType: DocumentType;
  moduleName: string | null;
  moduleCode?: string;
  moduleDescription?: string;
  currentSection: DocumentSection;
  cacheKey: string;
}): DocumentAiClassification {
  const signals = computeLocalModuleSignals({
    filename: params.filename,
    displayTitle: params.displayTitle,
    textSample: params.textSample,
    moduleName: params.moduleName || '',
    moduleCode: params.moduleCode,
    moduleDescription: params.moduleDescription,
  });

  const docCategory = mapDocTypeToJevCategory(params.docType);
  const contentSufficient = signals.wordCount >= 25;
  const hasModule = Boolean(params.moduleName && params.moduleName.trim().length > 0);

  const likelyIrrelevant =
    hasModule &&
    signals.wordCount >= 80 &&
    !signals.filenameMatchedModule &&
    !signals.headingMatchedModule &&
    !signals.titleMatchedModule &&
    signals.keywordOverlap === 0;

  const strongLocalMatch =
    signals.headingMatchedModule ||
    signals.titleMatchedModule ||
    signals.filenameMatchedModule ||
    signals.keywordOverlap >= 0.4;

  const moduleRelevance = hasModule ? !likelyIrrelevant : null;
  const outcome: ClassificationOutcome = !contentSufficient
    ? 'insufficient_content'
    : likelyIrrelevant
      ? 'uncertain' // Local fallback stays cautious — never asserts hard mismatch without Jev
      : !hasModule || strongLocalMatch
        ? 'relevant'
        : 'uncertain';

  const suggestedSection = mapCategoryToSuggestedSection(docCategory);
  const needsReview =
    outcome !== 'relevant' || Boolean(suggestedSection && suggestedSection !== params.currentSection);

  return {
    moduleRelevance,
    moduleRelevanceProbability: null,
    docCategory,
    categoryProbabilities: {},
    contentSufficient,
    contentSufficiencyProbability: null,
    outcome,
    confidenceLabel: 'low',
    explanation: buildStudentClassificationExplanation({
      outcome,
      docCategory,
      moduleName: params.moduleName,
      currentSection: params.currentSection,
      source: 'local_heuristic',
    }),
    suggestedSection,
    needsReview,
    source: 'local_heuristic',
    model: null,
    policyVersion: CLASSIFICATION_POLICY_VERSION,
    cacheKey: params.cacheKey,
    classifiedAt: new Date().toISOString(),
    cacheHit: false,
    costUsd: null,
    localSignals: signals,
  };
}
