export interface MemoryTriggerInput {
  totalMessages: number;
  unsummarizedMessages: number;
  unsummarizedChars: number;
  exchangeThreshold: number;
  charThreshold: number;
}

/**
 * Determines whether internal Layer 2 session memory compression should trigger
 * as a context-size safeguard (or at exchange threshold).
 */
export function shouldTriggerMemorySummary(input: MemoryTriggerInput): boolean {
  const unsummarizedExchanges = Math.floor(input.unsummarizedMessages / 2);
  if (unsummarizedExchanges >= input.exchangeThreshold) return true;
  if (input.unsummarizedMessages >= 6 && input.unsummarizedChars >= input.charThreshold) return true;
  return false;
}

/**
 * Determines whether the visible session rollover should execute.
 * Counts actual persisted chat messages (production default: 20 = ~10 student + 10 tutor).
 */
export function shouldRolloverSession(input: {
  totalPersistedMessages: number;
  messageThreshold: number;
  sessionStatus?: string | null;
}): boolean {
  if (input.sessionStatus && input.sessionStatus !== 'active') return false;
  return input.totalPersistedMessages >= Math.max(4, input.messageThreshold);
}

/**
 * Internal safeguard for unusually verbose conversations before the visible 20-message rollover.
 */
export function shouldTriggerContextSafeguard(input: {
  unsummarizedMessages: number;
  unsummarizedChars: number;
  charThreshold: number;
}): boolean {
  return input.unsummarizedMessages >= 6 && input.unsummarizedChars >= input.charThreshold;
}

export function formatSessionLabel(sessionNumber: number | null | undefined): string {
  const num = typeof sessionNumber === 'number' && sessionNumber >= 1 ? Math.floor(sessionNumber) : 1;
  return `Session ${num}`;
}

export const DECLARED_LEVEL_OPTIONS = [
  { level: 1, label: 'Starting from zero', short: 'Zero' },
  { level: 2, label: 'Basic familiarity', short: 'Basic' },
  { level: 3, label: 'Intermediate understanding', short: 'Intermediate' },
  { level: 4, label: 'Good understanding', short: 'Good' },
  { level: 5, label: 'Advanced understanding', short: 'Advanced' },
] as const;

export function getDeclaredLevelLabel(level: number | null | undefined): string | null {
  if (typeof level !== 'number') return null;
  return DECLARED_LEVEL_OPTIONS.find((o) => o.level === level)?.label ?? null;
}

export function declaredLevelToInitialDifficulty(
  level: number | null | undefined,
): 'beginner' | 'intermediate' | 'exam_ready' {
  if (typeof level !== 'number' || level <= 2) return 'beginner';
  if (level === 3) return 'intermediate';
  return 'exam_ready';
}

export function mergeUniqueStrings(existing: string[], incoming: string[], maxItems = 14): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const raw of [...incoming, ...existing]) {
    const cleaned = raw.trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(cleaned.slice(0, 140));
    if (merged.length >= maxItems) break;
  }
  return merged;
}

export type MoodleErrorKind = 'expired_token' | 'invalid_url' | 'permission_denied' | 'unreachable' | 'unknown';

export function classifyMoodleError(message: string, exceptionCode?: string): MoodleErrorKind {
  const hay = `${exceptionCode || ''} ${message}`.toLowerCase();
  if (
    hay.includes('invalidtoken') ||
    (hay.includes('token') && (hay.includes('expired') || hay.includes('invalid') || hay.includes('revoked'))) ||
    hay.includes('accessexception')
  ) {
    return hay.includes('accessexception') || hay.includes('not permitted') || hay.includes('webservice_access')
      ? 'permission_denied'
      : 'expired_token';
  }
  if (hay.includes('not allowed') || hay.includes('nopermissions') || hay.includes('disabled')) {
    return 'permission_denied';
  }
  if (hay.includes('https') || hay.includes('invalid url') || hay.includes('enotfound')) {
    return 'invalid_url';
  }
  if (
    hay.includes('timeout') ||
    hay.includes('timed out') ||
    hay.includes('aborted') ||
    hay.includes('fetch failed') ||
    hay.includes('econnrefused')
  ) {
    return 'unreachable';
  }
  return 'unknown';
}

export function validatePublicMoodleUrl(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    throw new Error('Please enter a valid HTTPS Moodle URL (for example, https://moodle.university.edu).');
  }
  if (url.protocol !== 'https:') {
    throw new Error('Only HTTPS institutional Moodle URLs are allowed.');
  }
  const host = url.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '::1' ||
    host.endsWith('.local') ||
    /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)
  ) {
    throw new Error('Only public institutional HTTPS Moodle hosts are permitted.');
  }
  return url;
}
