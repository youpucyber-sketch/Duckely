import { useEffect, useState, type FormEvent } from 'react';
import { ShieldCheck, Volume2, Loader2 } from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';

interface IntegrationsViewProps {
  isDemoPreview: boolean;
  aiConfigured: boolean;
}

export function IntegrationsView({ isDemoPreview, aiConfigured }: IntegrationsViewProps) {
  const [instanceUrl, setInstanceUrl] = useState('');
  const [authMethod, setAuthMethod] = useState<'webservice_token' | 'oauth_sso'>('webservice_token');
  const [serviceToken, setServiceToken] = useState('');
  const [moodleStatus, setMoodleStatus] = useState<string>('not_configured');
  const [moodleMsg, setMoodleMsg] = useState<string | null>(null);
  const [moodleErr, setMoodleErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);

  // Voice Lab
  const [voiceName, setVoiceName] = useState<'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Zephyr'>('Kore');
  const [voiceLang, setVoiceLang] = useState<'en' | 'fr'>('en');
  const [voiceText, setVoiceText] = useState(
    'Let us examine the core definition together before solving the practical exercise step by step.',
  );
  const [voiceLoading, setVoiceLoading] = useState(false);
  const [voiceErr, setVoiceErr] = useState<string | null>(null);

  useEffect(() => {
    if (isDemoPreview) return;
    authFetch('/api/moodle')
      .then((res) => res.json())
      .then((data) => {
        if (data.connection) {
          setInstanceUrl(data.connection.instanceUrl || '');
          setAuthMethod(data.connection.authMethod || 'webservice_token');
          setMoodleStatus(data.connection.status || 'not_configured');
        }
      })
      .catch(() => {});
  }, [isDemoPreview]);

  const handleSaveMoodle = async (e: FormEvent) => {
    e.preventDefault();
    setMoodleErr(null);
    setMoodleMsg(null);
    if (isDemoPreview) {
      setMoodleErr('Sign in with Google to save your institutional Moodle Web Services configuration.');
      return;
    }
    setSaving(true);
    try {
      const res = await authFetch('/api/moodle', {
        method: 'PUT',
        body: JSON.stringify({ instanceUrl: instanceUrl.trim(), authMethod }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not save Moodle configuration.');
      setMoodleStatus(data.connection.status);
      setMoodleMsg('Configuration saved. Manual document upload remains fully active regardless of Moodle status.');
    } catch (err) {
      setMoodleErr(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSaving(false);
    }
  };

  const handleTestMoodle = async () => {
    setMoodleErr(null);
    setMoodleMsg(null);
    if (isDemoPreview) {
      setMoodleErr('Sign in with Google to test an authorized Moodle Web Services endpoint.');
      return;
    }
    setTesting(true);
    try {
      const res = await authFetch('/api/moodle/test', {
        method: 'POST',
        body: JSON.stringify({ serviceToken: serviceToken.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Connection test failed.');
      setMoodleStatus('connected');
      setMoodleMsg(`Verified authorized connection to ${data.siteName}. Token was used for this check only and was not stored.`);
      setServiceToken('');
    } catch (err) {
      setMoodleErr(err instanceof Error ? err.message : 'Test failed.');
    } finally {
      setTesting(false);
    }
  };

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
    <div className="space-y-8">
      <div className="pb-5 border-b border-[#E4E7EC] dark:border-[#222E3F]">
        <h1 className="font-serif text-3xl font-semibold text-[#0F172A] dark:text-white tracking-tight">
          Integrations &amp; Voice
        </h1>
        <p className="text-sm text-[#475569] dark:text-[#94A3B8] mt-1">
          Authorized Moodle Web Services configuration, voice tutor settings, and architecture transparency.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Moodle Integration Boundary */}
        <section className="lg:col-span-7 p-6 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] space-y-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="font-serif text-xl font-semibold text-[#0F172A] dark:text-white">
                Moodle Web Services
              </h2>
              <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-1">
                Status: {moodleStatus.replace(/_/g, ' ')} · Manual upload always works without Moodle
              </p>
            </div>
            <ShieldCheck className="w-5 h-5 text-[#047857] dark:text-[#34D399] shrink-0" />
          </div>

          <div className="p-3.5 rounded-lg bg-[#F8F9FB] dark:bg-[#0C1118] border border-[#E4E7EC] dark:border-[#222E3F] text-xs text-[#475569] dark:text-[#CBD5E1] leading-relaxed">
            <strong>Security commitment:</strong> Studley AI Tutor never requests, transmits, or stores your Moodle password. Only officially enabled institutional HTTPS Web Services tokens or approved OAuth/SSO endpoints are supported.
          </div>

          <form onSubmit={handleSaveMoodle} className="space-y-4">
            <div>
              <label htmlFor="moodle-url" className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1">
                Institutional Moodle HTTPS URL
              </label>
              <input
                id="moodle-url"
                type="url"
                value={instanceUrl}
                onChange={(e) => setInstanceUrl(e.target.value)}
                placeholder="https://moodle.university.edu"
                className="w-full px-3 py-2 text-sm rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
              />
            </div>

            <div>
              <label htmlFor="moodle-auth" className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1">
                Authorized authentication mechanism
              </label>
              <select
                id="moodle-auth"
                value={authMethod}
                onChange={(e) => setAuthMethod(e.target.value as 'webservice_token' | 'oauth_sso')}
                className="w-full px-3 py-2 text-sm rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
              >
                <option value="webservice_token">Moodle Web Services REST Token (core_webservice_get_site_info)</option>
                <option value="oauth_sso">Institutional OAuth 2.0 / SSO (requires IT approval)</option>
              </select>
            </div>

            <div>
              <label htmlFor="moodle-token" className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1">
                One-time Web Service token for live verification (never stored)
              </label>
              <input
                id="moodle-token"
                type="password"
                autoComplete="off"
                value={serviceToken}
                onChange={(e) => setServiceToken(e.target.value)}
                placeholder="Paste only when clicking Test connection"
                className="w-full px-3 py-2 text-sm rounded-lg border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0C1118] text-[#0F172A] dark:text-white"
              />
            </div>

            {moodleErr && (
              <p role="alert" className="text-xs text-[#B91C1C] dark:text-[#F87171]">{moodleErr}</p>
            )}
            {moodleMsg && (
              <p className="text-xs text-[#047857] dark:text-[#34D399]">{moodleMsg}</p>
            )}

            <div className="flex flex-wrap gap-2.5">
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 text-xs font-medium rounded-lg bg-[#1E3A8A] text-white hover:bg-[#172E6E] disabled:opacity-60"
              >
                {saving ? 'Saving…' : 'Save configuration'}
              </button>
              <button
                type="button"
                disabled={testing}
                onClick={() => void handleTestMoodle()}
                className="px-4 py-2 text-xs font-medium rounded-lg border border-[#CBD5E1] dark:border-[#334155] text-[#0F172A] dark:text-white hover:bg-[#F8FAFC] dark:hover:bg-[#1E293B]"
              >
                {testing ? 'Testing…' : 'Test connection'}
              </button>
            </div>
          </form>
        </section>

        {/* Right Column: Voice Tutor & Architecture Summary */}
        <div className="lg:col-span-5 space-y-6">
          <section className="p-6 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] space-y-4">
            <h2 className="font-serif text-xl font-semibold text-[#0F172A] dark:text-white">
              Voice Tutor preview
            </h2>
            <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">
              Turn-based speech-to-text and WAV text-to-speech run directly inside the AI Tutor workspace.
              {!aiConfigured && !isDemoPreview ? ' Add GEMINI_API_KEY in Secrets for neural speech.' : ''}
            </p>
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

          <section className="p-6 rounded-xl bg-white dark:bg-[#131B26] border border-[#E4E7EC] dark:border-[#222E3F] space-y-3 text-xs text-[#475569] dark:text-[#CBD5E1]">
            <h2 className="font-serif text-lg font-semibold text-[#0F172A] dark:text-white">
              Open-source foundation audit
            </h2>
            <p>
              External git cloning is unavailable in this environment, so Studley AI Tutor is implemented natively on React, TypeScript, Express, and PostgreSQL using verified public findings:
            </p>
            <ul className="space-y-1.5 list-disc pl-4">
              <li><strong>HKUDS/DeepTutor</strong> — Apache-2.0; Python/FastAPI + Next.js reference for multi-step tutoring concepts.</li>
              <li><strong>CaviraOSS/pagelm</strong> — Community license (non-commercial restriction); Vite/React reference for notes/quizzes/flashcards.</li>
              <li><strong>YashRai0/ai-study-assistant</strong> — React/Express/MongoDB architecture; license requires direct repo inspection.</li>
              <li><strong>dudecrystal/FlashQuiz</strong> — Not publicly indexed; unverified.</li>
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}
