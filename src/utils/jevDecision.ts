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
export const CLASSIFICATION_POLICY_VERSION = 'v3-noul-choice-thresholds';

export interface JevDecisionThresholds {
  minWordCountForSufficient: number;
  minWordCountForMismatch: number;
  contentInsufficientMaxProb: number;
  relevantMinProb: number;
  relevantWithLocalMinProb: number;
  relevantHighConfMinProb: number;
  mismatchMaxProb: number;
  mismatchHighConfMaxProb: number;
  categorySuggestionMinProb: number;
}

export const JEV_THRESHOLDS: JevDecisionThresholds = {
  minWordCountForSufficient: 25,
  minWordCountForMismatch: 60,
  // Noul P(content_sufficient = true): low probability means unreadable/insufficient
  contentInsufficientMaxProb: 0.35,
  // Noul P(module_relevance = true): high = relevant, low = mismatch, middle = uncertain
  relevantMinProb: 0.62,
  relevantWithLocalMinProb: 0.52,
  relevantHighConfMinProb: 0.80,
  mismatchMaxProb: 0.28,
  mismatchHighConfMaxProb: 0.20,
  // Choice probability required before suggesting moving between Lessons and Exercises
  categorySuggestionMinProb: 0.60,
};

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
  answer: boolean | null;
  probability: number | null;
  confidence: number | null;
  answerType: 'noul' | 'boolean' | 'string' | 'invalid';
}

export interface ParsedJevChoice {
  answer: string;
  probabilities: Record<string, number>;
  confidence: number | null;
  answerType: 'choice' | 'answer' | 'invalid';
}

