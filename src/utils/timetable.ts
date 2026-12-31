export type TimetableItemKind =
  | 'module'
  | 'category'
  | 'schedule_metadata'
  | 'uncertain_item';

export interface RawTimetableItem {
  kind?: string;
  name?: string;
  code?: string;
  parentCategory?: string;
  evidence?: string;
  confidence?: number;
  needsReview?: boolean;
}

export interface TimetableModuleCandidate {
  name: string;
  code: string;
  parentCategory: string;
  evidence: string;
  confidence: number;
  needsReview: boolean;
  alreadyExists: boolean;
  preselected: boolean;
  kind: 'module' | 'uncertain_item';
}

export interface TimetableExtractionResult {
  modules: TimetableModuleCandidate[];
  categories: string[];
  excludedMetadataCount: number;
}

export function normalizeAcademicKey(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const CATEGORY_PATTERNS = [
  /^(foreign|modern)\s+languages?$/i,
  /^langues?(\s+(etrangeres?|vivantes?))?$/i,
  /^(fundamental|core|optional|elective|transversal|discovery|methodology|methodological)\s+(modules?|units?|courses?|subjects?)$/i,
  /^(ue\s+)?(fondamentale?s?|methodologique?s?|decouverte|transversale?s?|optionnelle?s?)$/i,
  /^(professional|soft|general|communication|humanities)\s+skills?$/i,
  /^(computer science|mathematics|physics|engineering|sciences?|humanities|social sciences|business|economics)$/i,
  /^(sciences?\s+(fondamentales?|de\s+l'ingenieur)|informatique\s+et\s+mathematiques|competences?\s+transversales?)$/i,
  /^bloc\s+\d+/i,
  /^ue\s*\d+\b/i,
  /^unit[eé]\s+d'enseignement/i,
];

const METADATA_PATTERNS = [
  /^(prof\.?|dr\.?|mr\.?|mrs\.?|ms\.?|mme\.?|m\.|enseignant|instructor|teacher)\b/i,
  /^(room|salle|amphi|amphitheatre|amphitheater|lab|batiment|building|hall)\s*[a-z0-9-]+/i,
  /^(group|groupe|grp|section|td|tp|cm)\s*[a-z0-9-]*$/i,
  /^(semester|semestre|term|quarter|year|annee|week|semaine)\s*\d*/i,
  /^(monday|tuesday|wednesday|thursday|friday|saturday|sunday|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\b/i,
  /\b\d{1,2}[:h]\d{2}\s*[-–to]+\s*\d{1,2}[:h]\d{2}\b/i,
  /^\d+([.,]\d+)?\s*(ects|cr|credits?|h|hrs?)$/i,
  /^(timetable|emploi du temps|schedule|planning|horaire|credits?|coefficient|coef)\b/i,
];

export function isLikelyCategoryOnly(name: string): boolean {
  const clean = name.trim();
  if (!clean) return false;
  return CATEGORY_PATTERNS.some((re) => re.test(clean));
}

export function isLikelyScheduleMetadata(name: string): boolean {
  const clean = name.trim();
  if (!clean) return true;
  if (clean.length <= 1) return true;
  if (/^[\d\s:/.,-]+$/.test(clean)) return true;
  return METADATA_PATTERNS.some((re) => re.test(clean));
}

export function validateAndNormalizeTimetableOutput(
  rawItems: RawTimetableItem[],
  rawCategories: string[] = [],
  existingModuleNames: string[] = [],
): TimetableExtractionResult {
  const existingKeys = new Set(existingModuleNames.map(normalizeAcademicKey).filter(Boolean));
  const categoryMap = new Map<string, string>();
  const moduleMap = new Map<string, TimetableModuleCandidate>();
  let excludedMetadataCount = 0;

  const addCategory = (cat: string) => {
    const clean = cat.trim().slice(0, 100);
    if (!clean || clean.length < 2 || isLikelyScheduleMetadata(clean)) return;
    const key = normalizeAcademicKey(clean);
    if (key && !categoryMap.has(key)) {
      categoryMap.set(key, clean);
    }
  };

  for (const c of rawCategories) {
    if (typeof c === 'string') addCategory(c);
  }

  for (const raw of rawItems) {
    const name = typeof raw?.name === 'string' ? raw.name.trim().replace(/\s+/g, ' ').slice(0, 100) : '';
    const code = typeof raw?.code === 'string' ? raw.code.trim().toUpperCase().slice(0, 24) : '';
    const parentCategory =
      typeof raw?.parentCategory === 'string' ? raw.parentCategory.trim().slice(0, 100) : '';
    const evidence =
      typeof raw?.evidence === 'string' ? raw.evidence.trim().slice(0, 180) : '';
    const rawConf = typeof raw?.confidence === 'number' && Number.isFinite(raw.confidence) ? raw.confidence : 0.5;
    const confidence = Math.max(0, Math.min(1, Number(rawConf.toFixed(2))));
    const kind: TimetableItemKind =
      raw?.kind === 'module' ||
      raw?.kind === 'category' ||
      raw?.kind === 'schedule_metadata' ||
      raw?.kind === 'uncertain_item'
        ? raw.kind
        : 'uncertain_item';

    if (!name) {
      excludedMetadataCount += 1;
      continue;
    }

    if (kind === 'schedule_metadata' || isLikelyScheduleMetadata(name)) {
      excludedMetadataCount += 1;
      continue;
    }

    if (kind === 'category') {
      addCategory(name);
      continue;
    }

    // Defensive check: if model accidentally labeled a clear broad category heading as a module
    // when it has subordinate siblings or matches exact broad category heading patterns, keep it as a category label.
    const matchesBroadCategory = isLikelyCategoryOnly(name);
    if (matchesBroadCategory && !code) {
      addCategory(name);
      continue;
    }

    if (parentCategory) {
      addCategory(parentCategory);
    }

    const key = normalizeAcademicKey(name);
    if (!key) {
      excludedMetadataCount += 1;
      continue;
    }

    const alreadyExists = existingKeys.has(key);
    const needsReview =
      kind === 'uncertain_item' || Boolean(raw?.needsReview) || confidence < 0.7;
    const preselected = kind === 'module' && !needsReview && !alreadyExists;

    const existing = moduleMap.get(key);
    if (existing) {
      // Merge duplicate module entries appearing across multiple time slots
      if (!existing.code && code) existing.code = code;
      if (!existing.parentCategory && parentCategory) existing.parentCategory = parentCategory;
      if (!existing.evidence && evidence) existing.evidence = evidence;
      if (confidence > existing.confidence) existing.confidence = confidence;
      if (kind === 'module' && existing.kind === 'uncertain_item' && !needsReview) {
        existing.kind = 'module';
        existing.needsReview = false;
        existing.preselected = !existing.alreadyExists;
      }
      continue;
    }

    moduleMap.set(key, {
      name,
      code,
      parentCategory,
      evidence,
      confidence,
      needsReview,
      alreadyExists,
      preselected,
      kind: kind === 'module' ? 'module' : 'uncertain_item',
    });
  }

  // Secondary safety pass: drop any candidate whose name is strictly equal to a parent category
  // of OTHER extracted modules (e.g., "Foreign Languages" with children "French" and "English").
  const parentKeysWithChildren = new Set<string>();
  for (const mod of moduleMap.values()) {
    if (mod.parentCategory) {
      parentKeysWithChildren.add(normalizeAcademicKey(mod.parentCategory));
    }
  }
  const modules: TimetableModuleCandidate[] = [];
  for (const [key, mod] of moduleMap.entries()) {
    if (parentKeysWithChildren.has(key)) {
      addCategory(mod.name);
      continue;
    }
    modules.push(mod);
  }

  // Sort high-confidence actual modules first, uncertain items last
  modules.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'module' ? -1 : 1;
    if (a.needsReview !== b.needsReview) return a.needsReview ? 1 : -1;
    return b.confidence - a.confidence;
  });

  return {
    modules,
    categories: Array.from(categoryMap.values()),
    excludedMetadataCount,
  };
}
