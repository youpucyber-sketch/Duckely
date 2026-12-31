export const RETIRED_GEMINI_MODELS = new Set([
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash-lite-preview-06-17',
  'gemini-1.5-flash',
  'gemini-1.5-pro',
  'gemini-2.0-flash',
  'gemini-2.0-pro',
  'gemini-2.0-flash-thinking',
  'gemini-pro',
]);

export const DEFAULT_GEMINI_TUTOR_MODEL = 'gemini-3.8-flash';
export const DEFAULT_GEMINI_LIGHT_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_GEMINI_EMBEDDING_MODEL = 'gemini-embedding-2';

export interface NormalizedModelResult {
  model: string;
  original: string;
  strippedPrefix: boolean;
  replacedRetired: boolean;
}

/**
 * Strips any accidental leading `models/` prefix and replaces retired/unavailable
 * Gemini identifiers (such as `gemini-2.5-flash-lite`) with a supported default.
 */
export function normalizeGeminiModel(
  raw: string | undefined | null,
  fallback: string,
): NormalizedModelResult {
  const original = (raw ?? '').trim();
  if (!original) {
    return {
      model: fallback,
      original: '',
      strippedPrefix: false,
      replacedRetired: false,
    };
  }

  const strippedPrefix = /^models\//i.test(original);
  const cleaned = original.replace(/^models\//i, '').trim();

  if (!cleaned || RETIRED_GEMINI_MODELS.has(cleaned.toLowerCase())) {
    return {
      model: fallback,
      original,
      strippedPrefix,
      replacedRetired: true,
    };
  }

  return {
    model: cleaned,
    original,
    strippedPrefix,
    replacedRetired: false,
  };
}

/**
 * Builds a clear, secret-free error message identifying which AI operation failed.
 */
export function formatAiOperationError(operation: string, err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  // Never expose bearer tokens, query keys, or long raw payloads
  const sanitized = raw
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, '[REDACTED]')
    .replace(/sk-or-[0-9A-Za-z_-]{10,}/g, '[REDACTED]')
    .replace(/Bearer\s+[0-9A-Za-z._-]+/gi, 'Bearer [REDACTED]')
    .slice(0, 220);

  if (/404|NOT_FOUND|no longer available/i.test(sanitized)) {
    return `${operation} failed because the configured AI model is unavailable. Check GEMINI_TUTOR_MODEL and GEMINI_LIGHT_MODEL in server settings.`;
  }
  if (/401|403|API_KEY_INVALID|PERMISSION_DENIED/i.test(sanitized)) {
    return `${operation} failed because the AI API key was rejected or lacks permission. Verify GEMINI_API_KEY in Secrets.`;
  }
  if (/429|RESOURCE_EXHAUSTED|quota/i.test(sanitized)) {
    return `${operation} failed because the AI rate limit or quota was reached. Please wait a moment and try again.`;
  }
  if (/timeout|timed out|aborted/i.test(sanitized)) {
    return `${operation} timed out before the AI service responded. Please try again.`;
  }
  return `${operation} failed. Please try again.`;
}