export interface ParsedJevResponse {
  envelopeKey: 'answers' | 'results' | 'none';
  requestId: string | null;
  topLevelKeys: string[];
  answerTypes: Record<string, string>;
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
const BILINGUAL_EQUIVALENTS: ReadonlyArray<readonly string[]> = [
  ['electromagnetism', 'electromagnetisme', 'electromagnetic', 'electromagnetique', 'maxwell'],
  ['thermodynamics', 'thermodynamique', 'thermodynamic'],
  ['probability', 'probabilite', 'probabilites', 'probabilities', 'stochastic', 'stochastique'],
  ['statistics', 'statistique', 'statistiques'],
  ['algebra', 'algebre', 'eigenvalue', 'eigenvalues', 'valeur', 'propre', 'matrix', 'matrice'],
  ['calculus', 'analyse', 'integral', 'integrale', 'derivative', 'derivee'],
  ['algorithm', 'algorithms', 'algorithmique', 'algorithme', 'complexity', 'complexite'],
  ['database', 'databases', 'bdd', 'sgbd', 'sql', 'relational', 'relationnel'],
  ['network', 'networks', 'reseau', 'reseaux', 'tcp', 'http'],
  ['optics', 'optique', 'diffraction', 'interference'],
  ['mechanics', 'mecanique', 'cinematique', 'kinematics', 'dynamique'],
  ['quantum', 'quantique', 'schrodinger'],
  ['chemistry', 'chimie', 'organic', 'organique', 'molecule', 'moleculaire'],
  ['biology', 'biologie', 'cell', 'cellule', 'mitosis', 'mitose'],
  ['electronics', 'electronique', 'circuit', 'circuits', 'transistor'],
  ['programming', 'programmation', 'python', 'java', 'oriented', 'objet'],
];

function stemsMatch(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length >= 5 && b.length >= 5) {
    const minLen = Math.min(a.length, b.length);
    const prefixLen = Math.min(8, Math.max(5, Math.floor(minLen * 0.72)));
    if (a.slice(0, prefixLen) === b.slice(0, prefixLen)) return true;
  }
  for (const group of BILINGUAL_EQUIVALENTS) {
    if (group.includes(a) && group.includes(b)) return true;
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
  if (
    classification.source === 'jev' &&
    classification.moduleRelevance === null &&
    classification.moduleRelevanceProbability === null
  ) {
    return true;
  }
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

function parseNoulEntry(
  entry: unknown,
  thresholds: JevDecisionThresholds = JEV_THRESHOLDS,
): ParsedJevNoul | null {
  if (!entry || typeof entry !== 'object') return null;
  const obj = entry as Record<string, unknown>;

  // OpenRouter Decisions API v1 documents `noul` as the calibrated probability P(true) in [0, 1].
  const noulProb = clampProb(obj.noul);
  const legacyProb = clampProb(obj.probability);
  const probability = noulProb !== null ? noulProb : legacyProb;
  const confidence = clampProb(obj.confidence);

  let answer: boolean | null = null;
  let answerType: ParsedJevNoul['answerType'] = 'invalid';

  if (typeof obj.answer === 'boolean') {
    answer = obj.answer;
    answerType = 'boolean';
  } else if (typeof obj.answer === 'string') {
    const norm = obj.answer.trim().toLowerCase();
    if (norm === 'true' || norm === 'yes') {
      answer = true;
      answerType = 'string';
    } else if (norm === 'false' || norm === 'no') {
      answer = false;
      answerType = 'string';
    }
  }

  if (noulProb !== null && answer === null) {
    answerType = 'noul';
    if (noulProb >= thresholds.relevantMinProb) answer = true;
    else if (noulProb <= thresholds.mismatchMaxProb) answer = false;
    else answer = null; // Borderline near 0.5 — preserve exact probability as uncertain!
  } else if (answer === null && legacyProb !== null) {
    answerType = 'noul';
    if (legacyProb >= thresholds.relevantMinProb) answer = true;
    else if (legacyProb <= thresholds.mismatchMaxProb) answer = false;
    else answer = null;
  }

  // Must have at least a boolean answer or valid probability in [0, 1]
  if (answer === null && probability === null) {
    return null;
  }

  return { answer, probability, confidence, answerType };
}

function parseChoiceEntry(entry: unknown): ParsedJevChoice | null {
  if (!entry || typeof entry !== 'object') return null;
  const obj = entry as Record<string, unknown>;

  // OpenRouter Decisions API v1 uses `choice`; legacy shapes may use `answer`.
  const hasChoice = typeof obj.choice === 'string' && obj.choice.trim().length > 0;
  const hasAnswer = typeof obj.answer === 'string' && obj.answer.trim().length > 0;
  const rawAnswer = hasChoice
    ? (obj.choice as string).trim().toLowerCase()
    : hasAnswer
      ? (obj.answer as string).trim().toLowerCase()
      : '';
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
    answerType: hasChoice ? 'choice' : 'answer',
  };
}

/**
 * Strictly parses OpenRouter Decisions API v1 responses.
 * Primary envelope is `answers` with `noul` (P(true) in [0,1]) and `choice`
 * (+ `probabilities` / `confidence`). Also accepts legacy `results` / `answer`
 * shapes for explicit backward compatibility. Missing or malformed entries return
 * null so downstream code never manufactures false-looking negative decisions.
 */
export function parseJevDecisionsResponse(
  raw: unknown,
  thresholds: JevDecisionThresholds = JEV_THRESHOLDS,
): ParsedJevResponse {
  const empty: ParsedJevResponse = {
    envelopeKey: 'none',
    requestId: null,
    topLevelKeys: [],
    answerTypes: {},
    model: null,
    costUsd: null,
    promptTokens: 0,
    completionTokens: 0,
    moduleRelevance: null,
    contentSufficient: null,
    docCategory: null,
    unexpectedFields: ['missing_answers_envelope'],
  };

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return empty;
  const obj = raw as Record<string, unknown>;
  const topLevelKeys = Object.keys(obj).slice(0, 20);
  const requestId =
    typeof obj.id === 'string' && obj.id.trim()
      ? obj.id.trim()
      : typeof obj.request_id === 'string' && obj.request_id.trim()
        ? obj.request_id.trim()
        : null;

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

  const moduleRelevance = map ? parseNoulEntry(map.module_relevance, thresholds) : null;
  const contentSufficient = map ? parseNoulEntry(map.content_sufficient, thresholds) : null;
  const docCategory = map ? parseChoiceEntry(map.document_category) : null;

  const answerTypes: Record<string, string> = {};
  if (map) {
    if ('module_relevance' in map) {
      answerTypes.module_relevance = moduleRelevance?.answerType ?? 'invalid';
      if (!moduleRelevance) unexpectedFields.push('invalid_module_relevance');
    }
    if ('content_sufficient' in map) {
      answerTypes.content_sufficient = contentSufficient?.answerType ?? 'invalid';
      if (!contentSufficient) unexpectedFields.push('invalid_content_sufficient');
    }
    if ('document_category' in map) {
      answerTypes.document_category = docCategory?.answerType ?? 'invalid';
      if (!docCategory) unexpectedFields.push('invalid_document_category');
    }
  }

  const usage = obj.usage && typeof obj.usage === 'object' ? (obj.usage as Record<string, unknown>) : null;
  const costUsd = usage && typeof usage.cost === 'number' && Number.isFinite(usage.cost) ? usage.cost : null;

  return {
    envelopeKey,
    requestId,
    topLevelKeys,
    answerTypes,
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

export function shouldSuggestSectionChange(params: {
  outcome: ClassificationOutcome;
  docCategory: JevDocCategory;
  categoryProbability: number | null;
  currentSection: DocumentSection;
  thresholds?: JevDecisionThresholds;
}): boolean {
  const t = params.thresholds || JEV_THRESHOLDS;
  if (params.outcome !== 'relevant') return false;
  if (params.docCategory !== 'lesson' && params.docCategory !== 'exercise') return false;
  const suggested = mapCategoryToSuggestedSection(params.docCategory);
  if (!suggested || suggested === params.currentSection) return false;
  // Require confident category evidence before suggesting a section move
  if (params.categoryProbability !== null && params.categoryProbability < t.categorySuggestionMinProb) {
    return false;
  }
  return true;
}

/**
 * Evaluates Dimension A (module relevance) COMPLETELY INDEPENDENTLY from Dimension B
 * (document category: lesson / exercise / mixed / other / unclear) and Dimension C
 * (content sufficiency).
 *
 * Noul probability semantics:
 * - High P(true) (>= relevantMinProb) => likely relevant / sufficient.
 * - Low P(true) (<= mismatchMaxProb)  => likely irrelevant / insufficient.
 * - Middle (~0.5)                     => uncertain (never a confident mismatch).
 *
 * `docCategory === 'unclear'` or low category probability MUST NEVER turn a
 * relevant document into `uncertain` or raise a wrong-module warning.
 */
export function deriveConservativeOutcome(params: {
  wordCount: number;
  hasModule: boolean;
  moduleRelevance: boolean | null;
  moduleRelevanceProbability: number | null;
  contentSufficient: boolean | null;
  contentSufficiencyProbability: number | null;
  docCategory: JevDocCategory;
  categoryProbability: number | null;
  localSignals?: LocalDocumentSignals;
  thresholds?: JevDecisionThresholds;
}): {
  outcome: ClassificationOutcome;
  confidenceLabel: 'high' | 'moderate' | 'low';
  needsReview: boolean;
} {
  const t = params.thresholds || JEV_THRESHOLDS;

  // 1. Insufficient readable content — distinct from subject mismatch.
  // In Noul semantics, LOW P(content_sufficient = true) indicates insufficient content.
  const probIndicatesInsufficient =
    params.contentSufficiencyProbability !== null &&
    params.contentSufficiencyProbability <= t.contentInsufficientMaxProb;
  const explicitInsufficient =
    params.contentSufficient === false &&
    (params.contentSufficiencyProbability === null || probIndicatesInsufficient);

  if (params.wordCount < t.minWordCountForSufficient || explicitInsufficient || probIndicatesInsufficient) {
    return {
      outcome: 'insufficient_content',
      confidenceLabel: params.wordCount < 15 || (params.contentSufficiencyProbability !== null && params.contentSufficiencyProbability <= 0.15) ? 'high' : 'moderate',
      needsReview: true,
    };
  }

  const localStrongMatch = Boolean(
    params.localSignals &&
      (params.localSignals.headingMatchedModule ||
        params.localSignals.titleMatchedModule ||
        (params.localSignals.filenameMatchedModule && params.localSignals.keywordOverlap >= 0.45) ||
        params.localSignals.keywordOverlap >= 0.75),
  );

  // 2. Unassigned document (no module chosen yet)
  if (!params.hasModule) {
    return {
      outcome: 'relevant',
      confidenceLabel: (params.categoryProbability ?? 0.7) >= 0.75 ? 'high' : 'moderate',
      needsReview: false,
    };
  }

  const relProb = params.moduleRelevanceProbability;

  // 3. Module relevance clearly TRUE (or high Noul P(true)) -> RELEVANT regardless of docCategory!
  if (params.moduleRelevance === true) {
    const confidentRelevance =
      relProb === null ||
      relProb >= t.relevantMinProb ||
      (relProb >= t.relevantWithLocalMinProb && localStrongMatch);

    if (confidentRelevance) {
      return {
        outcome: 'relevant',
        confidenceLabel: (relProb ?? 0.75) >= t.relevantHighConfMinProb ? 'high' : 'moderate',
        needsReview: false,
      };
    }
    return {
      outcome: 'uncertain',
      confidenceLabel: 'low',
      needsReview: true,
    };
  }

  // 4. Module relevance explicitly FALSE -> ONLY low P(true) counts as strong irrelevance!
  // A high probability (>= relevantMinProb) contradicts `false` and must be treated as uncertain,
  // never as a confident mismatch.
  if (params.moduleRelevance === false) {
    const p = relProb;
    const lowProbIndicatesIrrelevance = p !== null && p <= t.mismatchMaxProb;
    const strongIrrelevance =
      params.wordCount >= t.minWordCountForMismatch &&
      (lowProbIndicatesIrrelevance || (p === null && !localStrongMatch));

    if (strongIrrelevance && !localStrongMatch) {
      return {
        outcome: 'possible_mismatch',
        confidenceLabel: p !== null && p <= t.mismatchHighConfMaxProb ? 'high' : 'moderate',
        needsReview: true,
      };
    }
    return {
      outcome: 'uncertain',
      confidenceLabel: 'low',
      needsReview: true,
    };
  }

  // 5. Missing/ambiguous moduleRelevance (null, e.g. Noul probability near 0.5):
  // Never turn missing or borderline responses into false high confidence or mismatch.
  if (relProb !== null && relProb >= t.relevantMinProb) {
    return {
      outcome: 'relevant',
      confidenceLabel: relProb >= t.relevantHighConfMinProb ? 'high' : 'moderate',
      needsReview: false,
    };
  }

  return {
    outcome: 'uncertain',
    confidenceLabel: 'low',
    needsReview: true,
  };
}

export function buildStudentClassificationExplanation(params: {
  outcome: ClassificationOutcome;
  docCategory: JevDocCategory;
  categoryProbability?: number | null;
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
  const suggestMove = shouldSuggestSectionChange({
    outcome: params.outcome,
    docCategory: params.docCategory,
    categoryProbability: params.categoryProbability ?? null,
    currentSection: params.currentSection,
  });
  if (suggestMove) {
    const suggested = mapCategoryToSuggestedSection(params.docCategory);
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
