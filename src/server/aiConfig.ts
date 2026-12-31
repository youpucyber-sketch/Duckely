import { db } from '../db/index.ts';
import { aiUsageLogs } from '../db/schema.ts';

export const AI_CONFIG = {
  // Primary interactive tutor model (server-side only)
  geminiTutorModel: process.env['GEMINI_TUTOR_MODEL']?.trim() || 'gemini-helium',
  // Lightweight model for summarization, timetable extraction, and fallback tasks
  geminiLightModel: process.env['GEMINI_LIGHT_MODEL']?.trim() || 'gemini-helium',
  // Embedding model for hybrid RAG retrieval
  geminiEmbeddingModel: process.env['GEMINI_EMBEDDING_MODEL']?.trim() || 'gemini-embedding-2',
  // Dedicated audio transcription and TTS models (v1beta)
  geminiTranscribeModel: 'gemini-3.5-transcribe',
  geminiTtsModel: 'gemini-3.8-flash-lite-tts',
  // OpenRouter Jev 1.16 structured Decisions API
  openRouterBaseUrl: 'https://openrouter.ai/api/v1/decisions',
  openRouterJevModel: process.env['OPENROUTER_JEV_MODEL']?.trim() || 'typesafe/jev-1.16',
  // Memory & context compression thresholds
  memorySummaryExchangeThreshold: Math.max(
    4,
    Number(process.env['TUTOR_MEMORY_EXCHANGE_THRESHOLD']) || 10,
  ),
  recentMessagesWindow: Math.max(
    4,
    Number(process.env['TUTOR_RECENT_MESSAGES_WINDOW']) || 8,
  ),
  memoryCharThreshold: 12000,
  // Request safety & limits
  jevTimeoutMs: 10000,
  jevMaxRetries: 2,
  maxStoredFileBytes: 10 * 1024 * 1024, // 10 MB stored in PostgreSQL for in-app PDF viewer
};

export function hasOpenRouterKey(): boolean {
  const key = process.env['OPENROUTER_API_KEY'];
  return Boolean(key && key.trim().length > 10 && key !== 'MY_OPENROUTER_API_KEY');
}

export function getOpenRouterKey(): string {
  return process.env['OPENROUTER_API_KEY']?.trim() || '';
}

export type AiServiceName =
  | 'gemini_tutor'
  | 'gemini_summary'
  | 'gemini_light'
  | 'openrouter_jev';

export async function logAiUsage(params: {
  userId: number;
  service: AiServiceName;
  model: string;
  promptTokens?: number;
  completionTokens?: number;
  costUsd?: number | null;
  cacheHit?: boolean;
}): Promise<void> {
  try {
    await db.insert(aiUsageLogs).values({
      userId: params.userId,
      service: params.service,
      model: params.model,
      promptTokens: Math.max(0, Math.round(params.promptTokens ?? 0)),
      completionTokens: Math.max(0, Math.round(params.completionTokens ?? 0)),
      costUsd: typeof params.costUsd === 'number' && Number.isFinite(params.costUsd) ? params.costUsd : null,
      cacheHit: Boolean(params.cacheHit),
    });
  } catch (err) {
    // Non-fatal: usage telemetry must never break student workflows
    console.warn('AI usage log write skipped:', err instanceof Error ? err.message : err);
  }
}

export function getPublicAiStatus(geminiConfigured: boolean) {
  return {
    geminiConfigured,
    geminiTutorModel: AI_CONFIG.geminiTutorModel,
    geminiLightModel: AI_CONFIG.geminiLightModel,
    openRouterConfigured: hasOpenRouterKey(),
    openRouterJevModel: AI_CONFIG.openRouterJevModel,
    memorySummaryExchangeThreshold: AI_CONFIG.memorySummaryExchangeThreshold,
  };
}
