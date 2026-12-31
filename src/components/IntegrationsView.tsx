import { useEffect, useState } from 'react';
import { Clock, Volume2, Loader2 } from 'lucide-react';
import type { PublicAiStatus, UserProfileRecord } from '../shared/sampleWorkspace.ts';
import { authFetch } from '../lib/firebase.ts';

interface IntegrationsViewProps {
  isDemoPreview: boolean;
  aiConfigured: boolean;
  aiStatus?: PublicAiStatus;
  userProfile?: UserProfileRecord | null;
  onOpenOnboarding: () => void;
  onRefresh: () => Promise<void>;
}

interface UsageTotals {
  requests: number;
  cacheHits: number;
  promptTokens: number;
  completionTokens: number;
  totalCostUsd: number;
}

export function IntegrationsView({
  isDemoPreview,
  aiConfigured,
  aiStatus,
  userProfile,
  onOpenOnboarding,
}: IntegrationsViewProps) {
  const [usageTotals, setUsageTotals] = useState<UsageTotals | null>(null);

  // Voice Lab
  const [voiceName, setVoiceName] = useState<'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Zephyr'>('Kore');
  const [voiceLang, setVoiceLang] = useState<'en' | 'fr'>('en');
  const [voiceText, setVoiceText] = useState(
    'Let us examine the core definition together before solving the exercise step by step.',
  );
  const [voiceLoading, setVoiceLoading] = useState(false);
  const [voiceErr, setVoiceErr] = useState<string | null>(null);

  useEffect(() => {
    if (isDemoPreview) return;
    authFetch('/api/usage')
      .then((res) => res.json())
      .then((data) => {
        if (data.totals) setUsageTotals(data.totals);
      })
      .catch(() => {});
  }, [isDemoPreview]);

  const handleTestVoice = async () => {
    setVoiceErr(null);
    if (isDemoPreview) {
      if ('speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(voiceText);
        u.lang = voiceLang === 'fr' ? 'fr-FR' : 'en-US';
        window.speechSynthesis.speak(u);
      }
      return;
    }
    setVoiceLoading(true);
    try {
      const res = await authFetch('/api/voice/tts', {
        method: 'POST',
        body: JSON.stringify({ text: voiceText, language: voiceLang, voice: voiceName }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'TTS synthesis failed.');
      const audio = new Audio(`data:${data.mimeType || 'audio/wav'};base64,${data.data}`);
      await audio.play();
    } catch (err) {
      setVoiceErr(err instanceof Error ? err.message : 'Voice test failed.');
    } finally {
      setVoiceLoading(false);
    }
  };

  return (
    <div className="space-y-8 max-w-5xl">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-[#E4E7EC] dark:border-[#222E3F]">
        <div>
          <h1 className="font-serif text-3xl font-semibold text-[#0F172A] dark:text-white tracking-tight">
            Settings
          </h1>
          <p className="text-sm text-[#475569] dark:text-[#94A3B8] mt-1">
            University setup, Moodle status, AI model configuration, and voice preferences.
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenOnboarding}
          className="px-4 py-2 text-xs font-medium rounded-lg border border-[#CBD5E1] dark:border-[#334155] text-[#0F172A] dark:text-white hover:bg-[#F8FAFC] dark:hover:bg-[#1E293B] whitespace-nowrap self-start sm:self-auto"
        >
          Run onboarding setup
        </button>
      </div>

      {/* University Profile */}
      {userProfile && (userProfile.universityName || userProfile.academicLevel) && (
        <section className="p-5 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] flex flex-wrap items-center justify-between gap-4 text-sm">
          <div>
            <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">University profile</p>
            <p className="font-medium text-[#0F172A] dark:text-white mt-0.5">
              {userProfile.universityName || 'Not set'}
              {userProfile.academicLevel ? ` · ${userProfile.academicLevel}` : ''}
            </p>
          </div>
          <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">
            Setup mode: {userProfile.onboardingMode}
          </p>
        </section>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Moodle Integration — Temporarily Disabled */}
        <section className="lg:col-span-7 p-6 sm:p-7 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] space-y-5 flex flex-col justify-between">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-medium text-[#64748B] dark:text-[#94A3B8] mb-1">
                  Coming soon
                </p>
                <h2 className="font-serif text-xl sm:text-2xl font-semibold text-[#0F172A] dark:text-white">
                  Moodle Integration — Coming Soon
                </h2>
              </div>
              <Clock className="w-5 h-5 text-[#64748B] dark:text-[#94A3B8] shrink-0 mt-1" />
            </div>

            <p className="text-sm text-[#475569] dark:text-[#CBD5E1] leading-relaxed">
              Direct connection to your university Moodle platform is temporarily unavailable while we prepare an improved integration.
            </p>
            <p className="text-sm text-[#475569] dark:text-[#94A3B8] leading-relaxed">
              In the meantime, you can add your modules manually or upload your timetable and course files directly in My Courses.
            </p>
          </div>

          <div className="p-3.5 rounded-lg bg-[#F8F9FB] dark:bg-[#0C1118] border border-[#E4E7EC] dark:border-[#222E3F] text-xs text-[#475569] dark:text-[#CBD5E1] leading-relaxed">
            Your existing modules, uploaded lessons, exercises, and AI Tutor sessions are unaffected and fully available.
          </div>
        </section>

        {/* Right Column: AI Provider Status, Usage & Voice Preview */}
        <div className="lg:col-span-5 space-y-6">
          <section className="p-6 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] space-y-3 text-xs">
            <h2 className="font-serif text-lg font-semibold text-[#0F172A] dark:text-white">
              AI configuration
            </h2>
            <div className="space-y-2 text-[#475569] dark:text-[#CBD5E1]">
              <p>
                <strong className="text-[#0F172A] dark:text-white">Tutor model (Gemini):</strong>{' '}
                {aiConfigured ? aiStatus?.geminiTutorModel || 'gemini-3.8-flash' : 'Not configured'}
              </p>
              <p>
                <strong className="text-[#0F172A] dark:text-white">Extraction &amp; summary model:</strong>{' '}
                {aiConfigured ? aiStatus?.geminiLightModel || 'gemini-3.5-flash-lite' : 'Not configured'}
              </p>
              <p>
                <strong className="text-[#0F172A] dark:text-white">Document Check (OpenRouter Jev 1.16):</strong>{' '}
                {aiStatus?.openRouterConfigured
                  ? `Configured (${aiStatus.openRouterJevModel})`
                  : 'Not configured — using local fallback check'}
              </p>
              <p>
                <strong className="text-[#0F172A] dark:text-white">Session rollover:</strong>{' '}
                Every {aiStatus?.sessionRolloverMessageThreshold ?? 20} messages (previous sessions saved read-only)
              </p>
            </div>
            {usageTotals && (
              <div className="pt-3 border-t border-[#E4E7EC] dark:border-[#222E3F] grid grid-cols-2 gap-2 font-mono tabular-nums text-[11px] text-[#475569] dark:text-[#CBD5E1]">
                <span>Calls: {usageTotals.requests}</span>
                <span>Cache hits: {usageTotals.cacheHits}</span>
                <span>Tokens in: {usageTotals.promptTokens}</span>
                <span>
                  Cost: ${usageTotals.totalCostUsd.toFixed(5)}
                </span>
              </div>
            )}
          </section>

          <section className="p-6 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] space-y-4">
            <h2 className="font-serif text-lg font-semibold text-[#0F172A] dark:text-white">
              Voice preview
            </h2>
            <div className="grid grid-cols-2 gap-3">
              <select
                aria-label="Tutor voice"
                value={voiceName}
                onChange={(e) => setVoiceName(e.target.value as typeof voiceName)}
                className="px-3 py-2 text-xs rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
              >
                {(['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr'] as const).map((v) => (
                  <option key={v} value={v}>{v}</option>
                ))}
              </select>
              <select
                aria-label="Voice language"
                value={voiceLang}
                onChange={(e) => setVoiceLang(e.target.value as 'en' | 'fr')}
                className="px-3 py-2 text-xs rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
              >
                <option value="en">English</option>
                <option value="fr">Français</option>
              </select>
            </div>
            <textarea
              rows={2}
              value={voiceText}
              onChange={(e) => setVoiceText(e.target.value)}
              className="w-full px-3 py-2 text-xs rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
            />
            {voiceErr && <p className="text-xs text-[#B91C1C] dark:text-[#F87171]">{voiceErr}</p>}
            <button
              type="button"
              disabled={voiceLoading}
              onClick={() => void handleTestVoice()}
              className="px-4 py-2 text-xs font-medium rounded-lg border border-[#CBD5E1] dark:border-[#334155] text-[#0F172A] dark:text-white inline-flex items-center gap-1.5"
            >
              {voiceLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Volume2 className="w-3.5 h-3.5" />}
              Test tutor voice
            </button>
          </section>
        </div>
      </div>
    </div>
  );
}
