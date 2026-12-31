export interface MemoryTriggerInput {
  totalMessages: number;
  unsummarizedMessages: number;
  unsummarizedChars: number;
  exchangeThreshold: number;
  charThreshold: number;
}

/**
 * Determines whether Layer 2 session memory summarization should trigger.
 * 1 exchange = ~2 messages (student + tutor).
 */
export function shouldTriggerMemorySummary(input: MemoryTriggerInput): boolean {
  const unsummarizedExchanges = Math.floor(input.unsummarizedMessages / 2);
  if (unsummarizedExchanges >= input.exchangeThreshold) return true;
  if (input.unsummarizedMessages >= 6 && input.unsummarizedChars >= input.charThreshold) return true;
  return false;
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
    hay.includes('token') && (hay.includes('expired') || hay.includes('invalid') || hay.includes('revoked')) ||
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
