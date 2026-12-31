import { db } from '../db/index.ts';
import { aiUsageLogs } from '../db/schema.ts';
import {
  DEFAULT_GEMINI_EMBEDDING_MODEL,
  DEFAULT_GEMINI_LIGHT_MODEL,
  DEFAULT_GEMINI_TUTOR_MODEL,
  normalizeGeminiModel,
} from '../utils/aiModels.ts';

const tutorModelResolved = normalizeGeminiModel(
  process.env['GEMINI_TUTOR_MODEL'],
  DEFAULT_GEMINI_TUTOR_MODEL,
);
const lightModelResolved = normalizeGeminiModel(
  process.env['GEMINI_LIGHT_MODEL'],
  DEFAULT_GEMINI_LIGHT_MODEL,
);
const embeddingModelResolved = normalizeGeminiModel(
  process.env['GEMINI_EMBEDDING_MODEL'],
  DEFAULT_GEMINI_EMBEDDING_MODEL,
);

if (tutorModelResolved.replacedRetired) {
  console.warn(
    `GEMINI_TUTOR_MODEL "${tutorModelResolved.original}" is retired/unavailable; using "${tutorModelResolved.model}" instead.`,
  );
}
if (lightModelResolved.replacedRetired) {
  console.warn(
    `GEMINI_LIGHT_MODEL "${lightModelResolved.original}" is retired/unavailable; using "${lightModelResolved.model}" instead.`,
  );
}

export const AI_CONFIG = {
  // Primary interactive tutor model (server-side only, verified supported)
  geminiTutorModel: tutorModelResolved.model,
  // Economical lightweight model for timetable extraction, classification, summaries, and notes
  geminiLightModel: lightModelResolved.model,
  // Embedding model kept compatible with existing 3072-dim PostgreSQL vectors
  geminiEmbeddingModel: embeddingModelResolved.model,
  // Dedicated audio transcription and TTS models (v1beta)
  geminiTranscribeModel: 'gemini-3.5-transcribe',
  geminiTtsModel: 'gemini-3.8-flash-lite-tts',
  // OpenRouter Jev 1.16 structured Decisions API
  openRouterBaseUrl: 'https://openrouter.ai/api/v1/decisions',
  openRouterJevModel: process.env['OPENROUTER_JEV_MODEL']?.trim() || 'typesafe/jev-1.16',
  // Visible session rollover threshold (total persisted messages: ~10 student + 10 tutor)
  sessionRolloverMessageThreshold: Math.max(
    4,
    Number(process.env['TUTOR_ROLLOVER_MESSAGE_THRESHOLD']) || 20,
  ),
  // Internal context-size safeguard for Layer 2 memory compression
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
      costUsd:
        typeof params.costUsd === 'number' && Number.isFinite(params.costUsd)
          ? params.costUsd
          : null,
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
    geminiEmbeddingModel: AI_CONFIG.geminiEmbeddingModel,
    openRouterConfigured: hasOpenRouterKey(),
    openRouterJevModel: AI_CONFIG.openRouterJevModel,
    memorySummaryExchangeThreshold: AI_CONFIG.memorySummaryExchangeThreshold,
    sessionRolloverMessageThreshold: AI_CONFIG.sessionRolloverMessageThreshold,
  };
}
